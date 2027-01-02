package com.aurem.app

import android.annotation.SuppressLint
import android.content.Context
import android.os.Build
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import org.json.JSONObject
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.UUID
import java.util.concurrent.Executors

/**
 * AUREM GODZILLA 2.0 Owner Control & Feature-Permission Client Manager.
 *
 * Enforces mandatory live online authorization (no offline grace), single-flight
 * Keystore-bound client sessions, Permanent vs Standard device trust metadata,
 * per-user Barcode Generator permission checks/requests, and FCM token/ACK sync.
 */
class OwnerAccessManager(
    private val context: Context,
    private val enforcementEnabled: Boolean = OWNER_ENFORCEMENT_ACTIVE,
    private val configuredEndpoint: String = OWNER_CONTROL_ENDPOINT,
    private val challengeSigner: ((String) -> Pair<String, String>)? = null,
    private val silentTokenRefresher: ((Boolean) -> String)? = null
) {

    data class AccessDecision(
        val enforcementActive: Boolean,
        val status: String,
        val blocked: Boolean,
        val isOfflineError: Boolean,
        val title: String,
        val message: String,
        val reason: String,
        val deviceIdShort: String,
        val checkedAt: Long,
        val authRequired: Boolean = false,
        val accountEmail: String = "",
        val policyRevision: Long = 0L,
        val trustLevel: String = "STANDARD",
        val barcodeAllowed: Boolean = false,
        val barcodeStatus: String = "NONE",
        val barcodeCanRequest: Boolean = false,
        val barcodeReason: String = "",
        val barcodeAutoOwner: Boolean = false,
        val lastVerifiedAt: String = ""
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("enforcementActive", enforcementActive)
            put("status", status)
            put("blocked", blocked)
            put("isOfflineError", isOfflineError)
            put("authRequired", authRequired)
            put("title", title)
            put("message", message)
            put("reason", reason)
            put("deviceIdShort", deviceIdShort)
            put("accountEmail", accountEmail)
            put("policyRevision", policyRevision)
            put("trustLevel", trustLevel)
            put("barcodeAllowed", barcodeAllowed)
            put("barcodeStatus", barcodeStatus)
            put("barcodeCanRequest", barcodeCanRequest)
            put("barcodeReason", barcodeReason)
            put("barcodeAutoOwner", barcodeAutoOwner)
            put("lastVerifiedAt", lastVerifiedAt)
            put(
                "barcodePermission",
                JSONObject().apply {
                    put("allowed", barcodeAllowed)
                    put("status", barcodeStatus)
                    put("canRequest", barcodeCanRequest)
                    put("reason", barcodeReason)
                    put("autoOwner", barcodeAutoOwner)
                }
            )
            put("checkedAt", checkedAt)
        }
    }

    private val executor = Executors.newSingleThreadExecutor()
    private val prefs by lazy { context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE) }
    private val stateLock = Any()
    private val sessionLock = Any()
    private val remoteOpLock = Any()
    private var sessionGeneration: Long = 0L

    @Volatile
    private var cachedDecision: AccessDecision = loadInitialDecision()

    fun isEnforcementActive(): Boolean = enforcementEnabled

    fun isCurrentlyBlocked(): Boolean = cachedDecision.blocked

    fun isCurrentlyOffline(): Boolean = cachedDecision.isOfflineError

    fun currentDecisionSnapshot(): AccessDecision = cachedDecision

    fun hasValidEndpoint(): Boolean = isValidControlEndpoint(configuredEndpoint)

    private fun readClientSessionSnapshot(): Pair<String, Long> = synchronized(sessionLock) {
        val tok = prefs.getString(KEY_CLIENT_SESSION_TOKEN, "")?.trim() ?: ""
        val exp = prefs.getLong(KEY_CLIENT_SESSION_EXPIRES_AT, 0L)
        if (tok.isEmpty() || (exp > 0L && exp <= System.currentTimeMillis())) {
            "" to sessionGeneration
        } else {
            tok to sessionGeneration
        }
    }

    private fun saveClientSession(newSessionToken: String, newExpiresAt: Long) {
        synchronized(sessionLock) {
            val edit = prefs.edit()
            var touched = false
            if (newSessionToken.isNotEmpty()) {
                edit.putString(KEY_CLIENT_SESSION_TOKEN, newSessionToken)
                sessionGeneration++
                touched = true
            }
            if (newExpiresAt > 0L) {
                edit.putLong(KEY_CLIENT_SESSION_EXPIRES_AT, newExpiresAt)
                touched = true
            }
            if (touched) edit.commit()
        }
    }

    private fun clearClientSessionIfMatches(expectedToken: String, expectedGen: Long, force: Boolean) {
        synchronized(sessionLock) {
            if (!force) {
                val current = prefs.getString(KEY_CLIENT_SESSION_TOKEN, "")?.trim() ?: ""
                if (sessionGeneration != expectedGen) return
                if (expectedToken.isNotEmpty() && current != expectedToken) return
                if (expectedToken.isEmpty() && current.isNotEmpty()) return
            }
            prefs.edit()
                .remove(KEY_CLIENT_SESSION_TOKEN)
                .remove(KEY_CLIENT_SESSION_EXPIRES_AT)
                .commit()
            sessionGeneration++
        }
    }

    fun hasStoredClientSession(): Boolean = synchronized(sessionLock) {
        val tok = prefs.getString(KEY_CLIENT_SESSION_TOKEN, "")?.trim() ?: ""
        if (tok.isEmpty()) return false
        val exp = prefs.getLong(KEY_CLIENT_SESSION_EXPIRES_AT, 0L)
        return exp <= 0L || exp > System.currentTimeMillis()
    }

    fun clearClientSession() {
        clearClientSessionIfMatches(expectedToken = "", expectedGen = -1L, force = true)
    }

    /**
     * Builds a freshly signed Owner Control auth envelope strictly for native Kotlin
     * HTTPS callers (e.g. AuremAiGateway). NEVER return this JSON or clientSessionToken
     * to WebView JavaScript.
     */
    fun buildSignedAuthEnvelope(): Pair<JSONObject?, String> {
        val decision = cachedDecision
        if (enforcementEnabled && decision.blocked) {
            return null to decision.reason.ifBlank { "Device authorization is currently blocked." }
        }
        val (clientSessionToken, _) = readClientSessionSnapshot()
        if (clientSessionToken.isEmpty()) {
            return null to "No active Owner Control session. Sign in and verify access first."
        }
        return try {
            val deviceId = getDeviceId()
            val installId = getOrCreateInstallId()
            val timestampSec = System.currentTimeMillis() / 1000L
            val nonce = UUID.randomUUID().toString().replace("-", "")
            val challenge = "${deviceId}:${installId}:${timestampSec}:${nonce}"
            val (spkiB64, signatureB64) = challengeSigner?.invoke(challenge) ?: signChallenge(challenge)
            val appVersion = try {
                val pInfo = context.packageManager.getPackageInfo(context.packageName, 0)
                pInfo.versionName ?: "1.0"
            } catch (_: Exception) {
                "1.0"
            }
            val env = JSONObject().apply {
                put("clientSessionToken", clientSessionToken)
                put("deviceId", deviceId)
                put("installId", installId)
                put("publicKeySpki", spkiB64)
                put("signature", signatureB64)
                put("timestampSec", timestampSec)
                put("nonce", nonce)
                put("deviceLabel", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
                put("appVersion", appVersion)
            }
            env to ""
        } catch (e: Exception) {
            null to (e.localizedMessage ?: "Device signing failed.")
        }
    }

    /**
     * Sanitized read-only diagnostic snapshot for System Check & Log Recorder.
     * NEVER includes clientSessionToken, signatures, private keys, or idToken.
     */
    fun getAuthDiagnosticSnapshot(): JSONObject {
        val d = cachedDecision
        val hasSession = hasStoredClientSession()
        val maskedEmail = d.accountEmail.let { email ->
            val at = email.indexOf('@')
            if (at > 2) email.take(2) + "***" + email.substring(at) else if (email.isNotBlank()) "***" else ""
        }
        return JSONObject().apply {
            put("enforcementActive", enforcementEnabled)
            put("status", d.status)
            put("blocked", d.blocked)
            put("authRequired", d.authRequired)
            put("isOfflineError", d.isOfflineError)
            put("hasSession", hasSession)
            put("deviceIdShort", d.deviceIdShort)
            put("accountEmailMasked", maskedEmail)
            put("trustLevel", d.trustLevel)
        }
    }

    fun cachePendingFcmToken(fcmToken: String) {
        val clean = fcmToken.trim()
        if (clean.isEmpty()) return
        synchronized(sessionLock) {
            val prev = prefs.getString(KEY_FCM_TOKEN, "") ?: ""
            val edit = prefs.edit().putString(KEY_FCM_TOKEN, clean)
            if (prev != clean) {
                edit.putBoolean(KEY_FCM_TOKEN_SYNCED, false)
            }
            edit.apply()
        }
    }

    fun isEligibleForFcmRegistration(decision: AccessDecision = cachedDecision): Boolean {
        if (!isEnforcementActive() || !hasValidEndpoint()) return false
        if (decision.isOfflineError || decision.authRequired) return false
        return decision.status == "APPROVED" || decision.status == "PENDING"
    }

    fun isFcmTokenSynced(token: String): Boolean {
        val clean = token.trim()
        if (clean.isEmpty()) return false
        return synchronized(sessionLock) {
            val saved = prefs.getString(KEY_FCM_TOKEN, "")?.trim() ?: ""
            val synced = prefs.getBoolean(KEY_FCM_TOKEN_SYNCED, false)
            synced && saved == clean
        }
    }

    fun revokeClientSessionAsync() {
        val token = synchronized(sessionLock) {
            val existing = prefs.getString(KEY_CLIENT_SESSION_TOKEN, "")?.trim() ?: ""
            prefs.edit()
                .remove(KEY_CLIENT_SESSION_TOKEN)
                .remove(KEY_CLIENT_SESSION_EXPIRES_AT)
                .putBoolean(KEY_FCM_TOKEN_SYNCED, false)
                .commit()
            sessionGeneration++
            existing
        }
        if (token.isEmpty() || !hasValidEndpoint()) return
        val endpoint = configuredEndpoint.trim().trimEnd('/')
        executor.execute {
            var conn: java.net.HttpURLConnection? = null
            try {
                val url = URL("$endpoint/api/client/logout")
                conn = (url.openConnection() as java.net.HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = CONNECT_TIMEOUT_MS
                    readTimeout = READ_TIMEOUT_MS
                    doInput = true
                    doOutput = true
                    useCaches = false
                    setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                }
                val body = JSONObject().put("clientSessionToken", token).toString()
                conn.outputStream.use { os ->
                    os.write(body.toByteArray(Charsets.UTF_8))
                    os.flush()
                }
                conn.responseCode
            } catch (_: Exception) {
            } finally {
                conn?.disconnect()
            }
        }
    }

    fun getCurrentDecisionJson(): String = cachedDecision.toJson().toString()

    fun checkAuthorization(
        trigger: String,
        idTokenProvider: () -> String,
        onComplete: (AccessDecision) -> Unit = {}
    ) {
        if (!isEnforcementActive()) {
            val disabled = rolloutDisabledDecision(getDeviceId().take(12))
            synchronized(stateLock) { cachedDecision = disabled }
            onComplete(disabled)
            return
        }

        if (!hasValidEndpoint()) {
            val misconfigured = configurationErrorDecision(
                deviceIdShort = getDeviceId().take(12),
                endpoint = configuredEndpoint,
                nowMs = System.currentTimeMillis()
            )
            synchronized(stateLock) { cachedDecision = misconfigured }
            onComplete(misconfigured)
            return
        }

        executor.execute {
            val resolved = executeRemoteCheckWithRecovery(
                trigger = trigger,
                idTokenProvider = idTokenProvider,
                signInMissingReason = "Verified Google Sign-In required",
                endpointPath = "/api/client/authorize"
            )
            val decision = commitDecisionIfApplicable(resolved)
            onComplete(decision)
        }
    }

    fun verifyBeforeSensitiveAction(
        idTokenProvider: () -> String,
        onResult: (allowed: Boolean, message: String, decision: AccessDecision) -> Unit
    ) {
        if (!isEnforcementActive()) {
            val current = cachedDecision
            onResult(true, "", current)
            return
        }

        if (!hasValidEndpoint()) {
            val misconfigured = configurationErrorDecision(
                deviceIdShort = getDeviceId().take(12),
                endpoint = configuredEndpoint,
                nowMs = System.currentTimeMillis()
            )
            synchronized(stateLock) { cachedDecision = misconfigured }
            onResult(false, misconfigured.message, misconfigured)
            return
        }

        executor.execute {
            val resolved = executeRemoteCheckWithRecovery(
                trigger = "sensitive_action",
                idTokenProvider = idTokenProvider,
                signInMissingReason = "Verified Google Sign-In required before export/print",
                endpointPath = "/api/client/authorize"
            )
            val decision = commitDecisionIfApplicable(resolved)
            val allowed = !decision.blocked
            val msg = if (allowed) "" else decision.message
            onResult(allowed, msg, decision)
        }
    }

    fun verifyBarcodeGenerationAccess(
        idTokenProvider: () -> String,
        onResult: (allowed: Boolean, message: String, decision: AccessDecision) -> Unit
    ) {
        if (!isEnforcementActive()) {
            val disabled = rolloutDisabledDecision(getDeviceId().take(12))
            onResult(true, "", disabled)
            return
        }
        if (!hasValidEndpoint()) {
            val misconfigured = configurationErrorDecision(
                deviceIdShort = getDeviceId().take(12),
                endpoint = configuredEndpoint,
                nowMs = System.currentTimeMillis()
            )
            synchronized(stateLock) { cachedDecision = misconfigured }
            onResult(false, misconfigured.message, misconfigured)
            return
        }

        executor.execute {
            val resolved = executeRemoteCheckWithRecovery(
                trigger = "barcode_generate",
                idTokenProvider = idTokenProvider,
                signInMissingReason = "Verified Google Sign-In required to generate Bansal barcodes",
                endpointPath = "/api/client/barcode/authorize"
            )
            val decision = commitDecisionIfApplicable(resolved)
            val allowed = !decision.blocked && decision.barcodeAllowed
            val msg = when {
                decision.blocked -> decision.message
                !decision.barcodeAllowed -> decision.barcodeReason.ifBlank {
                    "Barcode Generator access requires Owner approval."
                }
                else -> ""
            }
            onResult(allowed, msg, decision)
        }
    }

    fun requestBarcodePermission(
        note: String,
        idTokenProvider: () -> String,
        onResult: (ok: Boolean, message: String, decision: AccessDecision) -> Unit
    ) {
        if (!isEnforcementActive() || !hasValidEndpoint()) {
            val cur = cachedDecision
            onResult(false, cur.message.ifBlank { CONFIG_ERROR_MESSAGE }, cur)
            return
        }
        executor.execute {
            val (httpCode, rawBody, error) = executeSignedPostWithRecovery(
                endpointPath = "/api/client/barcode/request",
                extraFields = JSONObject().apply {
                    put("note", note.trim().take(120))
                },
                idTokenProvider = idTokenProvider
            )
            if (error != null) {
                val cur = cachedDecision
                onResult(false, "Internet connection required to request Barcode Generator permission.", cur)
                return@execute
            }
            val json = try { JSONObject(rawBody) } catch (_: Exception) { JSONObject() }
            if (httpCode in 200..299 && json.optBoolean("ok", false)) {
                val bp = json.optJSONObject("barcodePermission")
                val rev = json.optLong("policyRevision", 0L)
                val updated = synchronized(stateLock) {
                    val base = cachedDecision
                    val next = base.copy(
                        policyRevision = maxOf(base.policyRevision, rev),
                        barcodeAllowed = bp?.optBoolean("allowed", false) ?: base.barcodeAllowed,
                        barcodeStatus = bp?.optString("status", base.barcodeStatus)?.uppercase() ?: base.barcodeStatus,
                        barcodeCanRequest = bp?.optBoolean("canRequest", false) ?: false,
                        barcodeReason = bp?.optString("reason", "Barcode Generator request sent to owner.") ?: base.barcodeReason,
                        barcodeAutoOwner = bp?.optBoolean("autoOwner", base.barcodeAutoOwner) ?: base.barcodeAutoOwner,
                        checkedAt = System.currentTimeMillis()
                    )
                    cachedDecision = next
                    persistServerOutcome(next)
                    next
                }
                val msg = updated.barcodeReason.ifBlank { "Barcode Generator request sent to owner." }
                onResult(true, msg, updated)
            } else {
                val errMsg = json.optString("error", "Unable to submit Barcode Generator request (HTTP $httpCode).")
                onResult(false, errMsg, cachedDecision)
            }
        }
    }

    fun registerFcmToken(
        fcmToken: String,
        idTokenProvider: () -> String,
        onComplete: (Boolean) -> Unit = {}
    ) {
        val cleanToken = fcmToken.trim()
        if (cleanToken.length < 10 || !isEnforcementActive() || !hasValidEndpoint()) {
            onComplete(false)
            return
        }
        cachePendingFcmToken(cleanToken)
        if (!isEligibleForFcmRegistration(cachedDecision)) {
            onComplete(false)
            return
        }
        executor.execute {
            if (!isEligibleForFcmRegistration(cachedDecision)) {
                onComplete(false)
                return@execute
            }
            val (httpCode, rawBody, error) = executeSignedPostWithRecovery(
                endpointPath = "/api/client/fcm-token",
                extraFields = JSONObject().apply {
                    put("fcmToken", cleanToken)
                },
                idTokenProvider = idTokenProvider
            )
            val parsed = try { JSONObject(rawBody) } catch (_: Exception) { JSONObject() }
            val ok = error == null && httpCode in 200..299 && parsed.optBoolean("ok", true)
            if (ok) {
                synchronized(sessionLock) {
                    prefs.edit()
                        .putString(KEY_FCM_TOKEN, cleanToken)
                        .putBoolean(KEY_FCM_TOKEN_SYNCED, true)
                        .apply()
                }
            }
            onComplete(ok)
        }
    }

    fun syncPendingFcmTokenIfNeeded(idTokenProvider: () -> String) {
        if (!isEligibleForFcmRegistration()) return
        val (token, synced) = synchronized(sessionLock) {
            (prefs.getString(KEY_FCM_TOKEN, "")?.trim() ?: "") to prefs.getBoolean(KEY_FCM_TOKEN_SYNCED, false)
        }
        if (token.isNotEmpty() && !synced) {
            registerFcmToken(token, idTokenProvider)
        }
    }

    fun sendPolicyAck(
        eventType: String,
        policyRevision: Long,
        idTokenProvider: () -> String,
        onComplete: (Boolean) -> Unit = {}
    ) {
        if (!isEnforcementActive() || !hasValidEndpoint()) {
            onComplete(false)
            return
        }
        executor.execute {
            val (httpCode, _, error) = executeSignedPostWithRecovery(
                endpointPath = "/api/client/ack",
                extraFields = JSONObject().apply {
                    put("eventType", eventType.take(64))
                    put("policyRevision", policyRevision)
                },
                idTokenProvider = idTokenProvider
            )
            onComplete(error == null && httpCode in 200..299)
        }
    }

    private fun executeRemoteCheckWithRecovery(
        trigger: String,
        idTokenProvider: () -> String,
        signInMissingReason: String,
        endpointPath: String
    ): AccessDecision = synchronized(remoteOpLock) {
        var token = try { idTokenProvider().trim() } catch (_: Exception) { "" }
        var (clientSessionToken, sessionGen) = readClientSessionSnapshot()
        val canSilentRefresh = trigger != "google_signout" && silentTokenRefresher != null

        if (token.isEmpty() && clientSessionToken.isEmpty() && canSilentRefresh) {
            val refreshed = try { silentTokenRefresher!!.invoke(false).trim() } catch (_: Exception) { "" }
            if (refreshed.isNotEmpty()) {
                token = refreshed
            }
            val latestSnap = readClientSessionSnapshot()
            clientSessionToken = latestSnap.first
            sessionGen = latestSnap.second
        }

        if (token.isEmpty() && clientSessionToken.isEmpty()) {
            return googleSignInRequiredDecision(
                deviceIdShort = getDeviceId().take(12),
                reason = signInMissingReason,
                nowMs = System.currentTimeMillis()
            )
        }

        val firstAttempt = performRemoteCheck(endpointPath, trigger, token, clientSessionToken, sessionGen)
        if (!firstAttempt.authRequired || trigger == "google_signout") {
            return firstAttempt
        }

        val (newerSession, newerGen) = readClientSessionSnapshot()
        if (newerSession.isNotEmpty() && (newerSession != clientSessionToken || newerGen != sessionGen)) {
            val latestToken = try { idTokenProvider().trim() } catch (_: Exception) { token }
            val sessionRetry = performRemoteCheck(endpointPath, trigger, latestToken, newerSession, newerGen)
            if (!sessionRetry.authRequired) {
                return sessionRetry
            }
        }

        if (canSilentRefresh) {
            val refreshed = try { silentTokenRefresher!!.invoke(true).trim() } catch (_: Exception) { "" }
            if (refreshed.isNotEmpty()) {
                val (postRefreshSession, postRefreshGen) = readClientSessionSnapshot()
                return performRemoteCheck(endpointPath, trigger, refreshed, postRefreshSession, postRefreshGen)
            }
        }

        return firstAttempt
    }

    private fun executeSignedPostWithRecovery(
        endpointPath: String,
        extraFields: JSONObject,
        idTokenProvider: () -> String
    ): Triple<Int, String, Exception?> = synchronized(remoteOpLock) {
        var token = try { idTokenProvider().trim() } catch (_: Exception) { "" }
        var (clientSessionToken, _) = readClientSessionSnapshot()
        if (token.isEmpty() && clientSessionToken.isEmpty() && silentTokenRefresher != null) {
            val refreshed = try { silentTokenRefresher!!.invoke(false).trim() } catch (_: Exception) { "" }
            if (refreshed.isNotEmpty()) token = refreshed
            clientSessionToken = readClientSessionSnapshot().first
        }
        if (token.isEmpty() && clientSessionToken.isEmpty()) {
            return Triple(401, """{"decision":"AUTH_REQUIRED","reason":"GOOGLE_SIGN_IN_REQUIRED"}""", null)
        }
        val first = performSignedHttpPost(endpointPath, extraFields, token, clientSessionToken)
        if (first.third == null && first.first == 401 && silentTokenRefresher != null) {
            val refreshed = try { silentTokenRefresher!!.invoke(true).trim() } catch (_: Exception) { "" }
            if (refreshed.isNotEmpty()) {
                return performSignedHttpPost(endpointPath, extraFields, refreshed, readClientSessionSnapshot().first)
            }
        }
        return first
    }

    private fun performSignedHttpPost(
        endpointPath: String,
        extraFields: JSONObject,
        idToken: String,
        clientSessionToken: String
    ): Triple<Int, String, Exception?> {
        val deviceId = getDeviceId()
        val endpoint = configuredEndpoint.trim().trimEnd('/')
        if (!isValidControlEndpoint(endpoint)) {
            return Triple(0, "", IllegalStateException("Invalid Owner Control endpoint"))
        }
        var conn: java.net.HttpURLConnection? = null
        return try {
            val installId = getOrCreateInstallId()
            val timestampSec = System.currentTimeMillis() / 1000L
            val nonce = UUID.randomUUID().toString().replace("-", "")
            val (spkiB64, signatureB64) = challengeSigner?.invoke("${deviceId}:${installId}:${timestampSec}:${nonce}")
                ?: signChallenge("${deviceId}:${installId}:${timestampSec}:${nonce}")

            val appVersion = try {
                val pInfo = context.packageManager.getPackageInfo(context.packageName, 0)
                pInfo.versionName ?: "1.0"
            } catch (_: Exception) {
                "1.0"
            }

            val payload = JSONObject().apply {
                put("deviceId", deviceId)
                put("installId", installId)
                put("publicKeySpki", spkiB64)
                put("signature", signatureB64)
                put("timestampSec", timestampSec)
                put("nonce", nonce)
                put("deviceLabel", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
                put("appVersion", appVersion)
                if (idToken.isNotEmpty()) put("idToken", idToken)
                if (clientSessionToken.isNotEmpty()) put("clientSessionToken", clientSessionToken)
                val keys = extraFields.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    put(k, extraFields.get(k))
                }
            }

            val url = URL("$endpoint$endpointPath")
            conn = (url.openConnection() as java.net.HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                doInput = true
                doOutput = true
                useCaches = false
                setRequestProperty("Content-Type", "application/json; charset=UTF-8")
            }
            conn.outputStream.use { os ->
                os.write(payload.toString().toByteArray(Charsets.UTF_8))
                os.flush()
            }

            val httpCode = conn.responseCode
            val rawBody = try {
                val stream = if (httpCode in 200..299) conn.inputStream else conn.errorStream
                stream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
            } catch (_: Exception) {
                ""
            }
            Triple(httpCode, rawBody, null)
        } catch (e: Exception) {
            Triple(0, "", e)
        } finally {
            conn?.disconnect()
        }
    }

    private fun commitDecisionIfApplicable(incoming: AccessDecision): AccessDecision {
        synchronized(stateLock) {
            val lastRevision = prefs.getLong(KEY_LAST_POLICY_REVISION, 0L)
            val resolved = chooseEffectiveDecision(cachedDecision, incoming, lastRevision)
            if (resolved === incoming || resolved == incoming) {
                cachedDecision = resolved
                persistServerOutcome(resolved)
            } else {
                cachedDecision = resolved
            }
            return cachedDecision
        }
    }

    private fun performRemoteCheck(
        endpointPath: String,
        trigger: String,
        idToken: String,
        clientSessionToken: String = "",
        sessionGenAtStart: Long = -1L
    ): AccessDecision {
        val deviceShort = getDeviceId().take(12)
        val extra = JSONObject().put("trigger", trigger)
        val (httpCode, rawBody, error) = performSignedHttpPost(endpointPath, extra, idToken, clientSessionToken)
        if (error != null) {
            try { Log.w("AUREM_OWNER", "Owner authorization check network failure ($trigger): ${error.message}") } catch (_: Throwable) {}
            val cachedStatus = prefs.getString(KEY_LAST_STATUS, "") ?: ""
            val cachedRevoked = cachedStatus in REVOKED_STATUSES
            val cachedReason = prefs.getString(KEY_LAST_REASON, "") ?: ""
            val cachedEmail = prefs.getString(KEY_LAST_ACCOUNT_EMAIL, "") ?: ""
            val cachedRevision = prefs.getLong(KEY_LAST_POLICY_REVISION, 0L)
            return classifyNetworkException(
                error = error,
                deviceIdShort = deviceShort,
                cachedRevoked = cachedRevoked,
                cachedReason = cachedReason,
                nowMs = System.currentTimeMillis(),
                cachedStatus = cachedStatus,
                cachedEmail = cachedEmail,
                cachedRevision = cachedRevision
            )
        }

        val parsedDecision = classifyServerResponse(httpCode, rawBody, deviceShort, System.currentTimeMillis())
        val json = try { JSONObject(rawBody) } catch (_: Exception) { JSONObject() }
        if (parsedDecision.status == "APPROVED" && !parsedDecision.blocked) {
            val newSessionToken = json.optString("clientSessionToken", "").trim()
            val newExpiresAt = json.optLong("clientSessionExpiresAtMs", 0L)
            saveClientSession(newSessionToken, newExpiresAt)
        } else if (parsedDecision.status in setOf("REVOKED", "REJECTED", "PENDING", "ACCOUNT_RESTRICTED")) {
            clearClientSessionIfMatches(clientSessionToken, sessionGenAtStart, force = true)
        } else if (parsedDecision.authRequired || json.optBoolean("clientSessionRevoked", false)) {
            clearClientSessionIfMatches(clientSessionToken, sessionGenAtStart, force = false)
        }
        return parsedDecision
    }

    private fun persistServerOutcome(decision: AccessDecision) {
        if (decision.isOfflineError || decision.status == "CHECKING" || decision.status == "CONFIGURATION_ERROR") return
        val editor = prefs.edit()
            .putString(KEY_LAST_STATUS, decision.status)
            .putString(KEY_LAST_REASON, decision.reason)
            .putLong(KEY_LAST_CHECKED_AT, decision.checkedAt)
            .putBoolean(KEY_LAST_BARCODE_ALLOWED, decision.barcodeAllowed)
            .putString(KEY_LAST_BARCODE_STATUS, decision.barcodeStatus)
            .putBoolean(KEY_LAST_BARCODE_CAN_REQUEST, decision.barcodeCanRequest)
            .putString(KEY_LAST_BARCODE_REASON, decision.barcodeReason)
            .putBoolean(KEY_LAST_BARCODE_AUTO_OWNER, decision.barcodeAutoOwner)
        if (decision.accountEmail.isNotBlank()) {
            editor.putString(KEY_LAST_ACCOUNT_EMAIL, decision.accountEmail)
        }
        if (decision.policyRevision > 0L) {
            editor.putLong(KEY_LAST_POLICY_REVISION, decision.policyRevision)
        }
        if (decision.status in REVOKED_STATUSES) {
            synchronized(sessionLock) {
                editor.putBoolean(KEY_FCM_TOKEN_SYNCED, false)
            }
        }
        editor.apply()
    }

    private fun loadInitialDecision(): AccessDecision {
        val deviceShort = try { getDeviceId().take(12) } catch (_: Exception) { "unknown" }
        if (!isEnforcementActive()) {
            return rolloutDisabledDecision(deviceShort)
        }
        if (!hasValidEndpoint()) {
            return configurationErrorDecision(deviceShort, configuredEndpoint, System.currentTimeMillis())
        }
        val lastStatus = prefs.getString(KEY_LAST_STATUS, "") ?: ""
        val lastReason = prefs.getString(KEY_LAST_REASON, "") ?: ""
        val lastEmail = prefs.getString(KEY_LAST_ACCOUNT_EMAIL, "") ?: ""
        val lastRev = prefs.getLong(KEY_LAST_POLICY_REVISION, 0L)
        val lastCheckedAt = prefs.getLong(KEY_LAST_CHECKED_AT, 0L)
        return buildInitialEnforcedDecision(
            deviceIdShort = deviceShort,
            lastStatus = lastStatus,
            lastReason = lastReason,
            lastAccountEmail = lastEmail,
            lastPolicyRevision = lastRev,
            lastCheckedAt = lastCheckedAt
        )
    }

    @SuppressLint("HardwareIds")
    private fun getDeviceId(): String {
        val existing = prefs.getString(KEY_DEVICE_ID, null)
        if (!existing.isNullOrBlank()) return existing
        val androidId = try {
            Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
        } catch (_: Exception) {
            null
        } ?: "no_android_id"
        val material = "aurem-device:${context.packageName}:$androidId"
        val digest = MessageDigest.getInstance("SHA-256").digest(material.toByteArray(Charsets.UTF_8))
        val hex = digest.joinToString("") { "%02x".format(it) }
        prefs.edit().putString(KEY_DEVICE_ID, hex).apply()
        return hex
    }

    private fun getOrCreateInstallId(): String {
        val existing = prefs.getString(KEY_INSTALL_ID, null)
        if (!existing.isNullOrBlank()) return existing
        val generated = UUID.randomUUID().toString()
        prefs.edit().putString(KEY_INSTALL_ID, generated).apply()
        return generated
    }

    private fun signChallenge(data: String): Pair<String, String> {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (!ks.containsAlias(KEYSTORE_ALIAS)) {
            val kpg = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
            val spec = KeyGenParameterSpec.Builder(
                KEYSTORE_ALIAS,
                KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY
            )
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .build()
            kpg.initialize(spec)
            kpg.generateKeyPair()
        }
        val entry = ks.getEntry(KEYSTORE_ALIAS, null) as KeyStore.PrivateKeyEntry
        val privateKey: PrivateKey = entry.privateKey
        val publicSpki = Base64.encodeToString(entry.certificate.publicKey.encoded, Base64.NO_WRAP)
        val sig = Signature.getInstance("SHA256withECDSA").apply {
            initSign(privateKey)
            update(data.toByteArray(Charsets.UTF_8))
        }.sign()
        val sigB64 = Base64.encodeToString(sig, Base64.NO_WRAP)
        return publicSpki to sigB64
    }

    companion object {
        const val OWNER_ENFORCEMENT_ACTIVE = true
        const val OWNER_CONTROL_ENDPOINT = "https://aurem-ai-studio-latest.grnpatan8953.workers.dev"

        const val CONNECT_TIMEOUT_MS = 6000
        const val READ_TIMEOUT_MS = 8000

        const val OFFLINE_STATUS = "OFFLINE"
        const val OFFLINE_TITLE = "Internet Required"
        const val OFFLINE_MESSAGE = "AUREM requires an active internet connection to verify device authorization. Connect to the internet and tap Re-check Authorization."

        const val REVOKED_TITLE = "AUREM ACCESS DISABLED"
        const val REVOKED_MESSAGE = "This installation is no longer authorized to use AUREM. Please contact the application administrator."
        const val REJECTED_TITLE = "DEVICE ACCESS REJECTED"
        const val REJECTED_MESSAGE = "This device registration was rejected by the owner. Contact the administrator if you believe this is a mistake."
        const val SIGN_IN_REQUIRED_TITLE = "SIGN IN WITH GOOGLE TO CONTINUE"
        const val SIGN_IN_REQUIRED_MESSAGE = "AUREM requires a verified Google account on this device. Sign in with Google to continue."
        const val CONFIG_ERROR_TITLE = "OWNER CONTROL MISCONFIGURED"
        const val CONFIG_ERROR_MESSAGE = "Owner Control enforcement is enabled, but the Owner Control backend endpoint is missing or invalid. Local data remains intact. Contact the administrator."

        private val REVOKED_STATUSES = setOf("REVOKED", "GLOBAL_DISABLED", "ACCOUNT_RESTRICTED", "REJECTED")

        private const val PREFS_NAME = "aurem_owner_control"
        private const val KEY_DEVICE_ID = "device_id_sha256"
        private const val KEY_INSTALL_ID = "install_id_uuid"
        private const val KEY_LAST_STATUS = "last_server_status"
        private const val KEY_LAST_REASON = "last_server_reason"
        private const val KEY_LAST_ACCOUNT_EMAIL = "last_server_account_email"
        private const val KEY_LAST_POLICY_REVISION = "last_server_policy_revision"
        private const val KEY_LAST_CHECKED_AT = "last_server_checked_at"
        private const val KEY_LAST_BARCODE_ALLOWED = "last_barcode_allowed"
        private const val KEY_LAST_BARCODE_STATUS = "last_barcode_status"
        private const val KEY_LAST_BARCODE_CAN_REQUEST = "last_barcode_can_request"
        private const val KEY_LAST_BARCODE_REASON = "last_barcode_reason"
        private const val KEY_LAST_BARCODE_AUTO_OWNER = "last_barcode_auto_owner"
        private const val KEY_CLIENT_SESSION_TOKEN = "client_session_token"
        private const val KEY_CLIENT_SESSION_EXPIRES_AT = "client_session_expires_at"
        private const val KEY_FCM_TOKEN = "fcm_registration_token"
        private const val KEY_FCM_TOKEN_SYNCED = "fcm_registration_token_synced"
        private const val KEYSTORE_ALIAS = "aurem_owner_device_key_v1"

        fun rolloutDisabledDecision(deviceIdShort: String): AccessDecision = AccessDecision(
            enforcementActive = false,
            status = "ROLLOUT_DISABLED",
            blocked = false,
            isOfflineError = false,
            title = "AUREM ACCESS ACTIVE",
            message = "",
            reason = "Owner enforcement inactive (safe rollout mode)",
            deviceIdShort = deviceIdShort,
            checkedAt = System.currentTimeMillis(),
            barcodeAllowed = true,
            barcodeStatus = "ROLLOUT_DISABLED",
            barcodeCanRequest = false,
            barcodeReason = "Owner enforcement inactive"
        )

        fun isValidControlEndpoint(raw: String): Boolean {
            val cleaned = raw.trim().trimEnd('/')
            if (cleaned.isEmpty()) return false
            return try {
                val parsed = URL(cleaned)
                val proto = parsed.protocol.lowercase()
                val host = (parsed.host ?: "").lowercase()
                if (host.isBlank()) return false
                if (!parsed.userInfo.isNullOrBlank() || !parsed.query.isNullOrBlank() || !parsed.ref.isNullOrBlank()) {
                    return false
                }
                val isLoopback = host == "localhost" || host == "127.0.0.1"
                proto == "https" || (isLoopback && proto == "http")
            } catch (_: Exception) {
                false
            }
        }

        fun configurationErrorDecision(
            deviceIdShort: String,
            endpoint: String,
            nowMs: Long
        ): AccessDecision {
            val reason = if (endpoint.trim().isEmpty()) {
                "Owner Control endpoint is missing while enforcement is active"
            } else {
                "Owner Control endpoint is invalid (HTTPS URL required)"
            }
            return AccessDecision(
                enforcementActive = true,
                status = "CONFIGURATION_ERROR",
                blocked = true,
                isOfflineError = false,
                authRequired = false,
                title = CONFIG_ERROR_TITLE,
                message = CONFIG_ERROR_MESSAGE,
                reason = reason,
                deviceIdShort = deviceIdShort,
                checkedAt = nowMs
            )
        }

        fun googleSignInRequiredDecision(
            deviceIdShort: String,
            reason: String,
            nowMs: Long
        ): AccessDecision = AccessDecision(
            enforcementActive = true,
            status = "GOOGLE_SIGN_IN_REQUIRED",
            blocked = true,
            isOfflineError = false,
            authRequired = true,
            title = SIGN_IN_REQUIRED_TITLE,
            message = SIGN_IN_REQUIRED_MESSAGE,
            reason = reason,
            deviceIdShort = deviceIdShort,
            checkedAt = nowMs
        )

        fun buildInitialEnforcedDecision(
            deviceIdShort: String,
            lastStatus: String,
            lastReason: String,
            lastAccountEmail: String = "",
            lastPolicyRevision: Long = 0L,
            lastCheckedAt: Long = 0L
        ): AccessDecision {
            if (lastStatus == "REJECTED") {
                return AccessDecision(
                    enforcementActive = true,
                    status = "REJECTED",
                    blocked = true,
                    isOfflineError = false,
                    title = REJECTED_TITLE,
                    message = REJECTED_MESSAGE,
                    reason = lastReason.ifBlank { "Device request rejected by owner" },
                    deviceIdShort = deviceIdShort,
                    accountEmail = lastAccountEmail,
                    policyRevision = lastPolicyRevision,
                    checkedAt = lastCheckedAt
                )
            }
            if (lastStatus in REVOKED_STATUSES) {
                return AccessDecision(
                    enforcementActive = true,
                    status = lastStatus,
                    blocked = true,
                    isOfflineError = false,
                    title = REVOKED_TITLE,
                    message = REVOKED_MESSAGE,
                    reason = lastReason,
                    deviceIdShort = deviceIdShort,
                    accountEmail = lastAccountEmail,
                    policyRevision = lastPolicyRevision,
                    checkedAt = lastCheckedAt
                )
            }
            if (lastStatus == "GOOGLE_SIGN_IN_REQUIRED" || lastStatus == "AUTH_REQUIRED") {
                return AccessDecision(
                    enforcementActive = true,
                    status = "GOOGLE_SIGN_IN_REQUIRED",
                    blocked = true,
                    isOfflineError = false,
                    authRequired = true,
                    title = SIGN_IN_REQUIRED_TITLE,
                    message = SIGN_IN_REQUIRED_MESSAGE,
                    reason = lastReason.ifBlank { "Verified Google Sign-In required" },
                    deviceIdShort = deviceIdShort,
                    accountEmail = lastAccountEmail,
                    policyRevision = lastPolicyRevision,
                    checkedAt = lastCheckedAt
                )
            }
            if (lastStatus == "PENDING") {
                return AccessDecision(
                    enforcementActive = true,
                    status = "PENDING",
                    blocked = true,
                    isOfflineError = false,
                    title = "DEVICE PENDING APPROVAL",
                    message = "This installation is awaiting approval in AUREM Owner Control.",
                    reason = lastReason.ifBlank { "Awaiting owner approval" },
                    deviceIdShort = deviceIdShort,
                    accountEmail = lastAccountEmail,
                    policyRevision = lastPolicyRevision,
                    checkedAt = lastCheckedAt
                )
            }
            // Start locked while enforcement is active until live online verification succeeds
            return AccessDecision(
                enforcementActive = true,
                status = "CHECKING",
                blocked = true,
                isOfflineError = false,
                title = "CHECKING AUTHORIZATION",
                message = "Verifying device and Google account authorization…",
                reason = "Verifying authorization",
                deviceIdShort = deviceIdShort,
                accountEmail = lastAccountEmail,
                policyRevision = lastPolicyRevision,
                checkedAt = lastCheckedAt
            )
        }

        fun chooseEffectiveDecision(
            current: AccessDecision,
            incoming: AccessDecision,
            storedRevision: Long
        ): AccessDecision {
            val minKnownRevision = maxOf(storedRevision, current.policyRevision)
            if (
                !incoming.isOfflineError &&
                !incoming.authRequired &&
                incoming.policyRevision > 0L &&
                minKnownRevision > 0L &&
                incoming.policyRevision < minKnownRevision
            ) {
                return current
            }
            return incoming
        }

        fun classifyServerResponse(
            httpCode: Int,
            rawBody: String,
            deviceIdShort: String,
            nowMs: Long
        ): AccessDecision {
            val json = try { JSONObject(rawBody) } catch (_: Exception) { JSONObject() }
            val decision = json.optString("decision", "").uppercase()
            val reason = json.optString("reason", "")
            val accountEmail = json.optString("accountEmail", "")
            val policyRevision = json.optLong("policyRevision", 0L)
            val trustLevel = json.optString("trustLevel", "STANDARD").uppercase().let {
                if (it == "PERMANENT") "PERMANENT" else "STANDARD"
            }
            val lastVerifiedAt = json.optString("lastVerifiedAt", "")
            val bp = json.optJSONObject("barcodePermission")
            val barcodeAllowed = bp?.optBoolean("allowed", false) ?: false
            val barcodeStatus = bp?.optString("status", "NONE")?.uppercase() ?: "NONE"
            val barcodeCanRequest = bp?.optBoolean("canRequest", false) ?: false
            val barcodeReason = bp?.optString("reason", "") ?: ""
            val barcodeAutoOwner = bp?.optBoolean("autoOwner", false) ?: false

            if (httpCode in 200..299) {
                return when (decision) {
                    "ALLOW" -> AccessDecision(
                        enforcementActive = true,
                        status = "APPROVED",
                        blocked = false,
                        isOfflineError = false,
                        title = "AUREM ACCESS ACTIVE",
                        message = "",
                        reason = reason.ifBlank { "Device & Google account authorized" },
                        deviceIdShort = deviceIdShort,
                        accountEmail = accountEmail,
                        policyRevision = policyRevision,
                        trustLevel = trustLevel,
                        barcodeAllowed = barcodeAllowed,
                        barcodeStatus = barcodeStatus,
                        barcodeCanRequest = barcodeCanRequest,
                        barcodeReason = barcodeReason,
                        barcodeAutoOwner = barcodeAutoOwner,
                        lastVerifiedAt = lastVerifiedAt,
                        checkedAt = nowMs
                    )
                    "REJECTED" -> AccessDecision(
                        enforcementActive = true,
                        status = "REJECTED",
                        blocked = true,
                        isOfflineError = false,
                        title = REJECTED_TITLE,
                        message = REJECTED_MESSAGE,
                        reason = reason.ifBlank { "Device registration rejected by owner" },
                        deviceIdShort = deviceIdShort,
                        accountEmail = accountEmail,
                        policyRevision = policyRevision,
                        trustLevel = "STANDARD",
                        lastVerifiedAt = lastVerifiedAt,
                        checkedAt = nowMs
                    )
                    "GLOBAL_DISABLED", "REVOKED", "ACCOUNT_RESTRICTED" -> AccessDecision(
                        enforcementActive = true,
                        status = decision,
                        blocked = true,
                        isOfflineError = false,
                        title = REVOKED_TITLE,
                        message = REVOKED_MESSAGE,
                        reason = reason,
                        deviceIdShort = deviceIdShort,
                        accountEmail = accountEmail,
                        policyRevision = policyRevision,
                        trustLevel = trustLevel,
                        lastVerifiedAt = lastVerifiedAt,
                        checkedAt = nowMs
                    )
                    "AUTH_REQUIRED" -> googleSignInRequiredDecision(
                        deviceIdShort = deviceIdShort,
                        reason = reason.ifBlank { "Verified Google Sign-In required" },
                        nowMs = nowMs
                    )
                    else -> AccessDecision(
                        enforcementActive = true,
                        status = "PENDING",
                        blocked = true,
                        isOfflineError = false,
                        title = "DEVICE PENDING APPROVAL",
                        message = "This installation is awaiting approval in AUREM Owner Control.",
                        reason = reason.ifBlank { "Awaiting owner approval" },
                        deviceIdShort = deviceIdShort,
                        accountEmail = accountEmail,
                        policyRevision = policyRevision,
                        lastVerifiedAt = lastVerifiedAt,
                        checkedAt = nowMs
                    )
                }
            }

            if (httpCode == 401 && (decision == "AUTH_REQUIRED" || reason == "GOOGLE_SIGN_IN_REQUIRED")) {
                return googleSignInRequiredDecision(
                    deviceIdShort = deviceIdShort,
                    reason = reason.ifBlank { "Google Sign-In expired or missing" },
                    nowMs = nowMs
                )
            }

            if (httpCode in 400..499) {
                return AccessDecision(
                    enforcementActive = true,
                    status = "REVOKED",
                    blocked = true,
                    isOfflineError = false,
                    title = REVOKED_TITLE,
                    message = REVOKED_MESSAGE,
                    reason = reason.ifBlank { "HTTP $httpCode" },
                    deviceIdShort = deviceIdShort,
                    accountEmail = accountEmail,
                    policyRevision = policyRevision,
                    checkedAt = nowMs
                )
            }

            return AccessDecision(
                enforcementActive = true,
                status = OFFLINE_STATUS,
                blocked = true,
                isOfflineError = true,
                title = OFFLINE_TITLE,
                message = "Unable to reach AUREM Owner Control server (HTTP $httpCode). Check internet connection and retry.",
                reason = "Server unavailable (HTTP $httpCode)",
                deviceIdShort = deviceIdShort,
                accountEmail = accountEmail,
                policyRevision = policyRevision,
                checkedAt = nowMs
            )
        }

        fun classifyNetworkException(
            error: Throwable,
            deviceIdShort: String,
            cachedRevoked: Boolean,
            cachedReason: String,
            nowMs: Long,
            cachedStatus: String = "REVOKED",
            cachedEmail: String = "",
            cachedRevision: Long = 0L
        ): AccessDecision {
            if (cachedRevoked) {
                val effectiveStatus = if (cachedStatus in REVOKED_STATUSES) cachedStatus else "REVOKED"
                val isRejected = effectiveStatus == "REJECTED"
                return AccessDecision(
                    enforcementActive = true,
                    status = effectiveStatus,
                    blocked = true,
                    isOfflineError = false,
                    title = if (isRejected) REJECTED_TITLE else REVOKED_TITLE,
                    message = if (isRejected) REJECTED_MESSAGE else REVOKED_MESSAGE,
                    reason = cachedReason.ifBlank { if (isRejected) "Rejected by owner" else "Previously revoked by owner" },
                    deviceIdShort = deviceIdShort,
                    accountEmail = cachedEmail,
                    policyRevision = cachedRevision,
                    checkedAt = nowMs
                )
            }
            val kind = when (error) {
                is UnknownHostException -> "Offline or DNS unavailable"
                is SocketTimeoutException -> "Authorization request timed out"
                is IOException -> error.message ?: "Network I/O error"
                else -> error.message ?: "Network unavailable"
            }
            return AccessDecision(
                enforcementActive = true,
                status = OFFLINE_STATUS,
                blocked = true,
                isOfflineError = true,
                title = OFFLINE_TITLE,
                message = OFFLINE_MESSAGE,
                reason = kind,
                deviceIdShort = deviceIdShort,
                checkedAt = nowMs
            )
        }
    }
}
