package com.aurem.app

import com.google.zxing.BinaryBitmap
import com.google.zxing.LuminanceSource
import com.google.zxing.common.BitMatrix
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.oned.Code128Reader
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class BansalBarcodeEngineTest {

    @Test
    fun buildsExact16DigitPayloadsPreservingLeadingZeroes() {
        assertEquals("0130055860014300", BansalBarcodeEngine.buildPayload16("013005586", "143"))
        assertEquals("0130055860005550", BansalBarcodeEngine.buildPayload16("013005586", "55.50"))
        assertEquals("0130055860005550", BansalBarcodeEngine.buildPayload16("013005586", "55.5"))
        assertEquals("0130143010024900", BansalBarcodeEngine.buildPayload16("013014301", "249"))
        assertEquals("0130143010009900", BansalBarcodeEngine.buildPayload16("013014301", "99"))
        assertEquals("0000000010000001", BansalBarcodeEngine.buildPayload16("000000001", "0.01"))
        assertEquals("9999999999999999", BansalBarcodeEngine.buildPayload16("999999999", "99999.99"))
    }

    @Test
    fun rejectsInvalidCodesAndInvalidManualSellingPrices() {
        assertThrows(IllegalArgumentException::class.java) {
            BansalBarcodeEngine.buildPayload16("13005586", "143") // 8 digits (stripped leading zero)
        }
        assertThrows(IllegalArgumentException::class.java) {
            BansalBarcodeEngine.buildPayload16("0130055860", "143") // 10 digits
        }
        assertThrows(IllegalArgumentException::class.java) {
            BansalBarcodeEngine.buildPayload16("01300558A", "143") // non-digit
        }
        assertThrows(IllegalArgumentException::class.java) {
            BansalBarcodeEngine.buildPayload16("013005586", "0")
        }
        assertThrows(IllegalArgumentException::class.java) {
            BansalBarcodeEngine.buildPayload16("013005586", "0.00")
        }
        assertThrows(IllegalArgumentException::class.java) {
            BansalBarcodeEngine.buildPayload16("013005586", "-10")
        }
        assertThrows(IllegalArgumentException::class.java) {
            BansalBarcodeEngine.buildPayload16("013005586", "12.345")
        }
        assertThrows(IllegalArgumentException::class.java) {
            BansalBarcodeEngine.buildPayload16("013005586", "100000")
        }
        assertThrows(IllegalArgumentException::class.java) {
            BansalBarcodeEngine.buildPayload16("013005586", "")
        }
    }

    @Test
    fun extractsExact9DigitCodeFrom16DigitAnd9DigitScansOnly() {
        assertEquals("013005586", BansalBarcodeEngine.extractBansalCode9FromScan("0130055860014300"))
        assertEquals("013014301", BansalBarcodeEngine.extractBansalCode9FromScan("  0130143010024900  "))
        assertEquals("013005586", BansalBarcodeEngine.extractBansalCode9FromScan("013005586"))
        assertNull(BansalBarcodeEngine.extractBansalCode9FromScan("8901234567890")) // EAN-13
        assertNull(BansalBarcodeEngine.extractBansalCode9FromScan("12345678")) // 8 digits
        assertNull(BansalBarcodeEngine.extractBansalCode9FromScan("01300558600143001")) // 17 digits
    }

    @Test
    fun zxingCode128MatrixRoundTripsAll16DigitsWithoutLoss() {
        val samples = listOf(
            "013005586" to "143",
            "013005586" to "55.50",
            "013014301" to "249",
            "013014301" to "99"
        )
        val reader = Code128Reader()
        for ((code9, sp) in samples) {
            val payload16 = BansalBarcodeEngine.buildPayload16(code9, sp)
            val matrix = BansalBarcodeEngine.encodeCode128Matrix(payload16, widthPx = 832, heightPx = 80)
            assertTrue(matrix.width >= 100)
            val bitmap = BinaryBitmap(HybridBinarizer(PaddedBitMatrixLuminanceSource(matrix, quietZone = 48)))
            val decoded = reader.decode(bitmap)
            assertEquals(payload16, decoded.text)
        }
    }

    private class PaddedBitMatrixLuminanceSource(
        private val matrix: BitMatrix,
        private val quietZone: Int
    ) : LuminanceSource(matrix.width + quietZone * 2, matrix.height + quietZone * 2) {

        private val pixels: ByteArray = ByteArray(width * height) { 0xFF.toByte() }.also { buf ->
            for (y in 0 until matrix.height) {
                val rowOffset = (y + quietZone) * width + quietZone
                for (x in 0 until matrix.width) {
                    if (matrix.get(x, y)) {
                        buf[rowOffset + x] = 0
                    }
                }
            }
        }

        override fun getRow(y: Int, row: ByteArray?): ByteArray {
            val out = if (row == null || row.size < width) ByteArray(width) else row
            System.arraycopy(pixels, y * width, out, 0, width)
            return out
        }

        override fun getMatrix(): ByteArray = pixels.copyOf()
    }
}
