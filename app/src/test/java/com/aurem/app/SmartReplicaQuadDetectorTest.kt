package com.aurem.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SmartReplicaQuadDetectorTest {

    private fun rgb(r: Int, g: Int, b: Int): Int {
        return (0xFF shl 24) or ((r and 0xFF) shl 16) or ((g and 0xFF) shl 8) or (b and 0xFF)
    }

    @Test
    fun clearPosterOnDarkBackgroundCropsCleanlyWithEmptyWarning() {
        val gw = 120
        val gh = 160
        val pixels = IntArray(gw * gh)
        val darkTable = rgb(24, 28, 34)
        val whitePoster = rgb(246, 246, 244)
        val inkText = rgb(20, 20, 20)

        for (y in 0 until gh) {
            for (x in 0 until gw) {
                val insidePoster = x in 20..99 && y in 24..135
                val isPosterText = insidePoster && (y in 44..56 || y in 80..98) && x in 32..88
                pixels[y * gw + x] = when {
                    isPosterText -> inkText
                    insidePoster -> whitePoster
                    else -> darkTable
                }
            }
        }

        val res = SmartReplicaQuadDetector.detect(
            gridPixels = pixels,
            gw = gw,
            gh = gh,
            fullWidth = 1200,
            fullHeight = 1600
        )

        assertTrue("Expected clear poster to crop cleanly, warning was: ${res.warning}", res.cropApplied)
        assertEquals("", res.warning)
        assertTrue(res.confidence >= 0.55f)
        assertEquals(200f, res.tl.x, 25f)
        assertEquals(240f, res.tl.y, 25f)
        assertEquals(990f, res.br.x, 25f)
        assertEquals(1350f, res.br.y, 25f)
    }

    @Test
    fun lowContrastBorderlessInputPreservesFullPhotoWithWarning() {
        val gw = 100
        val gh = 120
        val flatGray = rgb(192, 192, 192)
        val pixels = IntArray(gw * gh) { flatGray }

        val res = SmartReplicaQuadDetector.detect(
            gridPixels = pixels,
            gw = gw,
            gh = gh,
            fullWidth = 1000,
            fullHeight = 1200
        )

        assertFalse(res.cropApplied)
        assertTrue(res.warning.isNotBlank())
        assertEquals(0f, res.tl.x, 0.01f)
        assertEquals(0f, res.tl.y, 0.01f)
        assertEquals(1000f, res.br.x, 0.01f)
        assertEquals(1200f, res.br.y, 0.01f)
    }
}
