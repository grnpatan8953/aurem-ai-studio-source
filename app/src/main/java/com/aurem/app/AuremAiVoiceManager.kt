package com.aurem.app

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.core.content.ContextCompat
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
 * Coordinated native Android voice manager for AUREM AI.
 * - Tap-to-speak SpeechRecognizer + Smart TextToSpeech (EN/HI/GU)
 * - Genuine offline foreground-only "HEY AUREM" wake-word via Sherpa-ONNX KWS
 * - Randomized non-repeating greetings (Random / Fixed / Sound Only)
 * - Follow-up conversation window & cancellation ("stop" / "cancel")
 * - Single microphone owner: KWS AudioRecord is stopped & released BEFORE SpeechRecognizer starts
 * - Blocks TTS self-trigger loops & handles audio focus interruptions / backgrounding / revocation
 */
class AuremAiVoiceManager(
    private val context: Context,
    private val onEvent: (event: String, payloadJson: String) -> Unit,
    private val logger: (level: String, module: String, op: String, result: String, errorCode: String, detail: String) -> Unit = { _, _, _, _, _, _ -> }
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val prefs by lazy { context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE) }
    private val guard = VoiceSessionGuard()
    private val wakeSm = AuremWakeWordStateMachine()
    private val greetingPicker = AuremGreetingPicker()
    private val audioManager by lazy { context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager }

    private var speechRecognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    private var wakeEngine: AuremWakeWordEngine? = null
    private var focusRequest: AudioFocusRequest? = null
    private var followUpRunnable: Runnable? = null
    private var pendingAfterTts: (() -> Unit)? = null
    private var handsFreeSessionActive = false

    @Volatile private var ttsReady = false
    @Volatile private var ttsFailed = false
    @Volatile private var activeTtsUtteranceId = ""

    private val audioFocusListener = AudioManager.OnAudioFocusChangeListener { change ->
        if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            logger("INFO", "voice", "audio_focus_lost", "paused", "FOCUS_$change", "Suspending mic for call/interruption")
            cancelActiveInteraction(returnToStandby = false)
        }
    }

    init {
        guard.muted = prefs.getBoolean(KEY_MUTED, false)
        guard.languageTag = guard.normalizeLanguageTag(prefs.getString(KEY_LANG, "en-IN") ?: "en-IN")
        guard.speechRate = guard.clampSpeechRate(prefs.getFloat(KEY_RATE, 1.0f))
        wakeSm.heyAuremEnabled = prefs.getBoolean(KEY_HEY_AUREM, false)
        wakeSm.activationSoundEnabled = prefs.getBoolean(KEY_ACTIVATION_SOUND, true)
        wakeSm.greetingMode = GreetingMode.fromWire(prefs.getString(KEY_GREETING_MODE, "random"))
        wakeSm.followUpEnabled = prefs.getBoolean(KEY_FOLLOW_UP, true)
        wakeSm.smartVoiceEnabled = prefs.getBoolean(KEY_SMART_VOICE, true)
        wakeSm.permissionGranted = hasMicPermission()
    }

    private fun hasMicPermission(): Boolean = try {
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    } catch (_: Exception) {
        false
    }

    private fun ensureWakeEngine(): AuremWakeWordEngine {
        val existing = wakeEngine
        if (existing != null) return existing
        val eng = AuremWakeWordEngine(
            context = context.applicationContext,
            onWakeDetected = { kw -> handleWakeDetected(kw) },
            onError = { code, msg ->
                mainHandler.post {
                    wakeSm.onError()
                    logger("ERROR", "wake_word", "runtime_error", "failed", code, msg)
                    emitEvent("wake_error", errorJson(msg))
                    emitState("voice_state")
                }
            },
            logger = { lvl, op, res, err, det -> logger(lvl, "wake_word", op, res, err, det) }
        )
        wakeEngine = eng
        return eng
    }

    private fun ensureTtsInitialized(onReady: (() -> Unit)? = null) {
        if (ttsReady) {
            onReady?.invoke()
            return
        }
        if (tts != null || ttsFailed) {
            if (ttsFailed) onReady?.invoke()
            return
        }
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
                                handleTtsFinished(utteranceId, isError = false)
                            }

                            @Deprecated("Deprecated in Java")
                            override fun onError(utteranceId: String?) {
                                handleTtsFinished(utteranceId, isError = true)
                            }

                            override fun onError(utteranceId: String?, errorCode: Int) {
                                handleTtsFinished(utteranceId, isError = true)
                            }
                        })
                        onReady?.invoke()
                    } else {
                        ttsFailed = true
                        logger("WARN", "tts", "init", "failed", "TTS_STATUS_$status", "TextToSpeech unavailable")
                        onReady?.invoke()
                    }
                    emitState("voice_state")
                }
            } catch (e: Exception) {
                ttsFailed = true
                logger("ERROR", "tts", "init", "failed", e.javaClass.simpleName, e.message.orEmpty())
                onReady?.invoke()
            }
        }
    }

    private fun handleTtsFinished(utteranceId: String?, isError: Boolean) {
        mainHandler.post {
            if (utteranceId != null && activeTtsUtteranceId.isNotEmpty() && utteranceId != activeTtsUtteranceId) {
                return@post
            }
            activeTtsUtteranceId = ""
            guard.onSpeechDone()
            val after = pendingAfterTts
            pendingAfterTts = null
            emitState(if (isError) "tts_error" else "tts_done")
            if (after != null) {
                after.invoke()
            } else if (handsFreeSessionActive && wakeSm.state == AuremVoiceState.SPEAKING) {
                enterPostResponseState(needsClarification = false)
            }
        }
    }

    private fun applyTtsConfig() {
        val engine = tts ?: return
        if (!ttsReady) return
        val locale = Locale.forLanguageTag(guard.languageTag)
        val res = try { engine.setLanguage(locale) } catch (_: Exception) { TextToSpeech.LANG_NOT_SUPPORTED }
        if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
            try {
                val fb = engine.setLanguage(Locale.forLanguageTag("en-IN"))
                if (fb == TextToSpeech.LANG_MISSING_DATA || fb == TextToSpeech.LANG_NOT_SUPPORTED) {
                    engine.setLanguage(Locale.US)
                }
            } catch (_: Exception) {}
        }
        try { engine.setSpeechRate(guard.speechRate) } catch (_: Exception) {}
    }

    private fun requestAudioFocus() {
        val am = audioManager ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANT)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build()
                    )
                    .setOnAudioFocusChangeListener(audioFocusListener)
                    .build()
                focusRequest = req
                am.requestAudioFocus(req)
            } else {
                @Suppress("DEPRECATION")
                am.requestAudioFocus(audioFocusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            }
        } catch (_: Exception) {}
    }

    private fun abandonAudioFocus() {
        val am = audioManager ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                focusRequest?.let { am.abandonAudioFocusRequest(it) }
                focusRequest = null
            } else {
                @Suppress("DEPRECATION")
                am.abandonAudioFocus(audioFocusListener)
            }
        } catch (_: Exception) {}
    }

    private fun cancelFollowUpTimer() {
        followUpRunnable?.let { mainHandler.removeCallbacks(it) }
        followUpRunnable = null
    }

    fun getStateJson(): String {
        val avail = try { SpeechRecognizer.isRecognitionAvailable(context) } catch (_: Exception) { false }
        val wakeDiag = wakeEngine?.getDiagnosticStatus() ?: JSONObject()
            .put("engine", "sherpa-onnx-kws")
            .put("model", "zipformer-gigaspeech-3.3M-int8")
            .put("license", "Apache-2.0")
            .put("assetsPresent", checkWakeAssetsPresent())
            .put("modelReady", false)
            .put("running", false)
            .put("initError", "")
        return JSONObject(guard.toJson(avail, ttsReady)).apply {
            put("wakeState", wakeSm.state.name)
            put("heyAuremEnabled", wakeSm.heyAuremEnabled)
            put("activationSoundEnabled", wakeSm.activationSoundEnabled)
            put("greetingMode", wakeSm.greetingMode.wireValue)
            put("followUpEnabled", wakeSm.followUpEnabled)
            put("smartVoiceEnabled", wakeSm.smartVoiceEnabled)
            put("micPermissionGranted", hasMicPermission())
            put("handsFreeActive", handsFreeSessionActive)
            put("wakeDiagnostic", wakeDiag)
        }.toString()
    }

    private fun checkWakeAssetsPresent(): Boolean = try {
        val list = context.assets.list(AuremWakeWordEngine.ASSET_DIR)?.toSet() ?: emptySet()
        list.contains("encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx") &&
            list.contains("decoder-epoch-12-avg-2-chunk-16-left-64.onnx") &&
            list.contains("joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx") &&
            list.contains("tokens.txt") &&
            list.contains("keywords.txt")
    } catch (_: Exception) {
        false
    }

    fun setAuthorizationState(authorized: Boolean) {
        mainHandler.post {
            wakeSm.authorized = authorized
            if (!authorized) {
                cancelActiveInteraction(returnToStandby = false)
                wakeSm.onAccessRevoked()
                wakeEngine?.stopStandbyBlocking()
                emitState("voice_state")
            } else {
                syncStandbyState()
            }
        }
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

    fun setWakeSettings(jsonRaw: String): String {
        try {
            val j = JSONObject(jsonRaw)
            if (j.has("heyAuremEnabled")) wakeSm.heyAuremEnabled = j.optBoolean("heyAuremEnabled", false)
            if (j.has("activationSoundEnabled")) wakeSm.activationSoundEnabled = j.optBoolean("activationSoundEnabled", true)
            if (j.has("greetingMode")) wakeSm.greetingMode = GreetingMode.fromWire(j.optString("greetingMode", "random"))
            if (j.has("followUpEnabled")) wakeSm.followUpEnabled = j.optBoolean("followUpEnabled", true)
            if (j.has("smartVoiceEnabled")) wakeSm.smartVoiceEnabled = j.optBoolean("smartVoiceEnabled", true)
            if (j.has("muted")) guard.muted = j.optBoolean("muted", guard.muted)
            if (j.has("language")) guard.languageTag = guard.normalizeLanguageTag(j.optString("language", guard.languageTag))
            if (j.has("speechRate")) guard.speechRate = guard.clampSpeechRate(j.optDouble("speechRate", guard.speechRate.toDouble()).toFloat())

            prefs.edit()
                .putBoolean(KEY_HEY_AUREM, wakeSm.heyAuremEnabled)
                .putBoolean(KEY_ACTIVATION_SOUND, wakeSm.activationSoundEnabled)
                .putString(KEY_GREETING_MODE, wakeSm.greetingMode.wireValue)
                .putBoolean(KEY_FOLLOW_UP, wakeSm.followUpEnabled)
                .putBoolean(KEY_SMART_VOICE, wakeSm.smartVoiceEnabled)
                .putBoolean(KEY_MUTED, guard.muted)
                .putString(KEY_LANG, guard.languageTag)
                .putFloat(KEY_RATE, guard.speechRate)
                .apply()

            if (guard.muted && guard.isSpeaking) stopSpeakingInternal()
            applyTtsConfig()
            logger("INFO", "voice", "settings_updated", "ok", "", "heyAurem=${wakeSm.heyAuremEnabled} mode=${wakeSm.greetingMode.wireValue} lang=${guard.languageTag}")
            syncStandbyState()
        } catch (e: Exception) {
            logger("ERROR", "voice", "settings_updated", "failed", e.javaClass.simpleName, e.message.orEmpty())
        }
        val state = getStateJson()
        emitEvent("voice_state", state)
        return state
    }

    fun syncStandbyState() {
        mainHandler.post {
            wakeSm.permissionGranted = hasMicPermission()
            if (!wakeSm.heyAuremEnabled || !wakeSm.foreground || !wakeSm.authorized || !wakeSm.permissionGranted) {
                wakeEngine?.stopStandbyBlocking()
                wakeSm.syncStandby()
                emitState("voice_state")
                return@post
            }
            if (handsFreeSessionActive || guard.isListening || guard.isSpeaking) return@post
            val eng = ensureWakeEngine()
            // Load ONNX model on a background thread so UI never blocks
            Thread({
                val ready = eng.ensureModelLoaded()
                mainHandler.post {
                    wakeSm.modelReady = ready
                    val next = wakeSm.syncStandby()
                    if (next == AuremVoiceState.STANDBY && !handsFreeSessionActive && !guard.isListening && !guard.isSpeaking) {
                        eng.startStandby()
                    }
                    emitState("voice_state")
                }
            }, "aurem-kws-init").apply { isDaemon = true }.start()
        }
    }

    private fun handleWakeDetected(keyword: String) {
        mainHandler.post {
            if (!wakeSm.foreground || !wakeSm.authorized || !hasMicPermission()) {
                wakeEngine?.stopStandbyBlocking()
                wakeSm.syncStandby()
                emitState("voice_state")
                return@post
            }
            // Guarantee AudioRecord is fully released before chime/TTS/SpeechRecognizer
            wakeEngine?.stopStandbyBlocking()
            if (!wakeSm.onWakeDetected()) return@post

            handsFreeSessionActive = true
            cancelFollowUpTimer()
            requestAudioFocus()
            emitEvent("wake_detected", JSONObject().put("keyword", keyword).put("state", wakeSm.state.name).toString())
            emitState("voice_state")

            val greetAfterChime: () -> Unit = {
                mainHandler.post {
                    if (!handsFreeSessionActive || !wakeSm.foreground) return@post
                    val greeting = greetingPicker.nextGreeting(guard.languageTag, wakeSm.greetingMode)
                    if (greeting.isEmpty() || guard.muted || !wakeSm.smartVoiceEnabled) {
                        startListeningInternal(languageOverride = "", fromHandsFree = true)
                    } else {
                        wakeSm.onGreetingStarted()
                        emitEvent("wake_greeting", JSONObject().put("text", greeting).put("state", wakeSm.state.name).toString())
                        emitState("voice_state")
                        speakInternal(greeting, bypassSmartToggle = true) {
                            if (handsFreeSessionActive && wakeSm.foreground) {
                                startListeningInternal(languageOverride = "", fromHandsFree = true)
                            }
                        }
                    }
                }
            }

            if (wakeSm.activationSoundEnabled) {
                ensureWakeEngine().playActivationChime(greetAfterChime)
            } else {
                greetAfterChime()
            }
        }
    }

    fun startListening(languageOverride: String = "") {
        mainHandler.post {
            cancelFollowUpTimer()
            // Release wake-word mic synchronously before SpeechRecognizer opens
            wakeEngine?.stopStandbyBlocking()
            startListeningInternal(languageOverride, fromHandsFree = handsFreeSessionActive)
        }
    }

    private fun startListeningInternal(languageOverride: String, fromHandsFree: Boolean) {
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            emitEvent("voice_error", errorJson("Speech recognition is not available on this device. You can type your command."))
            if (fromHandsFree) finishHandsFreeSession()
            return
        }
        // Interrupt TTS first so we never capture our own voice output
        if (guard.isSpeaking) {
            stopSpeakingInternal()
        }
        wakeSm.permissionGranted = hasMicPermission()
        if (!wakeSm.onStartListening() || !guard.onStartListening()) {
            return
        }
        val lang = if (languageOverride.isNotBlank()) guard.normalizeLanguageTag(languageOverride) else guard.languageTag
        logger("INFO", "voice", "stt_start", "ok", "", "lang=$lang handsFree=$fromHandsFree")
        try {
            destroyRecognizerInternal()
            val rec = SpeechRecognizer.createSpeechRecognizer(context)
            speechRecognizer = rec
            rec.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    emitEvent("voice_listening", getStateJson())
                }
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {
                    emitEvent("voice_rms", JSONObject().put("rms", rmsdB.toDouble()).toString())
                }
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {
                    wakeSm.onProcessingStarted()
                    emitEvent("voice_processing", getStateJson())
                }
                override fun onError(error: Int) {
                    guard.onStopListening()
                    destroyRecognizerInternal()
                    val msg = mapRecognizerError(error)
                    logger("WARN", "voice", "stt_error", "failed", "STT_$error", msg)
                    emitEvent("voice_error", errorJson(msg, error))
                    if (fromHandsFree) {
                        finishHandsFreeSession()
                    } else {
                        wakeSm.returnToStandby()
                        syncStandbyState()
                    }
                    emitState("voice_state")
                }
                override fun onResults(results: Bundle?) {
                    guard.onStopListening()
                    val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val text = list?.firstOrNull()?.trim().orEmpty()
                    destroyRecognizerInternal()
                    if (text.isNotEmpty()) {
                        logger("INFO", "voice", "stt_result", "ok", "", "len=${text.length} handsFree=$fromHandsFree")
                        if (fromHandsFree && AuremWakeWordStateMachine.isCancelCommand(text)) {
                            emitEvent("voice_cancelled", JSONObject().put("text", text).toString())
                            finishHandsFreeSession()
                            return
                        }
                        wakeSm.onProcessingStarted()
                        val payload = JSONObject()
                            .put("text", text)
                            .put("isFinal", true)
                            .put("autoSubmit", fromHandsFree)
                            .toString()
                        emitEvent("voice_result", payload)
                    } else {
                        emitEvent("voice_error", errorJson("No speech detected. Try again."))
                        if (fromHandsFree) finishHandsFreeSession()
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
            logger("ERROR", "voice", "stt_start", "failed", e.javaClass.simpleName, e.message.orEmpty())
            emitEvent("voice_error", errorJson(e.localizedMessage ?: "Could not start voice input."))
            if (fromHandsFree) finishHandsFreeSession() else emitState("voice_state")
        }
    }

    fun stopListening() {
        mainHandler.post {
            guard.onStopListening()
            try { speechRecognizer?.stopListening() } catch (_: Exception) {}
            destroyRecognizerInternal()
            if (!handsFreeSessionActive) {
                syncStandbyState()
            }
            emitState("voice_state")
        }
    }

    fun speak(text: String) {
        if (!wakeSm.smartVoiceEnabled) return
        speakInternal(text, bypassSmartToggle = false, after = null)
    }

    fun notifyCommandCompleted(summary: String, needsClarification: Boolean) {
        mainHandler.post {
            val shouldSpeak = wakeSm.smartVoiceEnabled && !guard.muted && summary.isNotBlank()
            if (!handsFreeSessionActive) {
                if (shouldSpeak) speakInternal(summary, bypassSmartToggle = true, after = null)
                return@post
            }
            if (shouldSpeak) {
                speakInternal(summary, bypassSmartToggle = true) {
                    enterPostResponseState(needsClarification)
                }
            } else {
                enterPostResponseState(needsClarification)
            }
        }
    }

    private fun enterPostResponseState(needsClarification: Boolean) {
        cancelFollowUpTimer()
        val next = wakeSm.onResponseFinished(needsClarification)
        emitState("voice_state")
        if (next == AuremVoiceState.FOLLOW_UP && wakeSm.foreground && wakeSm.authorized && hasMicPermission()) {
            // Brief pause so echo settles, then listen for natural follow-up without repeating "Hey AUREM"
            val r = Runnable {
                if (handsFreeSessionActive && wakeSm.state == AuremVoiceState.FOLLOW_UP && wakeSm.foreground) {
                    startListeningInternal(languageOverride = "", fromHandsFree = true)
                }
            }
            followUpRunnable = r
            mainHandler.postDelayed(r, if (needsClarification) 350L else 550L)
        } else {
            finishHandsFreeSession()
        }
    }

    fun finishHandsFreeSession() {
        mainHandler.post {
            cancelActiveInteraction(returnToStandby = true)
        }
    }

    private fun cancelActiveInteraction(returnToStandby: Boolean) {
        cancelFollowUpTimer()
        pendingAfterTts = null
        handsFreeSessionActive = false
        guard.onStopListening()
        destroyRecognizerInternal()
        stopSpeakingInternal()
        abandonAudioFocus()
        if (returnToStandby) {
            wakeSm.returnToStandby()
            syncStandbyState()
        } else {
            wakeEngine?.stopStandbyBlocking()
            wakeSm.syncStandby()
        }
        emitState("voice_state")
    }

    private fun speakInternal(text: String, bypassSmartToggle: Boolean, after: (() -> Unit)?) {
        val clean = text.trim().take(280)
        if ((!bypassSmartToggle && !wakeSm.smartVoiceEnabled) || !guard.canSpeak(clean)) {
            after?.invoke()
            return
        }
        mainHandler.post {
            cancelFollowUpTimer()
            wakeEngine?.stopStandbyBlocking()
            val needStopListen = guard.onBeforeSpeak()
            if (needStopListen) {
                destroyRecognizerInternal()
            }
            wakeSm.onSpeakingStarted()
            pendingAfterTts = after
            ensureTtsInitialized {
                if (guard.muted || ttsFailed) {
                    guard.onSpeechDone()
                    val cb = pendingAfterTts
                    pendingAfterTts = null
                    emitState("voice_state")
                    cb?.invoke()
                    return@ensureTtsInitialized
                }
                try {
                    applyTtsConfig()
                    val uttId = "aurem_ai_${UUID.randomUUID()}"
                    activeTtsUtteranceId = uttId
                    val res = tts?.speak(clean, TextToSpeech.QUEUE_FLUSH, null, uttId)
                    if (res != TextToSpeech.SUCCESS) {
                        activeTtsUtteranceId = ""
                        guard.onSpeechDone()
                        val cb = pendingAfterTts
                        pendingAfterTts = null
                        cb?.invoke()
                    }
                } catch (e: Exception) {
                    activeTtsUtteranceId = ""
                    guard.onSpeechDone()
                    val cb = pendingAfterTts
                    pendingAfterTts = null
                    logger("ERROR", "tts", "speak", "failed", e.javaClass.simpleName, e.message.orEmpty())
                    cb?.invoke()
                }
                emitState("voice_state")
            }
        }
    }

    fun stopSpeaking() {
        mainHandler.post {
            pendingAfterTts = null
            stopSpeakingInternal()
            emitState("voice_state")
        }
    }

    private fun stopSpeakingInternal() {
        activeTtsUtteranceId = ""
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

    fun onResume() {
        mainHandler.post {
            wakeSm.onForegroundResumed()
            syncStandbyState()
        }
    }

    fun onPause() {
        mainHandler.post {
            cancelFollowUpTimer()
            pendingAfterTts = null
            handsFreeSessionActive = false
            wakeSm.onBackgrounded()
            guard.onStopListening()
            wakeEngine?.stopStandbyBlocking()
            destroyRecognizerInternal()
            stopSpeakingInternal()
            abandonAudioFocus()
        }
    }

    fun shutdown() {
        mainHandler.post {
            cancelFollowUpTimer()
            pendingAfterTts = null
            handsFreeSessionActive = false
            wakeSm.onBackgrounded()
            guard.onStopListening()
            wakeEngine?.release()
            wakeEngine = null
            destroyRecognizerInternal()
            stopSpeakingInternal()
            abandonAudioFocus()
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
        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Listening timed out. Tap Mic or say Hey AUREM again."
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "Voice recognizer is busy. Wait a moment and retry."
        SpeechRecognizer.ERROR_SERVER -> "Speech service unavailable. You can type your command."
        else -> "Voice input stopped (code $code). You can type your command."
    }

    companion object {
        private const val PREFS_NAME = "aurem_ai_voice_prefs"
        private const val KEY_MUTED = "muted"
        private const val KEY_LANG = "language_tag"
        private const val KEY_RATE = "speech_rate"
        private const val KEY_HEY_AUREM = "hey_aurem_enabled"
        private const val KEY_ACTIVATION_SOUND = "activation_sound_enabled"
        private const val KEY_GREETING_MODE = "greeting_mode"
        private const val KEY_FOLLOW_UP = "follow_up_enabled"
        private const val KEY_SMART_VOICE = "smart_voice_enabled"
    }
}
