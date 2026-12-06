package com.aurem.app

import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs

class ScanSoundPlayerTest {

    @Test
    fun defaultsToEnabledAndPersistsPreferenceAcrossInstances() {
        val ctx = FakeSoundContext()
        val player1 = ScanSoundPlayer(ctx, pcmDispatcher = {})
        assertTrue(player1.isEnabled())

        player1.setEnabled(false)
        assertFalse(player1.isEnabled())

        // Simulate app restart with a fresh player reading the same SharedPreferences
        val player2 = ScanSoundPlayer(ctx, pcmDispatcher = {})
        assertFalse(player2.isEnabled())

        player2.setEnabled(true)
        val player3 = ScanSoundPlayer(ctx, pcmDispatcher = {})
        assertTrue(player3.isEnabled())
    }

    @Test
    fun chimeWaveformDurationAmplitudeAndSmoothEnvelopeAreClean() {
        val pcm = ScanSoundPlayer.generateScannerChimePcm()
        val durationMs = (pcm.size * 1000.0) / ScanSoundPlayer.SAMPLE_RATE_HZ
        assertTrue("Expected duration 80..150ms, got $durationMs", durationMs in 80.0..150.0)

        var maxAbs = 0
        for (sample in pcm) {
            val a = abs(sample.toInt())
            if (a > maxAbs) maxAbs = a
        }
        assertTrue("Tone should be non-silent", maxAbs > 2000)
        assertTrue(
            "Volume should remain soft/moderate (<=35% full scale), got $maxAbs",
            maxAbs <= (Short.MAX_VALUE * 0.35).toInt()
        )
        // Smooth cosine fade-in & fade-out avoids clicks at edges
        assertEquals(0, pcm.first().toInt())
        assertTrue(abs(pcm.last().toInt()) <= 25)
    }

    @Test
    fun playsOncePerAcceptedScanDebouncesRapidCallbacksAndRespectsOffSetting() {
        val ctx = FakeSoundContext()
        val clockMs = AtomicLong(1_000L)
        val dispatchedCount = AtomicInteger(0)
        val player = ScanSoundPlayer(
            context = ctx,
            nowMsProvider = { clockMs.get() },
            pcmDispatcher = { dispatchedCount.incrementAndGet() }
        )

        // Accepted scan 1 plays exactly once
        assertTrue(player.playScanSuccess())
        assertEquals(1, dispatchedCount.get())

        // Duplicate camera callbacks within MIN_BEEP_INTERVAL_MS are suppressed
        clockMs.set(1_050L)
        assertFalse(player.playScanSuccess())
        clockMs.set(1_200L)
        assertFalse(player.playScanSuccess())
        assertEquals(1, dispatchedCount.get())

        // Next accepted scan after cooldown plays again
        clockMs.set(1_300L)
        assertTrue(player.playScanSuccess())
        assertEquals(2, dispatchedCount.get())

        // Turning Scanner Sound OFF suppresses all playback immediately
        player.setEnabled(false)
        clockMs.set(2_000L)
        assertFalse(player.playScanSuccess())
        assertEquals(2, dispatchedCount.get())

        // Re-enabling Scanner Sound restores playback
        player.setEnabled(true)
        clockMs.set(2_500L)
        assertTrue(player.playScanSuccess())
        assertEquals(3, dispatchedCount.get())
    }

    private class FakeSharedPreferences : SharedPreferences {
        private val map = ConcurrentHashMap<String, Any>()
        override fun getAll(): MutableMap<String, *> = HashMap(map)
        override fun getString(key: String?, defValue: String?): String? = (map[key] as? String) ?: defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? = defValues
        override fun getInt(key: String?, defValue: Int): Int = (map[key] as? Int) ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = (map[key] as? Long) ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = (map[key] as? Float) ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = (map[key] as? Boolean) ?: defValue
        override fun contains(key: String?): Boolean = key != null && map.containsKey(key)
        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
            private val pending = HashMap<String, Any?>()
            private var clearAll = false
            override fun putString(key: String?, value: String?) = apply { if (key != null) pending[key] = value }
            override fun putStringSet(key: String?, values: MutableSet<String>?) = this
            override fun putInt(key: String?, value: Int) = apply { if (key != null) pending[key] = value }
            override fun putLong(key: String?, value: Long) = apply { if (key != null) pending[key] = value }
            override fun putFloat(key: String?, value: Float) = apply { if (key != null) pending[key] = value }
            override fun putBoolean(key: String?, value: Boolean) = apply { if (key != null) pending[key] = value }
            override fun remove(key: String?) = apply { if (key != null) pending[key] = null }
            override fun clear() = apply { clearAll = true }
            override fun commit(): Boolean {
                apply()
                return true
            }
            override fun apply() {
                if (clearAll) map.clear()
                for ((k, v) in pending) {
                    if (v == null) map.remove(k) else map[k] = v
                }
            }
        }
    }

    private class FakeSoundContext : ContextWrapper(null) {
        private val prefsMap = ConcurrentHashMap<String, FakeSharedPreferences>()
        override fun getApplicationContext(): Context = this
        override fun getSystemService(name: String): Any? = null
        override fun getSharedPreferences(name: String?, mode: Int): SharedPreferences {
            return prefsMap.getOrPut(name ?: "default") { FakeSharedPreferences() }
        }
    }
}
