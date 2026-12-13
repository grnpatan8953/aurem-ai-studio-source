package com.aurem.app

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Native Android Skia PdfDocument renderer for AUREM Turbo Export Engine.
 * Produces crisp, resolution-independent vector PDFs for CORE, NON-CORE (without Gujarati/photos),
 * Round Boards, and Notebook Boards, plus fast tiled A4 PDFs for AI Board Studio.
 */
object NativeTurboPdfEngine {

    private const val MM_TO_PT = 72f / 25.4f

    data class NativeBuildMetrics(
        val file: File,
        val pageCount: Int,
        val templateCount: Int,
        val parseMs: Long,
        val renderMs: Long,
        val writeMs: Long,
        val totalMs: Long,
        val bytes: Long
    )

    private data class CompiledTemplate(
        val parsed: SvgVectorParser.ParsedSvg,
        val pathCache: IdentityHashMapWrapper
    )

    private class IdentityHashMapWrapper {
        private val map = java.util.IdentityHashMap<SvgVectorParser.VectorNode.PathNode, Path>()

        fun getOrCompile(node: SvgVectorParser.VectorNode.PathNode): Path {
            return map[node] ?: compilePath(node).also { map[node] = it }
        }

        private fun compilePath(node: SvgVectorParser.VectorNode.PathNode): Path {
            val path = Path()
            path.fillType = if (node.evenOdd) Path.FillType.EVEN_ODD else Path.FillType.WINDING
            for (cmd in node.commands) {
                when (cmd) {
                    is SvgVectorParser.PathCmd.MoveTo -> path.moveTo(cmd.x, cmd.y)
                    is SvgVectorParser.PathCmd.LineTo -> path.lineTo(cmd.x, cmd.y)
                    is SvgVectorParser.PathCmd.CubicTo -> path.cubicTo(cmd.x1, cmd.y1, cmd.x2, cmd.y2, cmd.x, cmd.y)
                    is SvgVectorParser.PathCmd.QuadTo -> path.quadTo(cmd.x1, cmd.y1, cmd.x, cmd.y)
                    SvgVectorParser.PathCmd.Close -> path.close()
                }
            }
            return path
        }
    }

    private class RenderContext {
        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
        }
        val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeJoin = Paint.Join.ROUND
            strokeCap = Paint.Cap.ROUND
        }
        val textFillPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
            style = Paint.Style.FILL
        }
        val textStrokePaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
            style = Paint.Style.STROKE
            strokeJoin = Paint.Join.ROUND
            strokeCap = Paint.Cap.ROUND
        }
        private val typefaceCache = HashMap<String, Typeface>()

        fun typefaceFor(fontFamily: String, fontWeight: Int): Typeface {
            val key = "${fontFamily.lowercase()}|$fontWeight"
            return typefaceCache.getOrPut(key) {
                val lower = fontFamily.lowercase()
                val primary = lower.split(',').firstOrNull()?.trim()?.trim('\'', '"').orEmpty()
                val isBold = fontWeight >= 600
                when {
                    primary.contains("serif") || primary == "georgia" || primary.contains("times") ->
                        Typeface.create(Typeface.SERIF, if (isBold) Typeface.BOLD else Typeface.NORMAL)
                    primary.contains("narrow") || lower.contains("sans-serif-condensed") || primary.contains("condensed") ->
                        Typeface.create("sans-serif-condensed", if (isBold) Typeface.BOLD else Typeface.NORMAL)
                    primary == "impact" || primary == "arial black" ->
                        Typeface.create("sans-serif-black", if (isBold) Typeface.BOLD else Typeface.NORMAL)
                    else ->
                        Typeface.create(Typeface.SANS_SERIF, if (isBold) Typeface.BOLD else Typeface.NORMAL)
                }
            }
        }
    }

    fun buildVectorPdf(payloadJson: String, cache: TurboExportCache): NativeBuildMetrics {
        val startedNs = System.nanoTime()
        val root = JSONObject(payloadJson)
        val exportKey = root.optString("exportKey", "").trim()
        require(exportKey.isNotEmpty()) { "Missing exportKey" }

        val templatesArr = root.getJSONArray("templates")
        val pagesArr = root.getJSONArray("pages")
        require(pagesArr.length() in 1..150) { "Invalid page count: ${pagesArr.length()}" }

        val parseStartNs = System.nanoTime()
        val compiledTemplates = ArrayList<CompiledTemplate>(templatesArr.length())
        for (i in 0 until templatesArr.length()) {
            val svg = templatesArr.getString(i)
            val parsed = SvgVectorParser.parse(svg)
            compiledTemplates.add(CompiledTemplate(parsed, IdentityHashMapWrapper()))
        }
        val parseMs = (System.nanoTime() - parseStartNs) / 1_000_000L

        val renderStartNs = System.nanoTime()
        var writeMs = 0L
        val pdfDoc = PdfDocument()
        val rctx = RenderContext()

        val outFile = try {
            for (pIdx in 0 until pagesArr.length()) {
                val pageObj = pagesArr.getJSONObject(pIdx)
                val pwMm = pageObj.optDouble("pwmm", 297.0).toFloat()
                val phMm = pageObj.optDouble("phmm", 210.0).toFloat()
                val pageW = (pwMm * MM_TO_PT).roundToInt().coerceAtLeast(1)
                val pageH = (phMm * MM_TO_PT).roundToInt().coerceAtLeast(1)

                val pageInfo = PdfDocument.PageInfo.Builder(pageW, pageH, pIdx + 1).create()
                val page = pdfDoc.startPage(pageInfo)
                try {
                    val canvas = page.canvas
                    canvas.drawColor(Color.WHITE)
                    val boardsArr = pageObj.optJSONArray("boards")
                    if (boardsArr != null) {
                        for (bIdx in 0 until boardsArr.length()) {
                            val bObj = boardsArr.getJSONObject(bIdx)
                            val tplIdx = bObj.getInt("t")
                            if (tplIdx < 0 || tplIdx >= compiledTemplates.size) continue
                            val tpl = compiledTemplates[tplIdx]
                            val bx = bObj.getDouble("x").toFloat() * MM_TO_PT
                            val by = bObj.getDouble("y").toFloat() * MM_TO_PT
                            val bw = bObj.getDouble("w").toFloat() * MM_TO_PT
                            val bh = bObj.getDouble("h").toFloat() * MM_TO_PT
                            drawTemplate(canvas, tpl, bx, by, bw, bh, rctx)
                        }
                    }
                } finally {
                    pdfDoc.finishPage(page)
                }
            }

            val writeStartNs = System.nanoTime()
            val cachedFile = cache.putFile(exportKey) { tmpFile ->
                FileOutputStream(tmpFile).use { fos ->
                    pdfDoc.writeTo(fos)
                    fos.flush()
                }
            }
            writeMs = (System.nanoTime() - writeStartNs) / 1_000_000L
            cachedFile
        } finally {
            pdfDoc.close()
        }

        val totalMs = (System.nanoTime() - startedNs) / 1_000_000L
        val renderMs = max(0L, ((System.nanoTime() - renderStartNs) / 1_000_000L) - writeMs)

        return NativeBuildMetrics(
            file = outFile,
            pageCount = pagesArr.length(),
            templateCount = compiledTemplates.size,
            parseMs = parseMs,
            renderMs = renderMs,
            writeMs = writeMs,
            totalMs = totalMs,
            bytes = outFile.length()
        )
    }

    fun buildImageSheetPdf(
        exportKey: String,
        imageDataUrl: String,
        orientation: String,
        boardSize: String,
        copies: Int,
        cache: TurboExportCache
    ): NativeBuildMetrics {
        val startedNs = System.nanoTime()
        val parseStartNs = System.nanoTime()

        val b64 = if (imageDataUrl.contains(",")) imageDataUrl.substringAfter(",") else imageDataUrl
        val rawBytes = Base64.decode(b64, Base64.DEFAULT)
        val bitmap = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size)
            ?: throw IllegalArgumentException("Could not decode studio artwork image")

        val parseMs = (System.nanoTime() - parseStartNs) / 1_000_000L
        val renderStartNs = System.nanoTime()
        var writeMs = 0L

        val (cols, rows, cfgPortrait) = when (boardSize) {
            "1/2" -> Triple(1, 2, true)
            "1/3" -> Triple(1, 3, true)
            "1/4" -> Triple(2, 2, false)
            "1/6" -> Triple(2, 3, true)
            "1/8" -> Triple(2, 4, true)
            "1/9" -> Triple(3, 3, false)
            "1/20" -> Triple(4, 5, false)
            else -> Triple(1, 1, false)
        }
        val portrait = if (boardSize == "1/1") orientation.equals("portrait", ignoreCase = true) else cfgPortrait
        val wMm = if (portrait) 210f else 297f
        val hMm = if (portrait) 297f else 210f
        val pageW = (wMm * MM_TO_PT).roundToInt()
        val pageH = (hMm * MM_TO_PT).roundToInt()

        val totalCopies = copies.coerceIn(1, 300)
        val perPage = cols * rows
        val totalPages = (totalCopies + perPage - 1) / perPage

        val sizeScale = if (boardSize == "1/1" || boardSize == "1/4" || boardSize == "1/8" || boardSize == "1/20") 0.90f else 1.0f
        val safeInsetPt = 3f * MM_TO_PT
        val safeW = max(1f, pageW.toFloat() - 2f * safeInsetPt)
        val safeH = max(1f, pageH.toFloat() - 2f * safeInsetPt)
        val rawCellW = (pageW.toFloat() / cols) * sizeScale
        val rawCellH = (pageH.toFloat() / rows) * sizeScale
        val reqW = cols * rawCellW
        val reqH = rows * rawCellH
        val fit = if (reqW > safeW + 1e-3f || reqH > safeH + 1e-3f) {
            min(safeW / reqW, safeH / reqH)
        } else {
            1.0f
        }
        val boardW = rawCellW * fit
        val boardH = rawCellH * fit
        val slotW = safeW / cols
        val slotH = safeH / rows
        val pad = min(boardW, boardH) * 0.02f
        val drawAreaW = boardW - pad * 2f
        val drawAreaH = boardH - pad * 2f
        val scale = min(
            drawAreaW / max(1, bitmap.width).toFloat(),
            drawAreaH / max(1, bitmap.height).toFloat()
        )
        val drawW = bitmap.width * scale
        val drawH = bitmap.height * scale

        val imgPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG or Paint.DITHER_FLAG)
        val guidePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#CCCCCC")
            style = Paint.Style.STROKE
            strokeWidth = 0.75f
            pathEffect = DashPathEffect(floatArrayOf(3f, 3f), 0f)
        }

        val pdfDoc = PdfDocument()
        val outFile = try {
            var rendered = 0
            for (p in 0 until totalPages) {
                val pageInfo = PdfDocument.PageInfo.Builder(pageW, pageH, p + 1).create()
                val page = pdfDoc.startPage(pageInfo)
                try {
                    val canvas = page.canvas
                    canvas.drawColor(Color.WHITE)
                    for (r in 0 until rows) {
                        for (c in 0 until cols) {
                            if (rendered >= totalCopies) break
                            val cellX = safeInsetPt + c * slotW + (slotW - boardW) * 0.5f
                            val cellY = safeInsetPt + r * slotH + (slotH - boardH) * 0.5f
                            if (cols > 1 || rows > 1) {
                                canvas.drawRect(cellX, cellY, cellX + boardW, cellY + boardH, guidePaint)
                            }
                            val dx = cellX + pad + (drawAreaW - drawW) * 0.5f
                            val dy = cellY + pad + (drawAreaH - drawH) * 0.5f
                            val dst = RectF(dx, dy, dx + drawW, dy + drawH)
                            canvas.drawBitmap(bitmap, null, dst, imgPaint)
                            rendered++
                        }
                        if (rendered >= totalCopies) break
                    }
                } finally {
                    pdfDoc.finishPage(page)
                }
            }

            val writeStartNs = System.nanoTime()
            val cachedFile = cache.putFile(exportKey) { tmpFile ->
                FileOutputStream(tmpFile).use { fos ->
                    pdfDoc.writeTo(fos)
                    fos.flush()
                }
            }
            writeMs = (System.nanoTime() - writeStartNs) / 1_000_000L
            cachedFile
        } finally {
            pdfDoc.close()
            if (!bitmap.isRecycled) bitmap.recycle()
        }

        val totalMs = (System.nanoTime() - startedNs) / 1_000_000L
        val renderMs = max(0L, ((System.nanoTime() - renderStartNs) / 1_000_000L) - writeMs)

        return NativeBuildMetrics(
            file = outFile,
            pageCount = totalPages,
            templateCount = 1,
            parseMs = parseMs,
            renderMs = renderMs,
            writeMs = writeMs,
            totalMs = totalMs,
            bytes = outFile.length()
        )
    }

    private fun drawTemplate(
        canvas: Canvas,
        tpl: CompiledTemplate,
        xPt: Float,
        yPt: Float,
        wPt: Float,
        hPt: Float,
        rctx: RenderContext
    ) {
        val vb = tpl.parsed.viewBox
        canvas.save()
        canvas.clipRect(xPt, yPt, xPt + wPt, yPt + hPt)
        canvas.translate(xPt, yPt)
        canvas.scale(wPt / max(1f, vb.width), hPt / max(1f, vb.height))
        if (vb.minX != 0f || vb.minY != 0f) {
            canvas.translate(-vb.minX, -vb.minY)
        }
        drawNodes(canvas, tpl.parsed.nodes, tpl.pathCache, rctx)
        canvas.restore()
    }

    private fun applyTransforms(canvas: Canvas, transforms: List<SvgVectorParser.TransformOp>) {
        for (op in transforms) {
            when (op) {
                is SvgVectorParser.TransformOp.Translate -> canvas.translate(op.dx, op.dy)
                is SvgVectorParser.TransformOp.Scale -> canvas.scale(op.sx, op.sy)
                is SvgVectorParser.TransformOp.Rotate -> canvas.rotate(op.angleDeg, op.cx, op.cy)
            }
        }
    }

    private fun drawNodes(
        canvas: Canvas,
        nodes: List<SvgVectorParser.VectorNode>,
        pathCache: IdentityHashMapWrapper,
        rctx: RenderContext
    ) {
        for (node in nodes) {
            when (node) {
                is SvgVectorParser.VectorNode.Group -> {
                    canvas.save()
                    applyTransforms(canvas, node.transforms)
                    drawNodes(canvas, node.children, pathCache, rctx)
                    canvas.restore()
                }
                is SvgVectorParser.VectorNode.RectNode -> {
                    node.fillColor?.let { c ->
                        rctx.fillPaint.color = c
                        canvas.drawRect(node.x, node.y, node.x + node.width, node.y + node.height, rctx.fillPaint)
                    }
                    node.strokeColor?.let { c ->
                        if (node.strokeWidth > 0f) {
                            rctx.strokePaint.color = c
                            rctx.strokePaint.strokeWidth = node.strokeWidth
                            canvas.drawRect(node.x, node.y, node.x + node.width, node.y + node.height, rctx.strokePaint)
                        }
                    }
                }
                is SvgVectorParser.VectorNode.LineNode -> {
                    node.strokeColor?.let { c ->
                        if (node.strokeWidth > 0f) {
                            rctx.strokePaint.color = c
                            rctx.strokePaint.strokeWidth = node.strokeWidth
                            canvas.drawLine(node.x1, node.y1, node.x2, node.y2, rctx.strokePaint)
                        }
                    }
                }
                is SvgVectorParser.VectorNode.EllipseNode -> {
                    val oval = RectF(node.cx - node.rx, node.cy - node.ry, node.cx + node.rx, node.cy + node.ry)
                    node.fillColor?.let { c ->
                        rctx.fillPaint.color = c
                        canvas.drawOval(oval, rctx.fillPaint)
                    }
                    node.strokeColor?.let { c ->
                        if (node.strokeWidth > 0f) {
                            rctx.strokePaint.color = c
                            rctx.strokePaint.strokeWidth = node.strokeWidth
                            canvas.drawOval(oval, rctx.strokePaint)
                        }
                    }
                }
                is SvgVectorParser.VectorNode.PolygonNode -> {
                    if (node.points.size >= 3) {
                        val poly = Path()
                        poly.moveTo(node.points[0].first, node.points[0].second)
                        for (i in 1 until node.points.size) {
                            poly.lineTo(node.points[i].first, node.points[i].second)
                        }
                        poly.close()
                        node.fillColor?.let { c ->
                            rctx.fillPaint.color = c
                            canvas.drawPath(poly, rctx.fillPaint)
                        }
                        node.strokeColor?.let { c ->
                            if (node.strokeWidth > 0f) {
                                rctx.strokePaint.color = c
                                rctx.strokePaint.strokeWidth = node.strokeWidth
                                canvas.drawPath(poly, rctx.strokePaint)
                            }
                        }
                    }
                }
                is SvgVectorParser.VectorNode.PathNode -> {
                    val path = pathCache.getOrCompile(node)
                    val hasT = node.transforms.isNotEmpty()
                    if (hasT) {
                        canvas.save()
                        applyTransforms(canvas, node.transforms)
                    }
                    node.fillColor?.let { c ->
                        rctx.fillPaint.color = c
                        canvas.drawPath(path, rctx.fillPaint)
                    }
                    node.strokeColor?.let { c ->
                        if (node.strokeWidth > 0f) {
                            rctx.strokePaint.color = c
                            rctx.strokePaint.strokeWidth = node.strokeWidth
                            canvas.drawPath(path, rctx.strokePaint)
                        }
                    }
                    if (hasT) canvas.restore()
                }
                is SvgVectorParser.VectorNode.TextNode -> {
                    drawTextNode(canvas, node, rctx)
                }
            }
        }
    }

    private fun configureTextPaint(
        paint: Paint,
        span: SvgVectorParser.TextSpanStyle,
        letterSpacingPx: Float,
        rctx: RenderContext
    ) {
        paint.typeface = rctx.typefaceFor(span.fontFamily, span.fontWeight)
        paint.textSize = max(1f, span.fontSize)
        paint.textAlign = Paint.Align.LEFT
        paint.isFakeBoldText = span.fontWeight >= 900 && !paint.typeface.isBold
        paint.letterSpacing = if (letterSpacingPx != 0f) letterSpacingPx / max(1f, span.fontSize) else 0f
    }

    private fun measureSpanWidth(
        span: SvgVectorParser.TextSpanStyle,
        wordSpacingPx: Float,
        letterSpacingPx: Float,
        rctx: RenderContext
    ): Float {
        configureTextPaint(rctx.textFillPaint, span, letterSpacingPx, rctx)
        val baseW = rctx.textFillPaint.measureText(span.text)
        if (wordSpacingPx == 0f) return baseW
        val spaces = span.text.count { it == ' ' }
        return max(1f, baseW + spaces * wordSpacingPx)
    }

    private fun drawSpanText(
        canvas: Canvas,
        span: SvgVectorParser.TextSpanStyle,
        startX: Float,
        wordSpacingPx: Float,
        letterSpacingPx: Float,
        paint: Paint,
        rctx: RenderContext
    ): Float {
        configureTextPaint(paint, span, letterSpacingPx, rctx)
        if (wordSpacingPx == 0f || !span.text.contains(' ')) {
            canvas.drawText(span.text, startX, 0f, paint)
            return paint.measureText(span.text)
        }
        var curX = startX
        val spaceW = paint.measureText(" ") + wordSpacingPx
        val parts = span.text.split(' ')
        for ((idx, word) in parts.withIndex()) {
            if (word.isNotEmpty()) {
                canvas.drawText(word, curX, 0f, paint)
                curX += paint.measureText(word)
            }
            if (idx < parts.size - 1) {
                curX += spaceW
            }
        }
        return curX - startX
    }

    private fun drawTextNode(canvas: Canvas, node: SvgVectorParser.VectorNode.TextNode, rctx: RenderContext) {
        if (node.spans.isEmpty()) return
        val widths = FloatArray(node.spans.size)
        var naturalWidth = 0f
        for (i in node.spans.indices) {
            val w = measureSpanWidth(node.spans[i], node.wordSpacing, node.letterSpacing, rctx)
            widths[i] = w
            naturalWidth += w
        }
        val targetW = node.textLength
        val scaleX = if (targetW != null && targetW > 0f && naturalWidth > 0f) {
            targetW / naturalWidth
        } else {
            1f
        }
        val startOffset = when (node.anchor) {
            "middle" -> -naturalWidth * 0.5f
            "end" -> -naturalWidth
            else -> 0f
        }

        canvas.save()
        applyTransforms(canvas, node.transforms)
        canvas.translate(node.x, node.y)
        if (scaleX != 1f) {
            canvas.scale(scaleX, 1f)
        }

        val strokeFirst = node.spans.any { it.paintOrderStrokeFirst }
        if (strokeFirst) {
            var curX = startOffset
            for (i in node.spans.indices) {
                val span = node.spans[i]
                val sColor = span.strokeColor
                if (sColor != null && span.strokeWidth > 0f) {
                    rctx.textStrokePaint.color = sColor
                    rctx.textStrokePaint.strokeWidth = span.strokeWidth
                    drawSpanText(canvas, span, curX, node.wordSpacing, node.letterSpacing, rctx.textStrokePaint, rctx)
                }
                curX += widths[i]
            }
        }

        var curX = startOffset
        for (i in node.spans.indices) {
            val span = node.spans[i]
            val fColor = span.fillColor
            if (fColor != null) {
                rctx.textFillPaint.color = fColor
                drawSpanText(canvas, span, curX, node.wordSpacing, node.letterSpacing, rctx.textFillPaint, rctx)
            }
            curX += widths[i]
        }

        if (!strokeFirst) {
            curX = startOffset
            for (i in node.spans.indices) {
                val span = node.spans[i]
                val sColor = span.strokeColor
                if (sColor != null && span.strokeWidth > 0f) {
                    rctx.textStrokePaint.color = sColor
                    rctx.textStrokePaint.strokeWidth = span.strokeWidth
                    drawSpanText(canvas, span, curX, node.wordSpacing, node.letterSpacing, rctx.textStrokePaint, rctx)
                }
                curX += widths[i]
            }
        }

        canvas.restore()
    }
}
