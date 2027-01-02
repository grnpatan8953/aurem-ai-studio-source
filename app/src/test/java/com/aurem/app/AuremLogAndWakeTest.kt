package com.aurem.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.util.TimeZone
import kotlin.random.Random

class AuremLogAndWakeTest {

    @Test
    fun sanitizerRedactsSecretsTokensEmailsAndBase64() {
        val raw = """Authorization: Bearer abc.def.ghi clientSessionToken="tok_secret_99" api_key=AIzaSyAbCdEfGhIjKlMnOpQrStUvWx email=mahir.store@example.com img=data:image/jpeg;base64,AAAA1234 jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.abcdef123456"""
        val out = AuremLogSanitizer.redact(raw)
        assertFalse(out.contains("abc.def.ghi"))
        assertFalse(out.contains("tok_secret_99"))
        assertFalse(out.contains("AIzaSyAbCdEfGhIjKlMnOpQrStUvWx"))
        assertFalse(out.contains("mahir.store@example.com"))
        assertFalse(out.contains("AAAA1234"))
        assertFalse(out.contains("eyJhbGciOiJIUzI1NiJ9"))
        assertTrue(out.contains("[REDACTED]"))
        assertTrue(out.contains("[DATA_URL_REDACTED]"))
        assertTrue(out.contains("[JWT_REDACTED]"))

        val iso = AuremLogSanitizer.formatIsoWithTimezone(0L, TimeZone.getTimeZone("Asia/Kolkata"))
        assertTrue("Expected timezone offset in ISO timestamp: $iso", iso.contains("+05:30"))
    }

    @Test
    fun logRecorderLifecycleStopsAfterEndAndRecoversAfterCrash() {
        val dir = Files.createTempDirectory("aurem_log_test").toFile()
        try {
            val rec = AuremLogRecorder(dir, maxEvents = 8, maxBytes = 64_000, appVersion = "1.2.0")
            assertFalse(rec.isRecording())
            rec.record("INFO", "JS", "ignored", "before_start")
            rec.flushBlocking()
            assertEquals(0, rec.getStateJsonObject().getInt("eventCount"))

            val started = rec.startSession("""{"stockLoaded":true,"token":"secret999"}""")
            assertTrue(started.getBoolean("recording"))
            rec.record("INFO", "JS", "ai_ui", "submit", corrId = "c1", durationMs = 12, result = "ok", detail = "check focus")
            rec.record("ERROR", "KT", "gateway", "post_plan", corrId = "c1", result = "failed", errorCode = "HTTP_400", detail = "Bad request")
            rec.flushBlocking()

            val lastErr = rec.getLastErrorFormatted()
            assertTrue(lastErr.contains("HTTP_400"))
            assertTrue(lastErr.contains("corr=c1"))

            // End recording stops further writes
            rec.endSession()
            assertFalse(rec.isRecording())
            val countAfterEnd = rec.getStateJsonObject().getInt("eventCount")
            rec.record("INFO", "JS", "after_end", "should_ignore")
            rec.flushBlocking()
            assertEquals(countAfterEnd, rec.getStateJsonObject().getInt("eventCount"))

            val formatted = rec.getFormattedLog()
            assertFalse("Snapshot secret must be redacted", formatted.contains("secret999"))
            assertTrue(formatted.contains("session_started"))
            assertTrue(formatted.contains("session_ended"))
            assertTrue(formatted.contains("corr=c1"))

            // Simulate interrupted session recovery on restart
            val recCrash = AuremLogRecorder(dir, maxEvents = 5, maxBytes = 64_000, appVersion = "1.2.0")
            recCrash.startSession("")
            recCrash.record("INFO", "JS", "op", "step1")
            recCrash.record("INFO", "JS", "op", "step2")
            recCrash.record("INFO", "JS", "op", "step3")
            recCrash.record("INFO", "JS", "op", "step4")
            recCrash.record("INFO", "JS", "op", "step5") // triggers truncation
            recCrash.recordCrashSync("main", RuntimeException("boom"))
            recCrash.flushBlocking()

            val recovered = AuremLogRecorder(dir, maxEvents = 5, maxBytes = 64_000, appVersion = "1.2.0")
            val rState = recovered.getStateJsonObject()
            assertFalse(rState.getBoolean("recording"))
            assertTrue(rState.getBoolean("recovered"))
            assertTrue(rState.getBoolean("truncated"))
            assertTrue(recovered.getFormattedLog().contains("INTERRUPTED_SESSION"))
            assertTrue(recovered.getFormattedLog().contains("log_truncated"))

            recovered.clearSession()
            assertFalse(recovered.getStateJsonObject().getBoolean("hasLog"))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun wakeWordStateMachineEnforcesForegroundMicOwnershipAndCancel() {
        val sm = AuremWakeWordStateMachine()
        sm.heyAuremEnabled = true
        sm.permissionGranted = true
        sm.modelReady = true
        sm.foreground = true
        sm.authorized = true

        assertEquals(AuremVoiceState.STANDBY, sm.syncStandby())
        assertTrue(sm.shouldWakeWordOwnMic())
        assertFalse(sm.shouldRecognizerOwnMic())

        // Wake detected transfers ownership away from standby KWS
        assertTrue(sm.onWakeDetected())
        assertFalse(sm.shouldWakeWordOwnMic())
        assertTrue(sm.onGreetingStarted())
        assertFalse("Must block SpeechRecognizer while greeting is speaking", sm.onStartListening())

        // After greeting finishes, SpeechRecognizer owns mic exclusively
        sm.onSpeakingStarted()
        assertFalse(sm.onStartListening())
        sm.returnToStandby()
        assertTrue(sm.onStartListening())
        assertTrue(sm.shouldRecognizerOwnMic())
        assertFalse(sm.shouldWakeWordOwnMic())

        // Follow-up window activates and expires cleanly back to standby
        sm.onProcessingStarted()
        sm.onSpeakingStarted()
        val fu = sm.onResponseFinished(needsClarification = false, nowMs = 1000L)
        assertEquals(AuremVoiceState.FOLLOW_UP, fu)
        assertEquals(AuremVoiceState.FOLLOW_UP, sm.onFollowUpExpired(nowMs = 2000L))
        assertEquals(AuremVoiceState.STANDBY, sm.onFollowUpExpired(nowMs = 9000L))

        // Backgrounding and revocation immediately disable mic ownership
        sm.onBackgrounded()
        assertEquals(AuremVoiceState.DISABLED, sm.state)
        assertFalse(sm.shouldWakeWordOwnMic())
        sm.onForegroundResumed()
        assertEquals(AuremVoiceState.STANDBY, sm.state)
        sm.onAccessRevoked()
        assertEquals(AuremVoiceState.DISABLED, sm.state)
        assertFalse(sm.canEnterStandby())

        // Cancel phrases across EN / HI / GU
        assertTrue(AuremWakeWordStateMachine.isCancelCommand("Stop"))
        assertTrue(AuremWakeWordStateMachine.isCancelCommand("cancel."))
        assertTrue(AuremWakeWordStateMachine.isCancelCommand("ruko"))
        assertTrue(AuremWakeWordStateMachine.isCancelCommand("બંધ કરો"))
        assertFalse(AuremWakeWordStateMachine.isCancelCommand("check pending focus"))
    }

    @Test
    fun greetingPickerShufflesWithoutRepeatingAcrossEnHiGu() {
        val picker = AuremGreetingPicker(Random(42))

        for ((lang, pool) in listOf(
            "en-IN" to AuremGreetingPicker.EN_GREETINGS,
            "hi-IN" to AuremGreetingPicker.HI_GREETINGS,
            "gu-IN" to AuremGreetingPicker.GU_GREETINGS
        )) {
            assertEquals("", picker.nextGreeting(lang, GreetingMode.SOUND_ONLY))
            assertEquals(pool.first(), picker.nextGreeting(lang, GreetingMode.FIXED))

            val firstCycle = (0 until pool.size).map { picker.nextGreeting(lang, GreetingMode.RANDOM) }
            assertEquals("Full pool should be covered before refill for $lang", pool.toSet(), firstCycle.toSet())
            val nextAfterRefill = picker.nextGreeting(lang, GreetingMode.RANDOM)
            assertNotEquals("Must not repeat consecutive greeting on bag refill for $lang", firstCycle.last(), nextAfterRefill)
        }
    }

    @Test
    fun bundledSherpaKeywordsMatchTokensDictionary() {
        val dir = File("src/main/assets/sherpa_kws")
        assertTrue("Missing sherpa_kws asset dir", dir.isDirectory)
        val tokens = File(dir, "tokens.txt").readLines()
            .mapNotNull { it.trim().split(Regex("\\s+")).firstOrNull()?.takeIf { t -> t.isNotEmpty() } }
            .toSet()
        val kwLines = File(dir, "keywords.txt").readLines()
            .map { it.trim() }
            .filter { it.isNotEmpty() && !it.startsWith("#") }
        assertTrue("Expected at least 1 keyword line", kwLines.isNotEmpty())
        for (line in kwLines) {
            val parts = line.split(Regex("\\s+")).filter { !it.startsWith("@") && !it.startsWith(":") && !it.startsWith("#") }
            assertTrue("Keyword line has no tokens: $line", parts.isNotEmpty())
            for (tok in parts) {
                assertTrue("Token '$tok' from '$line' missing in tokens.txt", tok in tokens)
            }
        }
    }
}
