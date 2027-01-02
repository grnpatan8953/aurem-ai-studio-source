package com.aurem.app

import android.app.Activity
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.media.ExifInterface
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
import android.util.Base64
import android.graphics.BitmapFactory
import android.graphics.Rect
import android.webkit.JavascriptInterface
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import org.json.JSONArray
import org.json.JSONObject
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.core.content.FileProvider
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference
import android.util.Log

class AUREMAndroidBridge(private val activity: Activity) {
    private val pdfIoExecutor = Executors.newSingleThreadExecutor()
    private val barcodeExecutor = Executors.newSingleThreadExecutor()
    private val aiExecutor = Executors.newFixedThreadPool(2)
    private val cachedBarcodePng = AtomicReference<Pair<String, ByteArray>?>(null)
    private val turboCache by lazy { TurboExportCache(File(activity.cacheDir, "turbo_exports")) }

    private fun checkBridgeEnforcementBlocked(): String? {
        val mgr = (activity as? MainActivity)?.getOwnerAccessManagerOrNull()
        if (mgr == null) {
            return if (OwnerAccessManager.OWNER_ENFORCEMENT_ACTIVE) {
                OwnerAccessManager.CONFIG_ERROR_MESSAGE
            } else {
                null
            }
        }
        if (mgr.isEnforcementActive() && mgr.isCurrentlyBlocked()) {
            val snap = mgr.currentDecisionSnapshot()
            return snap.message.ifBlank { "AUREM access requires live online authorization." }
        }
        return null
    }

    private fun currentOwnerDecisionJson(): String =
        (activity as? MainActivity)?.getOwnerAccessStateJson()
            ?: "{\"enforcementActive\":false,\"status\":\"ROLLOUT_DISABLED\",\"blocked\":false,\"isOfflineError\":false}"

    private fun runOnMainActivity(block: (MainActivity) -> Unit) {
        val mainAct = activity as? MainActivity ?: return
        block(mainAct)
    }

    private data class LinearCrop(val bitmap: android.graphics.Bitmap, val barBottom: Int, val found: Boolean, val score: Double)
    private data class OcrToken(val value: String, val box: Rect)
    private fun validEan13(value: String): Boolean { if (value.length != 13 || !value.all { it.isDigit() }) return false; val sum=(0 until 12).sumOf { (value[it]-'0') * if (it % 2 == 0) 1 else 3 }; return (10-sum%10)%10 == value[12]-'0' }

    private fun localizedBarcodeCrop(source: android.graphics.Bitmap): LinearCrop {
        val scale = minOf(1f, 1000f / maxOf(source.width, source.height))
        val base = if (scale < 1f) android.graphics.Bitmap.createScaledBitmap(source, (source.width * scale).toInt().coerceAtLeast(1), (source.height * scale).toInt().coerceAtLeast(1), true) else source
        var best: LinearCrop? = null
        for (degree in listOf(0f, 90f, 180f, 270f)) {
            val rotated = if (degree == 0f) base else android.graphics.Bitmap.createBitmap(base, 0, 0, base.width, base.height, android.graphics.Matrix().apply { postRotate(degree) }, true)
            val w = rotated.width; val h = rotated.height
            val edges = IntArray(h)
            for (y in 0 until h) {
                var previous = (android.graphics.Color.red(rotated.getPixel(0, y)) + android.graphics.Color.green(rotated.getPixel(0, y)) + android.graphics.Color.blue(rotated.getPixel(0, y))) / 3
                for (x in 2 until w step 2) {
                    val color = rotated.getPixel(x, y)
                    val gray = (android.graphics.Color.red(color) + android.graphics.Color.green(color) + android.graphics.Color.blue(color)) / 3
                    if (kotlin.math.abs(gray - previous) > 55) edges[y]++
                    previous = gray
                }
            }
            val threshold = maxOf(14, w / 42)
            val minRun = maxOf(10, h / 55)
            var start = -1; var last = -1
            for (y in 0 until h) {
                if (edges[y] >= threshold) { if (start < 0) start = y; last = y }
                else if (start >= 0 && y - last > 2) {
                    val length = last - start + 1
                    if (length >= minRun) {
                        val avg = edges.slice(start..last).average()
                        val score = avg * kotlin.math.sqrt(length.toDouble())
                        val top = (start - (length * .08).toInt()).coerceAtLeast(0)
                        val bottom = (last + (length * .72).toInt()).coerceAtMost(h - 1)
                        val crop = android.graphics.Bitmap.createBitmap(rotated, 0, top, w, (bottom - top + 1).coerceAtLeast(1))
                        val candidate = LinearCrop(crop, last - top, true, score)
                        if (best == null || candidate.score > best!!.score) { best?.bitmap?.recycle(); best = candidate } else candidate.bitmap.recycle() 
                    }
                    start = -1; last = -1
                }
            }
            if (start >= 0) {
                val length = last - start + 1
                if (length >= minRun) {
                    val avg = edges.slice(start..last).average(); val score = avg * kotlin.math.sqrt(length.toDouble())
                    val top = (start - (length * .08).toInt()).coerceAtLeast(0); val bottom = (last + (length * .72).toInt()).coerceAtMost(h - 1)
                    val candidate = LinearCrop(android.graphics.Bitmap.createBitmap(rotated, 0, top, w, (bottom - top + 1).coerceAtLeast(1)), last - top, true, score)
                    if (best == null || candidate.score > best!!.score) { best?.bitmap?.recycle(); best = candidate } else candidate.bitmap.recycle()
                }
            }
            if (rotated !== base) rotated.recycle()
        }
        val chosen = best ?: LinearCrop(base, base.height / 2, false, 0.0)
        if (base !== source && chosen.bitmap !== base) base.recycle()
        return chosen
    }

    @JavascriptInterface
    fun recognizeDigits(base64Image: String, requestId: String) {
        try {
            val bytes = Base64.decode(base64Image, Base64.DEFAULT)
            val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: throw IllegalArgumentException("Camera frame could not be decoded")
            val region = localizedBarcodeCrop(bitmap)
            val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
            recognizer.process(InputImage.fromBitmap(region.bitmap, 0))
                .addOnSuccessListener { result ->
                    val textLines = result.textBlocks.flatMap { it.lines }
                    val tokens = textLines.flatMap { line ->
                        val box = line.boundingBox ?: return@flatMap emptyList<OcrToken>()
                        Regex("[0-9]{1,18}").findAll(line.text).map { OcrToken(it.value, Rect(box)) }.toList()
                    }
                    val candidates = mutableListOf<String>()
                    // Some EAN-13 labels print the first digit separately from the following 12.
                    // Combine only digits OCR actually read, using text adjacency or their measured positions.
                    for (line in textLines) {
                        Regex("(?<![0-9])([0-9])\\s+([0-9]{12})(?![0-9])").findAll(line.text).forEach { candidates.add(it.groupValues[1] + it.groupValues[2]) }
                    }
                    val groups = tokens.filter { it.value.length == 12 }
                    val singles = tokens.filter { it.value.length == 1 }
                    for (group in groups) {
                        val prefix = singles.filter { token ->
                            val gap = group.box.left - token.box.right
                            val maxGap = maxOf(48, group.box.height() * 5)
                            gap in 0..maxGap && kotlin.math.abs(group.box.centerY() - token.box.centerY()) <= maxOf(18, group.box.height() * 2)
                        }.minByOrNull { group.box.left - it.box.right }
                        if (prefix != null) candidates.add(prefix.value + group.value)
                    }
                    candidates.addAll(tokens.filter { it.value.length in 5..18 }.map { it.value })
                    val ordered = candidates.distinct().sortedWith(compareBy<String>({ if (validEan13(it)) 0 else 1 }, { if (it.length == 13) 0 else 1 }, { it.length }))
                    val output = (if (region.found) "" else "UNSURE\n") + ordered.joinToString("\n")
                    activity.runOnUiThread { webViewCallback("window.onAuremOcrResult(${JSONObject.quote(requestId)},${JSONObject.quote(output)})") }
                    recognizer.close(); region.bitmap.recycle(); if (region.bitmap !== bitmap) bitmap.recycle()
                }
                .addOnFailureListener { error ->
                    activity.runOnUiThread { webViewCallback("window.onAuremOcrResult(${JSONObject.quote(requestId)},'')") }
                    recognizer.close(); region.bitmap.recycle(); if (region.bitmap !== bitmap) bitmap.recycle()
                }
        } catch (e: Exception) {
            activity.runOnUiThread { webViewCallback("window.onAuremOcrResult(${JSONObject.quote(requestId)},'')") }
        }
    }

    @JavascriptInterface
    fun recognizeFullText(base64Image: String, requestId: String) {
        try {
            val bytes = Base64.decode(base64Image, Base64.DEFAULT)
            val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: throw IllegalArgumentException("Image could not be decoded")
            val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
            recognizer.process(InputImage.fromBitmap(bitmap, 0))
                .addOnSuccessListener { result ->
                    val fullText = result.text
                    activity.runOnUiThread { webViewCallback("window.onAuremOcrResult(${JSONObject.quote(requestId)},${JSONObject.quote(fullText)})") }
                    recognizer.close()
                    bitmap.recycle()
                }
                .addOnFailureListener { _ ->
                    activity.runOnUiThread { webViewCallback("window.onAuremOcrResult(${JSONObject.quote(requestId)},'')") }
                    recognizer.close()
                    bitmap.recycle()
                }
        } catch (e: Exception) {
            activity.runOnUiThread { webViewCallback("window.onAuremOcrResult(${JSONObject.quote(requestId)},'')") }
        }
    }

    /**
     * Table-aware OCR returning ML Kit blocks, lines, elements and bounding boxes
     * (with EXIF orientation applied) so Offer Manager and FILE TO BOARDS can
     * reconstruct rows/columns dynamically without fragile line-based parsing.
     */
    @JavascriptInterface
    fun recognizeTableLayout(base64Image: String, requestId: String) {
        try {
            val bytes = Base64.decode(base64Image, Base64.DEFAULT)
            val rotationDegrees = try {
                val exif = ExifInterface(ByteArrayInputStream(bytes))
                when (exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                    ExifInterface.ORIENTATION_ROTATE_90 -> 90
                    ExifInterface.ORIENTATION_ROTATE_180 -> 180
                    ExifInterface.ORIENTATION_ROTATE_270 -> 270
                    else -> 0
                }
            } catch (_: Exception) {
                0
            }
            val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                ?: throw IllegalArgumentException("Image could not be decoded")
            val uprightW = if (rotationDegrees == 90 || rotationDegrees == 270) bitmap.height else bitmap.width
            val uprightH = if (rotationDegrees == 90 || rotationDegrees == 270) bitmap.width else bitmap.height
            val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
            recognizer.process(InputImage.fromBitmap(bitmap, rotationDegrees))
                .addOnSuccessListener { result ->
                    val root = JSONObject()
                    root.put("width", uprightW)
                    root.put("height", uprightH)
                    root.put("rotation", rotationDegrees)
                    root.put("text", result.text)
                    val blocksArr = JSONArray()
                    for (block in result.textBlocks) {
                        val bObj = JSONObject()
                        bObj.put("text", block.text)
                        block.boundingBox?.let { rect ->
                            bObj.put("box", JSONArray(listOf(rect.left, rect.top, rect.right, rect.bottom)))
                        }
                        val linesArr = JSONArray()
                        for (line in block.lines) {
                            val lObj = JSONObject()
                            lObj.put("text", line.text)
                            line.boundingBox?.let { rect ->
                                lObj.put("box", JSONArray(listOf(rect.left, rect.top, rect.right, rect.bottom)))
                            }
                            val elemsArr = JSONArray()
                            for (el in line.elements) {
                                val eObj = JSONObject()
                                eObj.put("text", el.text)
                                el.boundingBox?.let { rect ->
                                    eObj.put("box", JSONArray(listOf(rect.left, rect.top, rect.right, rect.bottom)))
                                }
                                elemsArr.put(eObj)
                            }
                            lObj.put("elements", elemsArr)
                            linesArr.put(lObj)
                        }
                        bObj.put("lines", linesArr)
                        blocksArr.put(bObj)
                    }
                    root.put("blocks", blocksArr)
                    val json = root.toString()
                    activity.runOnUiThread {
                        webViewCallback("window.onAuremOcrResult(${JSONObject.quote(requestId)},${JSONObject.quote(json)})")
                    }
                    recognizer.close()
                    bitmap.recycle()
                }
                .addOnFailureListener {
                    activity.runOnUiThread { webViewCallback("window.onAuremOcrResult(${JSONObject.quote(requestId)},'')") }
                    recognizer.close()
                    bitmap.recycle()
                }
        } catch (_: Exception) {
            activity.runOnUiThread { webViewCallback("window.onAuremOcrResult(${JSONObject.quote(requestId)},'')") }
        }
    }


    private fun webViewCallback(script: String) {
        (activity as? MainActivity)?.runOcrCallback(script)
    }

    @JavascriptInterface
    fun isAndroid(): Boolean {
        return true
    }

    @JavascriptInterface
    fun getSignedInUser(): String {
        return (activity as? MainActivity)?.getSignedInUserJson() ?: "{\"signedIn\":false}"
    }

    @JavascriptInterface
    fun requestGoogleSignIn() {
        activity.runOnUiThread {
            (activity as? MainActivity)?.launchGoogleSignIn()
        }
    }

    @JavascriptInterface
    fun requestSignOut() {
        activity.runOnUiThread {
            (activity as? MainActivity)?.performSignOut()
        }
    }

    @JavascriptInterface
    fun getGoogleIdToken(): String {
        return (activity as? MainActivity)?.getGoogleIdToken() ?: ""
    }

    @JavascriptInterface
    fun clearExpiredSession() {
        activity.runOnUiThread {
            (activity as? MainActivity)?.clearExpiredAuthSession()
        }
    }

    @JavascriptInterface
    fun getOwnerAccessState(): String {
        return (activity as? MainActivity)?.getOwnerAccessStateJson()
            ?: "{\"enforcementActive\":false,\"status\":\"ROLLOUT_DISABLED\",\"blocked\":false,\"isOfflineError\":false}"
    }

    @JavascriptInterface
    fun recheckOwnerAccessNow() {
        (activity as? MainActivity)?.recheckOwnerAccess("manual")
    }

    @JavascriptInterface
    fun checkOwnerAccessBeforeAction(callbackId: String) {
        (activity as? MainActivity)?.checkOwnerBeforeSensitiveAction(callbackId)
    }

    @JavascriptInterface
    fun isBlockedForSensitiveAction(): Boolean = checkBridgeEnforcementBlocked() != null

    @JavascriptInterface
    fun requestBarcodePermission(note: String, callbackId: String) {
        val mainAct = activity as? MainActivity
        val mgr = mainAct?.getOwnerAccessManagerOrNull()
        if (mainAct == null || mgr == null) {
            val errJson = currentOwnerDecisionJson()
            activity.runOnUiThread {
                webViewCallback(
                    "window.onAuremBarcodePermissionResult && window.onAuremBarcodePermissionResult(${JSONObject.quote(callbackId)}, false, ${JSONObject.quote(OwnerAccessManager.CONFIG_ERROR_MESSAGE)}, $errJson)"
                )
            }
            return
        }
        mgr.requestBarcodePermission(note, { mainAct.getGoogleIdToken() }) { ok, message, decision ->
            mainAct.publishOwnerDecision(decision)
            val json = decision.toJson().toString()
            activity.runOnUiThread {
                webViewCallback(
                    "window.onAuremBarcodePermissionResult && window.onAuremBarcodePermissionResult(${JSONObject.quote(callbackId)}, $ok, ${JSONObject.quote(message)}, $json)"
                )
            }
        }
    }

    @JavascriptInterface
    fun generateBansalBarcode(code9: String, manualSp: String, requestId: String) {
        val mainAct = activity as? MainActivity
        val mgr = mainAct?.getOwnerAccessManagerOrNull()
        if (mainAct == null || mgr == null) {
            val errJson = currentOwnerDecisionJson()
            activity.runOnUiThread {
                webViewCallback(
                    "window.onAuremBarcodeGenerated && window.onAuremBarcodeGenerated(${JSONObject.quote(requestId)}, false, '', '', ${JSONObject.quote(OwnerAccessManager.CONFIG_ERROR_MESSAGE)}, $errJson)"
                )
            }
            return
        }
        barcodeExecutor.execute {
            mgr.verifyBarcodeGenerationAccess({ mainAct.getGoogleIdToken() }) { allowed, denyMsg, decision ->
                mainAct.publishOwnerDecision(decision)
                val decisionJson = decision.toJson().toString()
                if (!allowed) {
                    activity.runOnUiThread {
                        webViewCallback(
                            "window.onAuremBarcodeGenerated && window.onAuremBarcodeGenerated(${JSONObject.quote(requestId)}, false, '', '', ${JSONObject.quote(denyMsg)}, $decisionJson)"
                        )
                    }
                    return@verifyBarcodeGenerationAccess
                }
                barcodeExecutor.execute {
                    try {
                        val cleanCode = BansalBarcodeEngine.normalizeCode9(code9)
                        val payload16 = BansalBarcodeEngine.buildPayload16(cleanCode, manualSp)
                        val pngBytes = BansalBarcodeEngine.renderBarcodePng(cleanCode, payload16)
                        cachedBarcodePng.set(cleanCode to pngBytes)
                        val dataUrl = "data:image/png;base64," + Base64.encodeToString(pngBytes, Base64.NO_WRAP)
                        activity.runOnUiThread {
                            webViewCallback(
                                "window.onAuremBarcodeGenerated && window.onAuremBarcodeGenerated(${JSONObject.quote(requestId)}, true, ${JSONObject.quote(dataUrl)}, ${JSONObject.quote(cleanCode)}, '', $decisionJson)"
                            )
                        }
                    } catch (e: Exception) {
                        val msg = e.localizedMessage ?: "Unable to generate Bansal barcode"
                        activity.runOnUiThread {
                            webViewCallback(
                                "window.onAuremBarcodeGenerated && window.onAuremBarcodeGenerated(${JSONObject.quote(requestId)}, false, '', '', ${JSONObject.quote(msg)}, $decisionJson)"
                            )
                        }
                    }
                }
            }
        }
    }

    @JavascriptInterface
    fun downloadBansalBarcodePng(code9: String, requestId: String) {
        val mainAct = activity as? MainActivity
        val mgr = mainAct?.getOwnerAccessManagerOrNull()
        if (mainAct == null || mgr == null) {
            val errJson = currentOwnerDecisionJson()
            activity.runOnUiThread {
                webViewCallback(
                    "window.onAuremBarcodeActionResult && window.onAuremBarcodeActionResult(${JSONObject.quote(requestId)}, false, ${JSONObject.quote(OwnerAccessManager.CONFIG_ERROR_MESSAGE)}, $errJson)"
                )
            }
            return
        }
        barcodeExecutor.execute {
            mgr.verifyBarcodeGenerationAccess({ mainAct.getGoogleIdToken() }) { allowed, denyMsg, decision ->
                mainAct.publishOwnerDecision(decision)
                val decisionJson = decision.toJson().toString()
                if (!allowed) {
                    activity.runOnUiThread {
                        webViewCallback(
                            "window.onAuremBarcodeActionResult && window.onAuremBarcodeActionResult(${JSONObject.quote(requestId)}, false, ${JSONObject.quote(denyMsg)}, $decisionJson)"
                        )
                    }
                    return@verifyBarcodeGenerationAccess
                }
                barcodeExecutor.execute {
                    try {
                        val cleanCode = BansalBarcodeEngine.normalizeCode9(code9)
                        val cached = cachedBarcodePng.get()
                        if (cached == null || cached.first != cleanCode || cached.second.isEmpty()) {
                            throw IllegalStateException("Generate the barcode preview first.")
                        }
                        val fileName = "AUREM_BARCODE_${cleanCode}_${System.currentTimeMillis()}.png"
                        val uri = saveToDownloads(fileName, "image/png", cached.second)
                            ?: throw IllegalStateException("Failed to save PNG to Download/AUREM")
                        Log.i("AUREM_BARCODE", "Saved $fileName ($uri)")
                        activity.runOnUiThread {
                            Toast.makeText(activity, "Saved to Download/AUREM/$fileName", Toast.LENGTH_SHORT).show()
                            webViewCallback(
                                "window.onAuremBarcodeActionResult && window.onAuremBarcodeActionResult(${JSONObject.quote(requestId)}, true, ${JSONObject.quote(fileName)}, $decisionJson)"
                            )
                        }
                    } catch (e: Exception) {
                        val msg = e.localizedMessage ?: "Download failed"
                        activity.runOnUiThread {
                            Toast.makeText(activity, msg, Toast.LENGTH_SHORT).show()
                            webViewCallback(
                                "window.onAuremBarcodeActionResult && window.onAuremBarcodeActionResult(${JSONObject.quote(requestId)}, false, ${JSONObject.quote(msg)}, $decisionJson)"
                            )
                        }
                    }
                }
            }
        }
    }

    @JavascriptInterface
    fun shareBansalBarcodeWhatsApp(code9: String, requestId: String) {
        val mainAct = activity as? MainActivity
        val mgr = mainAct?.getOwnerAccessManagerOrNull()
        if (mainAct == null || mgr == null) {
            val errJson = currentOwnerDecisionJson()
            activity.runOnUiThread {
                webViewCallback(
                    "window.onAuremBarcodeActionResult && window.onAuremBarcodeActionResult(${JSONObject.quote(requestId)}, false, ${JSONObject.quote(OwnerAccessManager.CONFIG_ERROR_MESSAGE)}, $errJson)"
                )
            }
            return
        }
        barcodeExecutor.execute {
            mgr.verifyBarcodeGenerationAccess({ mainAct.getGoogleIdToken() }) { allowed, denyMsg, decision ->
                mainAct.publishOwnerDecision(decision)
                val decisionJson = decision.toJson().toString()
                if (!allowed) {
                    activity.runOnUiThread {
                        webViewCallback(
                            "window.onAuremBarcodeActionResult && window.onAuremBarcodeActionResult(${JSONObject.quote(requestId)}, false, ${JSONObject.quote(denyMsg)}, $decisionJson)"
                        )
                    }
                    return@verifyBarcodeGenerationAccess
                }
                barcodeExecutor.execute {
                    try {
                        val cleanCode = BansalBarcodeEngine.normalizeCode9(code9)
                        val cached = cachedBarcodePng.get()
                        if (cached == null || cached.first != cleanCode || cached.second.isEmpty()) {
                            throw IllegalStateException("Generate the barcode preview first.")
                        }
                        val shareDir = File(activity.cacheDir, "shares").apply { if (!exists()) mkdirs() }
                        val cutoff = System.currentTimeMillis() - 30 * 60 * 1000L
                        shareDir.listFiles { f -> f.name.startsWith("AUREM_BARCODE_") && f.name.endsWith(".png") }
                            ?.forEach { old -> if (old.lastModified() < cutoff) old.delete() }

                        val fileName = "AUREM_BARCODE_${cleanCode}_${System.currentTimeMillis()}.png"
                        val tempFile = File(shareDir, fileName)
                        FileOutputStream(tempFile).use { it.write(cached.second) }
                        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", tempFile)

                        activity.runOnUiThread {
                            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                                type = "image/png"
                                putExtra(Intent.EXTRA_STREAM, uri)
                                putExtra(Intent.EXTRA_SUBJECT, "Bansal Barcode $cleanCode")
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            }
                            val pm = activity.packageManager
                            val installedPkg = listOf("com.whatsapp", "com.whatsapp.w4b").firstOrNull { pkg ->
                                try {
                                    pm.getPackageInfo(pkg, 0)
                                    true
                                } catch (_: Exception) {
                                    false
                                }
                            }
                            if (installedPkg != null) {
                                shareIntent.setPackage(installedPkg)
                                try {
                                    activity.startActivity(shareIntent)
                                    webViewCallback(
                                        "window.onAuremBarcodeActionResult && window.onAuremBarcodeActionResult(${JSONObject.quote(requestId)}, true, ${JSONObject.quote(fileName)}, $decisionJson)"
                                    )
                                    return@runOnUiThread
                                } catch (e: Exception) {
                                    Log.w("AUREM_BARCODE", "Direct WhatsApp PNG share fallback to chooser", e)
                                    shareIntent.setPackage(null)
                                }
                            }
                            val chooser = Intent.createChooser(shareIntent, "Share Barcode PNG with")
                            activity.startActivity(chooser)
                            webViewCallback(
                                "window.onAuremBarcodeActionResult && window.onAuremBarcodeActionResult(${JSONObject.quote(requestId)}, true, ${JSONObject.quote(fileName)}, $decisionJson)"
                            )
                        }
                    } catch (e: Exception) {
                        val msg = e.localizedMessage ?: "WhatsApp share failed"
                        activity.runOnUiThread {
                            Toast.makeText(activity, msg, Toast.LENGTH_SHORT).show()
                            webViewCallback(
                                "window.onAuremBarcodeActionResult && window.onAuremBarcodeActionResult(${JSONObject.quote(requestId)}, false, ${JSONObject.quote(msg)}, $decisionJson)"
                            )
                        }
                    }
                }
            }
        }
    }

    @JavascriptInterface
    fun getRSoftLiveState(): String {
        val mainAct = activity as? MainActivity
        val mgr = mainAct?.getOwnerAccessManagerOrNull()
        val liveMgr = mainAct?.getRSoftLiveSessionManagerOrNull()
        val decision = mgr?.currentDecisionSnapshot()
        return liveMgr?.getStatusJson(decision)?.toString()
            ?: JSONObject().apply {
                put("liveEnabled", false)
                put("authorized", false)
                put("authReasonCode", "UNAVAILABLE")
                put("authMessage", "LIVE price service unavailable.")
                put("bridgeConfigured", false)
                put("connectionState", LiveConnectionState.NOT_CONFIGURED.name)
            }.toString()
    }

    @JavascriptInterface
    fun setRSoftLiveEnabled(enabled: Boolean, requestId: String) {
        val mainAct = activity as? MainActivity
        val mgr = mainAct?.getOwnerAccessManagerOrNull()
        val liveMgr = mainAct?.getRSoftLiveSessionManagerOrNull()
        if (mainAct == null || mgr == null || liveMgr == null) {
            val fallback = JSONObject().apply {
                put("requestId", requestId)
                put("ok", false)
                put("liveEnabled", false)
                put("authorized", false)
                put("connectionState", LiveConnectionState.UNAUTHORIZED.name)
                put("message", OwnerAccessManager.CONFIG_ERROR_MESSAGE)
            }.toString()
            activity.runOnUiThread {
                webViewCallback("window.onAuremLivePriceToggleResult && window.onAuremLivePriceToggleResult(${JSONObject.quote(requestId)}, $fallback)")
            }
            return
        }
        if (!enabled) {
            liveMgr.setLiveEnabled(false, mgr.currentDecisionSnapshot())
            val stateObj = liveMgr.getStatusJson(mgr.currentDecisionSnapshot()).apply {
                put("requestId", requestId)
                put("ok", true)
                put("message", "")
            }.toString()
            activity.runOnUiThread {
                webViewCallback("window.onAuremLivePriceToggleResult && window.onAuremLivePriceToggleResult(${JSONObject.quote(requestId)}, $stateObj)")
                webViewCallback("window.onAuremLivePriceStateChanged && window.onAuremLivePriceStateChanged($stateObj)")
            }
            return
        }
        // Always perform live server-side authorization check before enabling LIVE mode
        barcodeExecutor.execute {
            mgr.verifyBarcodeGenerationAccess({ mainAct.getGoogleIdToken() }) { allowed, denyMsg, decision ->
                mainAct.publishOwnerDecision(decision)
                val (ok, msg) = if (!allowed) {
                    liveMgr.setLiveEnabled(false, decision)
                    false to denyMsg.ifBlank { "LIVE price access requires Owner approval." }
                } else {
                    liveMgr.setLiveEnabled(true, decision)
                }
                val stateJson = liveMgr.getStatusJson(decision).apply {
                    put("requestId", requestId)
                    put("ok", ok)
                    put("message", msg)
                }.toString()
                activity.runOnUiThread {
                    webViewCallback("window.onAuremLivePriceToggleResult && window.onAuremLivePriceToggleResult(${JSONObject.quote(requestId)}, $stateJson)")
                    webViewCallback("window.onAuremLivePriceStateChanged && window.onAuremLivePriceStateChanged($stateJson)")
                }
            }
        }
    }

    @JavascriptInterface
    fun lookupRSoftLivePrice(barcode: String, expectedCode9: String, requestId: String) {
        val mainAct = activity as? MainActivity
        val mgr = mainAct?.getOwnerAccessManagerOrNull()
        val liveMgr = mainAct?.getRSoftLiveSessionManagerOrNull()
        if (mainAct == null || mgr == null || liveMgr == null) {
            val payload = JSONObject().apply {
                put("ok", false)
                put("status", "UNAUTHORIZED")
                put("requestId", requestId)
                put("connectionState", LiveConnectionState.UNAUTHORIZED.name)
                put("errorCode", "UNAVAILABLE")
                put("message", OwnerAccessManager.CONFIG_ERROR_MESSAGE)
            }.toString()
            activity.runOnUiThread {
                webViewCallback("window.onAuremLivePriceResult && window.onAuremLivePriceResult(${JSONObject.quote(requestId)}, $payload)")
            }
            return
        }
        val decision = mgr.currentDecisionSnapshot()
        liveMgr.lookupProductAsync(
            barcodeRaw = barcode,
            expectedCode9 = expectedCode9,
            requestId = requestId,
            decision = decision
        ) { result ->
            val resultJson = result.toJson().toString()
            val stateJson = liveMgr.getStatusJson(mgr.currentDecisionSnapshot()).toString()
            activity.runOnUiThread {
                webViewCallback("window.onAuremLivePriceResult && window.onAuremLivePriceResult(${JSONObject.quote(requestId)}, $resultJson)")
                webViewCallback("window.onAuremLivePriceStateChanged && window.onAuremLivePriceStateChanged($stateJson)")
            }
        }
    }

    @JavascriptInterface
    fun cancelRSoftLiveLookup(requestId: String) {
        (activity as? MainActivity)?.getRSoftLiveSessionManagerOrNull()?.cancelRequest(requestId)
    }

    @JavascriptInterface
    fun launchNotebookCamera() {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            activity.runOnUiThread {
                Toast.makeText(activity, blockedMsg, Toast.LENGTH_SHORT).show()
                webViewCallback("window.onAuremNotebookPhotoError && window.onAuremNotebookPhotoError(${JSONObject.quote(blockedMsg)})")
            }
            return
        }
        activity.runOnUiThread {
            (activity as? MainActivity)?.launchNotebookCameraCapture()
        }
    }

    @JavascriptInterface
    fun launchSmartReplicaCamera() {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            activity.runOnUiThread {
                Toast.makeText(activity, blockedMsg, Toast.LENGTH_SHORT).show()
                webViewCallback("window.onAuremReplicaPhotoError && window.onAuremReplicaPhotoError(${JSONObject.quote(blockedMsg)})")
            }
            return
        }
        activity.runOnUiThread {
            (activity as? MainActivity)?.launchReplicaCameraCapture()
        }
    }

    @JavascriptInterface
    fun processSmartReplica(base64Image: String, requestId: String) {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            val err = JSONObject().apply {
                put("ok", false)
                put("requestId", requestId)
                put("error", blockedMsg)
            }
            activity.runOnUiThread {
                webViewCallback("window.onAuremSmartReplicaProcessed && window.onAuremSmartReplicaProcessed(${JSONObject.quote(requestId)}, ${err})")
            }
            return
        }
        aiExecutor.execute {
            try {
                val result = SmartReplicaProcessor.process(base64Image, requestId)
                activity.runOnUiThread {
                    webViewCallback("window.onAuremSmartReplicaProcessed && window.onAuremSmartReplicaProcessed(${JSONObject.quote(requestId)}, ${result})")
                }
            } catch (e: Exception) {
                Log.e("SMART_REPLICA", "processSmartReplica failed", e)
                val err = JSONObject().apply {
                    put("ok", false)
                    put("requestId", requestId)
                    put("error", e.localizedMessage ?: "Failed to process replica image")
                }
                activity.runOnUiThread {
                    webViewCallback("window.onAuremSmartReplicaProcessed && window.onAuremSmartReplicaProcessed(${JSONObject.quote(requestId)}, ${err})")
                }
            }
        }
    }

    private fun postTranslateRequest(cleanName: String, token: String): Pair<Int, String> {
        var conn: javax.net.ssl.HttpsURLConnection? = null
        return try {
            val url = java.net.URL("https://aurem-ai-test.grnpatan8953.workers.dev/translate")
            conn = (url.openConnection() as javax.net.ssl.HttpsURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15000
                readTimeout = 25000
                doInput = true
                doOutput = true
                useCaches = false
                setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                setRequestProperty("Authorization", "Bearer $token")
            }
            val payload = JSONObject().put("productName", cleanName).toString()
            conn.outputStream.use { os ->
                os.write(payload.toByteArray(Charsets.UTF_8))
                os.flush()
            }
            val code = conn.responseCode
            val rawBody = try {
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                stream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
            } catch (_: Exception) {
                ""
            }
            code to rawBody
        } finally {
            conn?.disconnect()
        }
    }

    private fun postSmartReplicaAnalyzeRequest(
        imageDataUrl: String,
        ocrHintsJson: String,
        token: String
    ): Pair<Int, String> {
        var conn: javax.net.ssl.HttpsURLConnection? = null
        return try {
            val url = java.net.URL("https://aurem-ai-test.grnpatan8953.workers.dev/smart-replica/analyze")
            conn = (url.openConnection() as javax.net.ssl.HttpsURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15000
                readTimeout = 45000
                doInput = true
                doOutput = true
                useCaches = false
                setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                setRequestProperty("Authorization", "Bearer $token")
            }
            val hintsArray = try {
                if (ocrHintsJson.isBlank()) JSONArray() else JSONArray(ocrHintsJson)
            } catch (_: Exception) {
                JSONArray()
            }
            val payload = JSONObject()
                .put("imageDataUrl", imageDataUrl)
                .put("ocrHints", hintsArray)
                .toString()
            conn.outputStream.use { os ->
                os.write(payload.toByteArray(Charsets.UTF_8))
                os.flush()
            }
            val code = conn.responseCode
            val rawBody = try {
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                stream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
            } catch (_: Exception) {
                ""
            }
            code to rawBody
        } finally {
            conn?.disconnect()
        }
    }

    @JavascriptInterface
    fun analyzeSmartReplicaVision(
        imageDataUrl: String,
        ocrHintsJson: String,
        idToken: String,
        requestId: String
    ) {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            activity.runOnUiThread {
                webViewCallback(
                    "window.onAuremSmartReplicaAnalyzed && window.onAuremSmartReplicaAnalyzed(${JSONObject.quote(requestId)}, false, '', ${JSONObject.quote(blockedMsg)})"
                )
            }
            return
        }
        aiExecutor.execute {
            val cleanImg = imageDataUrl.trim()
            if (cleanImg.isEmpty()) {
                activity.runOnUiThread {
                    webViewCallback(
                        "window.onAuremSmartReplicaAnalyzed && window.onAuremSmartReplicaAnalyzed(${JSONObject.quote(requestId)}, false, '', 'Capture or select a board image first.')"
                    )
                }
                return@execute
            }
            val mainAct = activity as? MainActivity
            var effectiveToken = idToken.ifBlank { mainAct?.getGoogleIdToken() ?: "" }
            if (effectiveToken.isBlank() && mainAct != null) {
                effectiveToken = mainAct.refreshGoogleIdTokenSilentlyForAction()
            }
            if (effectiveToken.isBlank()) {
                activity.runOnUiThread {
                    webViewCallback(
                        "window.onAuremSmartReplicaAnalyzed && window.onAuremSmartReplicaAnalyzed(${JSONObject.quote(requestId)}, false, '', 'Google Sign-In required for cloud AI layout reconstruction; using on-device reconstruction.')"
                    )
                }
                return@execute
            }
            try {
                var (code, rawBody) = postSmartReplicaAnalyzeRequest(cleanImg, ocrHintsJson, effectiveToken)
                if (code == 401 && mainAct != null) {
                    mainAct.clearExpiredAuthSession()
                    val refreshed = mainAct.refreshGoogleIdTokenSilentlyForAction()
                    if (refreshed.isNotBlank() && refreshed != effectiveToken) {
                        effectiveToken = refreshed
                        val retried = postSmartReplicaAnalyzeRequest(cleanImg, ocrHintsJson, effectiveToken)
                        code = retried.first
                        rawBody = retried.second
                    }
                }
                if (code in 200..299) {
                    val json = try { JSONObject(rawBody) } catch (_: Exception) { JSONObject() }
                    val bp = json.optJSONObject("blueprint")
                    if (json.optBoolean("ok", false) && bp != null) {
                        val envelope = JSONObject()
                            .put("provider", json.optString("provider", "ai"))
                            .put("model", json.optString("model", ""))
                            .put("blueprint", bp)
                            .toString()
                        activity.runOnUiThread {
                            webViewCallback(
                                "window.onAuremSmartReplicaAnalyzed && window.onAuremSmartReplicaAnalyzed(${JSONObject.quote(requestId)}, true, ${JSONObject.quote(envelope)}, '')"
                            )
                        }
                    } else {
                        val msg = json.optString("error", "AI Vision did not return a valid blueprint.")
                        activity.runOnUiThread {
                            webViewCallback(
                                "window.onAuremSmartReplicaAnalyzed && window.onAuremSmartReplicaAnalyzed(${JSONObject.quote(requestId)}, false, '', ${JSONObject.quote(msg)})"
                            )
                        }
                    }
                } else {
                    if (code == 401) {
                        (activity as? MainActivity)?.clearExpiredAuthSession()
                    }
                    val serverErr = try { JSONObject(rawBody).optString("error", rawBody) } catch (_: Exception) { rawBody }
                    val msg = serverErr.ifBlank { "Smart Replica AI request failed (HTTP $code)" }
                    activity.runOnUiThread {
                        webViewCallback(
                            "window.onAuremSmartReplicaAnalyzed && window.onAuremSmartReplicaAnalyzed(${JSONObject.quote(requestId)}, false, '', ${JSONObject.quote(msg)})"
                        )
                    }
                }
            } catch (e: Exception) {
                Log.w("SMART_REPLICA_AI", "analyzeSmartReplicaVision failed: ${e.message}")
                val msg = e.localizedMessage ?: "Cloud Smart Replica AI unavailable"
                activity.runOnUiThread {
                    webViewCallback(
                        "window.onAuremSmartReplicaAnalyzed && window.onAuremSmartReplicaAnalyzed(${JSONObject.quote(requestId)}, false, '', ${JSONObject.quote(msg)})"
                    )
                }
            }
        }
    }

    @JavascriptInterface
    fun generateGujaratiName(englishName: String, idToken: String, requestId: String) {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            activity.runOnUiThread {
                webViewCallback("window.onAuremGujaratiGenerated && window.onAuremGujaratiGenerated(${JSONObject.quote(requestId)}, false, '', ${JSONObject.quote(blockedMsg)})")
            }
            return
        }
        aiExecutor.execute {
            val cleanName = englishName.trim()
            if (cleanName.isEmpty()) {
                activity.runOnUiThread {
                    webViewCallback("window.onAuremGujaratiGenerated && window.onAuremGujaratiGenerated(${JSONObject.quote(requestId)}, false, '', 'Enter an English product name first.')")
                }
                return@execute
            }
            val mainAct = activity as? MainActivity
            var effectiveToken = idToken.ifBlank { mainAct?.getGoogleIdToken() ?: "" }
            if (effectiveToken.isBlank() && mainAct != null) {
                effectiveToken = mainAct.refreshGoogleIdTokenSilentlyForAction()
            }
            if (effectiveToken.isBlank()) {
                activity.runOnUiThread {
                    webViewCallback("window.onAuremGujaratiGenerated && window.onAuremGujaratiGenerated(${JSONObject.quote(requestId)}, false, '', 'Google Sign-In session refresh unavailable. Sign in with Google or type Gujarati manually.')")
                }
                return@execute
            }
            try {
                var (code, rawBody) = postTranslateRequest(cleanName, effectiveToken)
                if (code == 401 && mainAct != null) {
                    mainAct.clearExpiredAuthSession()
                    val refreshed = mainAct.refreshGoogleIdTokenSilentlyForAction()
                    if (refreshed.isNotBlank() && refreshed != effectiveToken) {
                        effectiveToken = refreshed
                        val retried = postTranslateRequest(cleanName, effectiveToken)
                        code = retried.first
                        rawBody = retried.second
                    }
                }
                if (code in 200..299) {
                    val json = try { JSONObject(rawBody) } catch (_: Exception) { JSONObject() }
                    val guj = json.optString("gujaratiName", "").trim()
                    if (guj.isNotEmpty()) {
                        activity.runOnUiThread {
                            webViewCallback("window.onAuremGujaratiGenerated && window.onAuremGujaratiGenerated(${JSONObject.quote(requestId)}, true, ${JSONObject.quote(guj)}, '')")
                        }
                    } else {
                        val errMsg = json.optString("error", "Cloudflare translation returned empty output.")
                        activity.runOnUiThread {
                            webViewCallback("window.onAuremGujaratiGenerated && window.onAuremGujaratiGenerated(${JSONObject.quote(requestId)}, false, '', ${JSONObject.quote(errMsg)})")
                        }
                    }
                } else if (code == 401) {
                    activity.runOnUiThread {
                        (activity as? MainActivity)?.clearExpiredAuthSession()
                        webViewCallback("window.onAuremGujaratiGenerated && window.onAuremGujaratiGenerated(${JSONObject.quote(requestId)}, false, '', 'Google Sign-In session expired. Tap Re-check or Sign in with Google, or enter Gujarati manually.')")
                    }
                } else if (code == 400 || code == 404) {
                    val serverErr = try { JSONObject(rawBody).optString("error", "") } catch (_: Exception) { "" }
                    val msg = if (code == 404 || serverErr.contains("prompt", ignoreCase = true)) {
                        "Cloudflare Worker /translate endpoint is not deployed yet. Type or paste Gujarati manually."
                    } else {
                        serverErr.ifBlank { "Translation service error (HTTP $code)." }
                    }
                    activity.runOnUiThread {
                        webViewCallback("window.onAuremGujaratiGenerated && window.onAuremGujaratiGenerated(${JSONObject.quote(requestId)}, false, '', ${JSONObject.quote(msg)})")
                    }
                } else {
                    val parsed = try { JSONObject(rawBody).optString("error", rawBody) } catch (_: Exception) { rawBody }
                    val msg = parsed.ifBlank { "Translation failed (HTTP $code)" }
                    activity.runOnUiThread {
                        webViewCallback("window.onAuremGujaratiGenerated && window.onAuremGujaratiGenerated(${JSONObject.quote(requestId)}, false, '', ${JSONObject.quote(msg)})")
                    }
                }
            } catch (e: java.net.UnknownHostException) {
                activity.runOnUiThread {
                    webViewCallback("window.onAuremGujaratiGenerated && window.onAuremGujaratiGenerated(${JSONObject.quote(requestId)}, false, '', 'Auto-suggestion unavailable offline. Check internet connection or type/paste Gujarati manually.')")
                }
            } catch (e: java.net.SocketTimeoutException) {
                activity.runOnUiThread {
                    webViewCallback("window.onAuremGujaratiGenerated && window.onAuremGujaratiGenerated(${JSONObject.quote(requestId)}, false, '', 'Gujarati suggestion request timed out. Tap Generate to retry or type manually.')")
                }
            } catch (e: Exception) {
                Log.e("AUREM_GUJARATI", "generateGujaratiName failed", e)
                val msg = e.localizedMessage ?: "Network unavailable for Gujarati translation"
                activity.runOnUiThread {
                    webViewCallback("window.onAuremGujaratiGenerated && window.onAuremGujaratiGenerated(${JSONObject.quote(requestId)}, false, '', ${JSONObject.quote(msg)})")
                }
            }
        }
    }

    @JavascriptInterface
    fun generateAiArtwork(prompt: String, orientation: String, idToken: String, referencesJson: String, requestId: String) {
        generateAiArtwork(prompt, orientation, idToken, referencesJson, requestId, "@cf/black-forest-labs/flux-2-klein-4b")
    }

    private fun postGenerateAiRequest(
        prompt: String,
        orientation: String,
        token: String,
        refList: List<ByteArray>,
        modelId: String
    ): Pair<Int, ByteArray> {
        val boundary = "===AUREM_BOUNDARY_" + System.currentTimeMillis() + "==="
        val url = java.net.URL("https://aurem-ai-test.grnpatan8953.workers.dev/generate")
        val conn = url.openConnection() as javax.net.ssl.HttpsURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 30000
            conn.readTimeout = 120000
            conn.doInput = true
            conn.doOutput = true
            conn.useCaches = false
            conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
            if (token.isNotBlank()) {
                conn.setRequestProperty("Authorization", "Bearer $token")
            }

            val width = if (orientation.equals("portrait", ignoreCase = true)) 768 else 1024
            val height = if (orientation.equals("portrait", ignoreCase = true)) 1024 else 768

            conn.outputStream.use { os ->
                fun writeTextPart(name: String, value: String) {
                    os.write(("--$boundary\r\n").toByteArray())
                    os.write(("Content-Disposition: form-data; name=\"$name\"\r\n\r\n").toByteArray())
                    os.write(value.toByteArray(Charsets.UTF_8))
                    os.write("\r\n".toByteArray())
                }

                fun writeBinaryPart(name: String, bytes: ByteArray, filename: String) {
                    os.write(("--$boundary\r\n").toByteArray())
                    os.write(("Content-Disposition: form-data; name=\"$name\"; filename=\"$filename\"\r\n").toByteArray())
                    os.write(("Content-Type: image/jpeg\r\n\r\n").toByteArray())
                    os.write(bytes)
                    os.write("\r\n".toByteArray())
                }

                writeTextPart("prompt", prompt)
                writeTextPart("model", modelId.ifBlank { "@cf/black-forest-labs/flux-2-klein-4b" })
                writeTextPart("width", width.toString())
                writeTextPart("height", height.toString())

                for ((idx, imgBytes) in refList.withIndex()) {
                    writeBinaryPart("image_$idx", imgBytes, "ref_$idx.jpg")
                }

                os.write(("--$boundary--\r\n").toByteArray())
                os.flush()
            }

            val responseCode = conn.responseCode
            val bytes = try {
                val stream = if (responseCode in 200..299) conn.inputStream else conn.errorStream
                stream?.use { it.readBytes() } ?: ByteArray(0)
            } catch (_: Exception) {
                ByteArray(0)
            }
            return responseCode to bytes
        } finally {
            conn.disconnect()
        }
    }

    @JavascriptInterface
    fun generateAiArtwork(prompt: String, orientation: String, idToken: String, referencesJson: String, requestId: String, modelId: String) {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            activity.runOnUiThread {
                webViewCallback("window.onAuremAiGenerated && window.onAuremAiGenerated(${JSONObject.quote(requestId)}, false, '', ${JSONObject.quote(blockedMsg)})")
            }
            return
        }
        aiExecutor.execute {
            try {
                // Parse reference images JSON array
                val refList = mutableListOf<ByteArray>()
                try {
                    if (referencesJson.isNotBlank()) {
                        val jsonArr = org.json.JSONArray(referencesJson)
                        for (i in 0 until minOf(jsonArr.length(), 4)) {
                            val dataUrl = jsonArr.optString(i, "")
                            if (dataUrl.contains(",")) {
                                val b64 = dataUrl.substringAfter(",")
                                val bytes = Base64.decode(b64, Base64.DEFAULT)
                                if (bytes != null && bytes.isNotEmpty()) {
                                    refList.add(bytes)
                                }
                            }
                        }
                    }
                } catch (e: Exception) {
                    Log.w("AUREM_AI", "Failed to parse reference images", e)
                }

                val mainAct = activity as? MainActivity
                var effectiveToken = idToken.ifBlank { mainAct?.getGoogleIdToken() ?: "" }
                if (effectiveToken.isBlank() && mainAct != null) {
                    effectiveToken = mainAct.refreshGoogleIdTokenSilentlyForAction()
                }

                var (responseCode, bytes) = postGenerateAiRequest(prompt, orientation, effectiveToken, refList, modelId)
                if (responseCode == 401 && mainAct != null) {
                    mainAct.clearExpiredAuthSession()
                    val refreshed = mainAct.refreshGoogleIdTokenSilentlyForAction()
                    if (refreshed.isNotBlank() && refreshed != effectiveToken) {
                        effectiveToken = refreshed
                        val retried = postGenerateAiRequest(prompt, orientation, effectiveToken, refList, modelId)
                        responseCode = retried.first
                        bytes = retried.second
                    }
                }

                if (responseCode in 200..299) {
                    // Validate JPEG magic bytes FF D8 FF
                    if (bytes.size < 10 || bytes[0] != 0xFF.toByte() || bytes[1] != 0xD8.toByte() || bytes[2] != 0xFF.toByte()) {
                        val errText = String(bytes, Charsets.UTF_8)
                        val msg = try { JSONObject(errText).optString("error", errText) } catch (_: Exception) { errText }
                        activity.runOnUiThread {
                            webViewCallback("window.onAuremAiGenerated && window.onAuremAiGenerated(${JSONObject.quote(requestId)}, false, '', ${JSONObject.quote(msg)})")
                        }
                        return@execute
                    }

                    val base64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                    val dataUrl = "data:image/jpeg;base64,$base64"
                    activity.runOnUiThread {
                        webViewCallback("window.onAuremAiGenerated && window.onAuremAiGenerated(${JSONObject.quote(requestId)}, true, ${JSONObject.quote(dataUrl)}, '')")
                    }
                } else {
                    val err = if (bytes.isNotEmpty()) String(bytes, Charsets.UTF_8) else "HTTP $responseCode"
                    val cleanErr = try { JSONObject(err).optString("error", err) } catch (_: Exception) { err }
                    activity.runOnUiThread {
                        if (responseCode == 401) {
                            (activity as? MainActivity)?.clearExpiredAuthSession()
                        }
                        webViewCallback("window.onAuremAiGenerated && window.onAuremAiGenerated(${JSONObject.quote(requestId)}, false, '', ${JSONObject.quote(cleanErr)})")
                    }
                }
            } catch (e: Exception) {
                Log.e("AUREM_AI", "generateAiArtwork failed", e)
                val errMsg = e.localizedMessage ?: "Network connection failed"
                activity.runOnUiThread {
                    webViewCallback("window.onAuremAiGenerated && window.onAuremAiGenerated(${JSONObject.quote(requestId)}, false, '', ${JSONObject.quote(errMsg)})")
                }
            }
        }
    }

    @JavascriptInterface
    fun saveFile(base64Data: String, fileName: String, mimeType: String) {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            activity.runOnUiThread { Toast.makeText(activity, blockedMsg, Toast.LENGTH_SHORT).show() }
            return
        }
        pdfIoExecutor.execute {
            val startedAt = System.nanoTime()
            try {
                val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                val savedUri = saveToDownloads(fileName, mimeType, bytes)
                Log.i("AUREM_PDF", "saveFile decode+write ${(System.nanoTime()-startedAt)/1_000_000}ms bytes=${bytes.size}")
                activity.runOnUiThread {
                    if (savedUri != null) showDownloadSuccessDialog(fileName, savedUri, mimeType)
                    else Toast.makeText(activity, "Failed to save $fileName to Downloads", Toast.LENGTH_LONG).show()
                }
            } catch (e: Exception) {
                Log.e("AUREM_PDF", "saveFile failed after ${(System.nanoTime()-startedAt)/1_000_000}ms", e)
                activity.runOnUiThread { Toast.makeText(activity, "Save failed: ${e.message}", Toast.LENGTH_LONG).show() }
            }
        }
    }

    @JavascriptInterface
    fun saveDocumentWithPicker(base64Data: String, fileName: String, mimeType: String, requestId: String) {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            activity.runOnUiThread {
                webViewCallback("window.onAuremDocumentSaveResult && window.onAuremDocumentSaveResult(${JSONObject.quote(requestId)}, false, ${JSONObject.quote(blockedMsg)})")
            }
            return
        }
        pdfIoExecutor.execute {
            try {
                val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                if (bytes.isEmpty()) throw IllegalArgumentException("Backup archive is empty")
                (activity as? MainActivity)?.launchDocumentSavePicker(bytes, fileName, mimeType, requestId)
            } catch (e: Exception) {
                val err = e.localizedMessage ?: "Failed to prepare backup file"
                activity.runOnUiThread {
                    webViewCallback("window.onAuremDocumentSaveResult && window.onAuremDocumentSaveResult(${JSONObject.quote(requestId)}, false, ${JSONObject.quote(err)})")
                }
            }
        }
    }

    @JavascriptInterface
    fun printPdf(base64Data: String, jobTitle: String) {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            activity.runOnUiThread {
                Toast.makeText(activity, blockedMsg, Toast.LENGTH_SHORT).show()
                webViewCallback("window.onAuremPrintError && window.onAuremPrintError(${JSONObject.quote(blockedMsg)})")
            }
            return
        }
        pdfIoExecutor.execute {
            val startedAt = System.nanoTime()
            var tempFile: File? = null
            try {
                // Clean stale temp print jobs older than 30 minutes
                val cutoff = System.currentTimeMillis() - 30 * 60 * 1000L
                activity.cacheDir.listFiles { f -> f.name.startsWith("print_job_") && f.name.endsWith(".pdf") }
                    ?.forEach { old -> if (old.lastModified() < cutoff) old.delete() }

                val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                if (bytes.size < 8) throw IllegalArgumentException("Generated PDF is empty")
                tempFile = File(activity.cacheDir, "print_job_${System.currentTimeMillis()}.pdf")
                tempFile.writeBytes(bytes)

                var pageCount = android.print.PrintDocumentInfo.PAGE_COUNT_UNKNOWN
                var isLandscape = false
                try {
                    android.os.ParcelFileDescriptor.open(tempFile, android.os.ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
                        android.graphics.pdf.PdfRenderer(pfd).use { renderer ->
                            pageCount = renderer.pageCount
                            if (pageCount > 0) {
                                renderer.openPage(0).use { firstPage ->
                                    isLandscape = firstPage.width > firstPage.height
                                }
                            }
                        }
                    }
                } catch (e: Exception) {
                    Log.w("AUREM_PDF", "PdfRenderer inspection fallback: ${e.message}")
                }

                val safeTitle = jobTitle.trim().ifBlank { "AUREM Print Job" }
                Log.i("AUREM_PDF", "printFile decode+write ${(System.nanoTime()-startedAt)/1_000_000}ms bytes=${bytes.size} pages=$pageCount landscape=$isLandscape")
                val printFile = tempFile
                activity.runOnUiThread {
                    if (activity.isFinishing || activity.isDestroyed) {
                        printFile.delete()
                        return@runOnUiThread
                    }
                    val printManager = activity.getSystemService(Context.PRINT_SERVICE) as? PrintManager
                    if (printManager == null) {
                        printFile.delete()
                        Toast.makeText(activity, "Printing service unavailable on this device", Toast.LENGTH_LONG).show()
                        return@runOnUiThread
                    }
                    val adapter = PdfPrintDocumentAdapter(printFile, safeTitle, pageCount)
                    val mediaSize = if (isLandscape) PrintAttributes.MediaSize.ISO_A4.asLandscape() else PrintAttributes.MediaSize.ISO_A4
                    val attributes = PrintAttributes.Builder()
                        .setMediaSize(mediaSize)
                        .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                        .build()
                    printManager.print(safeTitle, adapter, attributes)
                }
            } catch (e: Exception) {
                tempFile?.delete()
                Log.e("AUREM_PDF", "printPdf failed after ${(System.nanoTime()-startedAt)/1_000_000}ms", e)
                val errMsg = e.message ?: "Print setup error"
                activity.runOnUiThread {
                    Toast.makeText(activity, "Print setup failed: $errMsg", Toast.LENGTH_LONG).show()
                    webViewCallback("window.onAuremPrintError && window.onAuremPrintError(${JSONObject.quote(errMsg)})")
                }
            }
        }
    }

    @JavascriptInterface
    fun sharePdf(base64Data: String, fileName: String, targetPackage: String) {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            activity.runOnUiThread { Toast.makeText(activity, blockedMsg, Toast.LENGTH_SHORT).show() }
            return
        }
        pdfIoExecutor.execute {
            val startedAt = System.nanoTime()
            try {
                val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                val shareDir = File(activity.cacheDir, "shares")
                if (!shareDir.exists()) shareDir.mkdirs()
                val tempFile = File(shareDir, fileName)
                FileOutputStream(tempFile).use { it.write(bytes) }

                val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", tempFile)
                Log.i("AUREM_PDF", "sharePdf written in ${(System.nanoTime()-startedAt)/1_000_000}ms bytes=${bytes.size}")

                activity.runOnUiThread {
                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                        type = "application/pdf"
                        putExtra(Intent.EXTRA_STREAM, uri)
                        putExtra(Intent.EXTRA_SUBJECT, fileName)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }

                    if (targetPackage.equals("whatsapp", ignoreCase = true)) {
                        val pm = activity.packageManager
                        val whatsappPackages = listOf("com.whatsapp", "com.whatsapp.w4b")
                        val installedPkg = whatsappPackages.firstOrNull { pkg ->
                            try {
                                pm.getPackageInfo(pkg, 0)
                                true
                            } catch (_: Exception) {
                                false
                            }
                        }

                        if (installedPkg != null) {
                            shareIntent.setPackage(installedPkg)
                            try {
                                activity.startActivity(shareIntent)
                                return@runOnUiThread
                            } catch (e: Exception) {
                                Log.w("AUREM_SHARE", "Direct launch of WhatsApp failed, falling back to chooser", e)
                            }
                        } else {
                            Toast.makeText(activity, "WhatsApp not found on device; opening share options.", Toast.LENGTH_SHORT).show()
                        }
                    }

                    val chooser = Intent.createChooser(shareIntent, "Share PDF with")
                    activity.startActivity(chooser)
                }
            } catch (e: Exception) {
                Log.e("AUREM_SHARE", "sharePdf failed", e)
                activity.runOnUiThread {
                    Toast.makeText(activity, "Share PDF failed: ${e.message}", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    @JavascriptInterface
    fun shareMultipleFiles(filesJson: String, subject: String) {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            activity.runOnUiThread { Toast.makeText(activity, blockedMsg, Toast.LENGTH_SHORT).show() }
            return
        }
        pdfIoExecutor.execute {
            try {
                val arr = org.json.JSONArray(filesJson)
                if (arr.length() == 0) {
                    activity.runOnUiThread {
                        Toast.makeText(activity, "No imported reports available to share.", Toast.LENGTH_SHORT).show()
                    }
                    return@execute
                }
                val shareDir = File(activity.cacheDir, "shares")
                if (!shareDir.exists()) shareDir.mkdirs()
                val cutoff = System.currentTimeMillis() - 2 * 60 * 60 * 1000L
                shareDir.listFiles()?.forEach { old ->
                    if (old.isFile && old.name.startsWith("report_share_") && old.lastModified() < cutoff) {
                        old.delete()
                    }
                }

                val uris = ArrayList<Uri>()
                val mimeSet = LinkedHashSet<String>()
                for (i in 0 until arr.length()) {
                    val obj = arr.getJSONObject(i)
                    val rawName = obj.optString("fileName", "report_${i + 1}.csv")
                    val safeName = File(rawName).name.replace(Regex("[^A-Za-z0-9._ -]"), "_").trim().ifBlank { "report_${i + 1}.bin" }
                    val mime = obj.optString("mimeType", "application/octet-stream").trim().ifBlank { "application/octet-stream" }
                    val b64 = obj.optString("base64", "")
                    if (b64.isBlank()) continue
                    val bytes = Base64.decode(b64, Base64.DEFAULT)
                    if (bytes.isEmpty()) continue
                    val outFile = File(shareDir, "report_share_${i + 1}_$safeName")
                    FileOutputStream(outFile).use { it.write(bytes) }
                    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", outFile)
                    uris.add(uri)
                    mimeSet.add(mime)
                }

                if (uris.isEmpty()) {
                    activity.runOnUiThread {
                        Toast.makeText(activity, "Could not prepare report files for sharing.", Toast.LENGTH_SHORT).show()
                    }
                    return@execute
                }

                val resolvedMime = if (mimeSet.size == 1) mimeSet.first() else "*/*"
                val safeSubject = subject.trim().ifBlank { "AUREM Imported Reports" }
                activity.runOnUiThread {
                    val intent = if (uris.size == 1) {
                        Intent(Intent.ACTION_SEND).apply {
                            type = resolvedMime
                            putExtra(Intent.EXTRA_STREAM, uris[0])
                            putExtra(Intent.EXTRA_SUBJECT, safeSubject)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                    } else {
                        Intent(Intent.ACTION_SEND_MULTIPLE).apply {
                            type = resolvedMime
                            putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
                            putExtra(Intent.EXTRA_SUBJECT, safeSubject)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                    }
                    val chooser = Intent.createChooser(intent, "Share Imported Reports")
                    activity.startActivity(chooser)
                }
            } catch (e: Exception) {
                Log.e("AUREM_SHARE", "shareMultipleFiles failed", e)
                activity.runOnUiThread {
                    Toast.makeText(activity, "Share failed: ${e.message}", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun saveToDownloads(fileName: String, mimeType: String, bytes: ByteArray): Uri? {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val contentValues = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                    put(MediaStore.Downloads.MIME_TYPE, mimeType)
                    put(MediaStore.Downloads.RELATIVE_PATH, "Download/AUREM")
                }
                val resolver = activity.contentResolver
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, contentValues)
                if (uri != null) {
                    resolver.openOutputStream(uri)?.use { it.write(bytes) }
                }
                uri
            } else {
                val downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                val auremDir = File(downloadsDir, "AUREM")
                if (!auremDir.exists()) auremDir.mkdirs()
                val file = File(auremDir, fileName)
                FileOutputStream(file).use { it.write(bytes) }
                MediaScannerConnection.scanFile(activity, arrayOf(file.absolutePath), arrayOf(mimeType), null)
                FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
            }
        } catch (e: Exception) {
            e.printStackTrace()
            null
        }
    }

    private fun saveFileToDownloads(fileName: String, mimeType: String, sourceFile: File): Uri? {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val contentValues = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                    put(MediaStore.Downloads.MIME_TYPE, mimeType)
                    put(MediaStore.Downloads.RELATIVE_PATH, "Download/AUREM")
                }
                val resolver = activity.contentResolver
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, contentValues)
                if (uri != null) {
                    resolver.openOutputStream(uri)?.use { out ->
                        sourceFile.inputStream().use { input -> input.copyTo(out, 64 * 1024) }
                        out.flush()
                    }
                }
                uri
            } else {
                val downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                val auremDir = File(downloadsDir, "AUREM")
                if (!auremDir.exists()) auremDir.mkdirs()
                val file = File(auremDir, fileName)
                FileOutputStream(file).use { out ->
                    sourceFile.inputStream().use { input -> input.copyTo(out, 64 * 1024) }
                    out.flush()
                }
                MediaScannerConnection.scanFile(activity, arrayOf(file.absolutePath), arrayOf(mimeType), null)
                FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
            }
        } catch (e: Exception) {
            Log.e("AUREM_PDF", "saveFileToDownloads failed", e)
            null
        }
    }

    private fun notifyTurboResult(callbackId: String, ok: Boolean, message: String, metricsJson: JSONObject? = null) {
        if (callbackId.isBlank()) return
        val metricsStr = (metricsJson ?: JSONObject()).toString()
        activity.runOnUiThread {
            webViewCallback(
                "window.onAuremTurboExportResult && window.onAuremTurboExportResult(${JSONObject.quote(callbackId)}, $ok, ${JSONObject.quote(message)}, $metricsStr)"
            )
        }
    }

    private fun executeCachedPdfFileAction(
        pdfFile: File,
        action: String,
        fileNameOrTitle: String,
        targetPackage: String,
        callbackId: String,
        metrics: JSONObject
    ) {
        val actionStartedNs = System.nanoTime()
        val act = action.trim().lowercase()
        when (act) {
            "save" -> {
                val safeName = TurboExportCache.sanitizeOutputFileName(fileNameOrTitle, ".pdf")
                val savedUri = saveFileToDownloads(safeName, "application/pdf", pdfFile)
                val actionMs = (System.nanoTime() - actionStartedNs) / 1_000_000L
                metrics.put("actionMs", actionMs)
                metrics.put("bytes", pdfFile.length())
                if (savedUri != null) {
                    activity.runOnUiThread { showDownloadSuccessDialog(safeName, savedUri, "application/pdf") }
                    notifyTurboResult(callbackId, true, safeName, metrics)
                } else {
                    activity.runOnUiThread {
                        Toast.makeText(activity, "Failed to save $safeName to Downloads", Toast.LENGTH_LONG).show()
                    }
                    notifyTurboResult(callbackId, false, "Failed to save $safeName to Downloads", metrics)
                }
            }
            "share" -> {
                val safeName = TurboExportCache.sanitizeOutputFileName(fileNameOrTitle, ".pdf")
                val shareDir = File(activity.cacheDir, "shares").apply { if (!exists()) mkdirs() }
                val cutoff = System.currentTimeMillis() - 30 * 60 * 1000L
                shareDir.listFiles { f -> f.name.endsWith(".pdf") }
                    ?.forEach { old -> if (old.lastModified() < cutoff) old.delete() }

                val tempFile = File(shareDir, safeName)
                FileOutputStream(tempFile).use { out ->
                    pdfFile.inputStream().use { input -> input.copyTo(out, 64 * 1024) }
                    out.flush()
                }
                val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", tempFile)
                val actionMs = (System.nanoTime() - actionStartedNs) / 1_000_000L
                metrics.put("actionMs", actionMs)
                metrics.put("bytes", pdfFile.length())

                activity.runOnUiThread {
                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                        type = "application/pdf"
                        putExtra(Intent.EXTRA_STREAM, uri)
                        putExtra(Intent.EXTRA_SUBJECT, safeName)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    if (targetPackage.equals("whatsapp", ignoreCase = true)) {
                        val pm = activity.packageManager
                        val whatsappPackages = listOf("com.whatsapp", "com.whatsapp.w4b")
                        val installedPkg = whatsappPackages.firstOrNull { pkg ->
                            try {
                                pm.getPackageInfo(pkg, 0)
                                true
                            } catch (_: Exception) {
                                false
                            }
                        }
                        if (installedPkg != null) {
                            shareIntent.setPackage(installedPkg)
                            try {
                                activity.startActivity(shareIntent)
                                return@runOnUiThread
                            } catch (e: Exception) {
                                Log.w("AUREM_SHARE", "Direct WhatsApp launch fallback to chooser", e)
                                shareIntent.setPackage(null)
                            }
                        } else {
                            Toast.makeText(activity, "WhatsApp not found on device; opening share options.", Toast.LENGTH_SHORT).show()
                        }
                    }
                    activity.startActivity(Intent.createChooser(shareIntent, "Share PDF with"))
                }
                notifyTurboResult(callbackId, true, safeName, metrics)
            }
            "print" -> {
                var pageCount = android.print.PrintDocumentInfo.PAGE_COUNT_UNKNOWN
                var isLandscape = false
                try {
                    android.os.ParcelFileDescriptor.open(pdfFile, android.os.ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
                        android.graphics.pdf.PdfRenderer(pfd).use { renderer ->
                            pageCount = renderer.pageCount
                            if (pageCount > 0) {
                                renderer.openPage(0).use { firstPage ->
                                    isLandscape = firstPage.width > firstPage.height
                                }
                            }
                        }
                    }
                } catch (e: Exception) {
                    Log.w("AUREM_PDF", "Turbo print inspect fallback: ${e.message}")
                }
                val safeTitle = fileNameOrTitle.trim().ifBlank { "AUREM Print Job" }
                val actionMs = (System.nanoTime() - actionStartedNs) / 1_000_000L
                metrics.put("actionMs", actionMs)
                metrics.put("pages", pageCount)
                metrics.put("bytes", pdfFile.length())

                activity.runOnUiThread {
                    if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
                    val printManager = activity.getSystemService(Context.PRINT_SERVICE) as? PrintManager
                    if (printManager == null) {
                        Toast.makeText(activity, "Printing service unavailable on this device", Toast.LENGTH_LONG).show()
                        return@runOnUiThread
                    }
                    val adapter = PdfPrintDocumentAdapter(pdfFile, safeTitle, pageCount, deleteOnFinish = false)
                    val mediaSize = if (isLandscape) PrintAttributes.MediaSize.ISO_A4.asLandscape() else PrintAttributes.MediaSize.ISO_A4
                    val attributes = PrintAttributes.Builder()
                        .setMediaSize(mediaSize)
                        .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                        .build()
                    printManager.print(safeTitle, adapter, attributes)
                }
                notifyTurboResult(callbackId, true, safeTitle, metrics)
            }
            else -> {
                notifyTurboResult(callbackId, true, pdfFile.name, metrics)
            }
        }
    }

    @JavascriptInterface
    fun hasPreparedExport(exportKey: String): Boolean {
        if (checkBridgeEnforcementBlocked() != null) return false
        return try {
            turboCache.has(exportKey)
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun beginPreparedExportUpload(exportKey: String): Boolean {
        if (checkBridgeEnforcementBlocked() != null) return false
        return try {
            turboCache.beginUpload(exportKey)
            true
        } catch (e: Exception) {
            Log.e("AUREM_TURBO", "beginPreparedExportUpload failed", e)
            false
        }
    }

    @JavascriptInterface
    fun appendPreparedExportChunk(exportKey: String, base64Chunk: String): Boolean {
        if (checkBridgeEnforcementBlocked() != null) return false
        return try {
            val bytes = Base64.decode(base64Chunk, Base64.DEFAULT)
            turboCache.appendUploadChunk(exportKey, bytes)
            true
        } catch (e: Exception) {
            Log.e("AUREM_TURBO", "appendPreparedExportChunk failed", e)
            turboCache.cancelUpload(exportKey)
            false
        }
    }

    @JavascriptInterface
    fun finishPreparedExportUpload(exportKey: String): Boolean {
        if (checkBridgeEnforcementBlocked() != null) return false
        return try {
            turboCache.finishUpload(exportKey)
            true
        } catch (e: Exception) {
            Log.e("AUREM_TURBO", "finishPreparedExportUpload failed", e)
            turboCache.cancelUpload(exportKey)
            false
        }
    }

    @JavascriptInterface
    fun uploadAndExecutePreparedExport(
        exportKey: String,
        base64Pdf: String,
        action: String,
        fileNameOrTitle: String,
        targetPackage: String,
        callbackId: String
    ) {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            activity.runOnUiThread { Toast.makeText(activity, blockedMsg, Toast.LENGTH_SHORT).show() }
            notifyTurboResult(callbackId, false, blockedMsg)
            return
        }
        pdfIoExecutor.execute {
            val startedNs = System.nanoTime()
            try {
                val bytes = Base64.decode(base64Pdf, Base64.DEFAULT)
                val cachedFile = turboCache.putBytes(exportKey, bytes)
                val decodeWriteMs = (System.nanoTime() - startedNs) / 1_000_000L
                val metrics = JSONObject()
                    .put("engine", "webview-fallback-cached")
                    .put("cacheHit", false)
                    .put("bridgeDecodeWriteMs", decodeWriteMs)
                executeCachedPdfFileAction(cachedFile, action, fileNameOrTitle, targetPackage, callbackId, metrics)
            } catch (e: Exception) {
                Log.e("AUREM_TURBO", "uploadAndExecutePreparedExport failed", e)
                val msg = e.localizedMessage ?: "Export failed"
                activity.runOnUiThread { Toast.makeText(activity, msg, Toast.LENGTH_LONG).show() }
                notifyTurboResult(callbackId, false, msg)
            }
        }
    }

    @JavascriptInterface
    fun executePreparedExport(
        exportKey: String,
        action: String,
        fileNameOrTitle: String,
        targetPackage: String,
        callbackId: String
    ) {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            activity.runOnUiThread { Toast.makeText(activity, blockedMsg, Toast.LENGTH_SHORT).show() }
            notifyTurboResult(callbackId, false, blockedMsg)
            return
        }
        pdfIoExecutor.execute {
            try {
                val cachedFile = turboCache.get(exportKey)
                    ?: throw IllegalStateException("Prepared PDF cache entry expired")
                val metrics = JSONObject()
                    .put("engine", "disk-cache-hit")
                    .put("cacheHit", true)
                executeCachedPdfFileAction(cachedFile, action, fileNameOrTitle, targetPackage, callbackId, metrics)
            } catch (e: Exception) {
                Log.e("AUREM_TURBO", "executePreparedExport failed", e)
                val msg = e.localizedMessage ?: "Export failed"
                activity.runOnUiThread { Toast.makeText(activity, msg, Toast.LENGTH_LONG).show() }
                notifyTurboResult(callbackId, false, msg)
            }
        }
    }

    @JavascriptInterface
    fun buildAndExecuteVectorPdf(
        payloadJson: String,
        action: String,
        fileNameOrTitle: String,
        targetPackage: String,
        callbackId: String
    ) {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            activity.runOnUiThread { Toast.makeText(activity, blockedMsg, Toast.LENGTH_SHORT).show() }
            notifyTurboResult(callbackId, false, blockedMsg)
            return
        }
        pdfIoExecutor.execute {
            try {
                val root = JSONObject(payloadJson)
                val exportKey = root.optString("exportKey", "").trim()
                val existing = if (exportKey.isNotEmpty()) turboCache.get(exportKey) else null
                if (existing != null) {
                    val metrics = JSONObject()
                        .put("engine", "native-vector-cache-hit")
                        .put("cacheHit", true)
                    executeCachedPdfFileAction(existing, action, fileNameOrTitle, targetPackage, callbackId, metrics)
                    return@execute
                }
                val build = NativeTurboPdfEngine.buildVectorPdf(payloadJson, turboCache, activity.assets)
                val metrics = JSONObject()
                    .put("engine", "native-vector")
                    .put("cacheHit", false)
                    .put("pages", build.pageCount)
                    .put("templates", build.templateCount)
                    .put("parseMs", build.parseMs)
                    .put("renderMs", build.renderMs)
                    .put("writeMs", build.writeMs)
                    .put("nativeBuildMs", build.totalMs)
                    .put("bytes", build.bytes)
                Log.i("AUREM_TURBO", "Vector PDF built: ${build.pageCount} pages, ${build.templateCount} templates in ${build.totalMs}ms (${build.bytes} bytes)")
                executeCachedPdfFileAction(build.file, action, fileNameOrTitle, targetPackage, callbackId, metrics)
            } catch (e: Exception) {
                Log.e("AUREM_TURBO", "buildAndExecuteVectorPdf failed", e)
                val msg = e.localizedMessage ?: "Vector PDF generation failed"
                activity.runOnUiThread { Toast.makeText(activity, msg, Toast.LENGTH_LONG).show() }
                notifyTurboResult(callbackId, false, msg)
            }
        }
    }

    @JavascriptInterface
    fun buildAndExecuteImageSheetPdf(
        exportKey: String,
        imageDataUrl: String,
        orientation: String,
        boardSize: String,
        copies: Int,
        action: String,
        fileNameOrTitle: String,
        targetPackage: String,
        callbackId: String
    ) {
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            activity.runOnUiThread { Toast.makeText(activity, blockedMsg, Toast.LENGTH_SHORT).show() }
            notifyTurboResult(callbackId, false, blockedMsg)
            return
        }
        pdfIoExecutor.execute {
            try {
                val existing = turboCache.get(exportKey)
                if (existing != null) {
                    val metrics = JSONObject()
                        .put("engine", "native-image-cache-hit")
                        .put("cacheHit", true)
                    executeCachedPdfFileAction(existing, action, fileNameOrTitle, targetPackage, callbackId, metrics)
                    return@execute
                }
                val build = NativeTurboPdfEngine.buildImageSheetPdf(
                    exportKey = exportKey,
                    imageDataUrl = imageDataUrl,
                    orientation = orientation,
                    boardSize = boardSize,
                    copies = copies,
                    cache = turboCache
                )
                val metrics = JSONObject()
                    .put("engine", "native-image-sheet")
                    .put("cacheHit", false)
                    .put("pages", build.pageCount)
                    .put("parseMs", build.parseMs)
                    .put("renderMs", build.renderMs)
                    .put("writeMs", build.writeMs)
                    .put("nativeBuildMs", build.totalMs)
                    .put("bytes", build.bytes)
                Log.i("AUREM_TURBO", "Image-sheet PDF built: ${build.pageCount} pages in ${build.totalMs}ms (${build.bytes} bytes)")
                executeCachedPdfFileAction(build.file, action, fileNameOrTitle, targetPackage, callbackId, metrics)
            } catch (e: Exception) {
                Log.e("AUREM_TURBO", "buildAndExecuteImageSheetPdf failed", e)
                val msg = e.localizedMessage ?: "Studio PDF generation failed"
                activity.runOnUiThread { Toast.makeText(activity, msg, Toast.LENGTH_LONG).show() }
                notifyTurboResult(callbackId, false, msg)
            }
        }
    }

    private fun showDownloadSuccessDialog(fileName: String, uri: Uri, mimeType: String) {
        val message = "File successfully saved to:\nDownloads/AUREM/$fileName\n\nWould you like to open it now?"
        AlertDialog.Builder(activity)
            .setTitle("AUREM — File Saved")
            .setMessage(message)
            .setPositiveButton("Open File") { _, _ ->
                openFile(uri, mimeType)
            }
            .setNegativeButton("Done", null)
            .show()
    }

    private fun openFile(uri: Uri, mimeType: String) {
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, mimeType)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {
            activity.startActivity(Intent.createChooser(intent, "Open file with"))
        } catch (e: Exception) {
            Toast.makeText(activity, "No application found on device to open $mimeType", Toast.LENGTH_LONG).show()
        }
    }

    @JavascriptInterface
    fun getAppUpdateState(): String {
        return (activity as? MainActivity)?.getAppUpdateStateJson()
            ?: AppUpdaterManager.UpdaterState().toJson()
    }

    @JavascriptInterface
    fun checkForUpdates(manual: Boolean) {
        runOnMainActivity { it.checkAppUpdates(manual = manual) }
    }

    @JavascriptInterface
    fun downloadAndInstallUpdate() {
        runOnMainActivity { it.downloadAndInstallAppUpdate() }
    }

    @JavascriptInterface
    fun cancelUpdateDownload() {
        runOnMainActivity { it.cancelAppUpdateDownload() }
    }

    @JavascriptInterface
    fun dismissUpdateLater() {
        runOnMainActivity { it.dismissAppUpdateLater() }
    }

    @JavascriptInterface
    fun openInstallPermissionSettings() {
        runOnMainActivity { it.openUnknownSourcesSettings() }
    }

    @JavascriptInterface
    fun isScannerSoundEnabled(): Boolean {
        return (activity as? MainActivity)?.isScannerSoundEnabled() ?: ScanSoundPlayer.DEFAULT_ENABLED
    }

    @JavascriptInterface
    fun setScannerSoundEnabled(enabled: Boolean): Boolean {
        val mainAct = activity as? MainActivity ?: return enabled
        return mainAct.setScannerSoundEnabled(enabled)
    }

    @JavascriptInterface
    fun playScanSuccessSound(): Boolean {
        return (activity as? MainActivity)?.playScanSuccessSound() ?: false
    }

    @JavascriptInterface
    fun getTutorialStateJson(): String {
        return (activity as? MainActivity)?.getTutorialStateJson() ?: ""
    }

    @JavascriptInterface
    fun saveTutorialStateJson(json: String): Boolean {
        return (activity as? MainActivity)?.saveTutorialStateJson(json) ?: false
    }

    @JavascriptInterface
    fun scheduleReminder(payloadJson: String): String {
        return AuremReminderManager.schedule(activity.applicationContext, payloadJson)
    }

    @JavascriptInterface
    fun cancelReminder(id: String): String {
        return AuremReminderManager.cancel(activity.applicationContext, id)
    }

    @JavascriptInterface
    fun listReminders(): String {
        return AuremReminderManager.listJson(activity.applicationContext)
    }

    @JavascriptInterface
    fun getNotificationPermissionStatus(): String {
        return AuremReminderManager.getPermissionStatusJson(activity.applicationContext)
    }

    @JavascriptInterface
    fun requestNotificationPermission() {
        runOnMainActivity { it.requestPostNotificationsPermission() }
    }

    @JavascriptInterface
    fun checkAuremAiGatewayHealth(requestId: String) {
        aiExecutor.execute {
            val gateway = (activity as? MainActivity)?.getAuremAiGateway()
            val resultJson = if (gateway == null) {
                JSONObject()
                    .put("ok", false)
                    .put("errorCode", "UNAVAILABLE")
                    .put("errorMessage", "AI gateway unavailable.")
                    .toString()
            } else {
                gateway.checkHealth(corrId = requestId).toJson().toString()
            }
            activity.runOnUiThread {
                webViewCallback(
                    "window.onAuremAiHealthResult && window.onAuremAiHealthResult(${JSONObject.quote(requestId)}, $resultJson)"
                )
            }
        }
    }

    @JavascriptInterface
    fun requestAuremAiPlan(command: String, cloudConsent: Boolean, contextHintJson: String, requestId: String) {
        val mainAct = activity as? MainActivity
        mainAct?.getAuremLogRecorder()?.record(
            level = "INFO",
            source = "KT",
            module = "ai_bridge",
            op = "request_plan",
            corrId = requestId,
            detail = "consent=$cloudConsent cmdLen=${command.length}"
        )
        val blockedMsg = checkBridgeEnforcementBlocked()
        if (blockedMsg != null) {
            mainAct?.getAuremLogRecorder()?.record(
                level = "WARN",
                source = "KT",
                module = "ai_bridge",
                op = "blocked_by_owner",
                corrId = requestId,
                result = "blocked",
                detail = blockedMsg
            )
            val blockedJson = JSONObject()
                .put("ok", false)
                .put("errorCode", "BLOCKED")
                .put("diagRefId", requestId)
                .put("errorMessage", "$blockedMsg [Ref: $requestId]")
                .toString()
            activity.runOnUiThread {
                webViewCallback(
                    "window.onAuremAiPlanResult && window.onAuremAiPlanResult(${JSONObject.quote(requestId)}, $blockedJson)"
                )
            }
            return
        }
        aiExecutor.execute {
            val gateway = mainAct?.getAuremAiGateway()
            val resJson = if (gateway == null) {
                JSONObject()
                    .put("ok", false)
                    .put("errorCode", "UNAVAILABLE")
                    .put("diagRefId", requestId)
                    .put("errorMessage", "AI gateway is not initialized. [Ref: $requestId]")
                    .toString()
            } else {
                gateway.requestPlan(
                    command = command,
                    cloudConsent = cloudConsent,
                    contextHintJson = contextHintJson,
                    corrId = requestId
                ).toJson().toString()
            }
            activity.runOnUiThread {
                webViewCallback(
                    "window.onAuremAiPlanResult && window.onAuremAiPlanResult(${JSONObject.quote(requestId)}, $resJson)"
                )
            }
        }
    }

    @JavascriptInterface
    fun getOwnerAuthDiagnostic(): String {
        return (activity as? MainActivity)?.getOwnerAuthDiagnosticJson() ?: "{\"status\":\"UNAVAILABLE\",\"blocked\":true}"
    }

    @JavascriptInterface
    fun startAuremAiVoice(languageTag: String) {
        runOnMainActivity { it.startAuremAiVoiceWithPermission(languageTag) }
    }

    @JavascriptInterface
    fun requestAuremAiWakePermission() {
        runOnMainActivity { it.requestAuremAiWakePermission() }
    }

    @JavascriptInterface
    fun stopAuremAiVoice() {
        runOnMainActivity { it.stopAuremAiVoice() }
    }

    @JavascriptInterface
    fun speakAuremAi(text: String) {
        runOnMainActivity { it.speakAuremAi(text) }
    }

    @JavascriptInterface
    fun stopAuremAiSpeech() {
        runOnMainActivity { it.stopAuremAiSpeech() }
    }

    @JavascriptInterface
    fun setAuremAiVoiceConfig(muted: Boolean, languageTag: String, speechRate: Float): String {
        val mainAct = activity as? MainActivity ?: return "{}"
        return mainAct.setAuremAiVoiceConfig(muted, languageTag, speechRate)
    }

    @JavascriptInterface
    fun setAuremAiWakeSettings(jsonRaw: String): String {
        val mainAct = activity as? MainActivity ?: return "{}"
        return mainAct.setAuremAiWakeSettings(jsonRaw)
    }

    @JavascriptInterface
    fun notifyAuremAiCommandCompleted(summary: String, needsClarification: Boolean) {
        runOnMainActivity { it.notifyAuremAiCommandCompleted(summary, needsClarification) }
    }

    @JavascriptInterface
    fun cancelAuremAiHandsFree() {
        runOnMainActivity { it.cancelAuremAiHandsFree() }
    }

    @JavascriptInterface
    fun getAuremAiVoiceState(): String {
        val mainAct = activity as? MainActivity ?: return "{}"
        return mainAct.getAuremAiVoiceStateJson()
    }

    // ---- Shared Application-Wide Log Recorder Bridge ----

    @JavascriptInterface
    fun startAuremLogRecording(snapshotJson: String): String {
        val rec = (activity as? MainActivity)?.getAuremLogRecorder() ?: return "{}"
        return rec.startSession(snapshotJson).toString()
    }

    @JavascriptInterface
    fun endAuremLogRecording(): String {
        val rec = (activity as? MainActivity)?.getAuremLogRecorder() ?: return "{}"
        return rec.endSession().toString()
    }

    @JavascriptInterface
    fun clearAuremLogRecording(): String {
        val rec = (activity as? MainActivity)?.getAuremLogRecorder() ?: return "{}"
        return rec.clearSession().toString()
    }

    @JavascriptInterface
    fun isAuremLogRecording(): Boolean {
        return (activity as? MainActivity)?.getAuremLogRecorder()?.isRecording() ?: false
    }

    @JavascriptInterface
    fun getAuremLogState(): String {
        return (activity as? MainActivity)?.getAuremLogRecorder()?.getStateJson() ?: "{\"recording\":false,\"hasLog\":false,\"eventCount\":0}"
    }

    @JavascriptInterface
    fun recordAuremLogEvent(
        level: String,
        module: String,
        op: String,
        corrId: String,
        durationMs: Long,
        result: String,
        errorCode: String,
        detail: String
    ) {
        (activity as? MainActivity)?.getAuremLogRecorder()?.record(
            level = level,
            source = "JS",
            module = module,
            op = op,
            corrId = corrId,
            durationMs = durationMs,
            result = result,
            errorCode = errorCode,
            detail = detail
        )
    }

    @JavascriptInterface
    fun getAuremFullLogText(): String {
        return (activity as? MainActivity)?.getAuremLogRecorder()?.getFormattedLog() ?: ""
    }

    @JavascriptInterface
    fun getAuremLastErrorText(): String {
        return (activity as? MainActivity)?.getAuremLogRecorder()?.getLastErrorFormatted() ?: ""
    }

    @JavascriptInterface
    fun copyAuremLog(lastErrorOnly: Boolean): Boolean {
        val rec = (activity as? MainActivity)?.getAuremLogRecorder() ?: return false
        val text = if (lastErrorOnly) rec.getLastErrorFormatted() else rec.getFormattedLog()
        val label = if (lastErrorOnly) "AUREM Last Error" else "AUREM Diagnostic Log"
        return rec.copyToClipboard(activity, text, label)
    }

    @JavascriptInterface
    fun shareAuremLog(): Boolean {
        val rec = (activity as? MainActivity)?.getAuremLogRecorder() ?: return false
        return rec.shareLogFile(activity)
    }
}

