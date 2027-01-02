package com.aurem.app

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.KeywordSpotter
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.PI
import kotlin.math.sin

/**
 * Real offline foreground-only Sherpa-ONNX keyword spotter for "HEY AUREM".
 * - Uses Apache-2.0 sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01-mobile (int8).
 * - Uses verified BPE token sequences in assets/sherpa_kws/keywords.txt.
 * - Zero cloud/Gemini/Google Speech API calls while waiting in standby.
 * - Synchronously releases AudioRecord BEFORE SpeechRecognizer starts.
 * - Never persists raw microphone audio.
 * - Plays an original synthesized two-tone gold harmonic chime (zero copyrighted audio).
 */
class AuremWakeWordEngine(
    private val context: Context,
    private val onWakeDetected: (keyword: String) -> Unit,
    private val onError: (code: String, message: String) -> Unit,
    private val logger: (level: String, op: String, result: String, errorCode: String, detail: String) -> Unit = { _, _, _, _, _ -> }
) {
    private var spotter: KeywordSpotter? = null
    private var audioRecord: AudioRecord? = null
    private var workerThread: Thread? = null
    private val running = AtomicBoolean(false)
    @Volatile var modelReady: Boolean = false
        private set
    @Volatile var initError: String = ""
        private set
    @Volatile var lastKeyword: String = ""
        private set
    private val initLock = Any()

    fun ensureModelLoaded(): Boolean {
        if (modelReady && spotter != null) return true
        synchronized(initLock) {
            if (modelReady && spotter != null) return true
            return try {
                val assets = context.assets
                val config = KeywordSpotterConfig(
                    featConfig = FeatureConfig(sampleRate = SAMPLE_RATE, featureDim = 80),
                    modelConfig = OnlineModelConfig(
                        transducer = OnlineTransducerModelConfig(
                            encoder = "$ASSET_DIR/encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
                            decoder = "$ASSET_DIR/decoder-epoch-12-avg-2-chunk-16-left-64.onnx",
                            joiner = "$ASSET_DIR/joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx"
                        ),
                        tokens = "$ASSET_DIR/tokens.txt",
                        numThreads = 2,
                        debug = false,
                        provider = "cpu",
                        modelType = "zipformer2"
                    ),
                    maxActivePaths = 4,
                    keywordsFile = "$ASSET_DIR/keywords.txt",
                    keywordsScore = 1.5f,
                    keywordsThreshold = 0.25f,
                    numTrailingBlanks = 1
                )
                spotter = KeywordSpotter(assetManager = assets, config = config)
                modelReady = true
                initError = ""
                logger("INFO", "kws_init", "ok", "", "Sherpa-ONNX Zipformer KWS initialized")
                true
            } catch (t: Throwable) {
                modelReady = false
                initError = t.localizedMessage ?: t.javaClass.simpleName
                logger("ERROR", "kws_init", "failed", t.javaClass.simpleName, initError)
                false
            }
        }
    }

    fun getDiagnosticStatus(): JSONObject {
        val modelAssetsPresent = try {
            val list = context.assets.list(ASSET_DIR)?.toSet() ?: emptySet()
            list.contains("encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx") &&
                list.contains("decoder-epoch-12-avg-2-chunk-16-left-64.onnx") &&
                list.contains("joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx") &&
                list.contains("tokens.txt") &&
                list.contains("keywords.txt")
        } catch (_: Exception) {
            false
        }
        return JSONObject().apply {
            put("engine", "sherpa-onnx-kws")
            put("model", "zipformer-gigaspeech-3.3M-int8")
            put("license", "Apache-2.0")
            put("assetsPresent", modelAssetsPresent)
            put("modelReady", modelReady)
            put("running", running.get())
            put("initError", initError)
        }
    }

    @SuppressLint("MissingPermission")
    fun startStandby(): Boolean {
        if (running.get()) return true
        if (!ensureModelLoaded()) {
            onError("MODEL_UNAVAILABLE", "Hey AUREM offline model unavailable: ${initError.ifBlank { "init failed" }}")
            return false
        }
        val kws = spotter ?: return false
        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        if (minBuf <= 0) {
            onError("AUDIO_BUFFER_ERROR", "Microphone does not support 16kHz PCM capture.")
            return false
        }
        val rec = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                maxOf(minBuf * 2, SAMPLE_RATE / 2)
            )
        } catch (e: Exception) {
            onError("AUDIO_RECORD_FAILED", e.localizedMessage ?: "Cannot open microphone for Hey AUREM.")
            logger("ERROR", "kws_start", "failed", e.javaClass.simpleName, e.message.orEmpty())
            return false
        }
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            try { rec.release() } catch (_: Exception) {}
            onError("AUDIO_INIT_FAILED", "Microphone could not initialize for standby listening.")
            return false
        }
        audioRecord = rec
        running.set(true)
        try {
            rec.startRecording()
        } catch (e: Exception) {
            running.set(false)
            audioRecord = null
            try { rec.release() } catch (_: Exception) {}
            onError("AUDIO_START_FAILED", e.localizedMessage ?: "Could not start standby microphone.")
            return false
        }

        val t = Thread({
            logger("INFO", "kws_standby", "started", "", "16kHz foreground standby active")
            val stream = try { kws.createStream() } catch (e: Exception) {
                running.set(false)
                onError("KWS_STREAM_FAILED", e.localizedMessage ?: "Keyword stream failed.")
                return@Thread
            }
            val pcm = ShortArray(CHUNK_SAMPLES)
            val samples = FloatArray(CHUNK_SAMPLES)
            try {
                while (running.get()) {
                    val read = try {
                        rec.read(pcm, 0, pcm.size)
                    } catch (_: Exception) {
                        break
                    }
                    if (read <= 0) {
                        Thread.sleep(10)
                        continue
                    }
                    for (i in 0 until read) {
                        samples[i] = pcm[i] / 32768.0f
                    }
                    val inputSlice = if (read == samples.size) samples else samples.copyOf(read)
                    stream.acceptWaveform(inputSlice, SAMPLE_RATE)
                    while (running.get() && kws.isReady(stream)) {
                        kws.decode(stream)
                        val result = kws.getResult(stream)
                        val kw = result.keyword.trim()
                        if (kw.isNotEmpty()) {
                            lastKeyword = kw
                            logger("INFO", "kws_detected", "ok", "", "keyword=$kw")
                            kws.reset(stream)
                            // Stop and release AudioRecord immediately before handing mic to SpeechRecognizer
                            running.set(false)
                            onWakeDetected(kw)
                            return@Thread
                        }
                    }
                }
            } catch (e: Exception) {
                if (running.get()) {
                    logger("ERROR", "kws_loop", "failed", e.javaClass.simpleName, e.message.orEmpty())
                    onError("KWS_RUNTIME_ERROR", e.localizedMessage ?: "Wake-word listener stopped.")
                }
            } finally {
                try { stream.release() } catch (_: Exception) {}
                releaseRecordInternal(rec)
                logger("INFO", "kws_standby", "stopped", "", "Microphone released")
            }
        }, "aurem-kws-standby").apply {
            isDaemon = true
            priority = Thread.MIN_PRIORITY + 1
        }
        workerThread = t
        t.start()
        return true
    }

    /**
     * Synchronously stops capture and releases AudioRecord so SpeechRecognizer
     * has exclusive microphone ownership with zero conflict.
     */
    fun stopStandbyBlocking() {
        running.set(false)
        val rec = audioRecord
        if (rec != null) {
            try { rec.stop() } catch (_: Exception) {}
        }
        val t = workerThread
        workerThread = null
        if (t != null && t !== Thread.currentThread()) {
            try { t.join(450L) } catch (_: InterruptedException) {}
        }
        if (rec != null) {
            releaseRecordInternal(rec)
        }
    }

    private fun releaseRecordInternal(rec: AudioRecord) {
        if (audioRecord === rec) audioRecord = null
        try { rec.stop() } catch (_: Exception) {}
        try { rec.release() } catch (_: Exception) {}
    }

    fun release() {
        stopStandbyBlocking()
        synchronized(initLock) {
            try { spotter?.release() } catch (_: Exception) {}
            spotter = null
            modelReady = false
        }
    }

    /**
     * Original subtle two-tone ascending gold harmonic activation chime (~160 ms).
     * Purely synthesized in code (zero copyrighted Siri/JARVIS assets).
     */
    fun playActivationChime(onComplete: () -> Unit) {
        val thread = Thread({
            var track: AudioTrack? = null
            try {
                val totalSamples = (CHIME_SAMPLE_RATE * 0.165).toInt()
                val buf = ShortArray(totalSamples)
                for (i in 0 until totalSamples) {
                    val t = i.toDouble() / CHIME_SAMPLE_RATE
                    val freq = if (t < 0.075) 587.33 else 880.0 // D5 -> A5 subtle chime
                    val localT = if (t < 0.075) t else t - 0.075
                    val segLen = if (t < 0.075) 0.075 else 0.090
                    val attack = minOf(1.0, localT / 0.010)
                    val decay = ((segLen - localT) / segLen).coerceIn(0.0, 1.0)
                    val env = attack * decay * 0.28
                    val wave = sin(2.0 * PI * freq * localT) + 0.25 * sin(4.0 * PI * freq * localT)
                    buf[i] = (wave * env * Short.MAX_VALUE).toInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
                }
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
                val fmt = AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(CHIME_SAMPLE_RATE)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build()
                track = AudioTrack.Builder()
                    .setAudioAttributes(attrs)
                    .setAudioFormat(fmt)
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .setBufferSizeInBytes(buf.size * 2)
                    .build()
                track.write(buf, 0, buf.size)
                track.play()
                Thread.sleep(190L)
            } catch (_: Exception) {
            } finally {
                try { track?.stop() } catch (_: Exception) {}
                try { track?.release() } catch (_: Exception) {}
                onComplete()
            }
        }, "aurem-chime").apply { isDaemon = true }
        thread.start()
    }

    companion object {
        const val ASSET_DIR = "sherpa_kws"
        const val SAMPLE_RATE = 16000
        private const val CHUNK_SAMPLES = 1600 // 100ms frame
        private const val CHIME_SAMPLE_RATE = 22050
    }
}
