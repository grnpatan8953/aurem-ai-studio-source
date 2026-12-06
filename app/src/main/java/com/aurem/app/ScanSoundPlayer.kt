package com.aurem.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.SystemClock
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Lightweight, local PCM scanner confirmation chime with persisted ON/OFF setting
 * and non-overlapping debounce protection. Requires zero network access or permissions.
 */
class ScanSoundPlayer(
    context: Context,
    private val nowMsProvider: () -> Long = { SystemClock.elapsedRealtime() },
    private val pcmDispatcher: ((ShortArray) -> Unit)? = null
) {

    companion object {
        const val PREFS_NAME = "aurem_prefs"
        const val KEY_SCANNER_SOUND_ENABLED = "scanner_sound_enabled"
        const val DEFAULT_ENABLED = true

        const val SAMPLE_RATE_HZ = 44100
        const val BEEP_DURATION_MS = 105
        const val BEEP_FREQ_HZ = 1850.0
        const val BEEP_AMPLITUDE = 0.25
        const val MIN_BEEP_INTERVAL_MS = 260L

        /**
         * Pre-renders a soft ~105ms 1850 Hz sine confirmation tone with smooth
         * cosine fade-in (8ms) and fade-out (25ms) to avoid clicks/harshness.
         */
        fun generateScannerChimePcm(
            sampleRateHz: Int = SAMPLE_RATE_HZ,
            durationMs: Int = BEEP_DURATION_MS,
            freqHz: Double = BEEP_FREQ_HZ,
            amplitude: Double = BEEP_AMPLITUDE
        ): ShortArray {
            val totalSamples = ((sampleRateHz * durationMs) / 1000.0).roundToInt().coerceAtLeast(1)
            val fadeInSamples = ((sampleRateHz * 8) / 1000.0).roundToInt().coerceIn(1, totalSamples / 3)
            val fadeOutSamples = ((sampleRateHz * 26) / 1000.0).roundToInt().coerceIn(1, totalSamples / 2)
            val samples = ShortArray(totalSamples)
            val twoPiF = 2.0 * PI * freqHz

            for (i in 0 until totalSamples) {
                var env = 1.0
                if (i < fadeInSamples) {
                    env = 0.5 * (1.0 - cos(PI * i / fadeInSamples))
                } else if (i >= totalSamples - fadeOutSamples) {
                    val rem = (totalSamples - 1 - i).coerceAtLeast(0)
                    env = 0.5 * (1.0 - cos(PI * rem / fadeOutSamples))
                }
                val tone = sin(twoPiF * i / sampleRateHz)
                val scaled = (tone * env * amplitude * Short.MAX_VALUE).roundToInt()
                samples[i] = scaled.coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
            }
            return samples
        }
    }

    private val appContext = context.applicationContext
    private val prefs by lazy {
        appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }
    private val pcmBuffer: ShortArray by lazy { generateScannerChimePcm() }
    private val audioExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "AuremScanBeep").apply { isDaemon = true }
    }
    private val gateLock = Any()

    @Volatile
    private var lastBeepElapsedMs = Long.MIN_VALUE / 4

    fun isEnabled(): Boolean {
        return try {
            prefs.getBoolean(KEY_SCANNER_SOUND_ENABLED, DEFAULT_ENABLED)
        } catch (_: Throwable) {
            DEFAULT_ENABLED
        }
    }

    fun setEnabled(enabled: Boolean): Boolean {
        return try {
            prefs.edit().putBoolean(KEY_SCANNER_SOUND_ENABLED, enabled).apply()
            enabled
        } catch (_: Throwable) {
            enabled
        }
    }

    /**
     * Attempts to play a single short confirmation beep for an accepted scan.
     * Returns true if playback was scheduled, false if disabled, debounced, or muted.
     */
    fun playScanSuccess(): Boolean {
        if (!isEnabled()) return false
        if (isDeviceAudioMuted()) return false

        val now = nowMsProvider()
        synchronized(gateLock) {
            if (lastBeepElapsedMs != Long.MIN_VALUE / 4 && (now - lastBeepElapsedMs) < MIN_BEEP_INTERVAL_MS) {
                return false
            }
            lastBeepElapsedMs = now
        }

        val customDispatcher = pcmDispatcher
        if (customDispatcher != null) {
            customDispatcher(pcmBuffer)
            return true
        }

        audioExecutor.execute {
            playPcmTrackBlocking(pcmBuffer)
        }
        return true
    }

    fun shutdown() {
        try {
            audioExecutor.shutdownNow()
        } catch (_: Throwable) {
        }
    }

    private fun isDeviceAudioMuted(): Boolean {
        return try {
            val am = appContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
            am.ringerMode == AudioManager.RINGER_MODE_SILENT ||
                am.mode == AudioManager.MODE_IN_CALL
        } catch (_: Throwable) {
            false
        }
    }

    private fun playPcmTrackBlocking(samples: ShortArray) {
        var track: AudioTrack? = null
        try {
            val byteSize = samples.size * 2
            val minBuf = AudioTrack.getMinBufferSize(
                SAMPLE_RATE_HZ,
                AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            )
            val bufferBytes = maxOf(byteSize, if (minBuf > 0) minBuf else byteSize)

            val attributes = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()

            val format = AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(SAMPLE_RATE_HZ)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build()

            track = AudioTrack.Builder()
                .setAudioAttributes(attributes)
                .setAudioFormat(format)
                .setTransferMode(AudioTrack.MODE_STATIC)
                .setBufferSizeInBytes(bufferBytes)
                .build()

            val written = track.write(samples, 0, samples.size)
            if (written > 0 && track.state == AudioTrack.STATE_INITIALIZED) {
                track.play()
                Thread.sleep((BEEP_DURATION_MS + 25).toLong())
                if (track.playState == AudioTrack.PLAYSTATE_PLAYING) {
                    track.stop()
                }
            }
        } catch (_: Throwable) {
            // Audio playback is strictly best-effort and never blocks or crashes scanning.
        } finally {
            try {
                track?.release()
            } catch (_: Throwable) {
            }
        }
    }
}
