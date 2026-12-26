package com.aurem.app

import org.json.JSONObject
import java.math.BigDecimal
import java.math.RoundingMode

/**
 * AUREM R-SOFT Direct Live Price Integration — Phase 2 Provider Contract & Validator.
 *
 * Aligned with verified Windows 11 Retail-Soft Version 4.0 Back Office investigation:
 * - Separate Windows PC bridge operating only through the authorized Check Barcode
 *   enquiry interface (Shift+B) — no SQL access, no R-SOFT API, no DB credentials,
 *   no billing changes, and no manual exports.
 * - Distinguishes master retail price, scanned item rate, and verified effective
 *   selling price. Never assumes they are identical and never guesses promotional
 *   prices from discount text/rules.
 * - Preserves exact decimal monetary values and original barcodes (including leading
 *   zeros and 16-digit Bansal barcodes).
 * - Validates SP vs MRP only on an equivalent quantity and unit basis.
 * - Production remains locked to [UnconfiguredRSoftLivePriceProvider] until the real
 *   Windows PC bridge is verified over HTTPS.
 */
enum class LiveConnectionState {
    DISABLED,
    NOT_CONFIGURED,
    CONNECTING,
    CONNECTED,
    DISCONNECTED,
    BRIDGE_OFFLINE,
    PC_BUSY,
    LOOKUP_NOT_READY,
    UNAUTHORIZED,
    TIMEOUT,
    ERROR
}

enum class PriceProvenance {
    RSOFT_LIVE,
    RSOFT_LIVE_EDITED,
    EXCEL_REG_STAT,
    PRODUCT_MEMORY,
    MANUAL,
    SAVED_SNAPSHOT,
    UNKNOWN
}

enum class PriceBasis {
    PER_UNIT,
    TOTAL_FOR_QTY,
    WEIGHTED_ITEM,
    PACK_TOTAL,
    UNKNOWN;

    companion object {
        fun parse(raw: String?): PriceBasis {
            val key = raw.orEmpty().trim().uppercase()
            return entries.firstOrNull { it.name == key } ?: UNKNOWN
        }
    }
}

enum class PriceComparisonStatus {
    EQUIVALENT_OK,
    EQUIVALENT_CONVERTED_OK,
    BASIS_NOT_EQUIVALENT_SKIPPED,
    MRP_ABSENT,
    EXCEEDS_MRP,
    AMBIGUOUS_UNIT_BASIS
}

data class LivePriceRequest(
    val requestId: String,
    val barcode: String,
    val expectedCode9: String = "",
    val requestSequence: Long = 0L,
    val nonce: String = "",
    val timestampMs: Long = System.currentTimeMillis(),
    val deviceId: String = "",
    val accountEmail: String = "",
    val timeoutMs: Long = RSoftLiveSessionManager.DEFAULT_TIMEOUT_MS
) {
    fun toBridgeJson(): JSONObject = JSONObject().apply {
        put("schemaVersion", SCHEMA_VERSION)
        put("mode", "READ_ONLY")
        put("requestId", requestId)
        put("barcode", barcode)
        put("originalBarcode", barcode)
        if (expectedCode9.isNotBlank()) put("expectedCode9", expectedCode9)
        put("nonce", nonce)
        put("timestampMs", timestampMs)
        put("timeoutMs", timeoutMs)
        if (deviceId.isNotBlank()) put("deviceId", deviceId)
        if (accountEmail.isNotBlank()) put("accountEmail", accountEmail)
    }

    companion object {
        const val SCHEMA_VERSION = "2.0"
    }
}

data class LivePriceProduct(
    val barcode: String,
    val originalBarcode: String = barcode,
    val bansalCode9: String,
    val itemCode: String = "",
    val productName: String,
    val itemQty: String = "",
    val itemUom: String = "",
    val mrp: String,
    val masterRetailPrice: String = "",
    val scannedItemRate: String = "",
    val effectiveSellingPrice: String = "",
    val sellingPrice: String = effectiveSellingPrice,
    val wholesalePrice: String = "",
    val closingStock: String = "",
    val specialDiscountRaw: String = "",
    val discountOnMrpRaw: String = "",
    val discountPeriodRaw: String = "",
    val applicableWeekdaysRaw: String = "",
    val priceBasis: PriceBasis = PriceBasis.UNKNOWN,
    val mrpBasis: PriceBasis = PriceBasis.UNKNOWN,
    val mrpUom: String = "",
    val spUom: String = "",
    val priceComparisonStatus: PriceComparisonStatus = PriceComparisonStatus.EQUIVALENT_OK,
    val discountVerified: Boolean = false,
    val mrpCents: Long,
    val sellingPriceCents: Long,
    val masterRetailPriceCents: Long = 0L,
    val scannedItemRateCents: Long = 0L,
    val sourceTimestampMs: Long,
    val lookupTimestampMs: Long,
    val provenance: PriceProvenance = PriceProvenance.RSOFT_LIVE,
    val bridgeId: String = "",
    val responseNonce: String = ""
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("barcode", barcode)
        put("originalBarcode", originalBarcode)
        put("bansalCode9", bansalCode9)
        if (itemCode.isNotBlank()) put("itemCode", itemCode)
        put("productName", productName)
        if (itemQty.isNotBlank()) put("itemQty", itemQty)
        if (itemUom.isNotBlank()) put("itemUom", itemUom)
        put("mrp", mrp)
        if (masterRetailPrice.isNotBlank()) put("masterRetailPrice", masterRetailPrice)
        if (scannedItemRate.isNotBlank()) put("scannedItemRate", scannedItemRate)
        put("effectiveSellingPrice", effectiveSellingPrice.ifBlank { sellingPrice })
        put("sellingPrice", sellingPrice.ifBlank { effectiveSellingPrice })
        if (wholesalePrice.isNotBlank()) put("wholesalePrice", wholesalePrice)
        if (closingStock.isNotBlank()) put("closingStock", closingStock)
        if (specialDiscountRaw.isNotBlank()) put("specialDiscountRaw", specialDiscountRaw)
        if (discountOnMrpRaw.isNotBlank()) put("discountOnMrpRaw", discountOnMrpRaw)
        if (discountPeriodRaw.isNotBlank()) put("discountPeriodRaw", discountPeriodRaw)
        if (applicableWeekdaysRaw.isNotBlank()) put("applicableWeekdaysRaw", applicableWeekdaysRaw)
        put("priceBasis", priceBasis.name)
        put("mrpBasis", mrpBasis.name)
        if (mrpUom.isNotBlank()) put("mrpUom", mrpUom)
        if (spUom.isNotBlank()) put("spUom", spUom)
        put("priceComparisonStatus", priceComparisonStatus.name)
        put("discountVerified", discountVerified)
        put("mrpCents", mrpCents)
        put("sellingPriceCents", sellingPriceCents)
        put("masterRetailPriceCents", masterRetailPriceCents)
        put("scannedItemRateCents", scannedItemRateCents)
        put("sourceTimestampMs", sourceTimestampMs)
        put("lookupTimestampMs", lookupTimestampMs)
        put("provenance", provenance.name)
        put("bridgeId", bridgeId)
        if (responseNonce.isNotBlank()) put("responseNonce", responseNonce)
    }
}

sealed class LivePriceResult(
    open val requestId: String,
    open val requestSequence: Long,
    open val connectionState: LiveConnectionState
) {
    data class Success(
        override val requestId: String,
        override val requestSequence: Long,
        val product: LivePriceProduct,
        override val connectionState: LiveConnectionState = LiveConnectionState.CONNECTED
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    data class NotFound(
        override val requestId: String,
        override val requestSequence: Long,
        val barcode: String,
        val message: String,
        override val connectionState: LiveConnectionState = LiveConnectionState.CONNECTED
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    data class BarcodeMismatch(
        override val requestId: String,
        override val requestSequence: Long,
        val requestedBarcode: String,
        val returnedBarcode: String,
        val message: String,
        override val connectionState: LiveConnectionState = LiveConnectionState.CONNECTED
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    data class PriceAmbiguous(
        override val requestId: String,
        override val requestSequence: Long,
        val message: String,
        val errorCode: String = "PRICE_AMBIGUOUS",
        override val connectionState: LiveConnectionState = LiveConnectionState.CONNECTED
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    data class PcBusy(
        override val requestId: String,
        override val requestSequence: Long,
        val message: String = "Store PC enquiry window is busy. Try again shortly.",
        override val connectionState: LiveConnectionState = LiveConnectionState.PC_BUSY
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    data class LookupNotReady(
        override val requestId: String,
        override val requestSequence: Long,
        val message: String = "Retail-Soft Check Barcode window is not ready.",
        override val connectionState: LiveConnectionState = LiveConnectionState.LOOKUP_NOT_READY
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    data class BridgeOffline(
        override val requestId: String,
        override val requestSequence: Long,
        val message: String = "Windows PC bridge is offline or unreachable.",
        val errorCode: String = "BRIDGE_OFFLINE",
        override val connectionState: LiveConnectionState = LiveConnectionState.BRIDGE_OFFLINE
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    data class ValidationError(
        override val requestId: String,
        override val requestSequence: Long,
        val errorCode: String,
        val message: String,
        override val connectionState: LiveConnectionState = LiveConnectionState.ERROR
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    data class Unauthorized(
        override val requestId: String,
        override val requestSequence: Long,
        val errorCode: String,
        val message: String,
        override val connectionState: LiveConnectionState = LiveConnectionState.UNAUTHORIZED
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    data class Disconnected(
        override val requestId: String,
        override val requestSequence: Long,
        val errorCode: String,
        val message: String,
        override val connectionState: LiveConnectionState = LiveConnectionState.DISCONNECTED
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    data class Timeout(
        override val requestId: String,
        override val requestSequence: Long,
        val errorCode: String,
        val message: String,
        override val connectionState: LiveConnectionState = LiveConnectionState.TIMEOUT
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    data class NotConfigured(
        override val requestId: String,
        override val requestSequence: Long,
        val errorCode: String = "BRIDGE_NOT_CONFIGURED",
        val message: String = "R-SOFT PC bridge is not configured yet. Waiting for verified Windows PC bridge setup.",
        override val connectionState: LiveConnectionState = LiveConnectionState.NOT_CONFIGURED
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    data class DuplicateIgnored(
        override val requestId: String,
        override val requestSequence: Long,
        val barcode: String,
        val message: String = "Duplicate live lookup ignored while an identical scan is already in progress.",
        override val connectionState: LiveConnectionState = LiveConnectionState.CONNECTED
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    data class StaleRejected(
        override val requestId: String,
        override val requestSequence: Long,
        val barcode: String,
        val message: String = "Stale response ignored because a newer product was selected.",
        override val connectionState: LiveConnectionState = LiveConnectionState.CONNECTED
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    data class Cancelled(
        override val requestId: String,
        override val requestSequence: Long,
        val message: String = "Live lookup cancelled.",
        override val connectionState: LiveConnectionState = LiveConnectionState.DISABLED
    ) : LivePriceResult(requestId, requestSequence, connectionState)

    fun toJson(): JSONObject = JSONObject().apply {
        put("requestId", requestId)
        put("requestSequence", requestSequence)
        put("connectionState", connectionState.name)
        when (this@LivePriceResult) {
            is Success -> {
                put("ok", true)
                put("status", "FOUND")
                put("product", product.toJson())
            }
            is NotFound -> {
                put("ok", false)
                put("status", "NOT_FOUND")
                put("barcode", barcode)
                put("errorCode", "PRODUCT_NOT_FOUND")
                put("message", message)
            }
            is BarcodeMismatch -> {
                put("ok", false)
                put("status", "BARCODE_MISMATCH")
                put("requestedBarcode", requestedBarcode)
                put("returnedBarcode", returnedBarcode)
                put("errorCode", "BARCODE_MISMATCH")
                put("message", message)
            }
            is PriceAmbiguous -> {
                put("ok", false)
                put("status", "PRICE_AMBIGUOUS")
                put("errorCode", errorCode)
                put("message", message)
            }
            is PcBusy -> {
                put("ok", false)
                put("status", "PC_BUSY")
                put("errorCode", "PC_BUSY")
                put("message", message)
            }
            is LookupNotReady -> {
                put("ok", false)
                put("status", "LOOKUP_NOT_READY")
                put("errorCode", "LOOKUP_NOT_READY")
                put("message", message)
            }
            is BridgeOffline -> {
                put("ok", false)
                put("status", "BRIDGE_OFFLINE")
                put("errorCode", errorCode)
                put("message", message)
            }
            is ValidationError -> {
                put("ok", false)
                put("status", "VALIDATION_ERROR")
                put("errorCode", errorCode)
                put("message", message)
            }
            is Unauthorized -> {
                put("ok", false)
                put("status", "UNAUTHORIZED")
                put("errorCode", errorCode)
                put("message", message)
            }
            is Disconnected -> {
                put("ok", false)
                put("status", "DISCONNECTED")
                put("errorCode", errorCode)
                put("message", message)
            }
            is Timeout -> {
                put("ok", false)
                put("status", "TIMEOUT")
                put("errorCode", errorCode)
                put("message", message)
            }
            is NotConfigured -> {
                put("ok", false)
                put("status", "NOT_CONFIGURED")
                put("errorCode", errorCode)
                put("message", message)
            }
            is DuplicateIgnored -> {
                put("ok", false)
                put("status", "DUPLICATE_IGNORED")
                put("barcode", barcode)
                put("errorCode", "DUPLICATE_REQUEST")
                put("message", message)
            }
            is StaleRejected -> {
                put("ok", false)
                put("status", "STALE_REJECTED")
                put("barcode", barcode)
                put("errorCode", "STALE_RESPONSE")
                put("message", message)
            }
            is Cancelled -> {
                put("ok", false)
                put("status", "CANCELLED")
                put("errorCode", "CANCELLED")
                put("message", message)
            }
        }
    }
}

/**
 * Read-only provider abstraction for R-SOFT live product lookup.
 * Real HTTPS transport + Windows PC bridge adapter will implement this once the
 * physical Retail-Soft 4.0 bridge service is built and verified.
 */
interface RSoftLivePriceProvider {
    val providerId: String
    val isConfigured: Boolean
    fun checkConnection(requestId: String): LiveConnectionState
    fun lookupProduct(request: LivePriceRequest, isCancelled: () -> Boolean): LivePriceResult
    fun cancelRequest(requestId: String)
    fun cancelAll()
}

/**
 * Default production provider — explicitly NOT configured and never returns mock prices.
 */
class UnconfiguredRSoftLivePriceProvider : RSoftLivePriceProvider {
    override val providerId: String = "unconfigured"
    override val isConfigured: Boolean = false

    override fun checkConnection(requestId: String): LiveConnectionState =
        LiveConnectionState.NOT_CONFIGURED

    override fun lookupProduct(request: LivePriceRequest, isCancelled: () -> Boolean): LivePriceResult =
        LivePriceResult.NotConfigured(
            requestId = request.requestId,
            requestSequence = request.requestSequence
        )

    override fun cancelRequest(requestId: String) = Unit

    override fun cancelAll() = Unit
}

object RSoftLiveResponseValidator {
    private val DIGITS_REGEX = Regex("^\\d{5,18}$")
    private val CODE9_REGEX = Regex("^\\d{9}$")
    private val DECIMAL_REGEX = Regex("^\\d+(?:\\.\\d{1,4})?$")
    private const val MAX_FUTURE_SKEW_MS = 5L * 60L * 1000L
    const val DEFAULT_MAX_SOURCE_AGE_MS = 2L * 60L * 1000L
    private val ZERO_DECIMAL = BigDecimal.ZERO

    fun normalizeBarcodeInput(raw: String): String =
        raw.trim().replace(Regex("\\s+"), "")

    fun isValidBarcodeInput(raw: String): Boolean =
        DIGITS_REGEX.matches(normalizeBarcodeInput(raw))

    fun normalizeUnit(raw: String?): String = when (raw.orEmpty().trim().uppercase()) {
        "KG", "KGS", "KILO", "KILOGRAM" -> "KG"
        "G", "GM", "GMS", "GRAM", "GRAMS" -> "G"
        "L", "LT", "LTR", "LTRS", "LITRE", "LITRES", "LITER" -> "LTR"
        "ML", "MLS" -> "ML"
        "PC", "PCS", "NO", "NOS", "EA", "EACH", "UNIT", "UNITS" -> "NOS"
        else -> raw.orEmpty().trim().uppercase().take(12)
    }

    /**
     * Parses a positive monetary or quantity decimal preserving exact precision (up to 4 fractional digits).
     */
    fun parsePositiveDecimal(raw: String?, maxScale: Int = 4): BigDecimal? {
        val cleaned = raw.orEmpty().trim().replace(",", "").replace("₹", "").trim()
        if (cleaned.isEmpty() || !DECIMAL_REGEX.matches(cleaned)) return null
        return try {
            val bd = BigDecimal(cleaned)
            if (bd.scale() > maxScale) return null
            if (bd.compareTo(ZERO_DECIMAL) <= 0) null else bd
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Legacy helper returning exact integer paisa/cents only when value is positive and scale <= 2.
     */
    fun parsePositiveMoneyCents(raw: String?): Long? {
        val bd = parsePositiveDecimal(raw, maxScale = 2) ?: return null
        return exactToCentsOrNull(bd)
    }

    fun exactToCentsOrNull(bd: BigDecimal?): Long? {
        if (bd == null || bd.compareTo(ZERO_DECIMAL) <= 0) return null
        return try {
            val stripped = bd.stripTrailingZeros()
            if (stripped.scale() > 2) return null
            bd.setScale(2, RoundingMode.UNNECESSARY).movePointRight(2).longValueExact()
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Preserves exact decimal representation without floating-point rounding.
     * Exact integers format without decimals ("143"); fractional money keeps >= 2 digits ("32.50", "143.755").
     */
    fun formatExactMoney(bd: BigDecimal): String {
        val stripped = bd.stripTrailingZeros()
        val targetScale = when {
            stripped.scale() <= 0 -> 0
            stripped.scale() == 1 -> 2
            else -> stripped.scale()
        }
        return bd.setScale(targetScale, RoundingMode.UNNECESSARY).toPlainString()
    }

    fun formatExactQty(bd: BigDecimal): String = bd.stripTrailingZeros().toPlainString()

    fun formatCents(cents: Long): String {
        val whole = cents / 100L
        val frac = kotlin.math.abs(cents % 100L)
        return if (frac == 0L) whole.toString() else "$whole.${frac.toString().padStart(2, '0')}"
    }

    private fun hasNonEmptyDiscountSignal(productObj: JSONObject): Boolean {
        val fields = listOf(
            productObj.optString("specialDiscountRaw", ""),
            productObj.optString("discountOnMrpRaw", ""),
            productObj.optString("discountPeriodRaw", ""),
            productObj.optString("applicableWeekdaysRaw", "")
        )
        return fields.any { raw ->
            val t = raw.trim().uppercase()
            t.isNotEmpty() && t != "0" && t != "0.0" && t != "0.00" && t != "NONE" && t != "NA" && t != "N/A" && t != "-"
        }
    }

    /**
     * Validates a raw JSON response from the future Windows PC Retail-Soft 4.0 bridge.
     */
    fun validateBridgeResponseJson(
        rawJson: String,
        request: LivePriceRequest,
        nowMs: Long = System.currentTimeMillis(),
        allowMockForTests: Boolean = false,
        maxSourceAgeMs: Long = DEFAULT_MAX_SOURCE_AGE_MS
    ): LivePriceResult {
        val json = try {
            JSONObject(rawJson)
        } catch (_: Exception) {
            return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "MALFORMED_JSON",
                "Invalid response received from R-SOFT PC bridge."
            )
        }

        if (!allowMockForTests && json.optBoolean("mock", false)) {
            return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "MOCK_REJECTED",
                "Simulated price responses are not accepted as live R-SOFT prices."
            )
        }

        val schema = json.optString("schemaVersion", "")
        if (schema != LivePriceRequest.SCHEMA_VERSION) {
            return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "UNSUPPORTED_SCHEMA",
                "Unsupported R-SOFT bridge response schema ($schema)."
            )
        }

        val respReqId = json.optString("requestId", "")
        if (respReqId.isNotBlank() && respReqId != request.requestId) {
            return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "REQUEST_ID_MISMATCH",
                "R-SOFT bridge response did not match the active lookup request."
            )
        }

        val respNonce = json.optString("nonce", "")
        if (request.nonce.isNotBlank() && respNonce != request.nonce) {
            return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "NONCE_MISMATCH",
                "R-SOFT bridge security nonce validation failed."
            )
        }

        val status = json.optString("status", "").uppercase()
        when (status) {
            "UNAUTHORIZED" -> return LivePriceResult.Unauthorized(
                request.requestId,
                request.requestSequence,
                json.optString("errorCode", "UNAUTHORIZED"),
                json.optString("message", "Device or user is not authorized for R-SOFT live lookup.")
            )
            "NOT_FOUND", "PRODUCT_NOT_FOUND" -> return LivePriceResult.NotFound(
                request.requestId,
                request.requestSequence,
                request.barcode,
                json.optString("message", "Product not found in R-SOFT Check Barcode.")
            )
            "PC_BUSY" -> return LivePriceResult.PcBusy(
                request.requestId,
                request.requestSequence,
                json.optString("message", "Store PC enquiry window is busy. Try again shortly.")
            )
            "LOOKUP_NOT_READY" -> return LivePriceResult.LookupNotReady(
                request.requestId,
                request.requestSequence,
                json.optString("message", "Retail-Soft Check Barcode window is not ready.")
            )
            "PRICE_AMBIGUOUS" -> return LivePriceResult.PriceAmbiguous(
                request.requestId,
                request.requestSequence,
                json.optString("message", "Price is ambiguous in Retail-Soft and requires manual verification."),
                json.optString("errorCode", "PRICE_AMBIGUOUS")
            )
            "BRIDGE_OFFLINE" -> return LivePriceResult.BridgeOffline(
                request.requestId,
                request.requestSequence,
                json.optString("message", "Windows PC bridge is offline or unreachable."),
                json.optString("errorCode", "BRIDGE_OFFLINE")
            )
            "ERROR" -> return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                json.optString("errorCode", "BRIDGE_ERROR"),
                json.optString("message", "R-SOFT bridge returned a lookup error.")
            )
            "FOUND" -> Unit
            else -> return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "UNKNOWN_STATUS",
                "Unknown response status from R-SOFT bridge."
            )
        }

        val productObj = json.optJSONObject("product")
            ?: return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "MISSING_PRODUCT",
                "R-SOFT bridge response is missing product details."
            )

        if (!allowMockForTests && productObj.optBoolean("mock", false)) {
            return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "MOCK_REJECTED",
                "Simulated product details are not accepted as live R-SOFT prices."
            )
        }

        if (productObj.optBoolean("priceAmbiguous", false)) {
            return LivePriceResult.PriceAmbiguous(
                request.requestId,
                request.requestSequence,
                productObj.optString("ambiguityReason", "Retail-Soft reported an ambiguous price for this scan.")
            )
        }

        val rawReturnedBarcode = normalizeBarcodeInput(
            productObj.optString("originalBarcode", productObj.optString("barcode", ""))
        )
        val returnedCode9 = productObj.optString("bansalCode9", "").trim()
        if (!CODE9_REGEX.matches(returnedCode9)) {
            return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "INVALID_BANSAL_CODE",
                "R-SOFT returned an invalid 9-digit Bansal CODE format."
            )
        }

        val requestedBarcode = normalizeBarcodeInput(request.barcode)
        val requestedCode9 = request.expectedCode9.trim().ifBlank {
            if (requestedBarcode.length == 16 && DIGITS_REGEX.matches(requestedBarcode)) {
                requestedBarcode.substring(0, 9)
            } else if (CODE9_REGEX.matches(requestedBarcode)) {
                requestedBarcode
            } else {
                ""
            }
        }

        val barcodeMatches = (rawReturnedBarcode.isNotEmpty() && rawReturnedBarcode == requestedBarcode) ||
            (requestedCode9.isNotEmpty() && returnedCode9 == requestedCode9)
        if (!barcodeMatches) {
            return LivePriceResult.BarcodeMismatch(
                requestId = request.requestId,
                requestSequence = request.requestSequence,
                requestedBarcode = requestedBarcode,
                returnedBarcode = rawReturnedBarcode.ifBlank { returnedCode9 },
                message = "Returned product barcode does not match scanned item."
            )
        }

        val productName = productObj.optString("productName", "").trim().replace(Regex("\\s+"), " ")
        if (productName.isEmpty()) {
            return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "EMPTY_PRODUCT_NAME",
                "R-SOFT returned an empty product name."
            )
        }

        // Timestamp & staleness validation
        val sourceTs = if (json.has("sourceTimestampMs")) {
            json.optLong("sourceTimestampMs", 0L)
        } else {
            productObj.optLong("sourceTimestampMs", 0L)
        }
        if (sourceTs <= 0L || sourceTs > nowMs + MAX_FUTURE_SKEW_MS) {
            return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "INVALID_TIMESTAMP",
                "R-SOFT bridge returned an invalid lookup timestamp."
            )
        }
        if (maxSourceAgeMs > 0L && (nowMs - sourceTs) > maxSourceAgeMs) {
            return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "STALE_SOURCE_TIMESTAMP",
                "R-SOFT live lookup reading is too old to trust as current."
            )
        }

        // Optional metadata (preserve exact decimals and raw text)
        val itemCode = productObj.optString("itemCode", "").trim().take(40)
        val itemQtyRaw = productObj.optString("itemQty", "").trim()
        val itemQtyBd = if (itemQtyRaw.isEmpty()) null else parsePositiveDecimal(itemQtyRaw, maxScale = 4)
            ?: return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "INVALID_QTY",
                "R-SOFT returned an invalid item quantity ($itemQtyRaw)."
            )
        val itemUom = normalizeUnit(productObj.optString("itemUom", ""))
        val mrpUom = normalizeUnit(productObj.optString("mrpUom", itemUom))
        val spUom = normalizeUnit(productObj.optString("spUom", itemUom))
        val wholesaleRaw = productObj.optString("wholesalePrice", "").trim()
        val wholesaleBd = if (wholesaleRaw.isEmpty()) null else parsePositiveDecimal(wholesaleRaw, maxScale = 4)
        val closingStock = productObj.optString("closingStock", "").trim().take(32)
        val specialDiscountRaw = productObj.optString("specialDiscountRaw", "").trim().take(160)
        val discountOnMrpRaw = productObj.optString("discountOnMrpRaw", "").trim().take(160)
        val discountPeriodRaw = productObj.optString("discountPeriodRaw", "").trim().take(160)
        val applicableWeekdaysRaw = productObj.optString("applicableWeekdaysRaw", "").trim().take(120)
        val discountVerified = productObj.optBoolean("discountVerified", false)

        // Distinguish master retail price, scanned item rate, and verified effective selling price
        val masterRetailRaw = productObj.optString("masterRetailPrice", "").trim()
        val scannedRateRaw = productObj.optString("scannedItemRate", "").trim()
        val effectiveSpRaw = productObj.optString("effectiveSellingPrice", "").trim()
        val legacySpRaw = productObj.optString("sellingPrice", "").trim()
        val mrpRaw = productObj.optString("mrp", "").trim()

        val masterRetailBd = if (masterRetailRaw.isEmpty()) null else parsePositiveDecimal(masterRetailRaw, maxScale = 4)
            ?: return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "INVALID_MASTER_RETAIL",
                "R-SOFT returned an invalid master retail price."
            )
        val scannedRateBd = if (scannedRateRaw.isEmpty()) null else parsePositiveDecimal(scannedRateRaw, maxScale = 4)
            ?: return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "INVALID_ITEM_RATE",
                "R-SOFT returned an invalid scanned item rate."
            )
        val mrpBd = if (mrpRaw.isEmpty()) null else parsePositiveDecimal(mrpRaw, maxScale = 4)
            ?: return LivePriceResult.ValidationError(
                request.requestId,
                request.requestSequence,
                "INVALID_MRP",
                "R-SOFT returned an invalid MRP."
            )

        // Never guess promotional prices from discount text/rules
        if (hasNonEmptyDiscountSignal(productObj) && (!discountVerified || (effectiveSpRaw.isEmpty() && legacySpRaw.isEmpty()))) {
            return LivePriceResult.PriceAmbiguous(
                request.requestId,
                request.requestSequence,
                "Active/present discount detected in Retail-Soft without a verified effective selling price.",
                "DISCOUNT_UNVERIFIED"
            )
        }

        // Resolve verified effective selling price WITHOUT silently assuming retail == item rate
        val effectiveSpBd: BigDecimal = when {
            effectiveSpRaw.isNotEmpty() -> {
                parsePositiveDecimal(effectiveSpRaw, maxScale = 4)
                    ?: return LivePriceResult.ValidationError(
                        request.requestId,
                        request.requestSequence,
                        "INVALID_SP",
                        "R-SOFT returned an invalid effective selling price."
                    )
            }
            masterRetailBd != null && scannedRateBd != null && masterRetailBd.compareTo(scannedRateBd) != 0 -> {
                return LivePriceResult.PriceAmbiguous(
                    request.requestId,
                    request.requestSequence,
                    "Master Retail (${formatExactMoney(masterRetailBd)}) differs from Scanned Item Rate (${formatExactMoney(scannedRateBd)}) without a verified effective selling price.",
                    "RETAIL_RATE_CONFLICT"
                )
            }
            legacySpRaw.isNotEmpty() -> {
                parsePositiveDecimal(legacySpRaw, maxScale = 4)
                    ?: return LivePriceResult.ValidationError(
                        request.requestId,
                        request.requestSequence,
                        "INVALID_SP",
                        "R-SOFT returned an invalid selling price."
                    )
            }
            else -> {
                return LivePriceResult.PriceAmbiguous(
                    request.requestId,
                    request.requestSequence,
                    "Missing verified effective selling price from Retail-Soft lookup.",
                    "MISSING_EFFECTIVE_SP"
                )
            }
        }

        // Equivalent quantity & unit basis validation for SP vs MRP
        val priceBasis = PriceBasis.parse(productObj.optString("priceBasis", ""))
        val mrpBasis = PriceBasis.parse(productObj.optString("mrpBasis", ""))
        val comparisonStatus: PriceComparisonStatus = if (mrpBd == null) {
            PriceComparisonStatus.MRP_ABSENT
        } else {
            val unitsConflict = mrpUom.isNotEmpty() && spUom.isNotEmpty() && mrpUom != spUom
            val qtyIsNotOne = itemQtyBd != null && itemQtyBd.compareTo(BigDecimal.ONE) != 0
            when {
                unitsConflict -> {
                    return LivePriceResult.PriceAmbiguous(
                        request.requestId,
                        request.requestSequence,
                        "Cannot compare selling price ($spUom) against MRP ($mrpUom) due to mismatched units.",
                        "UNIT_MISMATCH"
                    )
                }
                priceBasis == PriceBasis.TOTAL_FOR_QTY && mrpBasis == PriceBasis.PER_UNIT && itemQtyBd != null -> {
                    val equivalentMrp = mrpBd.multiply(itemQtyBd)
                    if (effectiveSpBd.compareTo(equivalentMrp) > 0) {
                        return LivePriceResult.ValidationError(
                            request.requestId,
                            request.requestSequence,
                            "SP_EXCEEDS_MRP",
                            "Total selling price (${formatExactMoney(effectiveSpBd)}) exceeds MRP × Qty (${formatExactMoney(equivalentMrp)})."
                        )
                    }
                    PriceComparisonStatus.EQUIVALENT_CONVERTED_OK
                }
                priceBasis == PriceBasis.PER_UNIT && mrpBasis == PriceBasis.TOTAL_FOR_QTY && itemQtyBd != null -> {
                    val equivalentSp = effectiveSpBd.multiply(itemQtyBd)
                    if (equivalentSp.compareTo(mrpBd) > 0) {
                        return LivePriceResult.ValidationError(
                            request.requestId,
                            request.requestSequence,
                            "SP_EXCEEDS_MRP",
                            "Selling price × Qty (${formatExactMoney(equivalentSp)}) exceeds pack MRP (${formatExactMoney(mrpBd)})."
                        )
                    }
                    PriceComparisonStatus.EQUIVALENT_CONVERTED_OK
                }
                qtyIsNotOne && (priceBasis == PriceBasis.WEIGHTED_ITEM || priceBasis == PriceBasis.PACK_TOTAL || priceBasis == PriceBasis.TOTAL_FOR_QTY) && mrpBasis == PriceBasis.UNKNOWN -> {
                    // Do not falsely reject weighted/multi-qty total price against unit/unknown MRP basis
                    PriceComparisonStatus.BASIS_NOT_EQUIVALENT_SKIPPED
                }
                qtyIsNotOne && priceBasis == PriceBasis.UNKNOWN && mrpBasis == PriceBasis.UNKNOWN && effectiveSpBd.compareTo(mrpBd) > 0 -> {
                    return LivePriceResult.PriceAmbiguous(
                        request.requestId,
                        request.requestSequence,
                        "Multi-quantity/weighted item (${formatExactQty(itemQtyBd)} $itemUom) has SP (${formatExactMoney(effectiveSpBd)}) > MRP (${formatExactMoney(mrpBd)}) without quantity basis.",
                        "AMBIGUOUS_UNIT_BASIS"
                    )
                }
                effectiveSpBd.compareTo(mrpBd) > 0 -> {
                    return LivePriceResult.ValidationError(
                        request.requestId,
                        request.requestSequence,
                        "SP_EXCEEDS_MRP",
                        "R-SOFT returned a Selling Price (${formatExactMoney(effectiveSpBd)}) higher than MRP (${formatExactMoney(mrpBd)})."
                    )
                }
                else -> PriceComparisonStatus.EQUIVALENT_OK
            }
        }

        val bridgeId = json.optString("bridgeId", "").trim().take(64)
        val effSpText = formatExactMoney(effectiveSpBd)
        val mrpText = if (mrpBd != null) formatExactMoney(mrpBd) else ""

        return LivePriceResult.Success(
            requestId = request.requestId,
            requestSequence = request.requestSequence,
            product = LivePriceProduct(
                barcode = rawReturnedBarcode.ifBlank { requestedBarcode },
                originalBarcode = rawReturnedBarcode.ifBlank { requestedBarcode },
                bansalCode9 = returnedCode9,
                itemCode = itemCode,
                productName = productName.uppercase(),
                itemQty = if (itemQtyBd != null) formatExactQty(itemQtyBd) else "",
                itemUom = itemUom,
                mrp = mrpText,
                masterRetailPrice = if (masterRetailBd != null) formatExactMoney(masterRetailBd) else "",
                scannedItemRate = if (scannedRateBd != null) formatExactMoney(scannedRateBd) else "",
                effectiveSellingPrice = effSpText,
                sellingPrice = effSpText,
                wholesalePrice = if (wholesaleBd != null) formatExactMoney(wholesaleBd) else "",
                closingStock = closingStock,
                specialDiscountRaw = specialDiscountRaw,
                discountOnMrpRaw = discountOnMrpRaw,
                discountPeriodRaw = discountPeriodRaw,
                applicableWeekdaysRaw = applicableWeekdaysRaw,
                priceBasis = priceBasis,
                mrpBasis = mrpBasis,
                mrpUom = mrpUom,
                spUom = spUom,
                priceComparisonStatus = comparisonStatus,
                discountVerified = discountVerified,
                mrpCents = exactToCentsOrNull(mrpBd) ?: 0L,
                sellingPriceCents = exactToCentsOrNull(effectiveSpBd) ?: 0L,
                masterRetailPriceCents = exactToCentsOrNull(masterRetailBd) ?: 0L,
                scannedItemRateCents = exactToCentsOrNull(scannedRateBd) ?: 0L,
                sourceTimestampMs = sourceTs,
                lookupTimestampMs = nowMs,
                provenance = PriceProvenance.RSOFT_LIVE,
                bridgeId = bridgeId,
                responseNonce = respNonce
            ),
            connectionState = LiveConnectionState.CONNECTED
        )
    }
}
