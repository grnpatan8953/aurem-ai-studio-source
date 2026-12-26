package com.aurem.app

import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Session-scoped state & security coordinator for AUREM R-SOFT Live Price mode.
 *
 * Guarantees:
 * - Always defaults to OFF on every fresh app session (never persisted across restarts).
 * - Enforces Owner Control authorization (device approved, online, and restricted feature access).
 * - Automatically turns OFF and cancels pending lookups when authorization is revoked.
 * - Rejects duplicate in-flight scans for the same barcode and discards stale out-of-order responses.
 * - Enforces explicit lookup timeout and cancellation so the billing PC and UI never hang.
 */
class RSoftLiveSessionManager(
    private val provider: RSoftLivePriceProvider = UnconfiguredRSoftLivePriceProvider(),
    timeoutMs: Long = DEFAULT_TIMEOUT_MS,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val runSyncForTests: Boolean = false
) {
    @Volatile
    private var configuredTimeoutMs: Long = clampTimeoutMs(timeoutMs)
    private val lock = Any()
    private val seqCounter = AtomicLong(0L)
    private val lookupExecutor by lazy { Executors.newCachedThreadPool() }
    private val timeoutScheduler: ScheduledExecutorService by lazy {
        Executors.newSingleThreadScheduledExecutor()
    }

    @Volatile
    private var liveEnabled: Boolean = false

    @Volatile
    private var connectionState: LiveConnectionState = LiveConnectionState.DISABLED

    @Volatile
    private var lastErrorCode: String = ""

    @Volatile
    private var lastErrorMessage: String = ""

    @Volatile
    private var lastCheckedAtMs: Long = 0L

    private var activeRequestId: String = ""
    private var activeRequestSeq: Long = 0L
    private var activeBarcodeKey: String = ""
    private val activeCancelled = AtomicBoolean(false)

    data class AuthEvaluation(
        val authorized: Boolean,
        val reasonCode: String,
        val message: String
    )

    fun evaluateAuthorization(decision: OwnerAccessManager.AccessDecision?): AuthEvaluation {
        if (decision == null) {
            return AuthEvaluation(
                authorized = false,
                reasonCode = "OWNER_STATE_MISSING",
                message = "Owner Control authorization state is unavailable."
            )
        }
        if (!decision.enforcementActive) {
            return AuthEvaluation(true, "ROLLOUT_DISABLED", "")
        }
        if (decision.isOfflineError || decision.status.equals("OFFLINE", ignoreCase = true)) {
            return AuthEvaluation(
                authorized = false,
                reasonCode = "OFFLINE",
                message = "Internet connection required to verify LIVE price authorization."
            )
        }
        if (decision.blocked || !decision.status.equals("APPROVED", ignoreCase = true)) {
            return AuthEvaluation(
                authorized = false,
                reasonCode = decision.status.ifBlank { "BLOCKED" },
                message = decision.message.ifBlank { "Device authorization required for LIVE price mode." }
            )
        }
        if (!decision.barcodeAllowed) {
            return AuthEvaluation(
                authorized = false,
                reasonCode = decision.barcodeStatus.ifBlank { "UNAUTHORIZED" },
                message = decision.barcodeReason.ifBlank {
                    "LIVE price access requires Owner approval for restricted Barcode Generator access."
                }
            )
        }
        return AuthEvaluation(true, "AUTHORIZED", "")
    }

    fun isLiveEnabled(): Boolean = liveEnabled

    fun getConnectionState(): LiveConnectionState = connectionState

    fun isBridgeConfigured(): Boolean = provider.isConfigured

    fun getTimeoutMs(): Long = configuredTimeoutMs

    fun setTimeoutMs(timeoutMs: Long): Long {
        val clamped = clampTimeoutMs(timeoutMs)
        configuredTimeoutMs = clamped
        return clamped
    }

    fun onOwnerDecisionUpdated(decision: OwnerAccessManager.AccessDecision): Boolean {
        val auth = evaluateAuthorization(decision)
        if (!auth.authorized && liveEnabled) {
            synchronized(lock) {
                liveEnabled = false
                connectionState = LiveConnectionState.UNAUTHORIZED
                lastErrorCode = auth.reasonCode
                lastErrorMessage = auth.message
                lastCheckedAtMs = clockMs()
                cancelActiveLocked()
            }
            return true
        }
        return false
    }

    fun setLiveEnabled(
        enabled: Boolean,
        decision: OwnerAccessManager.AccessDecision?
    ): Pair<Boolean, String> {
        val now = clockMs()
        if (!enabled) {
            synchronized(lock) {
                liveEnabled = false
                connectionState = LiveConnectionState.DISABLED
                lastErrorCode = ""
                lastErrorMessage = ""
                lastCheckedAtMs = now
                cancelActiveLocked()
            }
            return true to ""
        }

        val auth = evaluateAuthorization(decision)
        if (!auth.authorized) {
            synchronized(lock) {
                liveEnabled = false
                connectionState = LiveConnectionState.UNAUTHORIZED
                lastErrorCode = auth.reasonCode
                lastErrorMessage = auth.message
                lastCheckedAtMs = now
                cancelActiveLocked()
            }
            return false to auth.message
        }

        val nextConn = if (provider.isConfigured) {
            try {
                provider.checkConnection("conn-${UUID.randomUUID().toString().take(8)}")
            } catch (_: Exception) {
                LiveConnectionState.DISCONNECTED
            }
        } else {
            LiveConnectionState.NOT_CONFIGURED
        }

        synchronized(lock) {
            liveEnabled = true
            connectionState = nextConn
            lastCheckedAtMs = now
            if (nextConn == LiveConnectionState.NOT_CONFIGURED) {
                lastErrorCode = "BRIDGE_NOT_CONFIGURED"
                lastErrorMessage = "LIVE mode enabled, but the Windows R-SOFT PC bridge is not configured or verified yet."
            } else if (nextConn == LiveConnectionState.DISCONNECTED) {
                lastErrorCode = "PC_DISCONNECTED"
                lastErrorMessage = "R-SOFT Windows PC bridge is currently unreachable."
            } else {
                lastErrorCode = ""
                lastErrorMessage = ""
            }
        }
        return true to lastErrorMessage
    }

    fun cancelRequest(requestId: String) {
        synchronized(lock) {
            if (requestId.isNotBlank() && requestId == activeRequestId) {
                activeCancelled.set(true)
                activeRequestId = ""
                activeBarcodeKey = ""
                provider.cancelRequest(requestId)
            }
        }
    }

    fun cancelAll() {
        synchronized(lock) {
            cancelActiveLocked()
        }
    }

    private fun cancelActiveLocked() {
        val prev = activeRequestId
        activeCancelled.set(true)
        activeRequestId = ""
        activeBarcodeKey = ""
        if (prev.isNotBlank()) {
            provider.cancelRequest(prev)
        }
        provider.cancelAll()
    }

    fun lookupProductAsync(
        barcodeRaw: String,
        expectedCode9: String = "",
        requestId: String = "live-${UUID.randomUUID().toString().replace("-", "").take(12)}",
        decision: OwnerAccessManager.AccessDecision?,
        onResult: (LivePriceResult) -> Unit
    ) {
        val barcode = RSoftLiveResponseValidator.normalizeBarcodeInput(barcodeRaw)
        val auth = evaluateAuthorization(decision)
        if (!auth.authorized) {
            onOwnerDecisionUpdated(
                decision ?: OwnerAccessManager.AccessDecision(
                    enforcementActive = true,
                    status = "UNAUTHORIZED",
                    blocked = true,
                    isOfflineError = false,
                    title = "",
                    message = auth.message,
                    reason = auth.reasonCode,
                    deviceIdShort = "",
                    checkedAt = clockMs()
                )
            )
            onResult(LivePriceResult.Unauthorized(requestId, seqCounter.incrementAndGet(), auth.reasonCode, auth.message))
            return
        }

        if (!liveEnabled) {
            onResult(
                LivePriceResult.ValidationError(
                    requestId,
                    seqCounter.incrementAndGet(),
                    "LIVE_DISABLED",
                    "LIVE mode is OFF.",
                    LiveConnectionState.DISABLED
                )
            )
            return
        }

        if (!RSoftLiveResponseValidator.isValidBarcodeInput(barcode)) {
            onResult(
                LivePriceResult.ValidationError(
                    requestId,
                    seqCounter.incrementAndGet(),
                    "INVALID_BARCODE",
                    "Enter or scan a valid numeric barcode (5–18 digits).",
                    connectionState
                )
            )
            return
        }

        val cleanCode9 = expectedCode9.trim().takeIf { Regex("^\\d{9}$").matches(it) }.orEmpty()
        val dedupeKey = "$barcode|$cleanCode9"
        val reqSeq: Long
        val prevToCancel: String
        synchronized(lock) {
            if (activeRequestId.isNotBlank() && !activeCancelled.get() && activeBarcodeKey == dedupeKey) {
                onResult(LivePriceResult.DuplicateIgnored(requestId, activeRequestSeq, barcode))
                return
            }
            prevToCancel = activeRequestId
            reqSeq = seqCounter.incrementAndGet()
            activeRequestId = requestId
            activeRequestSeq = reqSeq
            activeBarcodeKey = dedupeKey
            activeCancelled.set(false)
            connectionState = if (provider.isConfigured) LiveConnectionState.CONNECTING else LiveConnectionState.NOT_CONFIGURED
        }
        if (prevToCancel.isNotBlank()) {
            provider.cancelRequest(prevToCancel)
        }

        val activeTimeoutMs = configuredTimeoutMs
        val req = LivePriceRequest(
            requestId = requestId,
            barcode = barcode,
            expectedCode9 = cleanCode9,
            requestSequence = reqSeq,
            nonce = UUID.randomUUID().toString().replace("-", ""),
            timestampMs = clockMs(),
            deviceId = decision?.deviceIdShort.orEmpty(),
            accountEmail = decision?.accountEmail.orEmpty(),
            timeoutMs = activeTimeoutMs
        )

        val settled = AtomicBoolean(false)
        val deliver: (LivePriceResult) -> Unit = { rawResult ->
            val isStale = synchronized(lock) {
                if (reqSeq != activeRequestSeq || requestId != activeRequestId || activeCancelled.get()) {
                    true
                } else {
                    activeRequestId = ""
                    activeBarcodeKey = ""
                    connectionState = rawResult.connectionState
                    lastCheckedAtMs = clockMs()
                    when (rawResult) {
                        is LivePriceResult.Success, is LivePriceResult.NotFound -> {
                            lastErrorCode = ""
                            lastErrorMessage = ""
                        }
                        is LivePriceResult.Timeout -> {
                            lastErrorCode = rawResult.errorCode
                            lastErrorMessage = rawResult.message
                        }
                        is LivePriceResult.Disconnected -> {
                            lastErrorCode = rawResult.errorCode
                            lastErrorMessage = rawResult.message
                        }
                        is LivePriceResult.NotConfigured -> {
                            lastErrorCode = rawResult.errorCode
                            lastErrorMessage = rawResult.message
                        }
                        is LivePriceResult.Unauthorized -> {
                            liveEnabled = false
                            lastErrorCode = rawResult.errorCode
                            lastErrorMessage = rawResult.message
                        }
                        is LivePriceResult.ValidationError -> {
                            lastErrorCode = rawResult.errorCode
                            lastErrorMessage = rawResult.message
                        }
                        is LivePriceResult.BarcodeMismatch -> {
                            lastErrorCode = "BARCODE_MISMATCH"
                            lastErrorMessage = rawResult.message
                        }
                        is LivePriceResult.PriceAmbiguous -> {
                            lastErrorCode = rawResult.errorCode
                            lastErrorMessage = rawResult.message
                        }
                        is LivePriceResult.PcBusy -> {
                            lastErrorCode = "PC_BUSY"
                            lastErrorMessage = rawResult.message
                        }
                        is LivePriceResult.LookupNotReady -> {
                            lastErrorCode = "LOOKUP_NOT_READY"
                            lastErrorMessage = rawResult.message
                        }
                        is LivePriceResult.BridgeOffline -> {
                            lastErrorCode = rawResult.errorCode
                            lastErrorMessage = rawResult.message
                        }
                        else -> Unit
                    }
                    false
                }
            }
            if (isStale) {
                if (settled.compareAndSet(false, true)) {
                    onResult(LivePriceResult.StaleRejected(requestId, reqSeq, barcode))
                }
            } else if (settled.compareAndSet(false, true)) {
                onResult(rawResult)
            }
        }

        if (!provider.isConfigured) {
            deliver(
                LivePriceResult.NotConfigured(
                    requestId = requestId,
                    requestSequence = reqSeq
                )
            )
            return
        }

        val work = Runnable {
            val res = try {
                provider.lookupProduct(req) {
                    settled.get() || activeCancelled.get() || reqSeq != activeRequestSeq
                }
            } catch (e: java.net.SocketTimeoutException) {
                LivePriceResult.Timeout(requestId, reqSeq, "TIMEOUT", "R-SOFT PC bridge request timed out.")
            } catch (e: Exception) {
                LivePriceResult.Disconnected(
                    requestId,
                    reqSeq,
                    "BRIDGE_ERROR",
                    e.message ?: "R-SOFT Windows PC bridge is unreachable."
                )
            }
            deliver(res)
        }

        if (runSyncForTests) {
            work.run()
            return
        }

        val timeoutTask = timeoutScheduler.schedule({
            if (!settled.get()) {
                provider.cancelRequest(requestId)
                deliver(
                    LivePriceResult.Timeout(
                        requestId = requestId,
                        requestSequence = reqSeq,
                        errorCode = "TIMEOUT",
                        message = "R-SOFT Windows PC did not respond within ${activeTimeoutMs / 1000L}s."
                    )
                )
            }
        }, activeTimeoutMs, TimeUnit.MILLISECONDS)

        lookupExecutor.execute {
            try {
                work.run()
            } finally {
                timeoutTask.cancel(false)
            }
        }
    }

    fun getStatusJson(decision: OwnerAccessManager.AccessDecision?): JSONObject {
        val auth = evaluateAuthorization(decision)
        return JSONObject().apply {
            put("liveEnabled", liveEnabled && auth.authorized)
            put("authorized", auth.authorized)
            put("authReasonCode", auth.reasonCode)
            put("authMessage", auth.message)
            put("bridgeConfigured", provider.isConfigured)
            put("providerId", provider.providerId)
            put("connectionState", (if (auth.authorized) connectionState else LiveConnectionState.UNAUTHORIZED).name)
            put("lastErrorCode", lastErrorCode)
            put("lastErrorMessage", lastErrorMessage)
            put("lastCheckedAtMs", lastCheckedAtMs)
            put("timeoutMs", configuredTimeoutMs)
            put("minTimeoutMs", MIN_TIMEOUT_MS)
            put("maxTimeoutMs", MAX_TIMEOUT_MS)
        }
    }

    fun shutdown() {
        cancelAll()
        try {
            timeoutScheduler.shutdownNow()
        } catch (_: Exception) {
        }
        try {
            lookupExecutor.shutdownNow()
        } catch (_: Exception) {
        }
    }

    companion object {
        const val MIN_TIMEOUT_MS = 1_500L
        const val DEFAULT_TIMEOUT_MS = 6_000L
        const val MAX_TIMEOUT_MS = 12_000L

        fun clampTimeoutMs(timeoutMs: Long): Long = timeoutMs.coerceIn(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)
    }
}
