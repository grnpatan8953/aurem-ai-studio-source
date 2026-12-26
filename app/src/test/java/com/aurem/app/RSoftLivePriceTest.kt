package com.aurem.app

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class RSoftLivePriceTest {

    private fun approvedDecision(
        barcodeAllowed: Boolean = true,
        barcodeStatus: String = "APPROVED",
        offline: Boolean = false,
        blocked: Boolean = false,
        enforcementActive: Boolean = true
    ): OwnerAccessManager.AccessDecision = OwnerAccessManager.AccessDecision(
        enforcementActive = enforcementActive,
        status = if (offline) "OFFLINE" else if (blocked) "REVOKED" else "APPROVED",
        blocked = blocked,
        isOfflineError = offline,
        title = "",
        message = if (blocked) "Access revoked." else "",
        reason = "",
        deviceIdShort = "DEV-TEST",
        checkedAt = 1_700_000_000_000L,
        authRequired = false,
        accountEmail = "owner@example.com",
        barcodeAllowed = barcodeAllowed,
        barcodeStatus = barcodeStatus,
        barcodeCanRequest = !barcodeAllowed,
        barcodeReason = if (!barcodeAllowed) "Barcode permission required." else ""
    )

    private fun validProductJson(
        requestId: String = "req-1",
        nonce: String = "abc123",
        barcode: String = "013005586",
        code9: String = "013005586",
        name: String = "TEST PRODUCT",
        mrp: String = "199",
        sp: String = "143",
        mock: Boolean = false,
        schemaVersion: String = "2.0",
        sourceTimestampMs: Long = 1_700_000_000_000L,
        extraProductFields: (JSONObject.() -> Unit)? = null
    ): String = JSONObject().apply {
        put("schemaVersion", schemaVersion)
        put("requestId", requestId)
        put("nonce", nonce)
        put("status", "FOUND")
        if (mock) put("mock", true)
        put("product", JSONObject().apply {
            put("barcode", barcode)
            put("bansalCode9", code9)
            put("productName", name)
            if (mrp.isNotEmpty()) put("mrp", mrp)
            if (sp.isNotEmpty()) put("sellingPrice", sp)
            put("sourceTimestampMs", sourceTimestampMs)
            extraProductFields?.invoke(this)
        })
    }.toString()

    @Test
    fun defaultsToLiveOffAndUnconfiguredProductionProviderHasNoMockPrices() {
        val provider = UnconfiguredRSoftLivePriceProvider()
        val mgr = RSoftLiveSessionManager(provider = provider, runSyncForTests = true)
        assertFalse(mgr.isLiveEnabled())
        assertFalse(mgr.isBridgeConfigured())
        assertEquals(LiveConnectionState.DISABLED, mgr.getConnectionState())

        val (ok, msg) = mgr.setLiveEnabled(true, approvedDecision())
        assertTrue(ok)
        assertTrue(mgr.isLiveEnabled())
        assertEquals(LiveConnectionState.NOT_CONFIGURED, mgr.getConnectionState())
        assertTrue(msg.contains("not configured", ignoreCase = true))

        var out: LivePriceResult? = null
        mgr.lookupProductAsync("013005586", "013005586", "r1", approvedDecision()) { out = it }
        assertTrue(out is LivePriceResult.NotConfigured)
    }

    @Test
    fun enforcesAuthorizationFailClosedForUnauthorizedOfflineAndBlockedUsers() {
        val mgr = RSoftLiveSessionManager(UnconfiguredRSoftLivePriceProvider(), runSyncForTests = true)

        assertFalse(mgr.setLiveEnabled(true, approvedDecision(barcodeAllowed = false, barcodeStatus = "NONE")).first)
        assertFalse(mgr.isLiveEnabled())
        assertEquals(LiveConnectionState.UNAUTHORIZED, mgr.getConnectionState())

        assertFalse(mgr.setLiveEnabled(true, approvedDecision(offline = true)).first)
        assertFalse(mgr.isLiveEnabled())

        assertFalse(mgr.setLiveEnabled(true, approvedDecision(blocked = true)).first)
        assertFalse(mgr.isLiveEnabled())

        assertFalse(mgr.setLiveEnabled(true, null).first)
        assertFalse(mgr.isLiveEnabled())
    }

    @Test
    fun autoDisablesAndCancelsActiveLookupOnRevocation() {
        val cancelled = AtomicInteger(0)
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)

        val slowProvider = object : RSoftLivePriceProvider {
            override val providerId = "test-slow"
            override val isConfigured = true
            override fun checkConnection(requestId: String) = LiveConnectionState.CONNECTED
            override fun lookupProduct(request: LivePriceRequest, isCancelled: () -> Boolean): LivePriceResult {
                started.countDown()
                release.await(2, TimeUnit.SECONDS)
                return LivePriceResult.NotFound(request.requestId, request.requestSequence, request.barcode, "not found")
            }
            override fun cancelRequest(requestId: String) { cancelled.incrementAndGet() }
            override fun cancelAll() { cancelled.incrementAndGet() }
        }

        val mgr = RSoftLiveSessionManager(slowProvider, timeoutMs = 3_000L)
        try {
            assertTrue(mgr.setLiveEnabled(true, approvedDecision()).first)
            val resultRef = AtomicReference<LivePriceResult?>(null)
            val done = CountDownLatch(1)
            mgr.lookupProductAsync("013005586", "013005586", "r-revoke", approvedDecision()) {
                resultRef.set(it)
                done.countDown()
            }
            assertTrue(started.await(1, TimeUnit.SECONDS))
            val revoked = mgr.onOwnerDecisionUpdated(approvedDecision(barcodeAllowed = false, barcodeStatus = "REVOKED"))
            assertTrue(revoked)
            assertFalse(mgr.isLiveEnabled())
            assertEquals(LiveConnectionState.UNAUTHORIZED, mgr.getConnectionState())
            assertTrue(cancelled.get() > 0)

            release.countDown()
            assertTrue(done.await(1, TimeUnit.SECONDS))
            assertTrue(resultRef.get() is LivePriceResult.StaleRejected)
        } finally {
            mgr.shutdown()
        }
    }

    @Test
    fun validatesLiveResponseSchemaMockNonceBarcodeAndPrices() {
        val req = LivePriceRequest(
            requestId = "req-1",
            barcode = "013005586",
            expectedCode9 = "013005586",
            requestSequence = 1L,
            nonce = "abc123",
            timestampMs = 1_700_000_000_000L
        )

        val ok = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(),
            req,
            nowMs = 1_700_000_001_000L
        )
        assertTrue(ok is LivePriceResult.Success)
        val prod = (ok as LivePriceResult.Success).product
        assertEquals("013005586", prod.bansalCode9)
        assertEquals("199", prod.mrp)
        assertEquals("143", prod.sellingPrice)
        assertEquals("143", prod.effectiveSellingPrice)
        assertEquals(PriceProvenance.RSOFT_LIVE, prod.provenance)

        // 16-digit Bansal scan matches 9-digit prefix and preserves originalBarcode
        val req16 = req.copy(barcode = "0130055860014300", expectedCode9 = "")
        val ok16 = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(barcode = "0130055860014300", code9 = "013005586"),
            req16,
            nowMs = 1_700_000_001_000L
        )
        assertTrue(ok16 is LivePriceResult.Success)
        assertEquals("0130055860014300", (ok16 as LivePriceResult.Success).product.originalBarcode)

        // Reject mock flag in production
        val mockRes = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(mock = true),
            req,
            nowMs = 1_700_000_001_000L,
            allowMockForTests = false
        )
        assertTrue(mockRes is LivePriceResult.ValidationError)

        // Reject schema mismatch
        val schemaRes = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(schemaVersion = "1.0"),
            req,
            nowMs = 1_700_000_001_000L
        )
        assertTrue(schemaRes is LivePriceResult.ValidationError)

        // Reject nonce mismatch
        val nonceRes = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(nonce = "wrong"),
            req,
            nowMs = 1_700_000_001_000L
        )
        assertTrue(nonceRes is LivePriceResult.ValidationError)

        // Reject barcode mismatch
        val mismatchRes = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(barcode = "099999999", code9 = "099999999"),
            req,
            nowMs = 1_700_000_001_000L
        )
        assertTrue(mismatchRes is LivePriceResult.BarcodeMismatch)

        // Reject SP > MRP
        val spGtMrp = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(mrp = "100", sp = "120"),
            req,
            nowMs = 1_700_000_001_000L
        )
        assertTrue(spGtMrp is LivePriceResult.ValidationError)

        // Reject zero / negative / malformed prices
        assertTrue(RSoftLiveResponseValidator.validateBridgeResponseJson(validProductJson(sp = "0"), req, 1_700_000_001_000L) is LivePriceResult.ValidationError)
        assertTrue(RSoftLiveResponseValidator.validateBridgeResponseJson(validProductJson(sp = "-5"), req, 1_700_000_001_000L) is LivePriceResult.ValidationError)
        assertTrue(RSoftLiveResponseValidator.validateBridgeResponseJson(validProductJson(mrp = "abc"), req, 1_700_000_001_000L) is LivePriceResult.ValidationError)
        assertTrue(RSoftLiveResponseValidator.validateBridgeResponseJson("{bad json", req, 1_700_000_001_000L) is LivePriceResult.ValidationError)
    }

    @Test
    fun rejectsStaleResponsesAndDeduplicatesRapidIdenticalScans() {
        val gateA = CountDownLatch(1)
        val startedA = CountDownLatch(1)
        val provider = object : RSoftLivePriceProvider {
            override val providerId = "test-race"
            override val isConfigured = true
            override fun checkConnection(requestId: String) = LiveConnectionState.CONNECTED
            override fun lookupProduct(request: LivePriceRequest, isCancelled: () -> Boolean): LivePriceResult {
                if (request.barcode == "011111111") {
                    startedA.countDown()
                    gateA.await(2, TimeUnit.SECONDS)
                    return LivePriceResult.Success(
                        request.requestId,
                        request.requestSequence,
                        LivePriceProduct(
                            barcode = "011111111",
                            bansalCode9 = "011111111",
                            productName = "OLD ITEM",
                            mrp = "100",
                            sellingPrice = "90",
                            mrpCents = 10000L,
                            sellingPriceCents = 9000L,
                            sourceTimestampMs = 1_700_000_000_000L,
                            lookupTimestampMs = 1_700_000_000_000L
                        )
                    )
                }
                return LivePriceResult.Success(
                    request.requestId,
                    request.requestSequence,
                    LivePriceProduct(
                        barcode = "022222222",
                        bansalCode9 = "022222222",
                        productName = "NEW ITEM",
                        mrp = "250",
                        sellingPrice = "199",
                        mrpCents = 25000L,
                        sellingPriceCents = 19900L,
                        sourceTimestampMs = 1_700_000_000_000L,
                        lookupTimestampMs = 1_700_000_000_000L
                    )
                )
            }
            override fun cancelRequest(requestId: String) = Unit
            override fun cancelAll() = Unit
        }

        val mgr = RSoftLiveSessionManager(provider, timeoutMs = 3_000L)
        try {
            assertTrue(mgr.setLiveEnabled(true, approvedDecision()).first)
            val resA = AtomicReference<LivePriceResult?>(null)
            val dupRes = AtomicReference<LivePriceResult?>(null)
            val resB = AtomicReference<LivePriceResult?>(null)
            val latchA = CountDownLatch(1)
            val latchB = CountDownLatch(1)

            mgr.lookupProductAsync("011111111", "011111111", "rA", approvedDecision()) {
                resA.set(it)
                latchA.countDown()
            }
            assertTrue(startedA.await(1, TimeUnit.SECONDS))

            // Identical in-flight scan is ignored
            mgr.lookupProductAsync("011111111", "011111111", "rDup", approvedDecision()) {
                dupRes.set(it)
            }
            assertTrue(dupRes.get() is LivePriceResult.DuplicateIgnored)

            // Newer scan supersedes A
            mgr.lookupProductAsync("022222222", "022222222", "rB", approvedDecision()) {
                resB.set(it)
                latchB.countDown()
            }
            assertTrue(latchB.await(1, TimeUnit.SECONDS))
            assertTrue(resB.get() is LivePriceResult.Success)
            assertEquals("NEW ITEM", (resB.get() as LivePriceResult.Success).product.productName)

            gateA.countDown()
            assertTrue(latchA.await(1, TimeUnit.SECONDS))
            assertTrue(resA.get() is LivePriceResult.StaleRejected)
        } finally {
            mgr.shutdown()
        }
    }

    @Test
    fun handlesDisconnectedNotFoundAndTimeoutGracefully() {
        val disconnectedProvider = object : RSoftLivePriceProvider {
            override val providerId = "test-disc"
            override val isConfigured = true
            override fun checkConnection(requestId: String) = LiveConnectionState.DISCONNECTED
            override fun lookupProduct(request: LivePriceRequest, isCancelled: () -> Boolean): LivePriceResult {
                return LivePriceResult.Disconnected(request.requestId, request.requestSequence, "PC_OFFLINE", "PC unreachable")
            }
            override fun cancelRequest(requestId: String) = Unit
            override fun cancelAll() = Unit
        }
        val mgrDisc = RSoftLiveSessionManager(disconnectedProvider, runSyncForTests = true)
        assertTrue(mgrDisc.setLiveEnabled(true, approvedDecision()).first)
        var discOut: LivePriceResult? = null
        mgrDisc.lookupProductAsync("013005586", "013005586", "d1", approvedDecision()) { discOut = it }
        assertTrue(discOut is LivePriceResult.Disconnected)

        val timeoutProvider = object : RSoftLivePriceProvider {
            override val providerId = "test-timeout"
            override val isConfigured = true
            override fun checkConnection(requestId: String) = LiveConnectionState.CONNECTED
            override fun lookupProduct(request: LivePriceRequest, isCancelled: () -> Boolean): LivePriceResult {
                Thread.sleep(2_100L)
                return LivePriceResult.NotFound(request.requestId, request.requestSequence, request.barcode, "late")
            }
            override fun cancelRequest(requestId: String) = Unit
            override fun cancelAll() = Unit
        }
        // timeoutMs is clamped to MIN_TIMEOUT_MS (1500ms)
        val mgrTo = RSoftLiveSessionManager(timeoutProvider, timeoutMs = 120L)
        assertEquals(RSoftLiveSessionManager.MIN_TIMEOUT_MS, mgrTo.getTimeoutMs())
        try {
            assertTrue(mgrTo.setLiveEnabled(true, approvedDecision()).first)
            val latch = CountDownLatch(1)
            val out = AtomicReference<LivePriceResult?>(null)
            mgrTo.lookupProductAsync("013005586", "013005586", "t1", approvedDecision()) {
                out.set(it)
                latch.countDown()
            }
            assertTrue(latch.await(3, TimeUnit.SECONDS))
            assertTrue(out.get() is LivePriceResult.Timeout)
        } finally {
            mgrTo.shutdown()
        }
    }

    // ---- Phase 2 Edge-Case Tests ----

    @Test
    fun distinguishesMasterRetailScannedRateAndEffectiveSellingPrice() {
        val req = LivePriceRequest("req-1", "013005586", "013005586", 1L, "abc123", 1_700_000_000_000L)
        val now = 1_700_000_001_000L

        // Conflict between Retail and Item Rate without explicit effective SP -> PRICE_AMBIGUOUS
        val conflict = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(sp = "") {
                put("masterRetailPrice", "150")
                put("scannedItemRate", "140")
            },
            req,
            nowMs = now
        )
        assertTrue(conflict is LivePriceResult.PriceAmbiguous)
        assertEquals("RETAIL_RATE_CONFLICT", (conflict as LivePriceResult.PriceAmbiguous).errorCode)

        // Missing effective SP altogether -> PRICE_AMBIGUOUS
        val missing = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(sp = ""),
            req,
            nowMs = now
        )
        assertTrue(missing is LivePriceResult.PriceAmbiguous)
        assertEquals("MISSING_EFFECTIVE_SP", (missing as LivePriceResult.PriceAmbiguous).errorCode)

        // Explicit verified effective SP resolves distinction and preserves all three prices
        val resolved = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(mrp = "199", sp = "") {
                put("masterRetailPrice", "150")
                put("scannedItemRate", "140")
                put("effectiveSellingPrice", "139.50")
            },
            req,
            nowMs = now
        )
        assertTrue(resolved is LivePriceResult.Success)
        val prod = (resolved as LivePriceResult.Success).product
        assertEquals("150", prod.masterRetailPrice)
        assertEquals("140", prod.scannedItemRate)
        assertEquals("139.50", prod.effectiveSellingPrice)
        assertEquals("139.50", prod.sellingPrice)
        assertEquals(13950L, prod.sellingPriceCents)
    }

    @Test
    fun preservesExactDecimalMoneyAndOptionalEnquiryMetadata() {
        val req = LivePriceRequest("req-1", "0001234560014375", "", 1L, "abc123", 1_700_000_000_000L)
        val res = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(barcode = "0001234560014375", code9 = "000123456", mrp = "199.50", sp = "") {
                put("originalBarcode", "0001234560014375")
                put("itemCode", "ITM-007")
                put("itemQty", "0.500")
                put("itemUom", "KGS")
                put("effectiveSellingPrice", "143.755")
                put("wholesalePrice", "130.25")
                put("closingStock", "42.500")
                put("specialDiscountRaw", "5% OFF")
                put("discountOnMrpRaw", "55.745")
                put("discountPeriodRaw", "01/12-31/12")
                put("applicableWeekdaysRaw", "MON,WED,FRI")
                put("discountVerified", true)
            },
            req,
            nowMs = 1_700_000_001_000L
        )
        assertTrue(res is LivePriceResult.Success)
        val p = (res as LivePriceResult.Success).product
        assertEquals("0001234560014375", p.originalBarcode)
        assertEquals("ITM-007", p.itemCode)
        assertEquals("0.5", p.itemQty)
        assertEquals("KG", p.itemUom)
        // Exact sub-paisa string preserved; cents is 0 rather than silently rounding!
        assertEquals("143.755", p.effectiveSellingPrice)
        assertEquals(0L, p.sellingPriceCents)
        assertEquals("199.50", p.mrp)
        assertEquals(19950L, p.mrpCents)
        assertEquals("130.25", p.wholesalePrice)
        assertEquals("42.500", p.closingStock)
        assertEquals("5% OFF", p.specialDiscountRaw)
        assertEquals("MON,WED,FRI", p.applicableWeekdaysRaw)
    }

    @Test
    fun rejectsUnverifiedDiscountsAndStaleTimestamps() {
        val req = LivePriceRequest("req-1", "013005586", "013005586", 1L, "abc123", 1_700_000_000_000L)
        val now = 1_700_000_001_000L

        val unverifiedDisc = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(mrp = "100", sp = "90") {
                put("specialDiscountRaw", "10% OFF")
                put("discountVerified", false)
            },
            req,
            nowMs = now
        )
        assertTrue(unverifiedDisc is LivePriceResult.PriceAmbiguous)
        assertEquals("DISCOUNT_UNVERIFIED", (unverifiedDisc as LivePriceResult.PriceAmbiguous).errorCode)

        val stale = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(sourceTimestampMs = now - 180_000L),
            req,
            nowMs = now
        )
        assertTrue(stale is LivePriceResult.ValidationError)
        assertEquals("STALE_SOURCE_TIMESTAMP", (stale as LivePriceResult.ValidationError).errorCode)
    }

    @Test
    fun validatesWeightedAndMultiQtyPriceBasisEquivalence() {
        val req = LivePriceRequest("req-1", "013005586", "013005586", 1L, "abc123", 1_700_000_000_000L)
        val now = 1_700_000_001_000L

        // TOTAL_FOR_QTY vs PER_UNIT: 2 pcs, MRP 100 each, total SP 180 -> EQUIVALENT_CONVERTED_OK
        val okTotal = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(mrp = "100", sp = "180") {
                put("itemQty", "2")
                put("itemUom", "PCS")
                put("priceBasis", "TOTAL_FOR_QTY")
                put("mrpBasis", "PER_UNIT")
            },
            req,
            nowMs = now
        )
        assertTrue(okTotal is LivePriceResult.Success)
        assertEquals(PriceComparisonStatus.EQUIVALENT_CONVERTED_OK, (okTotal as LivePriceResult.Success).product.priceComparisonStatus)

        // TOTAL_FOR_QTY vs PER_UNIT exceeding equivalent MRP (220 > 2*100) -> SP_EXCEEDS_MRP
        val badTotal = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(mrp = "100", sp = "220") {
                put("itemQty", "2")
                put("itemUom", "PCS")
                put("priceBasis", "TOTAL_FOR_QTY")
                put("mrpBasis", "PER_UNIT")
            },
            req,
            nowMs = now
        )
        assertTrue(badTotal is LivePriceResult.ValidationError)
        assertEquals("SP_EXCEEDS_MRP", (badTotal as LivePriceResult.ValidationError).errorCode)

        // WEIGHTED_ITEM with unknown MRP basis -> skipped (never falsely rejected)
        val weighted = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(mrp = "100", sp = "155.50") {
                put("itemQty", "1.500")
                put("itemUom", "KG")
                put("priceBasis", "WEIGHTED_ITEM")
                put("mrpBasis", "UNKNOWN")
            },
            req,
            nowMs = now
        )
        assertTrue(weighted is LivePriceResult.Success)
        assertEquals(PriceComparisonStatus.BASIS_NOT_EQUIVALENT_SKIPPED, (weighted as LivePriceResult.Success).product.priceComparisonStatus)

        // Unit mismatch (KG vs G) -> PRICE_AMBIGUOUS
        val unitMismatch = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(mrp = "100", sp = "90") {
                put("spUom", "KG")
                put("mrpUom", "G")
            },
            req,
            nowMs = now
        )
        assertTrue(unitMismatch is LivePriceResult.PriceAmbiguous)
        assertEquals("UNIT_MISMATCH", (unitMismatch as LivePriceResult.PriceAmbiguous).errorCode)

        // Multi-qty with UNKNOWN bases and SP > MRP -> PRICE_AMBIGUOUS
        val ambiguousBasis = RSoftLiveResponseValidator.validateBridgeResponseJson(
            validProductJson(mrp = "100", sp = "180") {
                put("itemQty", "2")
                put("priceBasis", "UNKNOWN")
                put("mrpBasis", "UNKNOWN")
            },
            req,
            nowMs = now
        )
        assertTrue(ambiguousBasis is LivePriceResult.PriceAmbiguous)
        assertEquals("AMBIGUOUS_UNIT_BASIS", (ambiguousBasis as LivePriceResult.PriceAmbiguous).errorCode)
    }

    @Test
    fun parsesPhase2ErrorStatesAndClampsTimeoutBounds() {
        val req = LivePriceRequest("req-1", "013005586", "013005586", 1L, "abc123", 1_700_000_000_000L)
        fun errJson(status: String) = JSONObject().apply {
            put("schemaVersion", "2.0")
            put("requestId", "req-1")
            put("nonce", "abc123")
            put("status", status)
        }.toString()

        assertTrue(RSoftLiveResponseValidator.validateBridgeResponseJson(errJson("PC_BUSY"), req) is LivePriceResult.PcBusy)
        assertTrue(RSoftLiveResponseValidator.validateBridgeResponseJson(errJson("LOOKUP_NOT_READY"), req) is LivePriceResult.LookupNotReady)
        assertTrue(RSoftLiveResponseValidator.validateBridgeResponseJson(errJson("PRODUCT_NOT_FOUND"), req) is LivePriceResult.NotFound)
        assertTrue(RSoftLiveResponseValidator.validateBridgeResponseJson(errJson("PRICE_AMBIGUOUS"), req) is LivePriceResult.PriceAmbiguous)
        assertTrue(RSoftLiveResponseValidator.validateBridgeResponseJson(errJson("BRIDGE_OFFLINE"), req) is LivePriceResult.BridgeOffline)

        val mgr = RSoftLiveSessionManager(UnconfiguredRSoftLivePriceProvider(), timeoutMs = 500L)
        assertEquals(RSoftLiveSessionManager.MIN_TIMEOUT_MS, mgr.getTimeoutMs())
        assertEquals(RSoftLiveSessionManager.MAX_TIMEOUT_MS, mgr.setTimeoutMs(99_000L))
        assertEquals(6_000L, RSoftLiveSessionManager.DEFAULT_TIMEOUT_MS)
        assertEquals(7_500L, mgr.setTimeoutMs(7_500L))
    }
}
