package com.aurem.app

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import javax.net.ssl.HttpsURLConnection

/**
 * Native HTTPS gateway for the deployed AUREM AI Cloudflare Worker.
 * - Targets strictly https://aurem-ai-assistant.grnpatan8953.workers.dev
 * - Reuses Owner Control Keystore ECDSA signed auth envelope (native only; never exposed to WebView JS)
 * - Enforces explicit cloudConsent == true and command length <= 500
 * - Never retries failed auth / rate-limit / server responses blindly
 * - Validates and filters returned plan steps against the strict allowlist (max 5 steps)
 */
class AuremAiGateway(
    private val baseUrl: String = DEFAULT_BASE_URL,
    private val authEnvelopeProvider: () -> Pair<JSONObject?, String>,
    private val httpExecutor: HttpExecutor = DefaultHttpsExecutor,
    private val logger: ((level: String, op: String, corrId: String, durationMs: Long, result: String, errorCode: String, detail: String) -> Unit)? = null
) {

    interface HttpExecutor {
        fun get(url: String, timeoutMs: Int): HttpResult
        fun postJson(url: String, jsonBody: String, timeoutMs: Int): HttpResult
    }

    data class HttpResult(
        val code: Int,
        val body: String,
        val error: Throwable? = null,
        val headers: Map<String, String> = emptyMap()
    ) {
        fun headerIgnoreCase(name: String): String {
            for ((k, v) in headers) {
                if (k.equals(name, ignoreCase = true)) return v
            }
            return ""
        }
    }

    data class PlanResponse(
        val ok: Boolean,
        val httpCode: Int = 0,
        val steps: List<JSONObject> = emptyList(),
        val question: String = "",
        val errorCode: String = "",
        val errorMessage: String = "",
        val diagRefId: String = "",
        val cfRay: String = "",
        val latencyMs: Long = 0L
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("ok", ok)
            put("httpCode", httpCode)
            put("steps", JSONArray(steps))
            if (question.isNotEmpty()) put("question", question)
            if (errorCode.isNotEmpty()) put("errorCode", errorCode)
            if (errorMessage.isNotEmpty()) put("errorMessage", errorMessage)
            if (diagRefId.isNotEmpty()) put("diagRefId", diagRefId)
            if (cfRay.isNotEmpty()) put("cfRay", cfRay)
            if (latencyMs > 0L) put("latencyMs", latencyMs)
        }
    }

    data class HealthResponse(
        val ok: Boolean,
        val httpCode: Int = 0,
        val mode: String = "",
        val errorCode: String = "",
        val errorMessage: String = "",
        val cfRay: String = "",
        val latencyMs: Long = 0L
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("ok", ok)
            put("httpCode", httpCode)
            put("mode", mode)
            if (errorCode.isNotEmpty()) put("errorCode", errorCode)
            if (errorMessage.isNotEmpty()) put("errorMessage", errorMessage)
            if (cfRay.isNotEmpty()) put("cfRay", cfRay)
            if (latencyMs > 0L) put("latencyMs", latencyMs)
        }
    }

    fun checkHealth(corrId: String = "health_${System.currentTimeMillis()}"): HealthResponse {
        val startedNs = System.nanoTime()
        val cleanBase = validateBaseUrl(baseUrl)
            ?: return HealthResponse(ok = false, errorCode = "BAD_CONFIG", errorMessage = "Invalid AI gateway URL configuration.")
        val res = httpExecutor.get("$cleanBase/health", HEALTH_TIMEOUT_MS)
        val latencyMs = (System.nanoTime() - startedNs) / 1_000_000L
        val cfRay = res.headerIgnoreCase("cf-ray").take(64)
        if (res.error != null) {
            val msg = classifyNetworkError(res.error)
            logger?.invoke("ERROR", "gateway_health", corrId, latencyMs, "network_error", res.error.javaClass.simpleName, msg)
            return HealthResponse(ok = false, errorCode = "NETWORK_ERROR", errorMessage = msg, cfRay = cfRay, latencyMs = latencyMs)
        }
        if (res.code !in 200..299) {
            val msg = classifyHttpError(res.code, res.body, corrId, cfRay)
            logger?.invoke("WARN", "gateway_health", corrId, latencyMs, "http_${res.code}", "HTTP_${res.code}", msg)
            return HealthResponse(
                ok = false,
                httpCode = res.code,
                errorCode = "HTTP_${res.code}",
                errorMessage = msg,
                cfRay = cfRay,
                latencyMs = latencyMs
            )
        }
        val mode = try {
            val json = JSONObject(res.body)
            json.optString("mode", json.optString("status", "ok"))
        } catch (_: Exception) {
            res.body.trim().take(80)
        }
        logger?.invoke("INFO", "gateway_health", corrId, latencyMs, "ok", "", "http=${res.code} mode=$mode cfRay=${cfRay.ifEmpty { "none" }}")
        return HealthResponse(ok = true, httpCode = res.code, mode = mode, cfRay = cfRay, latencyMs = latencyMs)
    }

    /**
     * Single-attempt authenticated request to POST /v1/plan.
     * STRICT CONTRACT: top-level body contains ONLY { auth, command, cloudConsent }.
     * NEVER sends unsupported context/metadata fields.
     * NEVER retries automatically on 401, 403, 429, 502, 503, or network errors.
     */
    fun requestPlan(
        command: String,
        cloudConsent: Boolean,
        @Suppress("UNUSED_PARAMETER") contextHintJson: String = "",
        corrId: String = "ai_${System.currentTimeMillis()}"
    ): PlanResponse {
        val refId = corrId.ifBlank { "ai_${System.currentTimeMillis()}" }.take(48)
        if (!cloudConsent) {
            logger?.invoke("INFO", "gateway_plan", refId, 0L, "skipped", "CONSENT_REQUIRED", "Cloud consent not granted")
            return PlanResponse(
                ok = false,
                errorCode = "CONSENT_REQUIRED",
                errorMessage = "Cloud AI consent is required before sending your command. [Ref: $refId]",
                diagRefId = refId
            )
        }
        val cleanCmd = command.trim().replace(Regex("\\s+"), " ")
        if (cleanCmd.isEmpty()) {
            logger?.invoke("WARN", "gateway_plan", refId, 0L, "rejected", "EMPTY_COMMAND", "Command empty")
            return PlanResponse(
                ok = false,
                errorCode = "EMPTY_COMMAND",
                errorMessage = "Enter a command first. [Ref: $refId]",
                diagRefId = refId
            )
        }
        if (cleanCmd.length > MAX_COMMAND_LENGTH) {
            logger?.invoke("WARN", "gateway_plan", refId, 0L, "rejected", "COMMAND_TOO_LONG", "len=${cleanCmd.length}")
            return PlanResponse(
                ok = false,
                errorCode = "COMMAND_TOO_LONG",
                errorMessage = "Command is too long (${cleanCmd.length}/$MAX_COMMAND_LENGTH chars). [Ref: $refId]",
                diagRefId = refId
            )
        }
        val cleanBase = validateBaseUrl(baseUrl)
            ?: return PlanResponse(
                ok = false,
                errorCode = "BAD_CONFIG",
                errorMessage = "Invalid AI gateway URL configuration. [Ref: $refId]",
                diagRefId = refId
            )

        val (authEnv, authErr) = try {
            authEnvelopeProvider()
        } catch (e: Exception) {
            null to (e.localizedMessage ?: "Device authentication unavailable.")
        }
        if (authEnv == null) {
            val detail = authErr.ifBlank { "Owner Control session required for cloud AI." }
            logger?.invoke("ERROR", "gateway_auth", refId, 0L, "failed", "AUTH_UNAVAILABLE", detail)
            return PlanResponse(
                ok = false,
                errorCode = "AUTH_UNAVAILABLE",
                errorMessage = "$detail [Ref: $refId]",
                diagRefId = refId
            )
        }

        // Deployed Worker strictly accepts ONLY these three top-level fields:
        // auth, command, cloudConsent. Do NOT add context or metadata fields.
        val reqBody = JSONObject().apply {
            put("auth", authEnv)
            put("command", cleanCmd)
            put("cloudConsent", true)
        }

        val startedNs = System.nanoTime()
        // Single attempt — NO retry loop for 401/403/429/502/503
        val res = httpExecutor.postJson("$cleanBase/v1/plan", reqBody.toString(), PLAN_TIMEOUT_MS)
        val latencyMs = (System.nanoTime() - startedNs) / 1_000_000L
        val cfRay = res.headerIgnoreCase("cf-ray").take(64)

        if (res.error != null) {
            val msg = classifyNetworkError(res.error)
            logger?.invoke("ERROR", "gateway_plan", refId, latencyMs, "network_error", res.error.javaClass.simpleName, msg)
            return PlanResponse(
                ok = false,
                errorCode = "NETWORK_ERROR",
                errorMessage = "$msg [Ref: $refId]",
                diagRefId = refId,
                cfRay = cfRay,
                latencyMs = latencyMs
            )
        }
        if (res.code !in 200..299) {
            val errCode = when (res.code) {
                400 -> "BAD_REQUEST"
                401 -> "UNAUTHORIZED"
                403 -> "FORBIDDEN"
                429 -> "RATE_LIMITED"
                502 -> "BAD_GATEWAY"
                503 -> "SERVICE_UNAVAILABLE"
                else -> "HTTP_${res.code}"
            }
            val msg = classifyHttpError(res.code, res.body, refId, cfRay)
            logger?.invoke("ERROR", "gateway_plan", refId, latencyMs, "http_${res.code}", errCode, "cfRay=${cfRay.ifEmpty { "none" }} $msg")
            return PlanResponse(
                ok = false,
                httpCode = res.code,
                errorCode = errCode,
                errorMessage = msg,
                diagRefId = refId,
                cfRay = cfRay,
                latencyMs = latencyMs
            )
        }
        val parsed = parseAndValidatePlanBody(res.code, res.body, refId, cfRay, latencyMs)
        logger?.invoke(
            if (parsed.ok) "INFO" else "ERROR",
            "gateway_plan",
            refId,
            latencyMs,
            if (parsed.ok) "ok" else parsed.errorCode,
            parsed.errorCode,
            "http=${res.code} steps=${parsed.steps.size} cfRay=${cfRay.ifEmpty { "none" }}"
        )
        return parsed
    }

    companion object {
        const val DEFAULT_BASE_URL = "https://aurem-ai-assistant.grnpatan8953.workers.dev"
        const val MAX_COMMAND_LENGTH = 500
        const val MAX_PLAN_STEPS = 5
        const val HEALTH_TIMEOUT_MS = 6000
        const val PLAN_TIMEOUT_MS = 15000

        val ALLOWED_ACTIONS = setOf(
            "search_stock",
            "check_focus",
            "check_permanent",
            "check_below_cost",
            "compare_transition",
            "prepare_boards",
            "open_notebook",
            "prepare_print",
            "export_report",
            "open_section",
            "clarify"
        )

        private val ALLOWED_CONTEXT_KEYS = setOf(
            "activeMode",
            "lastAction",
            "lastSection",
            "hasSelection",
            "selectedCount"
        )

        fun validateBaseUrl(raw: String): String? {
            val clean = raw.trim().trimEnd('/')
            if (clean.isEmpty()) return null
            return try {
                val u = URL(clean)
                val proto = u.protocol.lowercase()
                val host = (u.host ?: "").lowercase()
                if (host.isBlank() || !u.userInfo.isNullOrBlank() || !u.query.isNullOrBlank() || !u.ref.isNullOrBlank()) {
                    return null
                }
                val isLoopback = host == "localhost" || host == "127.0.0.1"
                if (proto == "https" || (isLoopback && proto == "http")) clean else null
            } catch (_: Exception) {
                null
            }
        }

        fun sanitizeContextHint(rawJson: String): JSONObject? {
            val trimmed = rawJson.trim()
            if (trimmed.isEmpty() || trimmed.length > 400) return null
            return try {
                val src = JSONObject(trimmed)
                val out = JSONObject()
                var count = 0
                for (k in ALLOWED_CONTEXT_KEYS) {
                    if (!src.has(k)) continue
                    when (val v = src.get(k)) {
                        is String -> {
                            out.put(k, v.trim().take(40))
                            count++
                        }
                        is Boolean -> {
                            out.put(k, v)
                            count++
                        }
                        is Int, is Long -> {
                            out.put(k, v)
                            count++
                        }
                    }
                }
                if (count > 0) out else null
            } catch (_: Exception) {
                null
            }
        }

        fun parseAndValidatePlanBody(
            httpCode: Int,
            rawBody: String,
            diagRefId: String = "",
            cfRay: String = "",
            latencyMs: Long = 0L
        ): PlanResponse {
            val suffix = formatRefSuffix(diagRefId, cfRay)
            val json = try {
                JSONObject(rawBody)
            } catch (_: Exception) {
                return PlanResponse(
                    ok = false,
                    httpCode = httpCode,
                    errorCode = "INVALID_RESPONSE",
                    errorMessage = "Cloud AI returned an unreadable response (HTTP $httpCode).$suffix",
                    diagRefId = diagRefId,
                    cfRay = cfRay,
                    latencyMs = latencyMs
                )
            }

            if (json.has("ok") && !json.optBoolean("ok", true)) {
                val errMsg = json.optString("error", "").ifBlank { json.optString("message", "Cloud AI could not plan this command.") }
                return PlanResponse(
                    ok = false,
                    httpCode = httpCode,
                    errorCode = "PLANNER_REJECTED",
                    errorMessage = "${errMsg.take(220)}$suffix",
                    diagRefId = diagRefId,
                    cfRay = cfRay,
                    latencyMs = latencyMs
                )
            }

            val rawSteps = json.optJSONArray("steps")
                ?: json.optJSONObject("plan")?.optJSONArray("steps")
                ?: JSONArray()

            val validatedSteps = mutableListOf<JSONObject>()
            val limit = minOf(rawSteps.length(), MAX_PLAN_STEPS)
            for (i in 0 until limit) {
                val step = rawSteps.optJSONObject(i) ?: continue
                val action = step.optString("action", "").trim().lowercase()
                if (action !in ALLOWED_ACTIONS) {
                    // Reject untrusted/unknown actions completely — never pass them to JS executor
                    return PlanResponse(
                        ok = false,
                        httpCode = httpCode,
                        errorCode = "UNSUPPORTED_ACTION",
                        errorMessage = "Cloud AI suggested an unsupported action ($action). Nothing was executed.$suffix",
                        diagRefId = diagRefId,
                        cfRay = cfRay,
                        latencyMs = latencyMs
                    )
                }
                val safeStep = JSONObject().apply {
                    put("action", action)
                    val argsObj = step.optJSONObject("args") ?: JSONObject()
                    put("args", argsObj)
                    val label = step.optString("label", "").trim().take(120)
                    if (label.isNotEmpty()) put("label", label)
                }
                validatedSteps.add(safeStep)
            }

            val question = json.optString("question", "").trim().take(240)
            if (validatedSteps.isEmpty() && question.isEmpty()) {
                return PlanResponse(
                    ok = false,
                    httpCode = httpCode,
                    errorCode = "EMPTY_PLAN",
                    errorMessage = "Cloud AI could not understand that command. Try rephrasing.$suffix",
                    diagRefId = diagRefId,
                    cfRay = cfRay,
                    latencyMs = latencyMs
                )
            }
            return PlanResponse(
                ok = true,
                httpCode = httpCode,
                steps = validatedSteps,
                question = question,
                diagRefId = diagRefId,
                cfRay = cfRay,
                latencyMs = latencyMs
            )
        }

        private fun formatRefSuffix(diagRefId: String, cfRay: String): String {
            val parts = mutableListOf<String>()
            if (diagRefId.isNotBlank()) parts.add("Ref: $diagRefId")
            if (cfRay.isNotBlank()) parts.add("CF-Ray: $cfRay")
            return if (parts.isEmpty()) "" else " [${parts.joinToString(" | ")}]"
        }

        fun classifyHttpError(
            httpCode: Int,
            rawBody: String,
            diagRefId: String = "",
            cfRay: String = ""
        ): String {
            val serverMsg = try {
                val j = JSONObject(rawBody)
                j.optString("error", "").ifBlank { j.optString("message", "") }.let { msg ->
                    val code = j.optString("code", "").trim()
                    if (code.isNotEmpty() && !msg.contains(code, ignoreCase = true)) "$msg ($code)" else msg
                }
            } catch (_: Exception) {
                ""
            }.trim().take(180)
            val suffix = formatRefSuffix(diagRefId, cfRay)
            val core = when (httpCode) {
                400 -> serverMsg.ifBlank { "Gateway rejected request payload schema (HTTP 400). Verify command and Worker auth contract." }
                401 -> serverMsg.ifBlank { "AI session unauthorized (HTTP 401). Check Google Sign-In and Owner Control access." }
                403 -> serverMsg.ifBlank { "Cloud AI access denied for this device (HTTP 403)." }
                429 -> serverMsg.ifBlank { "Cloud AI rate limit reached (HTTP 429). Wait a moment or use offline commands." }
                502 -> serverMsg.ifBlank { "AI planner upstream unavailable (HTTP 502). Offline commands still work." }
                503 -> serverMsg.ifBlank { "AI planner temporarily unavailable (HTTP 503). Offline commands still work." }
                else -> serverMsg.ifBlank { "AI planner request failed (HTTP $httpCode)." }
            }
            return "$core$suffix"
        }

        fun classifyNetworkError(error: Throwable): String = when (error) {
            is UnknownHostException -> "Offline — cloud AI unavailable. Offline commands still work."
            is SocketTimeoutException -> "Cloud AI timed out. Try again or use offline commands."
            is IOException -> "Network error reaching AI planner. Offline commands still work."
            else -> "Cloud AI unavailable right now. Offline commands still work."
        }
    }

    object DefaultHttpsExecutor : HttpExecutor {
        private fun readHeaders(conn: HttpsURLConnection): Map<String, String> {
            val out = linkedMapOf<String, String>()
            try {
                for ((k, v) in conn.headerFields) {
                    if (k != null && !v.isNullOrEmpty()) {
                        out[k] = v.firstOrNull().orEmpty()
                    }
                }
            } catch (_: Exception) {
            }
            return out
        }

        override fun get(url: String, timeoutMs: Int): HttpResult {
            var conn: HttpsURLConnection? = null
            return try {
                conn = (URL(url).openConnection() as HttpsURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = timeoutMs
                    readTimeout = timeoutMs
                    useCaches = false
                    setRequestProperty("Accept", "application/json")
                }
                val code = conn.responseCode
                val body = try {
                    val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                    stream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
                } catch (_: Exception) {
                    ""
                }
                HttpResult(code = code, body = body, headers = readHeaders(conn))
            } catch (e: Exception) {
                HttpResult(code = 0, body = "", error = e)
            } finally {
                conn?.disconnect()
            }
        }

        override fun postJson(url: String, jsonBody: String, timeoutMs: Int): HttpResult {
            var conn: HttpsURLConnection? = null
            return try {
                conn = (URL(url).openConnection() as HttpsURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = timeoutMs
                    readTimeout = timeoutMs
                    doInput = true
                    doOutput = true
                    useCaches = false
                    setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                    setRequestProperty("Accept", "application/json")
                }
                conn.outputStream.use { os ->
                    os.write(jsonBody.toByteArray(Charsets.UTF_8))
                    os.flush()
                }
                val code = conn.responseCode
                val body = try {
                    val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                    stream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
                } catch (_: Exception) {
                    ""
                }
                HttpResult(code = code, body = body, headers = readHeaders(conn))
            } catch (e: Exception) {
                HttpResult(code = 0, body = "", error = e)
            } finally {
                conn?.disconnect()
            }
        }
    }
}
