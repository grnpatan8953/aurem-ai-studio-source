package com.aurem.app

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.util.Base64
import android.util.Log
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

object SmartReplicaProcessor {

    private const val MAX_DIM = 2048
    private const val MIN_SHARP_DIM = 600

    private data class PointF2(val x: Float, val y: Float)

    private data class QuadResult(
        val tl: PointF2,
        val tr: PointF2,
        val br: PointF2,
        val bl: PointF2,
        val confidence: Float,
        val cropApplied: Boolean,
        val warning: String
    )

    fun process(rawInput: String, requestId: String): JSONObject {
        val b64 = if (rawInput.contains(",")) rawInput.substringAfter(",") else rawInput
        val rawBytes = Base64.decode(b64, Base64.DEFAULT)

        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, bounds)
        val origW = bounds.outWidth
        val origH = bounds.outHeight
        if (origW <= 0 || origH <= 0) {
            throw IllegalArgumentException("Could not decode board image dimensions")
        }

        var sample = 1
        while (max(origW / sample, origH / sample) > MAX_DIM * 2) {
            sample *= 2
        }
        val decodeOpts = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val decoded = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, decodeOpts)
            ?: throw IllegalArgumentException("Failed to decode board photo")

        val working = if (max(decoded.width, decoded.height) > MAX_DIM) {
            val scale = MAX_DIM.toFloat() / max(decoded.width, decoded.height)
            val scaled = Bitmap.createScaledBitmap(
                decoded,
                (decoded.width * scale).roundToInt().coerceAtLeast(1),
                (decoded.height * scale).roundToInt().coerceAtLeast(1),
                true
            )
            if (scaled !== decoded) decoded.recycle()
            scaled
        } else {
            decoded
        }

        var warped: Bitmap? = null
        var enhanced: Bitmap? = null
        try {
            val quad = detectPosterQuad(working)
            warped = if (quad.cropApplied) {
                warpQuad(working, quad)
            } else {
                working.copy(Bitmap.Config.ARGB_8888, false)
            }

            enhanced = enhanceBitmap(warped)
            val w = enhanced.width
            val h = enhanced.height
            val lowResWarning = max(origW, origH) < MIN_SHARP_DIM || max(w, h) < MIN_SHARP_DIM
            val qualityNote = if (lowResWarning) {
                "Low source resolution (${w}x${h}px). Fine text may print softly."
            } else {
                ""
            }

            val ocrLayers = extractOcrLayers(enhanced)
            val enhancedDataUrl = encodeJpegDataUrl(enhanced, 92)
            val naturalOrientation = if (w >= h) "landscape" else "portrait"

            return JSONObject().apply {
                put("ok", true)
                put("requestId", requestId)
                put("width", w)
                put("height", h)
                put("origWidth", origW)
                put("origHeight", origH)
                put("naturalOrientation", naturalOrientation)
                put("cropApplied", quad.cropApplied)
                put("cropConfidence", quad.confidence.toDouble())
                put("cropWarning", quad.warning)
                put("lowResWarning", lowResWarning)
                put("qualityNote", qualityNote)
                put("enhancedMasterDataUrl", enhancedDataUrl)
                put("ocrLayers", ocrLayers)
            }
        } finally {
            if (enhanced != null && enhanced !== working) enhanced.recycle()
            if (warped != null && warped !== working) warped.recycle()
            working.recycle()
        }
    }

    private fun detectPosterQuad(src: Bitmap): QuadResult {
        val w = src.width
        val h = src.height
        val gridScale = min(1f, 160f / max(w, h))
        val gw = (w * gridScale).roundToInt().coerceAtLeast(32)
        val gh = (h * gridScale).roundToInt().coerceAtLeast(32)
        val small = Bitmap.createScaledBitmap(src, gw, gh, true)
        val pixels = IntArray(gw * gh)
        small.getPixels(pixels, 0, gw, 0, 0, gw, gh)
        small.recycle()

        val detected = SmartReplicaQuadDetector.detect(pixels, gw, gh, w, h)
        return QuadResult(
            tl = PointF2(detected.tl.x, detected.tl.y),
            tr = PointF2(detected.tr.x, detected.tr.y),
            br = PointF2(detected.br.x, detected.br.y),
            bl = PointF2(detected.bl.x, detected.bl.y),
            confidence = detected.confidence,
            cropApplied = detected.cropApplied,
            warning = detected.warning
        )
    }

    private fun warpQuad(src: Bitmap, quad: QuadResult): Bitmap {
        val topW = hypot(quad.tr.x - quad.tl.x, quad.tr.y - quad.tl.y)
        val botW = hypot(quad.br.x - quad.bl.x, quad.br.y - quad.bl.y)
        val leftH = hypot(quad.bl.x - quad.tl.x, quad.bl.y - quad.tl.y)
        val rightH = hypot(quad.br.x - quad.tr.x, quad.br.y - quad.tr.y)

        val outW = max(topW, botW).roundToInt().coerceIn(32, MAX_DIM)
        val outH = max(leftH, rightH).roundToInt().coerceIn(32, MAX_DIM)

        val out = Bitmap.createBitmap(outW, outH, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val srcPts = floatArrayOf(
            quad.tl.x, quad.tl.y,
            quad.tr.x, quad.tr.y,
            quad.br.x, quad.br.y,
            quad.bl.x, quad.bl.y
        )
        val dstPts = floatArrayOf(
            0f, 0f,
            outW.toFloat(), 0f,
            outW.toFloat(), outH.toFloat(),
            0f, outH.toFloat()
        )
        val matrix = Matrix()
        matrix.setPolyToPoly(srcPts, 0, dstPts, 0, 4)
        val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
        canvas.drawBitmap(src, matrix, paint)
        return out
    }

    private fun enhanceBitmap(src: Bitmap): Bitmap {
        val w = src.width
        val h = src.height
        val pixels = IntArray(w * h)
        src.getPixels(pixels, 0, w, 0, 0, w, h)

        // 1. Grey-world white balance with conservative clamp (0.86..1.16) to preserve original poster hues
        var sumR = 0L; var sumG = 0L; var sumB = 0L
        var sampleCount = 0L
        val step = max(1, (w * h) / 40000)
        val histLum = IntArray(256)
        var i = 0
        while (i < pixels.size) {
            val c = pixels[i]
            val r = (c shr 16) and 0xFF
            val g = (c shr 8) and 0xFF
            val b = c and 0xFF
            sumR += r; sumG += g; sumB += b
            val lum = ((r * 77 + g * 150 + b * 29) shr 8).coerceIn(0, 255)
            histLum[lum]++
            sampleCount++
            i += step
        }
        val avgR = (sumR.toDouble() / max(1L, sampleCount)).coerceAtLeast(1.0)
        val avgG = (sumG.toDouble() / max(1L, sampleCount)).coerceAtLeast(1.0)
        val avgB = (sumB.toDouble() / max(1L, sampleCount)).coerceAtLeast(1.0)
        val avgGray = (avgR + avgG + avgB) / 3.0
        val gainR = (avgGray / avgR).coerceIn(0.86, 1.16).toFloat()
        val gainG = (avgGray / avgG).coerceIn(0.86, 1.16).toFloat()
        val gainB = (avgGray / avgB).coerceIn(0.86, 1.16).toFloat()

        // 2. Clipped percentile contrast stretch [1.5%, 98.5%]
        val lowTarget = (sampleCount * 0.015).toInt()
        val highTarget = (sampleCount * 0.985).toInt()
        var acc = 0
        var lowLum = 0
        var highLum = 255
        for (l in 0..255) {
            acc += histLum[l]
            if (acc >= lowTarget && lowLum == 0) lowLum = l
            if (acc >= highTarget) { highLum = l; break }
        }
        val span = (highLum - lowLum).coerceAtLeast(64)
        val stretchScale = (255f / span).coerceIn(1.0f, 1.45f)

        // 3. Apply tone & white balance
        val toned = IntArray(w * h)
        for (idx in pixels.indices) {
            val c = pixels[idx]
            val r0 = (((c shr 16) and 0xFF) * gainR).coerceIn(0f, 255f)
            val g0 = (((c shr 8) and 0xFF) * gainG).coerceIn(0f, 255f)
            val b0 = ((c and 0xFF) * gainB).coerceIn(0f, 255f)

            val r = (((r0 - lowLum * 0.7f) * stretchScale)).roundToInt().coerceIn(0, 255)
            val g = (((g0 - lowLum * 0.7f) * stretchScale)).roundToInt().coerceIn(0, 255)
            val b = (((b0 - lowLum * 0.7f) * stretchScale)).roundToInt().coerceIn(0, 255)
            toned[idx] = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
        }

        // 4. Mild 3x3 unsharp mask (strength = 0.25) avoiding oversharpening distortion
        val outPixels = toned.copyOf()
        val strength = 0.25f
        for (y in 1 until h - 1) {
            val rowOff = y * w
            for (x in 1 until w - 1) {
                val c = toned[rowOff + x]
                val u = toned[rowOff - w + x]
                val d = toned[rowOff + w + x]
                val l = toned[rowOff + x - 1]
                val rgt = toned[rowOff + x + 1]

                val cr = (c shr 16) and 0xFF; val cg = (c shr 8) and 0xFF; val cb = c and 0xFF
                val br = (((u shr 16) and 0xFF) + ((d shr 16) and 0xFF) + ((l shr 16) and 0xFF) + ((rgt shr 16) and 0xFF)) * 0.25f
                val bg = (((u shr 8) and 0xFF) + ((d shr 8) and 0xFF) + ((l shr 8) and 0xFF) + ((rgt shr 8) and 0xFF)) * 0.25f
                val bb = ((u and 0xFF) + (d and 0xFF) + (l and 0xFF) + (rgt and 0xFF)) * 0.25f

                val nr = (cr + (cr - br) * strength).roundToInt().coerceIn(0, 255)
                val ng = (cg + (cg - bg) * strength).roundToInt().coerceIn(0, 255)
                val nb = (cb + (cb - bb) * strength).roundToInt().coerceIn(0, 255)
                outPixels[rowOff + x] = (0xFF shl 24) or (nr shl 16) or (ng shl 8) or nb
            }
        }

        val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        out.setPixels(outPixels, 0, w, 0, 0, w, h)
        return out
    }

    private fun extractOcrLayers(bitmap: Bitmap): JSONArray {
        val arr = JSONArray()
        val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
        try {
            val result = Tasks.await(
                recognizer.process(InputImage.fromBitmap(bitmap, 0)),
                10,
                TimeUnit.SECONDS
            )
            val w = bitmap.width.toFloat()
            val h = bitmap.height.toFloat()
            var seq = 1
            for (block in result.textBlocks) {
                for (line in block.lines) {
                    val text = line.text.trim()
                    val box = line.boundingBox ?: continue
                    if (text.isEmpty() || box.width() < 8 || box.height() < 8) continue
                    val style = analyzeRegionColors(bitmap, box)
                    val xNorm = (box.left / w).coerceIn(0f, 0.98f)
                    val yNorm = (box.top / h).coerceIn(0f, 0.98f)
                    val wNorm = (box.width() / w).coerceIn(0.04f, 1f - xNorm)
                    val hNorm = (box.height() / h).coerceIn(0.025f, 1f - yNorm)
                    arr.put(JSONObject().apply {
                        put("id", "ocr-${seq++}")
                        put("text", text)
                        put("originalText", text)
                        put("xNorm", xNorm.toDouble())
                        put("yNorm", yNorm.toDouble())
                        put("wNorm", wNorm.toDouble())
                        put("hNorm", hNorm.toDouble())
                        put("bgColorHex", style.bgHex)
                        put("textColorHex", style.fgHex)
                        put("bgCleanable", style.cleanable)
                        put("fontSizePct", ((box.height() / h) * 82f).coerceIn(1.8f, 22f).toDouble())
                        put("fontWeight", "800")
                        put("align", "center")
                        put("visible", true)
                        put("edited", false)
                    })
                }
            }
        } catch (e: Exception) {
            Log.w("SMART_REPLICA", "ML Kit OCR skipped/timed out: ${e.message}")
        } finally {
            try { recognizer.close() } catch (_: Exception) {}
        }
        return arr
    }

    private data class RegionStyle(val bgHex: String, val fgHex: String, val cleanable: Boolean)

    private fun analyzeRegionColors(bmp: Bitmap, box: Rect): RegionStyle {
        val bw = bmp.width
        val bh = bmp.height
        val pad = max(2, min(6, box.height() / 6))
        val outerLeft = (box.left - pad).coerceIn(0, bw - 1)
        val outerTop = (box.top - pad).coerceIn(0, bh - 1)
        val outerRight = (box.right + pad).coerceIn(0, bw - 1)
        val outerBottom = (box.bottom + pad).coerceIn(0, bh - 1)

        val bgSamples = ArrayList<Int>()
        for (x in outerLeft..outerRight step max(1, (outerRight - outerLeft) / 16)) {
            bgSamples.add(bmp.getPixel(x, outerTop))
            bgSamples.add(bmp.getPixel(x, outerBottom))
        }
        for (y in outerTop..outerBottom step max(1, (outerBottom - outerTop) / 8)) {
            bgSamples.add(bmp.getPixel(outerLeft, y))
            bgSamples.add(bmp.getPixel(outerRight, y))
        }
        if (bgSamples.isEmpty()) bgSamples.add(Color.WHITE)

        val medR = bgSamples.map { Color.red(it) }.sorted()[bgSamples.size / 2]
        val medG = bgSamples.map { Color.green(it) }.sorted()[bgSamples.size / 2]
        val medB = bgSamples.map { Color.blue(it) }.sorted()[bgSamples.size / 2]

        var sumDistSq = 0.0
        for (c in bgSamples) {
            val dr = (Color.red(c) - medR).toDouble()
            val dg = (Color.green(c) - medG).toDouble()
            val db = (Color.blue(c) - medB).toDouble()
            sumDistSq += dr * dr + dg * dg + db * db
        }
        val bgStd = sqrt(sumDistSq / bgSamples.size)
        val cleanable = bgStd < 30.0

        // Sample interior pixels furthest from median border background to estimate ink color
        var bestFg = if ((medR * 299 + medG * 587 + medB * 114) / 1000 > 128) Color.BLACK else Color.WHITE
        var maxDist = -1.0
        val stepX = max(1, box.width() / 16)
        val stepY = max(1, box.height() / 10)
        for (y in box.top.coerceIn(0, bh - 1)..box.bottom.coerceIn(0, bh - 1) step stepY) {
            for (x in box.left.coerceIn(0, bw - 1)..box.right.coerceIn(0, bw - 1) step stepX) {
                val c = bmp.getPixel(x, y)
                val dr = (Color.red(c) - medR).toDouble()
                val dg = (Color.green(c) - medG).toDouble()
                val db = (Color.blue(c) - medB).toDouble()
                val d = dr * dr + dg * dg + db * db
                if (d > maxDist) {
                    maxDist = d
                    bestFg = c
                }
            }
        }

        val bgHex = String.format("#%02X%02X%02X", medR, medG, medB)
        val fgHex = String.format("#%02X%02X%02X", Color.red(bestFg), Color.green(bestFg), Color.blue(bestFg))
        return RegionStyle(bgHex, fgHex, cleanable)
    }

    private fun encodeJpegDataUrl(bmp: Bitmap, quality: Int): String {
        val baos = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, quality, baos)
        val b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
        return "data:image/jpeg;base64,$b64"
    }
}
