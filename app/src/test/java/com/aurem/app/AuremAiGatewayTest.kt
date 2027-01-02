package com.aurem.app

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.UnknownHostException

class AuremAiGatewayTest {

    private class MockHttpExecutor(
        private val onPost: (url: String, body: String) -> AuremAiGateway.HttpResult
    ) : AuremAiGateway.HttpExecutor {
        var postCalls = 0
        var lastBody = ""
        override fun get(url: String, timeoutMs: Int): AuremAiGateway.HttpResult {
            return AuremAiGateway.HttpResult(200, """{"ok":true,"mode":"authenticated-planner"}""")
        }
        override fun postJson(url: String, jsonBody: String, timeoutMs: Int): AuremAiGateway.HttpResult {
            postCalls++
            lastBody = jsonBody
            return onPost(url, jsonBody)
        }
    }

    private fun fakeAuthEnvelope(): JSONObject = JSONObject()
        .put("clientSessionToken", "tok_test_123")
        .put("deviceId", "dev_abc")
        .put("installId", "inst_xyz")
        .put("publicKeySpki", "spki_b64")
        .put("signature", "sig_b64")
        .put("timestampSec", 1_700_000_000L)
        .put("nonce", "nonce123")
        .put("deviceLabel", "Test Device")
        .put("appVersion", "1.2.0")

    @Test
    fun enforcesConsentAndCommandLengthBeforeNetworkCall() {
        val mockHttp = MockHttpExecutor { _, _ -> AuremAiGateway.HttpResult(200, """{"ok":true,"steps":[{"action":"open_notebook","args":{}}]}""") }
        val gw = AuremAiGateway(
            authEnvelopeProvider = { fakeAuthEnvelope() to "" },
            httpExecutor = mockHttp
        )

        val noConsent = gw.requestPlan("check focus", cloudConsent = false)
        assertFalse(noConsent.ok)
        assertEquals("CONSENT_REQUIRED", noConsent.errorCode)
        assertEquals(0, mockHttp.postCalls)

        val tooLong = gw.requestPlan("a".repeat(501), cloudConsent = true)
        assertFalse(tooLong.ok)
        assertEquals("COMMAND_TOO_LONG", tooLong.errorCode)
        assertEquals(0, mockHttp.postCalls)
    }

    @Test
    fun sendsStrictWorkerContractWithoutContextFieldAndCapturesCfRay() {
        val mockHttp = MockHttpExecutor { _, _ ->
            AuremAiGateway.HttpResult(
                code = 200,
                body = """{"ok":true,"steps":[{"action":"check_focus","args":{"filter":"pending"}}]}""",
                headers = mapOf("CF-Ray" to "99abc123-BOM")
            )
        }
        val gw = AuremAiGateway(
            authEnvelopeProvider = { fakeAuthEnvelope() to "" },
            httpExecutor = mockHttp
        )

        val res = gw.requestPlan(
            command = "Check pending FOCUS",
            cloudConsent = true,
            contextHintJson = """{"activeMode":"offers","lastSection":"focus","stockCost":123,"secretToken":"nope"}""",
            corrId = "ai_test_1"
        )
        assertTrue(res.ok)
        assertEquals(1, res.steps.size)
        assertEquals("check_focus", res.steps[0].getString("action"))
        assertEquals("99abc123-BOM", res.cfRay)
        assertEquals("ai_test_1", res.diagRefId)
        assertEquals(1, mockHttp.postCalls)

        val sent = JSONObject(mockHttp.lastBody)
        val keys = sent.keys().asSequence().toSet()
        assertEquals("Worker /v1/plan accepts strictly auth, command, cloudConsent", setOf("auth", "command", "cloudConsent"), keys)
        assertFalse("Must NOT send unsupported top-level context field", sent.has("context"))
        assertTrue(sent.getBoolean("cloudConsent"))
        assertEquals("Check pending FOCUS", sent.getString("command"))
        assertNotNull(sent.getJSONObject("auth"))
        assertEquals("tok_test_123", sent.getJSONObject("auth").getString("clientSessionToken"))
    }

    @Test
    fun rejectsUnknownActionsAndCapsStepsAtFive() {
        val badAction = AuremAiGateway.parseAndValidatePlanBody(
            200,
            """{"ok":true,"steps":[{"action":"exec_js","args":{"code":"alert(1)"}}]}"""
        )
        assertFalse(badAction.ok)
        assertEquals("UNSUPPORTED_ACTION", badAction.errorCode)

        val sevenStepsJson = (1..7).joinToString(",") { """{"action":"open_notebook","args":{}}""" }
        val capped = AuremAiGateway.parseAndValidatePlanBody(200, """{"ok":true,"steps":[$sevenStepsJson]}""")
        assertTrue(capped.ok)
        assertEquals(5, capped.steps.size)
    }

    @Test
    fun httpErrorStatusesDoNotRetryBlindlyAndIncludeDiagRef() {
        val codes = listOf(400, 401, 403, 429, 502, 503)
        for (code in codes) {
            val mockHttp = MockHttpExecutor { _, _ ->
                AuremAiGateway.HttpResult(
                    code = code,
                    body = """{"error":"err_$code"}""",
                    headers = mapOf("cf-ray" to "ray-$code")
                )
            }
            val gw = AuremAiGateway(
                authEnvelopeProvider = { fakeAuthEnvelope() to "" },
                httpExecutor = mockHttp
            )
            val res = gw.requestPlan("check focus", cloudConsent = true, corrId = "ref_$code")
            assertFalse("HTTP $code should fail", res.ok)
            assertEquals("HTTP $code must never retry blindly", 1, mockHttp.postCalls)
            assertEquals(code, res.httpCode)
            assertEquals("ray-$code", res.cfRay)
            assertEquals("ref_$code", res.diagRefId)
            assertTrue("Error message must include diagnostic ref ID", res.errorMessage.contains("ref_$code"))
        }

        val offlineHttp = MockHttpExecutor { _, _ -> AuremAiGateway.HttpResult(0, "", UnknownHostException("offline")) }
        val offlineGw = AuremAiGateway(
            authEnvelopeProvider = { fakeAuthEnvelope() to "" },
            httpExecutor = offlineHttp
        )
        val offlineRes = offlineGw.requestPlan("check focus", cloudConsent = true)
        assertFalse(offlineRes.ok)
        assertEquals("NETWORK_ERROR", offlineRes.errorCode)
        assertEquals(1, offlineHttp.postCalls)
    }

    @Test
    fun voiceSessionGuardPreventsTtsSelfTriggerLoop() {
        val guard = VoiceSessionGuard()
        assertTrue(guard.canStartListening())
        assertTrue(guard.onStartListening())
        assertTrue(guard.isListening)

        val stopped = guard.onBeforeSpeak()
        assertTrue(stopped)
        assertFalse(guard.isListening)
        assertTrue(guard.isSpeaking)
        assertFalse(guard.canStartListening())
        assertFalse(guard.onStartListening())

        guard.onSpeechDone()
        assertFalse(guard.isSpeaking)
        assertTrue(guard.canStartListening())

        guard.muted = true
        assertFalse(guard.canSpeak("Hello"))
        assertEquals(0.6f, guard.clampSpeechRate(0.1f), 0.001f)
        assertEquals(1.8f, guard.clampSpeechRate(4.0f), 0.001f)
        assertEquals("gu-IN", guard.normalizeLanguageTag("gu"))
        assertEquals("hi-IN", guard.normalizeLanguageTag("hindi"))
        assertEquals("en-IN", guard.normalizeLanguageTag("en"))
    }
}
