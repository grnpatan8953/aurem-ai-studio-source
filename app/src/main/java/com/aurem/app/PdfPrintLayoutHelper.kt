package com.aurem.app

import android.print.PageRange
import android.print.PrintAttributes
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Pure JVM geometry & page-range planning for Android Print Spooler handoff.
 * Keeps landscape/portrait A4 sheets (and mixed Page Saver jobs) at 100% paper scale
 * instead of shrinking landscape pages into portrait margins.
 */
object PdfPrintLayoutHelper {

    const val A4_PORTRAIT_WIDTH_PTS = 595
    const val A4_PORTRAIT_HEIGHT_PTS = 842
    const val A4_LANDSCAPE_WIDTH_PTS = 842
    const val A4_LANDSCAPE_HEIGHT_PTS = 595
    const val DEFAULT_PRINT_DPI = 288
    const val MAX_RENDER_DIM_PX = 3600

    data class PageRenderPlan(
        val pageIndex: Int,
        val srcWidthPts: Int,
        val srcHeightPts: Int,
        val targetWidthPts: Int,
        val targetHeightPts: Int,
        val rotate90: Boolean,
        val scale: Float,
        val offsetX: Float,
        val offsetY: Float,
        val renderBitmapWidth: Int,
        val renderBitmapHeight: Int
    )

    fun milsToPoints(mils: Int): Int {
        return ((mils * 72f) / 1000f).roundToInt().coerceAtLeast(1)
    }

    fun resolveTargetSizePts(
        srcWidthPts: Int,
        srcHeightPts: Int,
        requestedMediaWidthPts: Int?,
        requestedMediaHeightPts: Int?
    ): Pair<Int, Int> {
        val safeSrcW = srcWidthPts.coerceAtLeast(1)
        val safeSrcH = srcHeightPts.coerceAtLeast(1)
        if (requestedMediaWidthPts != null && requestedMediaHeightPts != null &&
            requestedMediaWidthPts > 0 && requestedMediaHeightPts > 0
        ) {
            return requestedMediaWidthPts to requestedMediaHeightPts
        }
        return if (safeSrcW > safeSrcH) {
            A4_LANDSCAPE_WIDTH_PTS to A4_LANDSCAPE_HEIGHT_PTS
        } else {
            A4_PORTRAIT_WIDTH_PTS to A4_PORTRAIT_HEIGHT_PTS
        }
    }

    fun planPage(
        pageIndex: Int,
        srcWidthPts: Int,
        srcHeightPts: Int,
        requestedMediaWidthPts: Int?,
        requestedMediaHeightPts: Int?,
        dpi: Int = DEFAULT_PRINT_DPI
    ): PageRenderPlan {
        val safeSrcW = srcWidthPts.coerceAtLeast(1)
        val safeSrcH = srcHeightPts.coerceAtLeast(1)
        val (targetW, targetH) = resolveTargetSizePts(
            safeSrcW,
            safeSrcH,
            requestedMediaWidthPts,
            requestedMediaHeightPts
        )

        val srcLandscape = safeSrcW > safeSrcH
        val targetLandscape = targetW > targetH
        val rotate90 = srcLandscape != targetLandscape

        val orientedW = if (rotate90) safeSrcH.toFloat() else safeSrcW.toFloat()
        val orientedH = if (rotate90) safeSrcW.toFloat() else safeSrcH.toFloat()

        // Scale to fill the physical sheet edge-to-edge while preserving exact board aspect ratio
        val scale = min(targetW / orientedW, targetH / orientedH)
        val drawnW = orientedW * scale
        val drawnH = orientedH * scale
        val offsetX = (targetW - drawnW) * 0.5f
        val offsetY = (targetH - drawnH) * 0.5f

        val rawBmpW = (safeSrcW * (dpi / 72f))
        val rawBmpH = (safeSrcH * (dpi / 72f))
        val clampScale = min(1f, MAX_RENDER_DIM_PX.toFloat() / max(rawBmpW, rawBmpH))
        val renderBmpW = (rawBmpW * clampScale).roundToInt().coerceAtLeast(safeSrcW)
        val renderBmpH = (rawBmpH * clampScale).roundToInt().coerceAtLeast(safeSrcH)

        return PageRenderPlan(
            pageIndex = pageIndex,
            srcWidthPts = safeSrcW,
            srcHeightPts = safeSrcH,
            targetWidthPts = targetW,
            targetHeightPts = targetH,
            rotate90 = rotate90,
            scale = scale,
            offsetX = offsetX,
            offsetY = offsetY,
            renderBitmapWidth = renderBmpW,
            renderBitmapHeight = renderBmpH
        )
    }

    fun expandIntRanges(ranges: List<IntRange>?, totalPages: Int): List<Int> {
        if (totalPages <= 0) return emptyList()
        if (ranges.isNullOrEmpty()) return (0 until totalPages).toList()
        val out = LinkedHashSet<Int>()
        for (r in ranges) {
            val start = r.first.coerceAtLeast(0)
            val end = r.last.coerceAtMost(totalPages - 1)
            if (start <= end) {
                for (i in start..end) out.add(i)
            }
        }
        return out.toList().sorted()
    }

    fun expandPageRanges(ranges: Array<out PageRange>?, totalPages: Int): List<Int> {
        if (totalPages <= 0) return emptyList()
        if (ranges.isNullOrEmpty()) return (0 until totalPages).toList()
        for (r in ranges) {
            if (r == PageRange.ALL_PAGES) return (0 until totalPages).toList()
        }
        return expandIntRanges(ranges.map { it.start..it.end }, totalPages)
    }

    fun toPageRanges(indices: List<Int>, totalPages: Int): Array<PageRange> {
        if (indices.isEmpty()) return emptyArray()
        if (indices.size == totalPages && indices.first() == 0 && indices.last() == totalPages - 1) {
            return arrayOf(PageRange.ALL_PAGES)
        }
        val result = ArrayList<PageRange>()
        var runStart = indices[0]
        var prev = indices[0]
        for (i in 1 until indices.size) {
            val cur = indices[i]
            if (cur == prev + 1) {
                prev = cur
            } else {
                result.add(PageRange(runStart, prev))
                runStart = cur
                prev = cur
            }
        }
        result.add(PageRange(runStart, prev))
        return result.toTypedArray()
    }

    fun requestedMediaSizePts(attributes: PrintAttributes?): Pair<Int?, Int?> {
        val mediaSize = attributes?.mediaSize ?: return null to null
        return milsToPoints(mediaSize.widthMils) to milsToPoints(mediaSize.heightMils)
    }

    fun canPassthroughDirectly(
        pageSizesPts: List<Pair<Int, Int>>,
        selectedIndices: List<Int>,
        totalPages: Int,
        requestedMediaWidthPts: Int?,
        requestedMediaHeightPts: Int?
    ): Boolean {
        if (totalPages <= 0 || pageSizesPts.size != totalPages) return false
        if (selectedIndices.size != totalPages) return false
        if (selectedIndices.firstOrNull() != 0 || selectedIndices.lastOrNull() != totalPages - 1) return false
        if (requestedMediaWidthPts == null || requestedMediaHeightPts == null ||
            requestedMediaWidthPts <= 0 || requestedMediaHeightPts <= 0
        ) {
            return false
        }
        for ((idx, size) in pageSizesPts.withIndex()) {
            val plan = planPage(
                pageIndex = idx,
                srcWidthPts = size.first,
                srcHeightPts = size.second,
                requestedMediaWidthPts = requestedMediaWidthPts,
                requestedMediaHeightPts = requestedMediaHeightPts
            )
            if (plan.rotate90) return false
            if (plan.scale < 0.98f || plan.scale > 1.02f) return false
            if (kotlin.math.abs(size.first - requestedMediaWidthPts) > 6 ||
                kotlin.math.abs(size.second - requestedMediaHeightPts) > 6
            ) {
                return false
            }
        }
        return true
    }
}
