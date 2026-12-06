package com.aurem.app

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class TurboExportCacheTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun sanitizesKeysAndRejectsTraversal() {
        assertEquals("tx_core_abc123", TurboExportCache.sanitizeKey("tx_core_abc123"))
        assertNull(TurboExportCache.sanitizeKey("../escape"))
        assertNull(TurboExportCache.sanitizeKey("short"))
        assertNull(TurboExportCache.sanitizeKey("has space key"))
        assertEquals("AUREM_EXPORT.pdf", TurboExportCache.sanitizeOutputFileName("  "))
        assertEquals("AUREM_FILE_1.pdf", TurboExportCache.sanitizeOutputFileName("AUREM/FILE:1"))
    }

    @Test
    fun writesReadsChunkedUploadsAndEvictsLeastRecentlyUsed() {
        val cache = TurboExportCache(
            cacheRoot = tempFolder.newFolder("turbo_cache"),
            maxFiles = 2,
            maxTotalBytes = 100L
        )

        val pdfA = "%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF".toByteArray()
        val f1 = cache.putBytes("tx_key_0001", pdfA)
        assertTrue(f1.exists())
        assertTrue(cache.has("tx_key_0001"))

        Thread.sleep(15)
        cache.beginUpload("tx_key_0002")
        cache.appendUploadChunk("tx_key_0002", "%PDF-1.4\n".toByteArray())
        cache.appendUploadChunk("tx_key_0002", "CHUNK_TWO\n%%EOF".toByteArray())
        val f2 = cache.finishUpload("tx_key_0002")
        assertArrayEquals("%PDF-1.4\nCHUNK_TWO\n%%EOF".toByteArray(), f2.readBytes())

        // Touch key 1 so key 2 becomes oldest before inserting key 3
        Thread.sleep(15)
        assertNotNull(cache.get("tx_key_0001"))
        Thread.sleep(15)
        cache.putBytes("tx_key_0003", "%PDF-1.4\nTHREE\n%%EOF".toByteArray())

        assertTrue(cache.has("tx_key_0001"))
        assertFalse(cache.has("tx_key_0002"))
        assertTrue(cache.has("tx_key_0003"))
    }
}
