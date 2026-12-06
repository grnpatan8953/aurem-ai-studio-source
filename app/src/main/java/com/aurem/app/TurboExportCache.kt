package com.aurem.app

import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.ConcurrentHashMap

/**
 * Pure JVM + Android disk cache manager for prepared PDF exports.
 * Features:
 * - Strict key sanitization (alphanumeric, _, - ; length 6..96)
 * - Atomic temp write + rename
 * - Bounded LRU eviction by file count and total bytes
 * - Chunked upload staging for large fallback PDFs
 */
class TurboExportCache(
    private val cacheRoot: File,
    private val maxFiles: Int = DEFAULT_MAX_FILES,
    private val maxTotalBytes: Long = DEFAULT_MAX_TOTAL_BYTES
) {
    companion object {
        const val DEFAULT_MAX_FILES = 24
        const val DEFAULT_MAX_TOTAL_BYTES = 64L * 1024L * 1024L
        private val SAFE_KEY_REGEX = Regex("^[a-zA-Z0-9_-]{6,96}$")

        fun sanitizeKey(rawKey: String): String? {
            val trimmed = rawKey.trim()
            return if (SAFE_KEY_REGEX.matches(trimmed)) trimmed else null
        }

        fun sanitizeOutputFileName(rawName: String, fallbackExt: String = ".pdf"): String {
            val base = rawName.trim().ifBlank { "AUREM_EXPORT$fallbackExt" }
            val safe = base.replace(Regex("[^a-zA-Z0-9._-]"), "_")
            return if (safe.endsWith(fallbackExt, ignoreCase = true)) safe else "$safe$fallbackExt"
        }
    }

    private data class StagedUpload(val tmpFile: File, val stream: FileOutputStream)

    private val stagedUploads = ConcurrentHashMap<String, StagedUpload>()

    private fun ensureDir(): File {
        if (!cacheRoot.exists()) cacheRoot.mkdirs()
        return cacheRoot
    }

    fun fileForKey(rawKey: String): File? {
        val key = sanitizeKey(rawKey) ?: return null
        return File(ensureDir(), "$key.pdf")
    }

    fun has(rawKey: String): Boolean {
        val file = fileForKey(rawKey) ?: return false
        if (!file.exists() || file.length() < 8L) return false
        // Refresh mtime for LRU ordering
        file.setLastModified(System.currentTimeMillis())
        return true
    }

    fun get(rawKey: String): File? {
        val file = fileForKey(rawKey) ?: return null
        if (!file.exists() || file.length() < 8L) return null
        file.setLastModified(System.currentTimeMillis())
        return file
    }

    @Synchronized
    fun putBytes(rawKey: String, bytes: ByteArray): File {
        val target = fileForKey(rawKey)
            ?: throw IllegalArgumentException("Invalid export cache key")
        if (bytes.size < 8) {
            throw IllegalArgumentException("Refusing to cache empty PDF")
        }
        val tmp = File(ensureDir(), "${target.name}.${System.nanoTime()}.tmp")
        try {
            FileOutputStream(tmp).use { it.write(bytes); it.flush() }
            if (target.exists()) target.delete()
            if (!tmp.renameTo(target)) {
                tmp.copyTo(target, overwrite = true)
                tmp.delete()
            }
            target.setLastModified(System.currentTimeMillis())
        } finally {
            if (tmp.exists()) tmp.delete()
        }
        evictIfNeeded()
        return target
    }

    @Synchronized
    fun putFile(rawKey: String, writer: (File) -> Unit): File {
        val target = fileForKey(rawKey)
            ?: throw IllegalArgumentException("Invalid export cache key")
        val tmp = File(ensureDir(), "${target.name}.${System.nanoTime()}.tmp")
        try {
            writer(tmp)
            if (!tmp.exists() || tmp.length() < 8L) {
                throw IllegalStateException("Generated PDF file is empty")
            }
            if (target.exists()) target.delete()
            if (!tmp.renameTo(target)) {
                tmp.copyTo(target, overwrite = true)
                tmp.delete()
            }
            target.setLastModified(System.currentTimeMillis())
        } finally {
            if (tmp.exists()) tmp.delete()
        }
        evictIfNeeded()
        return target
    }

    fun beginUpload(rawKey: String) {
        val key = sanitizeKey(rawKey)
            ?: throw IllegalArgumentException("Invalid export cache key")
        cancelUpload(key)
        val tmp = File(ensureDir(), "$key.upload.${System.nanoTime()}.tmp")
        val stream = FileOutputStream(tmp)
        stagedUploads[key] = StagedUpload(tmp, stream)
    }

    fun appendUploadChunk(rawKey: String, chunkBytes: ByteArray) {
        val key = sanitizeKey(rawKey)
            ?: throw IllegalArgumentException("Invalid export cache key")
        val staged = stagedUploads[key]
            ?: throw IllegalStateException("Upload session not found for key $key")
        if (chunkBytes.isNotEmpty()) {
            staged.stream.write(chunkBytes)
        }
    }

    @Synchronized
    fun finishUpload(rawKey: String): File {
        val key = sanitizeKey(rawKey)
            ?: throw IllegalArgumentException("Invalid export cache key")
        val staged = stagedUploads.remove(key)
            ?: throw IllegalStateException("Upload session not found for key $key")
        val target = File(ensureDir(), "$key.pdf")
        try {
            staged.stream.flush()
            staged.stream.close()
            if (!staged.tmpFile.exists() || staged.tmpFile.length() < 8L) {
                throw IllegalStateException("Uploaded PDF payload is empty")
            }
            if (target.exists()) target.delete()
            if (!staged.tmpFile.renameTo(target)) {
                staged.tmpFile.copyTo(target, overwrite = true)
                staged.tmpFile.delete()
            }
            target.setLastModified(System.currentTimeMillis())
        } finally {
            try { staged.stream.close() } catch (_: Exception) {}
            if (staged.tmpFile.exists()) staged.tmpFile.delete()
        }
        evictIfNeeded()
        return target
    }

    fun cancelUpload(rawKey: String) {
        val key = sanitizeKey(rawKey) ?: return
        val staged = stagedUploads.remove(key) ?: return
        try { staged.stream.close() } catch (_: Exception) {}
        try { if (staged.tmpFile.exists()) staged.tmpFile.delete() } catch (_: Exception) {}
    }

    @Synchronized
    fun evictIfNeeded() {
        val dir = ensureDir()
        val now = System.currentTimeMillis()
        // Remove orphaned temp files older than 10 minutes
        dir.listFiles { f -> f.name.endsWith(".tmp") }?.forEach { tmp ->
            if (now - tmp.lastModified() > 10 * 60 * 1000L) {
                tmp.delete()
            }
        }
        val files = dir.listFiles { f -> f.isFile && f.name.endsWith(".pdf") }
            ?.sortedBy { it.lastModified() }
            ?.toMutableList()
            ?: return

        var totalBytes = files.sumOf { it.length() }
        while (files.isNotEmpty() && (files.size > maxFiles || totalBytes > maxTotalBytes)) {
            val oldest = files.removeAt(0)
            totalBytes -= oldest.length()
            oldest.delete()
        }
    }
}
