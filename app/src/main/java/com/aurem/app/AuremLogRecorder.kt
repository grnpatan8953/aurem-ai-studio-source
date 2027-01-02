package com.aurem.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * Pure redaction & formatting engine shared between Android runtime and JVM unit tests.
 * Zero external dependencies, zero secrets persisted.
 */
object AuremLogSanitizer {
    private val SECRET_KEY_VALUE_REGEX = Regex(
        """(?i)(["']?(?:authorization|clientSessionToken|idToken|sessionToken|token|password|passwd|secret|api[_-]?key|apikey|signature|publicKeySpki|privateKey|cookie|set-cookie)["']?\s*[:=]\s*["']?)([^\s"',}&\]]+)"""
    )
    private val BEARER_REGEX = Regex("""(?i)\bBearer\s+[A-Za-z0-9._\-+/=]+""")
    private val GOOGLE_KEY_REGEX = Regex("""AIza[0-9A-Za-z_\-]{20,}""")
    private val JWT_REGEX = Regex("""\beyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{6,}\b""")
    private val LONG_B64_REGEX = Regex("""(?<![A-Za-z0-9+/=])[A-Za-z0-9+/]{80,}={0,2}(?![A-Za-z0-9+/=])""")
    private val EMAIL_REGEX = Regex("""[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}""")
    private val URL_QUERY_SECRET_REGEX = Regex("""(?i)([?&](?:token|key|sig|signature|auth|code|session)=)[^&\s]+""")
    private val DATA_URL_REGEX = Regex("""data:[a-zA-Z0-9/+.\-]+;base64,[A-Za-z0-9+/=]+""")

    fun redact(raw: String?, maxLen: Int = 420): String {
        if (raw.isNullOrEmpty()) return ""
        var s = raw
            .replace("\r", " ")
            .replace("\n", " | ")
            .trim()
        s = DATA_URL_REGEX.replace(s, "[DATA_URL_REDACTED]")
        s = BEARER_REGEX.replace(s, "Bearer [REDACTED]")
        s = GOOGLE_KEY_REGEX.replace(s, "[API_KEY_REDACTED]")
        s = JWT_REGEX.replace(s, "[JWT_REDACTED]")
        s = URL_QUERY_SECRET_REGEX.replace(s, "$1[REDACTED]")
        s = SECRET_KEY_VALUE_REGEX.replace(s) { m -> "${m.groupValues[1]}[REDACTED]" }
        s = EMAIL_REGEX.replace(s) { m ->
            val e = m.value
            val at = e.indexOf('@')
            if (at > 2) e.take(2) + "***" + e.substring(at) else "***"
        }
        s = LONG_B64_REGEX.replace(s, "[B64_REDACTED]")
        return if (s.length > maxLen) s.take(maxLen - 3) + "..." else s
    }

    fun formatIsoWithTimezone(timeMs: Long, tz: TimeZone = TimeZone.getDefault()): String {
        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", Locale.US)
        sdf.timeZone = tz
        return sdf.format(Date(timeMs))
    }

    fun formatEventLine(ev: JSONObject): String {
        val ts = ev.optString("ts", "")
        val lvl = ev.optString("level", "INFO").padEnd(5)
        val src = ev.optString("source", "KT")
        val mod = ev.optString("module", "app")
        val op = ev.optString("op", "event")
        val corr = ev.optString("corrId", "")
        val dur = if (ev.has("durationMs") && ev.optLong("durationMs", -1L) >= 0L) " ${ev.optLong("durationMs")}ms" else ""
        val res = ev.optString("result", "")
        val err = ev.optString("errorCode", "")
        val detail = ev.optString("detail", "")
        val sb = StringBuilder()
        sb.append(ts).append(' ').append(lvl).append(" [").append(src).append('/').append(mod).append("] ").append(op)
        if (corr.isNotEmpty()) sb.append(" corr=").append(corr)
        sb.append(dur)
        if (res.isNotEmpty()) sb.append(" result=").append(res)
        if (err.isNotEmpty()) sb.append(" err=").append(err)
        if (detail.isNotEmpty()) sb.append(" — ").append(detail)
        return sb.toString()
    }
}

/**
 * Bounded, persistent, crash-recoverable application-wide diagnostic log recorder.
 * - Single shared JSONL timeline for JS + Kotlin events.
 * - Uses background buffered executor (never blocks UI thread).
 * - Automatically recovers interrupted sessions across crashes/restarts.
 * - Enforces MAX_EVENTS / MAX_BYTES with explicit truncation notice.
 * - Zero external SDKs, zero network uploads.
 */
class AuremLogRecorder(
    private val baseDir: File,
    private val maxEvents: Int = MAX_EVENTS_DEFAULT,
    private val maxBytes: Long = MAX_BYTES_DEFAULT,
    private val appVersion: String = "unknown"
) {
    private val diagDir = File(baseDir, "diagnostics").apply { if (!exists()) mkdirs() }
    private val logFile = File(diagDir, "aurem_log_session.jsonl")
    private val metaFile = File(diagDir, "aurem_log_meta.json")
    private val ioExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "aurem-log-io").apply { isDaemon = true }
    }
    private val lock = Any()

    private val recording = AtomicBoolean(false)
    private val recovered = AtomicBoolean(false)
    private val truncated = AtomicBoolean(false)
    private val eventCount = AtomicInteger(0)
    private val seqCounter = AtomicInteger(0)
    private val startedAtMs = AtomicLong(0L)
    private val endedAtMs = AtomicLong(0L)
    private val bytesWritten = AtomicLong(0L)
    @Volatile private var sessionId: String = ""
    @Volatile private var lastErrorLine: String = ""
    private var defaultHandler: Thread.UncaughtExceptionHandler? = null

    init {
        loadMetaAndRecover()
    }

    private fun loadMetaAndRecover() {
        synchronized(lock) {
            if (!metaFile.exists()) return
            try {
                val meta = JSONObject(metaFile.readText(Charsets.UTF_8))
                val wasRecording = meta.optBoolean("recording", false)
                sessionId = meta.optString("sessionId", "")
                startedAtMs.set(meta.optLong("startedAtMs", 0L))
                endedAtMs.set(meta.optLong("endedAtMs", 0L))
                eventCount.set(meta.optInt("eventCount", 0))
                seqCounter.set(meta.optInt("seq", 0))
                truncated.set(meta.optBoolean("truncated", false))
                lastErrorLine = meta.optString("lastErrorLine", "")
                bytesWritten.set(if (logFile.exists()) logFile.length() else 0L)
                if (wasRecording) {
                    // Previous session was interrupted (crash / force-close / OS kill).
                    // Preserve the recovered log rather than overwriting it!
                    recording.set(false)
                    recovered.set(true)
                    endedAtMs.set(System.currentTimeMillis())
                    appendEventSync(
                        level = "WARN",
                        source = "KT",
                        module = "log_recorder",
                        op = "session_recovered",
                        corrId = sessionId,
                        durationMs = -1L,
                        result = "recovered",
                        errorCode = "INTERRUPTED_SESSION",
                        detail = "Previous recording ended unexpectedly; log preserved.",
                        bypassLimit = true
                    )
                    saveMetaSync()
                } else {
                    recovered.set(meta.optBoolean("recovered", false))
                }
            } catch (_: Exception) {
                recording.set(false)
            }
        }
    }

    private fun saveMetaSync() {
        try {
            val meta = JSONObject().apply {
                put("sessionId", sessionId)
                put("recording", recording.get())
                put("recovered", recovered.get())
                put("truncated", truncated.get())
                put("startedAtMs", startedAtMs.get())
                put("endedAtMs", endedAtMs.get())
                put("eventCount", eventCount.get())
                put("seq", seqCounter.get())
                put("bytesWritten", bytesWritten.get())
                put("lastErrorLine", lastErrorLine)
            }
            val tmp = File(diagDir, "aurem_log_meta.tmp")
            tmp.writeText(meta.toString(), Charsets.UTF_8)
            tmp.renameTo(metaFile)
        } catch (_: Exception) {
        }
    }

    fun isRecording(): Boolean = recording.get()

    fun startSession(initialSnapshotJson: String = ""): JSONObject {
        synchronized(lock) {
            val now = System.currentTimeMillis()
            sessionId = "rec_${now}"
            recording.set(true)
            recovered.set(false)
            truncated.set(false)
            eventCount.set(0)
            seqCounter.set(0)
            startedAtMs.set(now)
            endedAtMs.set(0L)
            bytesWritten.set(0L)
            lastErrorLine = ""
            try {
                if (logFile.exists()) logFile.delete()
                logFile.createNewFile()
            } catch (_: Exception) {
            }
            appendEventSync(
                level = "INFO",
                source = "KT",
                module = "log_recorder",
                op = "session_started",
                corrId = sessionId,
                durationMs = -1L,
                result = "ok",
                errorCode = "",
                detail = "AUREM v$appVersion tz=${TimeZone.getDefault().id} maxEvents=$maxEvents"
            )
            if (initialSnapshotJson.isNotBlank()) {
                appendEventSync(
                    level = "INFO",
                    source = "JS",
                    module = "state_snapshot",
                    op = "initial_snapshot",
                    corrId = sessionId,
                    durationMs = -1L,
                    result = "ok",
                    errorCode = "",
                    detail = AuremLogSanitizer.redact(initialSnapshotJson, 900)
                )
            }
            saveMetaSync()
        }
        return getStateJsonObject()
    }

    fun endSession(): JSONObject {
        synchronized(lock) {
            if (!recording.get()) return getStateJsonObject()
            appendEventSync(
                level = "INFO",
                source = "KT",
                module = "log_recorder",
                op = "session_ended",
                corrId = sessionId,
                durationMs = (System.currentTimeMillis() - startedAtMs.get()).coerceAtLeast(0L),
                result = "ok",
                errorCode = "",
                detail = "events=${eventCount.get()} truncated=${truncated.get()}"
            )
            recording.set(false)
            endedAtMs.set(System.currentTimeMillis())
            saveMetaSync()
        }
        return getStateJsonObject()
    }

    fun clearSession(): JSONObject {
        synchronized(lock) {
            recording.set(false)
            recovered.set(false)
            truncated.set(false)
            eventCount.set(0)
            seqCounter.set(0)
            startedAtMs.set(0L)
            endedAtMs.set(0L)
            bytesWritten.set(0L)
            sessionId = ""
            lastErrorLine = ""
            try { if (logFile.exists()) logFile.delete() } catch (_: Exception) {}
            try { if (metaFile.exists()) metaFile.delete() } catch (_: Exception) {}
        }
        return getStateJsonObject()
    }

    fun record(
        level: String,
        source: String,
        module: String,
        op: String,
        corrId: String = "",
        durationMs: Long = -1L,
        result: String = "",
        errorCode: String = "",
        detail: String = ""
    ) {
        if (!recording.get()) return
        ioExecutor.execute {
            synchronized(lock) {
                if (!recording.get()) return@synchronized
                appendEventSync(level, source, module, op, corrId, durationMs, result, errorCode, detail)
                if (eventCount.get() % 10 == 0 || level.equals("ERROR", ignoreCase = true)) {
                    saveMetaSync()
                }
            }
        }
    }

    /**
     * Synchronous write for fatal crashes only.
     */
    fun recordCrashSync(threadName: String, throwable: Throwable) {
        synchronized(lock) {
            if (!recording.get()) return
            val detail = "${threadName}: ${throwable.javaClass.simpleName}: ${throwable.message.orEmpty()}"
            appendEventSync(
                level = "ERROR",
                source = "KT",
                module = "crash",
                op = "uncaught_exception",
                corrId = sessionId,
                durationMs = -1L,
                result = "crash",
                errorCode = throwable.javaClass.simpleName,
                detail = detail
            )
            saveMetaSync()
        }
    }

    fun installUncaughtExceptionHandler() {
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        if (prev === this.defaultHandler && prev != null) return
        val wrapped = Thread.UncaughtExceptionHandler { thread, throwable ->
            try {
                recordCrashSync(thread.name, throwable)
            } catch (_: Exception) {
            }
            prev?.uncaughtException(thread, throwable)
        }
        defaultHandler = wrapped
        Thread.setDefaultUncaughtExceptionHandler(wrapped)
    }

    private fun appendEventSync(
        level: String,
        source: String,
        module: String,
        op: String,
        corrId: String,
        durationMs: Long,
        result: String,
        errorCode: String,
        detail: String,
        bypassLimit: Boolean = false
    ) {
        if (!bypassLimit && (eventCount.get() >= maxEvents || bytesWritten.get() >= maxBytes)) {
            if (!truncated.get()) {
                truncated.set(true)
                val marker = JSONObject().apply {
                    put("seq", seqCounter.incrementAndGet())
                    put("ts", AuremLogSanitizer.formatIsoWithTimezone(System.currentTimeMillis()))
                    put("level", "WARN")
                    put("source", "KT")
                    put("module", "log_recorder")
                    put("op", "log_truncated")
                    put("result", "limit_reached")
                    put("detail", "Storage limit reached (maxEvents=$maxEvents maxBytes=$maxBytes). Further events skipped.")
                }
                writeLineRaw(marker.toString() + "\n")
                saveMetaSync()
            }
            return
        }
        val cleanLevel = when (level.trim().uppercase(Locale.US)) {
            "ERROR", "ERR" -> "ERROR"
            "WARN", "WARNING" -> "WARN"
            else -> "INFO"
        }
        val ev = JSONObject().apply {
            put("seq", seqCounter.incrementAndGet())
            put("ts", AuremLogSanitizer.formatIsoWithTimezone(System.currentTimeMillis()))
            put("level", cleanLevel)
            put("source", if (source.equals("JS", true)) "JS" else "KT")
            put("module", AuremLogSanitizer.redact(module, 40).ifBlank { "app" })
            put("op", AuremLogSanitizer.redact(op, 64).ifBlank { "event" })
            if (corrId.isNotBlank()) put("corrId", AuremLogSanitizer.redact(corrId, 48))
            if (durationMs >= 0L) put("durationMs", durationMs)
            if (result.isNotBlank()) put("result", AuremLogSanitizer.redact(result, 48))
            if (errorCode.isNotBlank()) put("errorCode", AuremLogSanitizer.redact(errorCode, 48))
            if (detail.isNotBlank()) put("detail", AuremLogSanitizer.redact(detail, 900))
        }
        val raw = ev.toString() + "\n"
        if (writeLineRaw(raw)) {
            eventCount.incrementAndGet()
            if (cleanLevel == "ERROR") {
                lastErrorLine = AuremLogSanitizer.formatEventLine(ev)
            }
        }
    }

    private fun writeLineRaw(line: String): Boolean {
        return try {
            val bytes = line.toByteArray(Charsets.UTF_8)
            FileOutputStream(logFile, true).use { it.write(bytes) }
            bytesWritten.addAndGet(bytes.size.toLong())
            true
        } catch (_: Exception) {
            false
        }
    }

    fun flushBlocking() {
        try {
            ioExecutor.submit {}.get()
        } catch (_: Exception) {
        }
    }

    fun getStateJsonObject(): JSONObject {
        val now = System.currentTimeMillis()
        val isRec = recording.get()
        val start = startedAtMs.get()
        val end = endedAtMs.get()
        val elapsedMs = if (start <= 0L) 0L else if (isRec) (now - start).coerceAtLeast(0L) else (end - start).coerceAtLeast(0L)
        return JSONObject().apply {
            put("recording", isRec)
            put("recovered", recovered.get())
            put("truncated", truncated.get())
            put("sessionId", sessionId)
            put("hasLog", logFile.exists() && eventCount.get() > 0)
            put("eventCount", eventCount.get())
            put("bytesWritten", bytesWritten.get())
            put("startedAtMs", start)
            put("endedAtMs", end)
            put("elapsedMs", elapsedMs)
            put("hasLastError", lastErrorLine.isNotEmpty())
        }
    }

    fun getStateJson(): String = getStateJsonObject().toString()

    fun getFormattedLog(): String {
        flushBlocking()
        synchronized(lock) {
            if (!logFile.exists()) return ""
            val sb = StringBuilder()
            sb.append("=== AUREM DIAGNOSTIC LOG ===\n")
            sb.append("Session: ").append(sessionId.ifEmpty { "none" }).append('\n')
            sb.append("Version: ").append(appVersion).append('\n')
            sb.append("Events: ").append(eventCount.get())
            if (truncated.get()) sb.append(" (TRUNCATED)")
            if (recovered.get()) sb.append(" (RECOVERED AFTER INTERRUPTION)")
            sb.append("\nTimezone: ").append(TimeZone.getDefault().id).append('\n')
            sb.append("============================\n")
            try {
                logFile.forEachLine(Charsets.UTF_8) { line ->
                    if (line.isBlank()) return@forEachLine
                    try {
                        sb.append(AuremLogSanitizer.formatEventLine(JSONObject(line))).append('\n')
                    } catch (_: Exception) {
                        sb.append(AuremLogSanitizer.redact(line, 400)).append('\n')
                    }
                }
            } catch (_: Exception) {
                sb.append("[ERROR reading log file]\n")
            }
            return sb.toString()
        }
    }

    fun getLastErrorFormatted(): String {
        flushBlocking()
        synchronized(lock) {
            return lastErrorLine
        }
    }

    fun copyToClipboard(context: Context, text: String, label: String = "AUREM Log"): Boolean {
        if (text.isBlank()) return false
        return try {
            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return false
            cm.setPrimaryClip(ClipData.newPlainText(label, text))
            true
        } catch (_: Exception) {
            false
        }
    }

    fun shareLogFile(context: Context): Boolean {
        val content = getFormattedLog()
        if (content.isBlank()) return false
        return try {
            val shareDir = File(context.cacheDir, "shares").apply { if (!exists()) mkdirs() }
            val outFile = File(shareDir, "AUREM_LOG_${sessionId.ifEmpty { System.currentTimeMillis() }}.txt")
            outFile.writeText(content, Charsets.UTF_8)
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", outFile)
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_SUBJECT, "AUREM Diagnostic Log")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(Intent.createChooser(intent, "Share AUREM Log").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            })
            true
        } catch (_: Exception) {
            false
        }
    }

    companion object {
        const val MAX_EVENTS_DEFAULT = 2000
        const val MAX_BYTES_DEFAULT = 512L * 1024L
    }
}
