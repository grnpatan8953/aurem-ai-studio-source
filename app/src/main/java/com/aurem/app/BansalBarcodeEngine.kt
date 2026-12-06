package com.aurem.app

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.common.BitMatrix
import com.google.zxing.oned.Code128Writer
import java.io.ByteArrayOutputStream
import java.math.BigDecimal

/**
 * Deterministic Code 128 Bansal barcode encoder and PNG renderer.
 *
 * Rules:
 * - Input code must be an exact 9-digit numeric string (leading zeroes preserved).
 * - Manual SP must be strictly user-entered positive decimal with up to 2 decimal places.
 * - Encoded Code 128 payload = 9-digit CODE + 7-digit integer paise (exact BigDecimal arithmetic).
 * - Visual PNG displays ONLY the 9-digit CODE below the Code 128 bars (no 16-digit payload, no SP).
 */
object BansalBarcodeEngine {

    private val CODE_9_REGEX = Regex("^\\d{9}$")
    private val CODE_16_REGEX = Regex("^\\d{16}$")
    private val MONEY_REGEX = Regex("^\\d+(?:\\.\\d{1,2})?$")
    private const val MAX_PAISE = 9_999_999L

    fun normalizeCode9(raw: String): String {
        val trimmed = raw.trim()
        require(CODE_9_REGEX.matches(trimmed)) {
            "Bansal CODE must be an exact 9-digit number (preserving leading zeroes)."
        }
        return trimmed
    }

    /**
     * Extracts 9-digit Bansal CODE from a scanned barcode string.
     * - 16-digit Bansal barcode -> exact first 9 digits (SP portion is intentionally discarded).
     * - 9-digit Bansal CODE -> exact 9 digits.
     * - Anything else -> null.
     */
    fun extractBansalCode9FromScan(raw: String): String? {
        val cleaned = raw.trim()
        return when {
            CODE_16_REGEX.matches(cleaned) -> cleaned.substring(0, 9)
            CODE_9_REGEX.matches(cleaned) -> cleaned
            else -> null
        }
    }

    /**
     * Decimal-safe exact conversion of (9-digit CODE, manual SP) -> 16-digit Code 128 payload.
     * Example: ("013005586", "143") -> "0130055860014300"
     * Example: ("013005586", "55.50") -> "0130055860005550"
     */
    fun buildPayload16(code9: String, manualSp: String): String {
        val cleanCode = normalizeCode9(code9)
        val cleanSp = manualSp.trim()
        require(MONEY_REGEX.matches(cleanSp)) {
            "Enter a valid Selling Price (numbers only, up to 2 decimal places)."
        }
        val paise = try {
            BigDecimal(cleanSp)
                .movePointRight(2)
                .longValueExact()
        } catch (_: Exception) {
            throw IllegalArgumentException("Selling Price precision is invalid.")
        }
        require(paise in 1L..MAX_PAISE) {
            "Selling Price must be greater than ₹0 and at most ₹99,999.99."
        }
        val paise7 = paise.toString().padStart(7, '0')
        return cleanCode + paise7
    }

    /**
     * Generates a pure-JVM ZXing Code 128 BitMatrix encoding all 16 digits cleanly with 0 internal margin
     * (quiet zones are added cleanly around the crisp module bars during bitmap rendering).
     */
    fun encodeCode128Matrix(payload16: String, widthPx: Int = 780, heightPx: Int = 220): BitMatrix {
        require(CODE_16_REGEX.matches(payload16)) {
            "Barcode payload must be exactly 16 numeric digits."
        }
        val hints = mapOf(EncodeHintType.MARGIN to 0)
        return Code128Writer().encode(payload16, BarcodeFormat.CODE_128, widthPx, heightPx, hints)
    }

    /**
     * Renders a crisp high-contrast black-on-white PNG containing:
     * 1. Generous white quiet zones around the Code 128 bars
     * 2. Sharp monochrome Code 128 bars encoding the full 16-digit payload
     * 3. Centered 9-digit Bansal CODE text ONLY underneath (no 16-digit human text, no price)
     */
    fun renderBarcodePng(code9: String, payload16: String): ByteArray {
        val cleanCode = normalizeCode9(code9)
        require(payload16.startsWith(cleanCode) && CODE_16_REGEX.matches(payload16)) {
            "Payload does not match 9-digit Bansal CODE."
        }

        val imgWidth = 960
        val imgHeight = 360
        val quietX = 64
        val topPad = 34
        val barsHeight = 224
        val barsWidth = imgWidth - (quietX * 2)

        val matrix = encodeCode128Matrix(payload16, widthPx = barsWidth, heightPx = 1)
        val bitmap = Bitmap.createBitmap(imgWidth, imgHeight, Bitmap.Config.ARGB_8888)
        try {
            val canvas = Canvas(bitmap)
            canvas.drawColor(Color.WHITE)

            val barPaint = Paint().apply {
                color = Color.BLACK
                style = Paint.Style.FILL
                isAntiAlias = false
            }

            // Draw contiguous black horizontal runs once across full bar height for maximum sharpness
            var runStart = -1
            for (x in 0 until matrix.width) {
                val isBlack = matrix.get(x, 0)
                if (isBlack && runStart < 0) {
                    runStart = x
                } else if (!isBlack && runStart >= 0) {
                    canvas.drawRect(
                        (quietX + runStart).toFloat(),
                        topPad.toFloat(),
                        (quietX + x).toFloat(),
                        (topPad + barsHeight).toFloat(),
                        barPaint
                    )
                    runStart = -1
                }
            }
            if (runStart >= 0) {
                canvas.drawRect(
                    (quietX + runStart).toFloat(),
                    topPad.toFloat(),
                    (quietX + matrix.width).toFloat(),
                    (topPad + barsHeight).toFloat(),
                    barPaint
                )
            }

            val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.BLACK
                textSize = 52f
                typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
                textAlign = Paint.Align.CENTER
                letterSpacing = 0.08f
            }
            val textBaselineY = topPad + barsHeight + 66f
            canvas.drawText(cleanCode, imgWidth / 2f, textBaselineY, textPaint)

            val out = ByteArrayOutputStream(8192)
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
            return out.toByteArray()
        } finally {
            bitmap.recycle()
        }
    }
}
