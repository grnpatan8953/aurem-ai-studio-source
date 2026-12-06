package com.aurem.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.SocketTimeoutException
import java.net.UnknownHostException

class OwnerAccessManagerTest {

    @Test
    fun safeRolloutDefaultsDisableEnforcementUntilConfigured() {
        assertTrue(OwnerAccessManager.OWNER_ENFORCEMENT_ACTIVE)
        assertEquals(
            "https://aurem-ai-studio-latest.grnpatan8953.workers.dev",
            OwnerAccessManager.OWNER_CONTROL_ENDPOINT
        )
        assertTrue(OwnerAccessManager.isValidControlEndpoint(OwnerAccessManager.OWNER_CONTROL_ENDPOINT))

        val defaultMgr = OwnerAccessManager(
            context = FakeAppContext(),
            challengeSigner = { "spki" to "sig" }
        )
        assertTrue(defaultMgr.isEnforcementActive())
        assertTrue(defaultMgr.hasValidEndpoint())
        val initial = org.json.JSONObject(defaultMgr.getCurrentDecisionJson())
        assertTrue(initial.getBoolean("enforcementActive"))
        assertTrue(initial.getBoolean("blocked"))
        assertEquals("CHECKING", initial.getString("status"))
    }

    @Test
    fun allowDecisionPermitsExecutionWithoutOfflineFlag() {
        val decision = OwnerAccessManager.classifyServerResponse(
            httpCode = 200,
            rawBody = """{"decision":"ALLOW","reason":"Device authorized"}""",
            deviceIdShort = "abcdef123456",
            nowMs = 1_700_000_000_000L
        )
        assertFalse(decision.blocked)
        assertFalse(decision.isOfflineError)
        assertEquals("APPROVED", decision.status)
    }

    @Test
    fun explicitRevocationAndGlobalDisableLockAppWithRequiredNotice() {
        val revoked = OwnerAccessManager.classifyServerResponse(
            httpCode = 200,
            rawBody = """{"decision":"REVOKED","reason":"Device disabled by owner"}""",
            deviceIdShort = "abcdef123456",
            nowMs = 1_700_000_000_000L
        )
        assertTrue(revoked.blocked)
        assertFalse(revoked.isOfflineError)
        assertEquals("AUREM ACCESS DISABLED", revoked.title)
        assertEquals(
            "This installation is no longer authorized to use AUREM. Please contact the application administrator.",
            revoked.message
        )

        val global = OwnerAccessManager.classifyServerResponse(
            httpCode = 200,
            rawBody = """{"decision":"GLOBAL_DISABLED","reason":"Paused"}""",
            deviceIdShort = "abcdef123456",
            nowMs = 1_700_000_000_000L
        )
        assertTrue(global.blocked)
        assertFalse(global.isOfflineError)
        assertEquals("GLOBAL_DISABLED", global.status)
        assertEquals(OwnerAccessManager.REVOKED_MESSAGE, global.message)
    }

    @Test
    fun pendingDeviceIsDistinguishedFromRevokedAndOffline() {
        val pending = OwnerAccessManager.classifyServerResponse(
            httpCode = 200,
            rawBody = """{"decision":"PENDING","reason":"Awaiting owner approval"}""",
            deviceIdShort = "abcdef123456",
            nowMs = 1_700_000_000_000L
        )
        assertTrue(pending.blocked)
        assertFalse(pending.isOfflineError)
        assertEquals("PENDING", pending.status)
        assertFalse(pending.message.contains("no longer authorized"))
    }

    @Test
    fun networkFailureDoesNotMasqueradeAsRevocationWhenNotPreviouslyRevoked() {
        val offline = OwnerAccessManager.classifyNetworkException(
            error = UnknownHostException("Unable to resolve host"),
            deviceIdShort = "abcdef123456",
            cachedRevoked = false,
            cachedReason = "",
            nowMs = 1_700_000_000_000L
        )
        assertTrue(offline.blocked)
        assertTrue(offline.isOfflineError)
        assertEquals(OwnerAccessManager.OFFLINE_STATUS, offline.status)
        assertEquals(OwnerAccessManager.OFFLINE_TITLE, offline.title)
        assertFalse(offline.message.contains("no longer authorized"))

        val timeout = OwnerAccessManager.classifyNetworkException(
            error = SocketTimeoutException("timeout"),
            deviceIdShort = "abcdef123456",
            cachedRevoked = false,
            cachedReason = "",
            nowMs = 1_700_000_000_000L
        )
        assertTrue(timeout.isOfflineError)
        assertFalse(timeout.message.contains("no longer authorized"))
    }

    @Test
    fun cachedRevocationRemainsRevokedEvenWhenDeviceGoesOffline() {
        val cached = OwnerAccessManager.classifyNetworkException(
            error = UnknownHostException("Offline"),
            deviceIdShort = "abcdef123456",
            cachedRevoked = true,
            cachedReason = "Disabled by owner",
            nowMs = 1_700_000_000_000L
        )
        assertTrue(cached.blocked)
        assertFalse(cached.isOfflineError)
        assertEquals("REVOKED", cached.status)
        assertEquals(OwnerAccessManager.REVOKED_MESSAGE, cached.message)

        val cachedAccountRestricted = OwnerAccessManager.classifyNetworkException(
            error = UnknownHostException("Offline"),
            deviceIdShort = "abcdef123456",
            cachedRevoked = true,
            cachedReason = "Account restricted",
            nowMs = 1_700_000_000_000L,
            cachedStatus = "ACCOUNT_RESTRICTED",
            cachedEmail = "staff@example.com",
            cachedRevision = 9L
        )
        assertTrue(cachedAccountRestricted.blocked)
        assertFalse(cachedAccountRestricted.isOfflineError)
        assertEquals("ACCOUNT_RESTRICTED", cachedAccountRestricted.status)
        assertEquals("staff@example.com", cachedAccountRestricted.accountEmail)
        assertEquals(9L, cachedAccountRestricted.policyRevision)
        assertEquals(OwnerAccessManager.REVOKED_MESSAGE, cachedAccountRestricted.message)
    }

    @Test
    fun initialEnforcedDecisionStartsLockedAcrossPriorStates() {
        val fromApproved = OwnerAccessManager.buildInitialEnforcedDecision(
            deviceIdShort = "abcdef123456",
            lastStatus = "APPROVED",
            lastReason = "Device authorized",
            lastAccountEmail = "user@example.com",
            lastPolicyRevision = 5L,
            lastCheckedAt = 1_700_000_000_000L
        )
        assertTrue(fromApproved.blocked)
        assertEquals("CHECKING", fromApproved.status)
        assertEquals(5L, fromApproved.policyRevision)

        val fromBlank = OwnerAccessManager.buildInitialEnforcedDecision(
            deviceIdShort = "abcdef123456",
            lastStatus = "",
            lastReason = ""
        )
        assertTrue(fromBlank.blocked)
        assertEquals("CHECKING", fromBlank.status)

        val fromRestricted = OwnerAccessManager.buildInitialEnforcedDecision(
            deviceIdShort = "abcdef123456",
            lastStatus = "ACCOUNT_RESTRICTED",
            lastReason = "Cascade restriction",
            lastAccountEmail = "blocked@example.com",
            lastPolicyRevision = 12L
        )
        assertTrue(fromRestricted.blocked)
        assertEquals("ACCOUNT_RESTRICTED", fromRestricted.status)
        assertEquals(OwnerAccessManager.REVOKED_TITLE, fromRestricted.title)
        assertEquals(OwnerAccessManager.REVOKED_MESSAGE, fromRestricted.message)

        val fromPending = OwnerAccessManager.buildInitialEnforcedDecision(
            deviceIdShort = "abcdef123456",
            lastStatus = "PENDING",
            lastReason = "Awaiting approval"
        )
        assertTrue(fromPending.blocked)
        assertEquals("PENDING", fromPending.status)

        val fromAuthReq = OwnerAccessManager.buildInitialEnforcedDecision(
            deviceIdShort = "abcdef123456",
            lastStatus = "GOOGLE_SIGN_IN_REQUIRED",
            lastReason = "Token expired"
        )
        assertTrue(fromAuthReq.blocked)
        assertTrue(fromAuthReq.authRequired)
        assertEquals("GOOGLE_SIGN_IN_REQUIRED", fromAuthReq.status)
    }

    @Test
    fun serverResponsesClassifyAccountRestrictedAndAuthRequired() {
        val restricted = OwnerAccessManager.classifyServerResponse(
            httpCode = 200,
            rawBody = """{"decision":"ACCOUNT_RESTRICTED","reason":"Google account disabled by owner","accountEmail":"x@example.com","policyRevision":14}""",
            deviceIdShort = "abcdef123456",
            nowMs = 1_700_000_000_000L
        )
        assertTrue(restricted.blocked)
        assertFalse(restricted.isOfflineError)
        assertFalse(restricted.authRequired)
        assertEquals("ACCOUNT_RESTRICTED", restricted.status)
        assertEquals("x@example.com", restricted.accountEmail)
        assertEquals(14L, restricted.policyRevision)
        assertEquals(OwnerAccessManager.REVOKED_MESSAGE, restricted.message)

        val http401Auth = OwnerAccessManager.classifyServerResponse(
            httpCode = 401,
            rawBody = """{"decision":"AUTH_REQUIRED","reason":"GOOGLE_SIGN_IN_REQUIRED"}""",
            deviceIdShort = "abcdef123456",
            nowMs = 1_700_000_000_000L
        )
        assertTrue(http401Auth.blocked)
        assertTrue(http401Auth.authRequired)
        assertEquals("GOOGLE_SIGN_IN_REQUIRED", http401Auth.status)
        assertEquals(OwnerAccessManager.SIGN_IN_REQUIRED_TITLE, http401Auth.title)

        val http200Auth = OwnerAccessManager.classifyServerResponse(
            httpCode = 200,
            rawBody = """{"decision":"AUTH_REQUIRED","reason":"Sign in required"}""",
            deviceIdShort = "abcdef123456",
            nowMs = 1_700_000_000_000L
        )
        assertTrue(http200Auth.blocked)
        assertTrue(http200Auth.authRequired)
        assertEquals("GOOGLE_SIGN_IN_REQUIRED", http200Auth.status)

        val http403Generic = OwnerAccessManager.classifyServerResponse(
            httpCode = 403,
            rawBody = """{"reason":"Signature mismatch"}""",
            deviceIdShort = "abcdef123456",
            nowMs = 1_700_000_000_000L
        )
        assertTrue(http403Generic.blocked)
        assertFalse(http403Generic.authRequired)
        assertEquals("REVOKED", http403Generic.status)
    }

    @Test
    fun monotonicPolicyRevisionRejectsStaleLowerRevisionResponses() {
        val currentRev10 = OwnerAccessManager.classifyServerResponse(
            httpCode = 200,
            rawBody = """{"decision":"ACCOUNT_RESTRICTED","reason":"Restricted","policyRevision":10}""",
            deviceIdShort = "abcdef123456",
            nowMs = 1_700_000_000_100L
        )
        val staleAllowRev8 = OwnerAccessManager.classifyServerResponse(
            httpCode = 200,
            rawBody = """{"decision":"ALLOW","reason":"Old cached response","policyRevision":8}""",
            deviceIdShort = "abcdef123456",
            nowMs = 1_700_000_000_200L
        )
        val chosenStale = OwnerAccessManager.chooseEffectiveDecision(
            current = currentRev10,
            incoming = staleAllowRev8,
            storedRevision = 10L
        )
        assertEquals(currentRev10, chosenStale)
        assertEquals("ACCOUNT_RESTRICTED", chosenStale.status)

        val freshAllowRev11 = OwnerAccessManager.classifyServerResponse(
            httpCode = 200,
            rawBody = """{"decision":"ALLOW","reason":"Restored","policyRevision":11}""",
            deviceIdShort = "abcdef123456",
            nowMs = 1_700_000_000_300L
        )
        val chosenFresh = OwnerAccessManager.chooseEffectiveDecision(
            current = currentRev10,
            incoming = freshAllowRev11,
            storedRevision = 10L
        )
        assertEquals("APPROVED", chosenFresh.status)
        assertFalse(chosenFresh.blocked)
        assertEquals(11L, chosenFresh.policyRevision)

        val authRequiredRev0 = OwnerAccessManager.googleSignInRequiredDecision(
            deviceIdShort = "abcdef123456",
            reason = "User signed out",
            nowMs = 1_700_000_000_400L
        )
        val chosenAuth = OwnerAccessManager.chooseEffectiveDecision(
            current = freshAllowRev11,
            incoming = authRequiredRev0,
            storedRevision = 11L
        )
        assertTrue(chosenAuth.authRequired)
        assertEquals("GOOGLE_SIGN_IN_REQUIRED", chosenAuth.status)
    }

    @Test
    fun enforcementActiveWithMissingOrInvalidEndpointLocksAppFailClosed() {
        val ctxMissing = FakeAppContext()
        val mgrMissing = OwnerAccessManager(
            context = ctxMissing,
            enforcementEnabled = true,
            configuredEndpoint = "",
            challengeSigner = { "spki" to "sig" }
        )
        assertTrue(mgrMissing.isEnforcementActive())
        assertFalse(mgrMissing.hasValidEndpoint())

        val initial = org.json.JSONObject(mgrMissing.getCurrentDecisionJson())
        assertTrue(initial.getBoolean("enforcementActive"))
        assertTrue(initial.getBoolean("blocked"))
        assertEquals("CONFIGURATION_ERROR", initial.getString("status"))

        val checkLatch = java.util.concurrent.CountDownLatch(1)
        var checkDecision: OwnerAccessManager.AccessDecision? = null
        mgrMissing.checkAuthorization("startup", { "tok" }) { d ->
            checkDecision = d
            checkLatch.countDown()
        }
        assertTrue(checkLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
        assertTrue(checkDecision!!.blocked)
        assertEquals("CONFIGURATION_ERROR", checkDecision!!.status)

        val actionLatch = java.util.concurrent.CountDownLatch(1)
        var actionAllowed = true
        var actionDecision: OwnerAccessManager.AccessDecision? = null
        mgrMissing.verifyBeforeSensitiveAction({ "tok" }) { allowed, msg, d ->
            actionAllowed = allowed
            actionDecision = d
            assertTrue(msg.contains("endpoint", ignoreCase = true))
            actionLatch.countDown()
        }
        assertTrue(actionLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
        assertFalse(actionAllowed)
        assertTrue(actionDecision!!.blocked)
        assertEquals("CONFIGURATION_ERROR", actionDecision!!.status)

        // Remote non-HTTPS URL and malformed string must also fail closed
        assertFalse(OwnerAccessManager.isValidControlEndpoint("http://remote-server.example.com"))
        assertFalse(OwnerAccessManager.isValidControlEndpoint("not-a-valid-url"))
        assertTrue(OwnerAccessManager.isValidControlEndpoint("https://aurem-owner-control.workers.dev"))

        val mgrInvalid = OwnerAccessManager(
            context = FakeAppContext(),
            enforcementEnabled = true,
            configuredEndpoint = "http://remote-server.example.com",
            challengeSigner = { "spki" to "sig" }
        )
        assertTrue(mgrInvalid.isEnforcementActive())
        assertFalse(mgrInvalid.hasValidEndpoint())
        val invalidInitial = org.json.JSONObject(mgrInvalid.getCurrentDecisionJson())
        assertTrue(invalidInitial.getBoolean("blocked"))
        assertEquals("CONFIGURATION_ERROR", invalidInitial.getString("status"))
    }

    @Test
    fun enforcementDisabledPreservesUnrestrictedSafeRolloutWithoutNetwork() {
        val mgr = OwnerAccessManager(
            context = FakeAppContext(),
            enforcementEnabled = false,
            configuredEndpoint = "",
            challengeSigner = { "spki" to "sig" }
        )
        assertFalse(mgr.isEnforcementActive())

        val latch = java.util.concurrent.CountDownLatch(2)
        var checkBlocked = true
        var actionAllowed = false
        mgr.checkAuthorization("startup", { "" }) { d ->
            checkBlocked = d.blocked
            assertFalse(d.enforcementActive)
            assertEquals("ROLLOUT_DISABLED", d.status)
            latch.countDown()
        }
        mgr.verifyBeforeSensitiveAction({ "" }) { allowed, _, _ ->
            actionAllowed = allowed
            latch.countDown()
        }
        assertTrue(latch.await(5, java.util.concurrent.TimeUnit.SECONDS))
        assertFalse(checkBlocked)
        assertTrue(actionAllowed)
    }

    @Test
    fun activeManagerEnforcesLiveServerDecisionsAndFailsClosedOnNetworkErrorOrTimeoutAfterAllow() {
        var nextStatusCode = 200
        var nextBody = """{"decision":"ALLOW","reason":"Approved","policyRevision":1}"""
        var sleepMs = 0L

        val server = com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/client/authorize") { exchange ->
            exchange.requestBody.use { it.readBytes() }
            if (sleepMs > 0L) {
                try {
                    Thread.sleep(sleepMs)
                } catch (_: InterruptedException) {
                }
            }
            val bytes = nextBody.toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(nextStatusCode, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val endpoint = "http://127.0.0.1:${server.address.port}"
            val ctx = FakeAppContext()
            val mgr = OwnerAccessManager(
                context = ctx,
                enforcementEnabled = true,
                configuredEndpoint = endpoint,
                challengeSigner = { "spki" to "sig" }
            )

            fun runSensitiveCheck(): Pair<Boolean, OwnerAccessManager.AccessDecision> {
                val latch = java.util.concurrent.CountDownLatch(1)
                var allowedOut = false
                var decisionOut: OwnerAccessManager.AccessDecision? = null
                mgr.verifyBeforeSensitiveAction({ "valid-google-id-token" }) { allowed, _, d ->
                    allowedOut = allowed
                    decisionOut = d
                    latch.countDown()
                }
                assertTrue(latch.await(15, java.util.concurrent.TimeUnit.SECONDS))
                return allowedOut to decisionOut!!
            }

            // 1. Fresh ALLOW -> permitted
            val (allowOk, allowDec) = runSensitiveCheck()
            assertTrue(allowOk)
            assertFalse(allowDec.blocked)
            assertEquals("APPROVED", allowDec.status)

            // 2. Previously approved device + read timeout (> 8000ms) -> MUST fail closed (DENIED)
            sleepMs = 8_600L
            val (timeoutOk, timeoutDec) = runSensitiveCheck()
            assertFalse(timeoutOk)
            assertTrue(timeoutDec.blocked)
            assertTrue(timeoutDec.isOfflineError)
            assertEquals(OwnerAccessManager.OFFLINE_STATUS, timeoutDec.status)
            assertEquals(OwnerAccessManager.OFFLINE_TITLE, timeoutDec.title)
            sleepMs = 0L

            // 3. Explicit PENDING / REVOKED / REJECTED / ACCOUNT_RESTRICTED / GLOBAL_DISABLED -> all DENIED
            for (decisionName in listOf("PENDING", "REVOKED", "REJECTED", "ACCOUNT_RESTRICTED", "GLOBAL_DISABLED")) {
                nextBody = """{"decision":"$decisionName","reason":"Test $decisionName","policyRevision":2}"""
                val (ok, dec) = runSensitiveCheck()
                assertFalse("Expected $decisionName to deny sensitive action", ok)
                assertTrue(dec.blocked)
                assertEquals(decisionName, dec.status)
            }

            // 4. Restore ALLOW, then shut down server to simulate network failure -> MUST fail closed (DENIED)
            nextBody = """{"decision":"ALLOW","reason":"Restored","policyRevision":3}"""
            val (restoredOk, _) = runSensitiveCheck()
            assertTrue(restoredOk)

            server.stop(0)
            val (offlineOk, offlineDec) = runSensitiveCheck()
            assertFalse(offlineOk)
            assertTrue(offlineDec.blocked)
            assertTrue(offlineDec.isOfflineError)
            assertEquals(OwnerAccessManager.OFFLINE_STATUS, offlineDec.status)
            assertEquals(OwnerAccessManager.OFFLINE_TITLE, offlineDec.title)
        } finally {
            try {
                server.stop(0)
            } catch (_: Exception) {
            }
        }
    }

    @Test
    fun clientSessionPersistsAcrossExpiredGoogleIdTokenAndRevokesProperly() {
        var mode = "ISSUE"
        val receivedPayloads = mutableListOf<String>()

        val server = com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/client/authorize") { exchange ->
            val reqBody = exchange.requestBody.use { it.readBytes().toString(Charsets.UTF_8) }
            receivedPayloads.add(reqBody)
            val jsonReq = org.json.JSONObject(reqBody)
            val idTok = jsonReq.optString("idToken", "")
            val sessTok = jsonReq.optString("clientSessionToken", "")
            val (code, body) = when (mode) {
                "ISSUE" -> 200 to """{"decision":"ALLOW","reason":"Approved","policyRevision":1,"clientSessionToken":"aurem_dev_tok123","clientSessionExpiresAtMs":${System.currentTimeMillis() + 86400000L}}"""
                "SESSION_VERIFY" -> {
                    if (idTok.isEmpty() && sessTok == "aurem_dev_tok123") {
                        200 to """{"decision":"ALLOW","reason":"Device & Google account authorized","policyRevision":1,"clientSessionExpiresAtMs":${System.currentTimeMillis() + 96400000L}}"""
                    } else {
                        401 to """{"decision":"AUTH_REQUIRED","reason":"GOOGLE_SIGN_IN_REQUIRED","clientSessionRevoked":true}"""
                    }
                }
                "REVOKED" -> 200 to """{"decision":"REVOKED","reason":"Device revoked","policyRevision":2,"clientSessionRevoked":true}"""
                else -> 503 to """{"error":"offline"}"""
            }
            val bytes = body.toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(code, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.createContext("/api/client/logout") { exchange ->
            exchange.requestBody.use { it.readBytes() }
            val bytes = """{"ok":true}""".toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val endpoint = "http://127.0.0.1:${server.address.port}"
            val ctx = FakeAppContext()
            val mgr = OwnerAccessManager(
                context = ctx,
                enforcementEnabled = true,
                configuredEndpoint = endpoint,
                challengeSigner = { "spki_test" to "sig_test" }
            )

            // 1. Initial ALLOW with Google idToken issues clientSessionToken
            var latch = java.util.concurrent.CountDownLatch(1)
            var d1: OwnerAccessManager.AccessDecision? = null
            mgr.checkAuthorization("google_signin", { "fresh-google-jwt" }) { d ->
                d1 = d
                latch.countDown()
            }
            assertTrue(latch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertFalse(d1!!.blocked)
            assertTrue(mgr.hasStoredClientSession())

            // 2. Subsequent check with EMPTY Google idToken succeeds using stored clientSessionToken
            mode = "SESSION_VERIFY"
            latch = java.util.concurrent.CountDownLatch(1)
            var d2: OwnerAccessManager.AccessDecision? = null
            mgr.checkAuthorization("startup", { "" }) { d ->
                d2 = d
                latch.countDown()
            }
            assertTrue(latch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertFalse(d2!!.blocked)
            assertEquals("APPROVED", d2!!.status)
            assertTrue(mgr.hasStoredClientSession())

            // 3. Offline error keeps fail-closed BLOCKED but retains clientSessionToken so reconnect works seamlessly
            mode = "OFFLINE"
            latch = java.util.concurrent.CountDownLatch(1)
            var dOffline: OwnerAccessManager.AccessDecision? = null
            mgr.checkAuthorization("resume", { "" }) { d ->
                dOffline = d
                latch.countDown()
            }
            assertTrue(latch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(dOffline!!.blocked)
            assertTrue(dOffline!!.isOfflineError)
            assertTrue(mgr.hasStoredClientSession())

            // 4. Server REVOKED clears clientSessionToken and blocks
            mode = "REVOKED"
            latch = java.util.concurrent.CountDownLatch(1)
            var dRevoked: OwnerAccessManager.AccessDecision? = null
            mgr.checkAuthorization("resume", { "" }) { d ->
                dRevoked = d
                latch.countDown()
            }
            assertTrue(latch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(dRevoked!!.blocked)
            assertEquals("REVOKED", dRevoked!!.status)
            assertFalse(mgr.hasStoredClientSession())

            // 5. After sign-in re-issue, revokeClientSessionAsync clears local token and subsequent check requires Google Sign-In
            mode = "ISSUE"
            latch = java.util.concurrent.CountDownLatch(1)
            mgr.checkAuthorization("google_signin", { "fresh-google-jwt-2" }) { latch.countDown() }
            assertTrue(latch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(mgr.hasStoredClientSession())

            mgr.revokeClientSessionAsync()
            assertFalse(mgr.hasStoredClientSession())
            latch = java.util.concurrent.CountDownLatch(1)
            var dSignedOut: OwnerAccessManager.AccessDecision? = null
            mgr.checkAuthorization("google_signout", { "" }) { d ->
                dSignedOut = d
                latch.countDown()
            }
            assertTrue(latch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(dSignedOut!!.blocked)
            assertEquals("GOOGLE_SIGN_IN_REQUIRED", dSignedOut!!.status)
        } finally {
            try { server.stop(0) } catch (_: Exception) {}
        }
    }

    @Test
    fun silentRecoveryPreventsSpuriousSignInPromptWhilePreservingRevocationAndSignOut() {
        var refreshCount = 0
        var serverMode = "REQUIRE_FRESH_JWT"

        val server = com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/client/authorize") { exchange ->
            val reqBody = exchange.requestBody.use { it.readBytes().toString(Charsets.UTF_8) }
            val jsonReq = org.json.JSONObject(reqBody)
            val idTok = jsonReq.optString("idToken", "")
            val sessTok = jsonReq.optString("clientSessionToken", "")
            val (code, body) = when (serverMode) {
                "REQUIRE_FRESH_JWT" -> {
                    if (idTok == "fresh-refreshed-jwt") {
                        200 to """{"decision":"ALLOW","reason":"Approved","policyRevision":3,"clientSessionToken":"sess_v2","clientSessionExpiresAtMs":${System.currentTimeMillis() + 86400000L}}"""
                    } else {
                        401 to """{"decision":"AUTH_REQUIRED","reason":"GOOGLE_SIGN_IN_REQUIRED","clientSessionRevoked":true}"""
                    }
                }
                "REVOKED" -> 200 to """{"decision":"REVOKED","reason":"Revoked by owner","policyRevision":4}"""
                else -> 401 to """{"decision":"AUTH_REQUIRED","reason":"GOOGLE_SIGN_IN_REQUIRED"}"""
            }
            val bytes = body.toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(code, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.createContext("/api/client/logout") { exchange ->
            exchange.requestBody.use { it.readBytes() }
            val bytes = """{"ok":true}""".toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val endpoint = "http://127.0.0.1:${server.address.port}"
            val ctx = FakeAppContext()
            var currentJwt = "stale-jwt"
            val mgr = OwnerAccessManager(
                context = ctx,
                enforcementEnabled = true,
                configuredEndpoint = endpoint,
                challengeSigner = { "spki" to "sig" },
                silentTokenRefresher = { _ ->
                    refreshCount++
                    currentJwt = "fresh-refreshed-jwt"
                    currentJwt
                }
            )

            // 1. Stale token hits 401 AUTH_REQUIRED -> silent refresher recovers cleanly without blocking!
            val latch1 = java.util.concurrent.CountDownLatch(1)
            var d1: OwnerAccessManager.AccessDecision? = null
            mgr.checkAuthorization("resume", { currentJwt }) { d ->
                d1 = d
                latch1.countDown()
            }
            assertTrue(latch1.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertFalse(d1!!.blocked)
            assertEquals("APPROVED", d1!!.status)
            assertEquals(1, refreshCount)
            assertTrue(mgr.hasStoredClientSession())

            // 2. Explicit REVOKED never retries silent auth and blocks immediately
            serverMode = "REVOKED"
            val latch2 = java.util.concurrent.CountDownLatch(1)
            var d2: OwnerAccessManager.AccessDecision? = null
            mgr.checkAuthorization("resume", { "" }) { d ->
                d2 = d
                latch2.countDown()
            }
            assertTrue(latch2.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(d2!!.blocked)
            assertEquals("REVOKED", d2!!.status)
            assertEquals(1, refreshCount)

            // 3. Explicit google_signout never invokes silent refresher
            currentJwt = ""
            serverMode = "REQUIRE_FRESH_JWT"
            val latch3 = java.util.concurrent.CountDownLatch(1)
            var d3: OwnerAccessManager.AccessDecision? = null
            mgr.checkAuthorization("google_signout", { "" }) { d ->
                d3 = d
                latch3.countDown()
            }
            assertTrue(latch3.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(d3!!.blocked)
            assertEquals("GOOGLE_SIGN_IN_REQUIRED", d3!!.status)
            assertEquals(1, refreshCount)
        } finally {
            try { server.stop(0) } catch (_: Exception) {}
        }
    }

    @Test
    fun phase2BarcodePermissionFcmAckPermanentTrustAndRejectedStatesWorkCorrectly() {
        var authBody = """{"decision":"ALLOW","reason":"Approved permanently","policyRevision":5,"trustLevel":"PERMANENT","lastVerifiedAt":"2026-12-01T10:00:00Z","barcodePermission":{"allowed":false,"status":"NONE","autoOwner":false,"canRequest":true,"reason":"Barcode Generator permission required from owner"}}"""
        var barcodeAuthBody = authBody
        var barcodeRequestBody = """{"ok":true,"policyRevision":6,"barcodePermission":{"allowed":false,"status":"PENDING","autoOwner":false,"canRequest":false,"reason":"Barcode Generator request sent to owner"}}"""
        val capturedFcmTokens = mutableListOf<String>()
        val capturedAcks = mutableListOf<String>()

        val server = com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/client/authorize") { exchange ->
            exchange.requestBody.use { it.readBytes() }
            val bytes = authBody.toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.createContext("/api/client/barcode/authorize") { exchange ->
            exchange.requestBody.use { it.readBytes() }
            val bytes = barcodeAuthBody.toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.createContext("/api/client/barcode/request") { exchange ->
            exchange.requestBody.use { it.readBytes() }
            val bytes = barcodeRequestBody.toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.createContext("/api/client/fcm-token") { exchange ->
            val raw = exchange.requestBody.use { it.readBytes().toString(Charsets.UTF_8) }
            capturedFcmTokens.add(raw)
            val bytes = """{"ok":true}""".toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.createContext("/api/client/ack") { exchange ->
            val raw = exchange.requestBody.use { it.readBytes().toString(Charsets.UTF_8) }
            capturedAcks.add(raw)
            val bytes = """{"ok":true}""".toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val endpoint = "http://127.0.0.1:${server.address.port}"
            val ctx = FakeAppContext()
            val mgr = OwnerAccessManager(
                context = ctx,
                enforcementEnabled = true,
                configuredEndpoint = endpoint,
                challengeSigner = { "spki_p2" to "sig_p2" }
            )

            // 1. Concurrent startup + resume authorize checks both succeed cleanly without race/false lockout
            val bothLatch = java.util.concurrent.CountDownLatch(2)
            var dStartup: OwnerAccessManager.AccessDecision? = null
            var dResume: OwnerAccessManager.AccessDecision? = null
            mgr.checkAuthorization("startup", { "tok-1" }) { d ->
                dStartup = d
                bothLatch.countDown()
            }
            mgr.checkAuthorization("resume", { "tok-1" }) { d ->
                dResume = d
                bothLatch.countDown()
            }
            assertTrue(bothLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertFalse(dStartup!!.blocked)
            assertFalse(dResume!!.blocked)
            assertEquals("PERMANENT", dResume!!.trustLevel)
            assertFalse(dResume!!.barcodeAllowed)
            assertTrue(dResume!!.barcodeCanRequest)

            // 2. Denied employee cannot generate barcodes, can submit request -> PENDING
            val bcDeniedLatch = java.util.concurrent.CountDownLatch(1)
            var bcAllowed1 = true
            var bcMsg1 = ""
            mgr.verifyBarcodeGenerationAccess({ "tok-1" }) { allowed, msg, d ->
                bcAllowed1 = allowed
                bcMsg1 = msg
                assertEquals("NONE", d.barcodeStatus)
                bcDeniedLatch.countDown()
            }
            assertTrue(bcDeniedLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertFalse(bcAllowed1)
            assertTrue(bcMsg1.contains("Owner", ignoreCase = true) || bcMsg1.contains("permission", ignoreCase = true))

            val reqLatch = java.util.concurrent.CountDownLatch(1)
            var reqOk = false
            mgr.requestBarcodePermission("Need Bansal labels", { "tok-1" }) { ok, _, dec ->
                reqOk = ok
                assertEquals("PENDING", dec.barcodeStatus)
                assertFalse(dec.barcodeCanRequest)
                reqLatch.countDown()
            }
            assertTrue(reqLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(reqOk)

            // 3. Owner approves barcode -> allowed; owner revokes barcode -> barcode denied, AUREM remains ALLOW
            barcodeAuthBody = """{"decision":"ALLOW","reason":"Approved permanently","policyRevision":7,"trustLevel":"PERMANENT","barcodePermission":{"allowed":true,"status":"APPROVED","autoOwner":false,"canRequest":false,"reason":"Barcode Generator access approved by owner"}}"""
            val bcAllowLatch = java.util.concurrent.CountDownLatch(1)
            var bcAllowed2 = false
            mgr.verifyBarcodeGenerationAccess({ "tok-1" }) { allowed, _, d ->
                bcAllowed2 = allowed
                assertFalse(d.blocked)
                assertEquals("APPROVED", d.barcodeStatus)
                bcAllowLatch.countDown()
            }
            assertTrue(bcAllowLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(bcAllowed2)

            barcodeAuthBody = """{"decision":"ALLOW","reason":"Approved permanently","policyRevision":8,"trustLevel":"PERMANENT","barcodePermission":{"allowed":false,"status":"REVOKED","autoOwner":false,"canRequest":true,"reason":"Barcode Generator permission revoked by owner"}}"""
            val bcRevokeLatch = java.util.concurrent.CountDownLatch(1)
            var bcAllowed3 = true
            mgr.verifyBarcodeGenerationAccess({ "tok-1" }) { allowed, _, d ->
                bcAllowed3 = allowed
                assertFalse(d.blocked) // AUREM access still active!
                assertEquals("REVOKED", d.barcodeStatus)
                bcRevokeLatch.countDown()
            }
            assertTrue(bcRevokeLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertFalse(bcAllowed3)

            // 4. Register FCM token + send ACK
            val fcmLatch = java.util.concurrent.CountDownLatch(1)
            var fcmOk = false
            mgr.registerFcmToken("fcm-device-token-1234567890", { "tok-1" }) { ok ->
                fcmOk = ok
                fcmLatch.countDown()
            }
            assertTrue(fcmLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(fcmOk)
            assertTrue(capturedFcmTokens.single().contains("fcm-device-token-1234567890"))

            val ackLatch = java.util.concurrent.CountDownLatch(1)
            var ackOk = false
            mgr.sendPolicyAck("BARCODE_PERMISSION_REVOKED", 8L, { "tok-1" }) { ok ->
                ackOk = ok
                ackLatch.countDown()
            }
            assertTrue(ackLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(ackOk)
            assertTrue(capturedAcks.single().contains("\"policyRevision\":8"))

            // 5. REJECTED initial status from persisted prefs starts as REJECTED, distinct from REVOKED
            val rejected = OwnerAccessManager.classifyServerResponse(
                httpCode = 200,
                rawBody = """{"decision":"REJECTED","reason":"Unknown staff phone","policyRevision":9}""",
                deviceIdShort = "abcdef123456",
                nowMs = 1_700_000_000_000L
            )
            assertTrue(rejected.blocked)
            assertEquals("REJECTED", rejected.status)
            assertEquals(OwnerAccessManager.REJECTED_TITLE, rejected.title)
            assertEquals(OwnerAccessManager.REJECTED_MESSAGE, rejected.message)
        } finally {
            try { server.stop(0) } catch (_: Exception) {}
        }
    }

    @Test
    fun pendingDeviceFcmRegistersSafelyWhileStayingLockedAndBlocksRejectedOrRevokedDevices() {
        var authBody = """{"decision":"PENDING","reason":"Awaiting owner approval","policyRevision":1}"""
        val fcmPayloads = mutableListOf<String>()

        val server = com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/client/authorize") { exchange ->
            exchange.requestBody.use { it.readBytes() }
            val bytes = authBody.toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.createContext("/api/client/fcm-token") { exchange ->
            val raw = exchange.requestBody.use { it.readBytes().toString(Charsets.UTF_8) }
            fcmPayloads.add(raw)
            val bytes = """{"ok":true,"deviceStatus":"PENDING","policyRevision":1}""".toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val endpoint = "http://127.0.0.1:${server.address.port}"
            val ctx = FakeAppContext()
            val mgr = OwnerAccessManager(
                context = ctx,
                enforcementEnabled = true,
                configuredEndpoint = endpoint,
                challengeSigner = { "spki_pending" to "sig_pending" }
            )

            // 1. Live PENDING decision -> app blocked & barcode denied, yet eligible to register FCM token
            val authLatch = java.util.concurrent.CountDownLatch(1)
            mgr.checkAuthorization("startup", { "pending-google-jwt" }) { d ->
                assertTrue(d.blocked)
                assertEquals("PENDING", d.status)
                assertFalse(d.barcodeAllowed)
                authLatch.countDown()
            }
            assertTrue(authLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(mgr.isEligibleForFcmRegistration())
            assertTrue(mgr.isCurrentlyBlocked())

            val pendingToken = "fcm-pending-android-token-987654"
            val fcmLatch = java.util.concurrent.CountDownLatch(1)
            var regOk = false
            mgr.registerFcmToken(pendingToken, { "pending-google-jwt" }) { ok ->
                regOk = ok
                fcmLatch.countDown()
            }
            assertTrue(fcmLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(regOk)
            assertEquals(1, fcmPayloads.size)
            assertTrue(mgr.isFcmTokenSynced(pendingToken))

            // Registering FCM token MUST keep PENDING device strictly locked (no app/barcode access)
            val snapAfterFcm = mgr.currentDecisionSnapshot()
            assertTrue(snapAfterFcm.blocked)
            assertEquals("PENDING", snapAfterFcm.status)
            assertFalse(snapAfterFcm.barcodeAllowed)

            // syncPendingFcmTokenIfNeeded must not duplicate if already synced
            mgr.syncPendingFcmTokenIfNeeded { "pending-google-jwt" }
            Thread.sleep(100)
            assertEquals(1, fcmPayloads.size)

            // 2. REJECTED and REVOKED states MUST block FCM registration & reset synced flag
            for (deniedDecision in listOf("REJECTED", "REVOKED", "ACCOUNT_RESTRICTED", "GLOBAL_DISABLED")) {
                authBody = """{"decision":"$deniedDecision","reason":"Blocked $deniedDecision","policyRevision":2}"""
                val deniedLatch = java.util.concurrent.CountDownLatch(1)
                mgr.checkAuthorization("fcm_push", { "pending-google-jwt" }) { deniedLatch.countDown() }
                assertTrue(deniedLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
                assertFalse(mgr.isEligibleForFcmRegistration())
                assertFalse(mgr.isFcmTokenSynced(pendingToken))

                val blockedFcmLatch = java.util.concurrent.CountDownLatch(1)
                var blockedReg = true
                mgr.registerFcmToken("fcm-new-token-blocked-12345", { "pending-google-jwt" }) { ok ->
                    blockedReg = ok
                    blockedFcmLatch.countDown()
                }
                assertTrue(blockedFcmLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
                assertFalse(blockedReg)
                assertEquals(1, fcmPayloads.size)
            }
        } finally {
            try { server.stop(0) } catch (_: Exception) {}
        }
    }

    private class InMemorySharedPreferences : android.content.SharedPreferences {
        private val data = java.util.concurrent.ConcurrentHashMap<String, Any>()

        override fun getAll(): MutableMap<String, *> = HashMap(data)
        override fun getString(key: String?, defValue: String?): String? = (data[key] as? String) ?: defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? = defValues
        override fun getInt(key: String?, defValue: Int): Int = (data[key] as? Int) ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = (data[key] as? Long) ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = (data[key] as? Float) ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = (data[key] as? Boolean) ?: defValue
        override fun contains(key: String?): Boolean = key != null && data.containsKey(key)
        override fun unregisterOnSharedPreferenceChangeListener(listener: android.content.SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun registerOnSharedPreferenceChangeListener(listener: android.content.SharedPreferences.OnSharedPreferenceChangeListener?) {}

        override fun edit(): android.content.SharedPreferences.Editor = object : android.content.SharedPreferences.Editor {
            private val pending = HashMap<String, Any?>()
            private var clearAll = false

            override fun putString(key: String?, value: String?): android.content.SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }
            override fun putStringSet(key: String?, values: MutableSet<String>?): android.content.SharedPreferences.Editor = this
            override fun putInt(key: String?, value: Int): android.content.SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }
            override fun putLong(key: String?, value: Long): android.content.SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }
            override fun putFloat(key: String?, value: Float): android.content.SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }
            override fun putBoolean(key: String?, value: Boolean): android.content.SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }
            override fun remove(key: String?): android.content.SharedPreferences.Editor = apply {
                if (key != null) pending[key] = null
            }
            override fun clear(): android.content.SharedPreferences.Editor = apply { clearAll = true }
            override fun commit(): Boolean {
                apply()
                return true
            }
            override fun apply() {
                if (clearAll) data.clear()
                for ((k, v) in pending) {
                    if (v == null) data.remove(k) else data[k] = v
                }
            }
        }
    }

    private class FakeAppContext : android.content.ContextWrapper(null) {
        private val prefsMap = HashMap<String, InMemorySharedPreferences>()
        override fun getPackageName(): String = "com.aurem.app.zvgsxn"
        override fun getContentResolver(): android.content.ContentResolver? = null
        override fun getPackageManager(): android.content.pm.PackageManager? = null
        override fun getSharedPreferences(name: String?, mode: Int): android.content.SharedPreferences {
            val key = name ?: "default"
            return prefsMap.getOrPut(key) { InMemorySharedPreferences() }
        }
    }
}
