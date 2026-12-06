package com.aurem.app

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import android.graphics.pdf.PdfRenderer
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

class PdfPrintDocumentAdapter(
    private val pdfFile: File,
    private val documentName: String,
    private val initialPageCount: Int = PrintDocumentInfo.PAGE_COUNT_UNKNOWN,
    private val deleteOnFinish: Boolean = true
) : PrintDocumentAdapter() {

    private var currentAttributes: PrintAttributes? = null
    private var resolvedPageCount: Int = initialPageCount

    override fun onLayout(
        oldAttributes: PrintAttributes?,
        newAttributes: PrintAttributes?,
        cancellationSignal: CancellationSignal?,
        callback: LayoutResultCallback?,
        extras: Bundle?
    ) {
        if (cancellationSignal?.isCanceled == true) {
            callback?.onLayoutCancelled()
            return
        }

        val previousAttributes = currentAttributes
        currentAttributes = newAttributes

        if (resolvedPageCount <= 0) {
            resolvedPageCount = inspectPageCount()
        }

        val info = PrintDocumentInfo.Builder(documentName)
            .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
            .setPageCount(if (resolvedPageCount > 0) resolvedPageCount else PrintDocumentInfo.PAGE_COUNT_UNKNOWN)
            .build()

        val attributesChanged = previousAttributes != newAttributes || newAttributes != oldAttributes
        callback?.onLayoutFinished(info, attributesChanged)
    }

    override fun onWrite(
        pages: Array<out PageRange>?,
        destination: ParcelFileDescriptor?,
        cancellationSignal: CancellationSignal?,
        callback: WriteResultCallback?
    ) {
        if (cancellationSignal?.isCanceled == true || destination == null) {
            callback?.onWriteCancelled()
            return
        }

        var sourcePfd: ParcelFileDescriptor? = null
        var renderer: PdfRenderer? = null
        var outPdf: PdfDocument? = null
        var outputStream: FileOutputStream? = null

        try {
            sourcePfd = ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY)
            renderer = PdfRenderer(sourcePfd)
            val totalPages = renderer.pageCount
            resolvedPageCount = totalPages

            val selectedIndices = PdfPrintLayoutHelper.expandPageRanges(pages, totalPages)
            if (selectedIndices.isEmpty()) {
                callback?.onWriteFinished(emptyArray())
                return
            }

            val (reqW, reqH) = PdfPrintLayoutHelper.requestedMediaSizePts(currentAttributes)
            val pageSizesPts = ArrayList<Pair<Int, Int>>(totalPages)
            for (idx in 0 until totalPages) {
                renderer.openPage(idx).use { p ->
                    pageSizesPts.add(p.width to p.height)
                }
            }

            if (PdfPrintLayoutHelper.canPassthroughDirectly(pageSizesPts, selectedIndices, totalPages, reqW, reqH)) {
                renderer.close(); renderer = null
                sourcePfd.close(); sourcePfd = null

                outputStream = FileOutputStream(destination.fileDescriptor)
                FileInputStream(pdfFile).use { input ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        if (cancellationSignal?.isCanceled == true) {
                            callback?.onWriteCancelled()
                            return
                        }
                        val read = input.read(buffer)
                        if (read <= 0) break
                        outputStream.write(buffer, 0, read)
                    }
                }
                outputStream.flush()
                callback?.onWriteFinished(arrayOf(PageRange.ALL_PAGES))
                return
            }

            val drawPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG or Paint.DITHER_FLAG)
            outPdf = PdfDocument()

            for ((outPos, srcPageIdx) in selectedIndices.withIndex()) {
                if (cancellationSignal?.isCanceled == true) {
                    callback?.onWriteCancelled()
                    return
                }

                renderer.openPage(srcPageIdx).use { srcPage ->
                    val pagePlan = renderWithFallbackDpi(srcPage, reqW, reqH, cancellationSignal)
                        ?: run {
                            callback?.onWriteCancelled()
                            return
                        }
                    val (plan, pageBitmap) = pagePlan
                    try {
                        val pageInfo = PdfDocument.PageInfo.Builder(
                            plan.targetWidthPts,
                            plan.targetHeightPts,
                            outPos + 1
                        ).create()
                        val outPage = outPdf.startPage(pageInfo)
                        try {
                            val canvas: Canvas = outPage.canvas
                            canvas.drawColor(Color.WHITE)

                            val bmpToTarget = Matrix()
                            val baseScaleX = plan.srcWidthPts.toFloat() / pageBitmap.width.toFloat()
                            val baseScaleY = plan.srcHeightPts.toFloat() / pageBitmap.height.toFloat()
                            bmpToTarget.postScale(baseScaleX, baseScaleY)
                            if (plan.rotate90) {
                                bmpToTarget.postRotate(90f)
                                bmpToTarget.postTranslate(plan.srcHeightPts.toFloat(), 0f)
                            }
                            bmpToTarget.postScale(plan.scale, plan.scale)
                            bmpToTarget.postTranslate(plan.offsetX, plan.offsetY)

                            canvas.drawBitmap(pageBitmap, bmpToTarget, drawPaint)
                        } finally {
                            outPdf.finishPage(outPage)
                        }
                    } finally {
                        if (!pageBitmap.isRecycled) pageBitmap.recycle()
                    }
                }
            }

            if (cancellationSignal?.isCanceled == true) {
                callback?.onWriteCancelled()
                return
            }

            outputStream = FileOutputStream(destination.fileDescriptor)
            outPdf.writeTo(outputStream)
            outputStream.flush()
            callback?.onWriteFinished(PdfPrintLayoutHelper.toPageRanges(selectedIndices, totalPages))
        } catch (e: Exception) {
            callback?.onWriteFailed(e.message ?: "Print write failed")
        } finally {
            try { outPdf?.close() } catch (_: Exception) {}
            try { outputStream?.close() } catch (_: Exception) {}
            try { renderer?.close() } catch (_: Exception) {}
            try { sourcePfd?.close() } catch (_: Exception) {}
        }
    }

    private fun renderWithFallbackDpi(
        srcPage: PdfRenderer.Page,
        reqW: Int?,
        reqH: Int?,
        cancellationSignal: CancellationSignal?
    ): Pair<PdfPrintLayoutHelper.PageRenderPlan, Bitmap>? {
        val dpiTiers = intArrayOf(PdfPrintLayoutHelper.DEFAULT_PRINT_DPI, 216, 144)
        var lastOom: OutOfMemoryError? = null
        for (dpi in dpiTiers) {
            if (cancellationSignal?.isCanceled == true) return null
            val plan = PdfPrintLayoutHelper.planPage(
                pageIndex = 0,
                srcWidthPts = srcPage.width,
                srcHeightPts = srcPage.height,
                requestedMediaWidthPts = reqW,
                requestedMediaHeightPts = reqH,
                dpi = dpi
            )
            var bmp: Bitmap? = null
            try {
                bmp = Bitmap.createBitmap(
                    plan.renderBitmapWidth,
                    plan.renderBitmapHeight,
                    Bitmap.Config.ARGB_8888
                )
                bmp.eraseColor(Color.WHITE)
                srcPage.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                return plan to bmp
            } catch (oom: OutOfMemoryError) {
                lastOom = oom
                try { bmp?.recycle() } catch (_: Exception) {}
            }
        }
        throw lastOom ?: IllegalStateException("Failed to allocate print bitmap")
    }

    private fun inspectPageCount(): Int {
        return try {
            ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
                PdfRenderer(pfd).use { renderer ->
                    renderer.pageCount
                }
            }
        } catch (_: Exception) {
            PrintDocumentInfo.PAGE_COUNT_UNKNOWN
        }
    }

    override fun onFinish() {
        super.onFinish()
        if (deleteOnFinish) {
            try {
                if (pdfFile.exists()) pdfFile.delete()
            } catch (_: Exception) {}
        }
    }
}
