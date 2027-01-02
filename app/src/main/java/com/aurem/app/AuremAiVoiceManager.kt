package com.aurem.app

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import org.json.JSONObject
import java.util.Locale
import java.util.UUID

/**
 * Pure voice-state coordinator shared with JVM unit tests to prevent TTS self-trigger loops.
 */
class VoiceSessionGuard {
    @Volatile var isListening: Boolean = false
        private set
    @Volatile var isSpeaking: Boolean = false
        private set
    @Volatile var muted: Boolean = false
    @Volatile var languageTag: String = "en-IN"
    @Volatile var speechRate: Float = 1.0f

    fun canStartListening(): Boolean = !isSpeaking

    fun onStartListening(): Boolean {
        if (isSpeaking) return false
        isListening = true
        return true
    }

    fun onStopListening() {
        isListening = false
    }

    fun canSpeak(text: String): Boolean {
        return !muted && text.trim().isNotEmpty()
    }

    fun onBeforeSpeak(): Boolean {
        val shouldStopListen = isListening
        isListening = false
        isSpeaking = true
        return shouldStopListen
    }

    fun onSpeechDone() {
        isSpeaking = false
    }

    fun clampSpeechRate(raw: Float): Float {
        if (!raw.isFinite()) return 1.0f
        return raw.coerceIn(0.6f, 1.8f)
    }

    fun normalizeLanguageTag(raw: String): String {
        return when (raw.trim().lowercase()) {
            "hi", "hi-in", "hindi" -> "hi-IN"
            "gu", "gu-in", "gujarati" -> "gu-IN"
            else -> "en-IN"
        }
    }

    fun toJson(availableRecognizer: Boolean, ttsReady: Boolean): String = JSONObject().apply {
        put("listening", isListening)
        put("speaking", isSpeaking)
        put("muted", muted)
        put("language", languageTag)
        put("speechRate", speechRate.toDouble())
        put("speechAvailable", availableRecognizer)
        put("ttsReady", ttsReady)
    }.toString()
}

/**
 * Native Android voice manager for AUREM AI.
 * - Tap-to-speak SpeechRecognizer (NO wake word, NO always-on background listening)
 * - Smart TextToSpeech with mute/unmute, language (EN/HI/GU), speed, interrupt/stop
 * - Prevents TTS self-capture loop by stopping recognizer before speaking and blocking
 *   startListening while TTS utterance is active.
 * - Full lifecycle cleanup in pause() / shutdown().
 */
class AuremAiVoiceManager(
    private val context: Context,
    private val onEvent: (event: String, payloadJson: String) -> Unit
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val prefs by lazy { context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE) }
    private val guard = VoiceSessionGuard()

    private var speechRecognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    @Volatile private var ttsReady = false
    @Volatile private var ttsFailed = false

    init {
        guard.muted = prefs.getBoolean(KEY_MUTED, false)
        guard.languageTag = guard.normalizeLanguageTag(prefs.getString(KEY_LANG, "en-IN") ?: "en-IN")
        guard.speechRate = guard.clampSpeechRate(prefs.getFloat(KEY_RATE, 1.0f))
    }

    private fun ensureTtsInitialized(onReady: (() -> Unit)? = null) {
        if (ttsReady) {
            onReady?.invoke()
            return
        }
        if (tts != null || ttsFailed) return
        mainHandler.post {
            try {
                tts = TextToSpeech(context.applicationContext) { status ->
                    if (status == TextToSpeech.SUCCESS) {
                        ttsReady = true
                        applyTtsConfig()
                        tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                            override fun onStart(utteranceId: String?) {
                                emitState("tts_start")
                            }

                            override fun onDone(utteranceId: String?) {
                                guard.onSpeechDone()
                                emitState("tts_done")
                            }

                            @Deprecated("Deprecated in Java")
                            override fun onError(utteranceId: String?) {
                                guard.onSpeechDone()
                                emitState("tts_error")
                            }

                            override fun onError(utteranceId: String?, errorCode: Int) {
                                guard.onSpeechDone()
                                emitState("tts_error")
                            }
                        })
                        onReady?.invoke()
                    } else {
                        ttsFailed = true
                    }
                    emitState("voice_state")
                }
            } catch (_: Exception) {
                ttsFailed = true
            }
        }
    }

    private fun applyTtsConfig() {
        val engine = tts ?: return
        if (!ttsReady) return
        val locale = Locale.forLanguageTag(guard.languageTag)
        val res = try { engine.setLanguage(locale) } catch (_: Exception) { TextToSpeech.LANG_NOT_SUPPORTED }
        if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
            // Best-effort fallback to Indian English or default locale
            try {
                val fb = engine.setLanguage(Locale.forLanguageTag("en-IN"))
                if (fb == TextToSpeech.LANG_MISSING_DATA || fb == TextToSpeech.LANG_NOT_SUPPORTED) {
                    engine.setLanguage(Locale.US)
                }
            } catch (_: Exception) {}
        }
        try { engine.setSpeechRate(guard.speechRate) } catch (_: Exception) {}
    }

    fun getStateJson(): String {
        val avail = try { SpeechRecognizer.isRecognitionAvailable(context) } catch (_: Exception) { false }
        return guard.toJson(avail, ttsReady)
    }

    fun setConfig(muted: Boolean, languageTag: String, speechRate: Float): String {
        guard.muted = muted
        guard.languageTag = guard.normalizeLanguageTag(languageTag)
        guard.speechRate = guard.clampSpeechRate(speechRate)
        prefs.edit()
            .putBoolean(KEY_MUTED, guard.muted)
            .putString(KEY_LANG, guard.languageTag)
            .putFloat(KEY_RATE, guard.speechRate)
            .apply()
        if (muted && guard.isSpeaking) {
            stopSpeaking()
        }
        applyTtsConfig()
        val json = getStateJson()
        emitEvent("voice_state", json)
        return json
    }

    fun startListening(languageOverride: String = "") {
        mainHandler.post {
            if (!SpeechRecognizer.isRecognitionAvailable(context)) {
                emitEvent("voice_error", errorJson("Speech recognition is not available on this device. You can type your command."))
                return@post
            }
            // Interrupt TTS first so we never capture our own voice output
            if (guard.isSpeaking) {
                stopSpeakingInternal()
            }
            if (!guard.onStartListening()) {
                return@post
            }
            val lang = if (languageOverride.isNotBlank()) guard.normalizeLanguageTag(languageOverride) else guard.languageTag
            try {
                destroyRecognizerInternal()
                val rec = SpeechRecognizer.createSpeechRecognizer(context)
                speechRecognizer = rec
                rec.setRecognitionListener(object : RecognitionListener {
                    override fun onReadyForSpeech(params: Bundle?) {
                        emitEvent("voice_listening", getStateJson())
                    }
                    override fun onBeginningOfSpeech() {}
                    override fun onRmsChanged(rmsdB: Float) {}
                    override fun onBufferReceived(buffer: ByteArray?) {}
                    override fun onEndOfSpeech() {
                        emitEvent("voice_processing", getStateJson())
                    }
                    override fun onError(error: Int) {
                        guard.onStopListening()
                        destroyRecognizerInternal()
                        val msg = mapRecognizerError(error)
                        emitEvent("voice_error", errorJson(msg, error))
                        emitState("voice_state")
                    }
                    override fun onResults(results: Bundle?) {
                        guard.onStopListening()
                        val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        val text = list?.firstOrNull()?.trim().orEmpty()
                        destroyRecognizerInternal()
                        if (text.isNotEmpty()) {
                            val payload = JSONObject().put("text", text).put("isFinal", true).toString()
                            emitEvent("voice_result", payload)
                        } else {
                            emitEvent("voice_error", errorJson("No speech detected. Tap Mic and try again."))
                        }
                        emitState("voice_state")
                    }
                    override fun onPartialResults(partialResults: Bundle?) {
                        val list = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        val text = list?.firstOrNull()?.trim().orEmpty()
                        if (text.isNotEmpty()) {
                            val payload = JSONObject().put("text", text).put("isFinal", false).toString()
                            emitEvent("voice_partial", payload)
                        }
                    }
                    override fun onEvent(eventType: Int, params: Bundle?) {}
                })

                val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, lang)
                    putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                }
                rec.startListening(intent)
                emitState("voice_state")
            } catch (e: Exception) {
                guard.onStopListening()
                destroyRecognizerInternal()
                emitEvent("voice_error", errorJson(e.localizedMessage ?: "Could not start voice input."))
                emitState("voice_state")
            }
        }
    }

    fun stopListening() {
        mainHandler.post {
            guard.onStopListening()
            try { speechRecognizer?.stopListening() } catch (_: Exception) {}
            destroyRecognizerInternal()
            emitState("voice_state")
        }
    }

    fun speak(text: String) {
        val clean = text.trim().take(280)
        if (!guard.canSpeak(clean)) return
        mainHandler.post {
            val needStopListen = guard.onBeforeSpeak()
            if (needStopListen) {
                destroyRecognizerInternal()
            }
            ensureTtsInitialized {
                if (guard.muted) {
                    guard.onSpeechDone()
                    emitState("voice_state")
                    return@ensureTtsInitialized
                }
                try {
                    applyTtsConfig()
                    val uttId = "aurem_ai_${UUID.randomUUID()}"
                    val res = tts?.speak(clean, TextToSpeech.QUEUE_FLUSH, null, uttId)
                    if (res != TextToSpeech.SUCCESS) {
                        guard.onSpeechDone()
                    }
                } catch (_: Exception) {
                    guard.onSpeechDone()
                }
                emitState("voice_state")
            }
        }
    }

    fun stopSpeaking() {
        mainHandler.post {
            stopSpeakingInternal()
            emitState("voice_state")
        }
    }

    private fun stopSpeakingInternal() {
        guard.onSpeechDone()
        try { tts?.stop() } catch (_: Exception) {}
    }

    private fun destroyRecognizerInternal() {
        val rec = speechRecognizer
        speechRecognizer = null
        if (rec != null) {
            try { rec.cancel() } catch (_: Exception) {}
            try { rec.destroy() } catch (_: Exception) {}
        }
    }

    fun onPause() {
        mainHandler.post {
            guard.onStopListening()
            destroyRecognizerInternal()
            stopSpeakingInternal()
        }
    }

    fun shutdown() {
        mainHandler.post {
            guard.onStopListening()
            destroyRecognizerInternal()
            stopSpeakingInternal()
            try { tts?.shutdown() } catch (_: Exception) {}
            tts = null
            ttsReady = false
        }
    }

    private fun emitState(event: String) {
        emitEvent(event, getStateJson())
    }

    private fun emitEvent(event: String, payloadJson: String) {
        onEvent(event, payloadJson)
    }

    private fun errorJson(message: String, code: Int = -1): String = JSONObject()
        .put("message", message)
        .put("code", code)
        .toString()

    private fun mapRecognizerError(code: Int): String = when (code) {
        SpeechRecognizer.ERROR_AUDIO -> "Microphone audio error. Please try again."
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Microphone permission required for voice input."
        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Voice recognition needs internet on this device. You can type your command."
        SpeechRecognizer.ERROR_NO_MATCH -> "Could not hear a clear command. Try again or type it."
        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Listening timed out. Tap Mic to speak again."
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "Voice recognizer is busy. Wait a moment and retry."
        SpeechRecognizer.ERROR_SERVER -> "Speech service unavailable. You can type your command."
        else -> "Voice input stopped (code $code). You can type your command."
    }

    companion object {
        private const val PREFS_NAME = "aurem_ai_voice_prefs"
        private const val KEY_MUTED = "muted"
        private const val KEY_LANG = "language_tag"
        private const val KEY_RATE = "speech_rate"
    }
}
