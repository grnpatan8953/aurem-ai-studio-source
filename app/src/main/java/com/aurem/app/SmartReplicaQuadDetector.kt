package com.aurem.app

import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Pure JVM poster/board quadrilateral detector operating on an ARGB pixel grid.
 * Uses multi-ring surround statistics, Sobel edge magnitude, central connected component
 * isolation, and edge-support verification so background clutter or weak contrast does not
 * corrupt boards or trigger silent broken crops.
 */
object SmartReplicaQuadDetector {

    data class Point2D(val x: Float, val y: Float)

    data class QuadDetection(
        val tl: Point2D,
        val tr: Point2D,
        val br: Point2D,
        val bl: Point2D,
        val confidence: Float,
        val cropApplied: Boolean,
        val warning: String
    )

    fun detect(gridPixels: IntArray, gw: Int, gh: Int, fullWidth: Int, fullHeight: Int): QuadDetection {
        val w = fullWidth.toFloat()
        val h = fullHeight.toFloat()
        fun fallback(msg: String, conf: Float = 0f) = QuadDetection(
            tl = Point2D(0f, 0f),
            tr = Point2D(w, 0f),
            br = Point2D(w, h),
            bl = Point2D(0f, h),
            confidence = conf,
            cropApplied = false,
            warning = msg
        )

        if (gw < 24 || gh < 24 || gridPixels.size < gw * gh) {
            return fallback("Image resolution is too small for automatic border crop; kept full photo.")
        }

        val borderBand = max(3, min(gw, gh) / 14)
        val borderR = ArrayList<Int>(gw * borderBand * 2 + gh * borderBand * 2)
        val borderG = ArrayList<Int>(borderR.size)
        val borderB = ArrayList<Int>(borderR.size)
        val lum = IntArray(gw * gh)

        for (y in 0 until gh) {
            for (x in 0 until gw) {
                val c = gridPixels[y * gw + x]
                val r = (c ushr 16) and 0xFF
                val g = (c ushr 8) and 0xFF
                val b = c and 0xFF
                lum[y * gw + x] = (r * 3 + g * 6 + b) / 10
                if (x < borderBand || x >= gw - borderBand || y < borderBand || y >= gh - borderBand) {
                    borderR.add(r)
                    borderG.add(g)
                    borderB.add(b)
                }
            }
        }

        val bgR = borderR.sorted()[borderR.size / 2]
        val bgG = borderG.sorted()[borderG.size / 2]
        val bgB = borderB.sorted()[borderB.size / 2]

        // Measure surround uniformity via median color deviation in the outer ring
        val borderDists = DoubleArray(borderR.size)
        for (i in borderR.indices) {
            val dr = borderR[i] - bgR
            val dg = borderG[i] - bgG
            val db = borderB[i] - bgB
            borderDists[i] = sqrt((dr * dr + dg * dg + db * db).toDouble())
        }
        borderDists.sort()
        val surroundMad = borderDists[borderDists.size / 2]

        // Sobel gradient grid
        val grad = FloatArray(gw * gh)
        for (y in 1 until gh - 1) {
            for (x in 1 until gw - 1) {
                val gx =
                    -lum[(y - 1) * gw + (x - 1)] + lum[(y - 1) * gw + (x + 1)] -
                        2 * lum[y * gw + (x - 1)] + 2 * lum[y * gw + (x + 1)] -
                        lum[(y + 1) * gw + (x - 1)] + lum[(y + 1) * gw + (x + 1)]
                val gy =
                    -lum[(y - 1) * gw + (x - 1)] - 2 * lum[(y - 1) * gw + x] - lum[(y - 1) * gw + (x + 1)] +
                        lum[(y + 1) * gw + (x - 1)] + 2 * lum[(y + 1) * gw + x] + lum[(y + 1) * gw + (x + 1)]
                grad[y * gw + x] = hypot(gx.toFloat(), gy.toFloat()) / 4f
            }
        }

        val distThreshold = max(34.0, min(68.0, surroundMad * 2.1 + 26.0))
        val fgMask = BooleanArray(gw * gh)
        var fgCount = 0
        for (y in 2 until gh - 2) {
            for (x in 2 until gw - 2) {
                val c = gridPixels[y * gw + x]
                val dr = ((c ushr 16) and 0xFF) - bgR
                val dg = ((c ushr 8) and 0xFF) - bgG
                val db = (c and 0xFF) - bgB
                val dist = sqrt((dr * dr + dg * dg + db * db).toDouble())
                if (dist > distThreshold || grad[y * gw + x] > 28f) {
                    fgMask[y * gw + x] = true
                    fgCount++
                }
            }
        }

        val totalArea = (gw * gh).toFloat()
        val maskRatio = fgCount / totalArea
        if (maskRatio < 0.08f) {
            return fallback("Board boundaries were unclear (low border contrast); kept full photo safely.")
        }
        if (maskRatio > 0.91f && surroundMad > 28.0) {
            return fallback("Poster fills most of the frame without clear removable margins; kept full photo.", 0.72f)
        }

        // 3x3 morphological close/despeckle
        val clean = BooleanArray(gw * gh)
        for (y in 3 until gh - 3) {
            for (x in 3 until gw - 3) {
                var neighbors = 0
                for (dy in -1..1) {
                    for (dx in -1..1) {
                        if (fgMask[(y + dy) * gw + (x + dx)]) neighbors++
                    }
                }
                if ((fgMask[y * gw + x] && neighbors >= 4) || neighbors >= 6) {
                    clean[y * gw + x] = true
                }
            }
        }

        // Isolate the dominant central connected component so table edges/clutter don't distort corners
        val visited = BooleanArray(gw * gh)
        val queueX = IntArray(gw * gh)
        val queueY = IntArray(gw * gh)
        var bestScore = -1f
        var bestComponentPoints: IntArray? = null
        var bestComponentSize = 0
        val centerX = gw * 0.5f
        val centerY = gh * 0.5f

        for (y in 3 until gh - 3) {
            for (x in 3 until gw - 3) {
                val idx = y * gw + x
                if (!clean[idx] || visited[idx]) continue
                var head = 0
                var tail = 0
                visited[idx] = true
                queueX[tail] = x
                queueY[tail] = y
                tail++
                var sumX = 0.0
                var sumY = 0.0
                while (head < tail) {
                    val cx = queueX[head]
                    val cy = queueY[head]
                    head++
                    sumX += cx
                    sumY += cy
                    val nxArr = intArrayOf(cx - 1, cx + 1, cx, cx)
                    val nyArr = intArrayOf(cy, cy, cy - 1, cy + 1)
                    for (k in 0..3) {
                        val nx = nxArr[k]
                        val ny = nyArr[k]
                        if (nx in 2 until (gw - 2) && ny in 2 until (gh - 2)) {
                            val nIdx = ny * gw + nx
                            if (clean[nIdx] && !visited[nIdx]) {
                                visited[nIdx] = true
                                queueX[tail] = nx
                                queueY[tail] = ny
                                tail++
                            }
                        }
                    }
                }
                val meanX = sumX / tail
                val meanY = sumY / tail
                val distFromCenter = hypot((meanX - centerX).toFloat(), (meanY - centerY).toFloat()) / max(gw, gh)
                val centrality = (1.15f - distFromCenter).coerceIn(0.2f, 1.15f)
                val score = tail * centrality
                if (score > bestScore) {
                    bestScore = score
                    bestComponentSize = tail
                    val packed = IntArray(tail)
                    for (i in 0 until tail) {
                        packed[i] = (queueY[i] shl 16) or queueX[i]
                    }
                    bestComponentPoints = packed
                }
            }
        }

        if (bestComponentPoints == null || bestComponentSize < totalArea * 0.08f) {
            return fallback("Could not isolate a distinct board region; kept full original photo safely.")
        }

        var minSum = Int.MAX_VALUE; var maxSum = Int.MIN_VALUE
        var minDiff = Int.MAX_VALUE; var maxDiff = Int.MIN_VALUE
        var tlX = 0; var tlY = 0
        var brX = gw - 1; var brY = gh - 1
        var blX = 0; var blY = gh - 1
        var trX = gw - 1; var trY = 0

        for (pt in bestComponentPoints) {
            val x = pt and 0xFFFF
            val y = pt ushr 16
            val sum = x + y
            val diff = x - y
            if (sum < minSum) { minSum = sum; tlX = x; tlY = y }
            if (sum > maxSum) { maxSum = sum; brX = x; brY = y }
            if (diff > maxDiff) { maxDiff = diff; trX = x; trY = y }
            if (diff < minDiff) { minDiff = diff; blX = x; blY = y }
        }

        val edgeSupport = (
            sampleEdgeGradientSupport(grad, gw, gh, tlX, tlY, trX, trY) +
                sampleEdgeGradientSupport(grad, gw, gh, trX, trY, brX, brY) +
                sampleEdgeGradientSupport(grad, gw, gh, brX, brY, blX, blY) +
                sampleEdgeGradientSupport(grad, gw, gh, blX, blY, tlX, tlY)
            ) * 0.25f

        val sx = w / gw
        val sy = h / gh
        val tl = Point2D((tlX * sx).coerceIn(0f, w), (tlY * sy).coerceIn(0f, h))
        val tr = Point2D((trX * sx).coerceIn(0f, w), (trY * sy).coerceIn(0f, h))
        val br = Point2D((brX * sx).coerceIn(0f, w), (brY * sy).coerceIn(0f, h))
        val bl = Point2D((blX * sx).coerceIn(0f, w), (blY * sy).coerceIn(0f, h))

        val quadArea = 0.5f * abs(
            (tl.x * tr.y - tr.x * tl.y) +
                (tr.x * br.y - br.x * tr.y) +
                (br.x * bl.y - bl.x * br.y) +
                (bl.x * tl.y - tl.x * bl.y)
        )
        val areaRatio = quadArea / max(1f, w * h)
        val topW = hypot(tr.x - tl.x, tr.y - tl.y)
        val botW = hypot(br.x - bl.x, br.y - bl.y)
        val leftH = hypot(bl.x - tl.x, bl.y - tl.y)
        val rightH = hypot(br.x - tr.x, br.y - tr.y)

        if (areaRatio < 0.14f || topW < w * 0.22f || botW < w * 0.22f || leftH < h * 0.22f || rightH < h * 0.22f) {
            return fallback("Detected region is too small or partial; kept full photo safely.")
        }
        val wRatio = min(topW, botW) / max(1f, max(topW, botW))
        val hRatio = min(leftH, rightH) / max(1f, max(leftH, rightH))
        if (wRatio < 0.50f || hRatio < 0.50f || !hasReasonableQuadAngles(tl, tr, br, bl)) {
            return fallback("Board perspective corners were irregular; kept full original photo to avoid cropping content.")
        }

        val avgSkew = abs(tl.y - tr.y) + abs(bl.y - br.y) + abs(tl.x - bl.x) + abs(tr.x - br.x)
        if (areaRatio > 0.90f && avgSkew < min(w, h) * 0.045f) {
            return fallback("Board already fills the camera frame; kept full photo without extra cropping.", 0.88f)
        }

        val fillDensity = (bestComponentSize / max(1f, gw * gh * areaRatio)).coerceIn(0f, 1f)
        val confidence = (fillDensity * 0.55f + edgeSupport * 0.30f + min(wRatio, hRatio) * 0.15f).coerceIn(0f, 1f)
        return if (confidence < 0.55f || edgeSupport < 0.24f) {
            fallback(
                "Could not reliably confirm all board borders (confidence ${(confidence * 100).roundToInt()}%); kept full photo safely.",
                confidence
            )
        } else {
            QuadDetection(tl, tr, br, bl, confidence, true, "")
        }
    }

    private fun sampleEdgeGradientSupport(
        grad: FloatArray,
        gw: Int,
        gh: Int,
        x0: Int,
        y0: Int,
        x1: Int,
        y1: Int
    ): Float {
        val steps = 12
        var supported = 0
        for (i in 1 until steps) {
            val t = i.toFloat() / steps
            val cx = (x0 + (x1 - x0) * t).roundToInt()
            val cy = (y0 + (y1 - y0) * t).roundToInt()
            var maxLocal = 0f
            for (dy in -2..2) {
                for (dx in -2..2) {
                    val sx = (cx + dx).coerceIn(1, gw - 2)
                    val sy = (cy + dy).coerceIn(1, gh - 2)
                    maxLocal = max(maxLocal, grad[sy * gw + sx])
                }
            }
            if (maxLocal >= 18f) supported++
        }
        return supported.toFloat() / (steps - 1)
    }

    private fun angleDeg(a: Point2D, b: Point2D, c: Point2D): Float {
        val abx = a.x - b.x; val aby = a.y - b.y
        val cbx = c.x - b.x; val cby = c.y - b.y
        val dot = abx * cbx + aby * cby
        val cross = abx * cby - aby * cbx
        return Math.toDegrees(abs(atan2(cross.toDouble(), dot.toDouble()))).toFloat()
    }

    private fun hasReasonableQuadAngles(tl: Point2D, tr: Point2D, br: Point2D, bl: Point2D): Boolean {
        val a1 = angleDeg(bl, tl, tr)
        val a2 = angleDeg(tl, tr, br)
        val a3 = angleDeg(tr, br, bl)
        val a4 = angleDeg(br, bl, tl)
        return listOf(a1, a2, a3, a4).all { it in 50f..130f }
    }
}
