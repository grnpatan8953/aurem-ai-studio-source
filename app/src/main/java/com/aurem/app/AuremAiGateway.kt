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
    private val httpExecutor: HttpExecutor = DefaultHttpsExecutor
) {

    interface HttpExecutor {
        fun get(url: String, timeoutMs: Int): HttpResult
        fun postJson(url: String, jsonBody: String, timeoutMs: Int): HttpResult
    }

    data class HttpResult(
        val code: Int,
        val body: String,
        val error: Throwable? = null
    )

    data class PlanResponse(
        val ok: Boolean,
        val httpCode: Int = 0,
        val steps: List<JSONObject> = emptyList(),
        val question: String = "",
        val errorCode: String = "",
        val errorMessage: String = ""
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("ok", ok)
            put("httpCode", httpCode)
            put("steps", JSONArray(steps))
            if (question.isNotEmpty()) put("question", question)
            if (errorCode.isNotEmpty()) put("errorCode", errorCode)
            if (errorMessage.isNotEmpty()) put("errorMessage", errorMessage)
        }
    }

    data class HealthResponse(
        val ok: Boolean,
        val httpCode: Int = 0,
        val mode: String = "",
        val errorMessage: String = ""
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("ok", ok)
            put("httpCode", httpCode)
            put("mode", mode)
            if (errorMessage.isNotEmpty()) put("errorMessage", errorMessage)
        }
    }

    fun checkHealth(): HealthResponse {
        val cleanBase = validateBaseUrl(baseUrl)
            ?: return HealthResponse(ok = false, errorMessage = "Invalid AI gateway URL configuration.")
        val res = httpExecutor.get("$cleanBase/health", HEALTH_TIMEOUT_MS)
        if (res.error != null) {
            return HealthResponse(ok = false, errorMessage = classifyNetworkError(res.error))
        }
        if (res.code !in 200..299) {
            return HealthResponse(
                ok = false,
                httpCode = res.code,
                errorMessage = classifyHttpError(res.code, res.body)
            )
        }
        val mode = try {
            val json = JSONObject(res.body)
            json.optString("mode", json.optString("status", "ok"))
        } catch (_: Exception) {
            res.body.trim().take(80)
        }
        return HealthResponse(ok = true, httpCode = res.code, mode = mode)
    }

    /**
     * Single-attempt authenticated request to POST /v1/plan.
     * NEVER retries automatically on 401, 403, 429, 502, 503, or network errors.
     */
    fun requestPlan(
        command: String,
        cloudConsent: Boolean,
        contextHintJson: String = ""
    ): PlanResponse {
        if (!cloudConsent) {
            return PlanResponse(
                ok = false,
                errorCode = "CONSENT_REQUIRED",
                errorMessage = "Cloud AI consent is required before sending your command."
            )
        }
        val cleanCmd = command.trim().replace(Regex("\\s+"), " ")
        if (cleanCmd.isEmpty()) {
            return PlanResponse(
                ok = false,
                errorCode = "EMPTY_COMMAND",
                errorMessage = "Enter a command first."
            )
        }
        if (cleanCmd.length > MAX_COMMAND_LENGTH) {
            return PlanResponse(
                ok = false,
                errorCode = "COMMAND_TOO_LONG",
                errorMessage = "Command is too long (max $MAX_COMMAND_LENGTH characters)."
            )
        }
        val cleanBase = validateBaseUrl(baseUrl)
            ?: return PlanResponse(
                ok = false,
                errorCode = "BAD_CONFIG",
                errorMessage = "Invalid AI gateway URL configuration."
            )

        val (authEnv, authErr) = try {
            authEnvelopeProvider()
        } catch (e: Exception) {
            null to (e.localizedMessage ?: "Device authentication unavailable.")
        }
        if (authEnv == null) {
            return PlanResponse(
                ok = false,
                errorCode = "AUTH_UNAVAILABLE",
                errorMessage = authErr.ifBlank { "Owner Control session required for cloud AI." }
            )
        }

        val reqBody = JSONObject().apply {
            put("command", cleanCmd)
            put("cloudConsent", true)
            put("auth", authEnv)
            // Only forward tiny, non-sensitive UI context hint if provided (never Stock/costs/keys)
            val safeHint = sanitizeContextHint(contextHintJson)
            if (safeHint != null) {
                put("context", safeHint)
            }
        }

        // Single attempt — NO retry loop for 401/403/429/502/503
        val res = httpExecutor.postJson("$cleanBase/v1/plan", reqBody.toString(), PLAN_TIMEOUT_MS)
        if (res.error != null) {
            return PlanResponse(
                ok = false,
                errorCode = "NETWORK_ERROR",
                errorMessage = classifyNetworkError(res.error)
            )
        }
        if (res.code !in 200..299) {
            val errCode = when (res.code) {
                401 -> "UNAUTHORIZED"
                403 -> "FORBIDDEN"
                429 -> "RATE_LIMITED"
                502 -> "BAD_GATEWAY"
                503 -> "SERVICE_UNAVAILABLE"
                else -> "HTTP_${res.code}"
            }
            return PlanResponse(
                ok = false,
                httpCode = res.code,
                errorCode = errCode,
                errorMessage = classifyHttpError(res.code, res.body)
            )
        }
        return parseAndValidatePlanBody(res.code, res.body)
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

        fun parseAndValidatePlanBody(httpCode: Int, rawBody: String): PlanResponse {
            val json = try {
                JSONObject(rawBody)
            } catch (_: Exception) {
                return PlanResponse(
                    ok = false,
                    httpCode = httpCode,
                    errorCode = "INVALID_RESPONSE",
                    errorMessage = "Cloud AI returned an unreadable response."
                )
            }

            if (json.has("ok") && !json.optBoolean("ok", true)) {
                val errMsg = json.optString("error", "").ifBlank { json.optString("message", "Cloud AI could not plan this command.") }
                return PlanResponse(
                    ok = false,
                    httpCode = httpCode,
                    errorCode = "PLANNER_REJECTED",
                    errorMessage = errMsg.take(220)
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
                        errorMessage = "Cloud AI suggested an unsupported action ($action). Nothing was executed."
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
                    errorMessage = "Cloud AI could not understand that command. Try rephrasing."
                )
            }
            return PlanResponse(
                ok = true,
                httpCode = httpCode,
                steps = validatedSteps,
                question = question
            )
        }

        fun classifyHttpError(httpCode: Int, rawBody: String): String {
            val serverMsg = try {
                val j = JSONObject(rawBody)
                j.optString("error", "").ifBlank { j.optString("message", "") }
            } catch (_: Exception) {
                ""
            }.trim().take(180)
            return when (httpCode) {
                401 -> serverMsg.ifBlank { "AI session unauthorized (HTTP 401). Check Google Sign-In and Owner Control access." }
                403 -> serverMsg.ifBlank { "Cloud AI access denied for this device (HTTP 403)." }
                429 -> serverMsg.ifBlank { "Cloud AI rate limit reached (HTTP 429). Wait a moment or use offline commands." }
                502 -> serverMsg.ifBlank { "AI planner upstream unavailable (HTTP 502). Offline commands still work." }
                503 -> serverMsg.ifBlank { "AI planner temporarily unavailable (HTTP 503). Offline commands still work." }
                else -> serverMsg.ifBlank { "AI planner request failed (HTTP $httpCode)." }
            }
        }

        fun classifyNetworkError(error: Throwable): String = when (error) {
            is UnknownHostException -> "Offline — cloud AI unavailable. Offline commands still work."
            is SocketTimeoutException -> "Cloud AI timed out. Try again or use offline commands."
            is IOException -> "Network error reaching AI planner. Offline commands still work."
            else -> "Cloud AI unavailable right now. Offline commands still work."
        }
    }

    object DefaultHttpsExecutor : HttpExecutor {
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
                HttpResult(code = code, body = body)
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
                HttpResult(code = code, body = body)
            } catch (e: Exception) {
                HttpResult(code = 0, body = "", error = e)
            } finally {
                conn?.disconnect()
            }
        }
    }
}
