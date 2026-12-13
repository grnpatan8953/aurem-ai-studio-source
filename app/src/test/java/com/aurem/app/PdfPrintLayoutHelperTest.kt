package com.aurem.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PdfPrintLayoutHelperTest {

    @Test
    fun landscapeBoardInPortraitPrintMediaRotates90AndFills100Percent() {
        val plan = PdfPrintLayoutHelper.planPage(
            pageIndex = 0,
            srcWidthPts = PdfPrintLayoutHelper.A4_LANDSCAPE_WIDTH_PTS,
            srcHeightPts = PdfPrintLayoutHelper.A4_LANDSCAPE_HEIGHT_PTS,
            requestedMediaWidthPts = PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS,
            requestedMediaHeightPts = PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS
        )

        assertTrue(plan.rotate90)
        assertEquals(PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS, plan.targetWidthPts)
        assertEquals(PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS, plan.targetHeightPts)
        assertEquals(1.0f, plan.scale, 0.001f)
        assertEquals(0.0f, plan.offsetX, 0.01f)
        assertEquals(0.0f, plan.offsetY, 0.01f)
        assertTrue(plan.renderBitmapWidth > plan.renderBitmapHeight)
        assertTrue(plan.renderBitmapWidth >= 2800)
    }

    @Test
    fun portraitPageInPortraitPrintMediaStaysUprightAtFullScale() {
        val plan = PdfPrintLayoutHelper.planPage(
            pageIndex = 0,
            srcWidthPts = PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS,
            srcHeightPts = PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS,
            requestedMediaWidthPts = PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS,
            requestedMediaHeightPts = PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS
        )

        assertFalse(plan.rotate90)
        assertEquals(1.0f, plan.scale, 0.001f)
        assertEquals(0.0f, plan.offsetX, 0.01f)
        assertEquals(0.0f, plan.offsetY, 0.01f)
    }

    @Test
    fun mixedPageSaverJobHandlesBothOrientationsAgainstLandscapeMedia() {
        val landscapeOnLandscape = PdfPrintLayoutHelper.planPage(
            pageIndex = 0,
            srcWidthPts = PdfPrintLayoutHelper.A4_LANDSCAPE_WIDTH_PTS,
            srcHeightPts = PdfPrintLayoutHelper.A4_LANDSCAPE_HEIGHT_PTS,
            requestedMediaWidthPts = PdfPrintLayoutHelper.A4_LANDSCAPE_WIDTH_PTS,
            requestedMediaHeightPts = PdfPrintLayoutHelper.A4_LANDSCAPE_HEIGHT_PTS
        )
        val portraitOnLandscape = PdfPrintLayoutHelper.planPage(
            pageIndex = 1,
            srcWidthPts = PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS,
            srcHeightPts = PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS,
            requestedMediaWidthPts = PdfPrintLayoutHelper.A4_LANDSCAPE_WIDTH_PTS,
            requestedMediaHeightPts = PdfPrintLayoutHelper.A4_LANDSCAPE_HEIGHT_PTS
        )

        assertFalse(landscapeOnLandscape.rotate90)
        assertEquals(1.0f, landscapeOnLandscape.scale, 0.001f)

        assertTrue(portraitOnLandscape.rotate90)
        assertEquals(1.0f, portraitOnLandscape.scale, 0.001f)
    }

    @Test
    fun expandIntRangesAndMilsConversionWorkDeterministically() {
        assertEquals(PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS, PdfPrintLayoutHelper.milsToPoints(8268))
        assertEquals(PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS, PdfPrintLayoutHelper.milsToPoints(11693))

        assertEquals(listOf(0, 1, 2, 3), PdfPrintLayoutHelper.expandIntRanges(null, 4))
        assertEquals(
            listOf(0, 2, 3),
            PdfPrintLayoutHelper.expandIntRanges(listOf(2..3, 0..0, 2..2, 10..12), 4)
        )
        assertTrue(PdfPrintLayoutHelper.expandIntRanges(listOf(0..2), 0).isEmpty())
    }

    @Test
    fun passthroughAllowedOnlyWhenAllPagesMatchRequestedMediaAndFullRangeSelected() {
        val portraitSizes = listOf(
            PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS to PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS,
            PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS to PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS
        )
        assertTrue(
            PdfPrintLayoutHelper.canPassthroughDirectly(
                pageSizesPts = portraitSizes,
                selectedIndices = listOf(0, 1),
                totalPages = 2,
                requestedMediaWidthPts = PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS,
                requestedMediaHeightPts = PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS
            )
        )

        val landscapeSizes = listOf(
            PdfPrintLayoutHelper.A4_LANDSCAPE_WIDTH_PTS to PdfPrintLayoutHelper.A4_LANDSCAPE_HEIGHT_PTS
        )
        assertTrue(
            PdfPrintLayoutHelper.canPassthroughDirectly(
                pageSizesPts = landscapeSizes,
                selectedIndices = listOf(0),
                totalPages = 1,
                requestedMediaWidthPts = PdfPrintLayoutHelper.A4_LANDSCAPE_WIDTH_PTS,
                requestedMediaHeightPts = PdfPrintLayoutHelper.A4_LANDSCAPE_HEIGHT_PTS
            )
        )

        // Landscape PDF sent to portrait spooler must rotate via PlanPage (no passthrough)
        assertFalse(
            PdfPrintLayoutHelper.canPassthroughDirectly(
                pageSizesPts = landscapeSizes,
                selectedIndices = listOf(0),
                totalPages = 1,
                requestedMediaWidthPts = PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS,
                requestedMediaHeightPts = PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS
            )
        )

        // Mixed Page Saver job must NOT passthrough directly
        val mixedSizes = listOf(
            PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS to PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS,
            PdfPrintLayoutHelper.A4_LANDSCAPE_WIDTH_PTS to PdfPrintLayoutHelper.A4_LANDSCAPE_HEIGHT_PTS
        )
        assertFalse(
            PdfPrintLayoutHelper.canPassthroughDirectly(
                pageSizesPts = mixedSizes,
                selectedIndices = listOf(0, 1),
                totalPages = 2,
                requestedMediaWidthPts = PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS,
                requestedMediaHeightPts = PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS
            )
        )

        // Subset page range must NOT passthrough the whole file
        assertFalse(
            PdfPrintLayoutHelper.canPassthroughDirectly(
                pageSizesPts = portraitSizes,
                selectedIndices = listOf(1),
                totalPages = 2,
                requestedMediaWidthPts = PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS,
                requestedMediaHeightPts = PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS
            )
        )

        // Null requested dimensions must NOT passthrough
        assertFalse(
            PdfPrintLayoutHelper.canPassthroughDirectly(
                pageSizesPts = portraitSizes,
                selectedIndices = listOf(0, 1),
                totalPages = 2,
                requestedMediaWidthPts = null,
                requestedMediaHeightPts = null
            )
        )

        // PDF A4 pages truncated by PdfDocument integer rounding (595x841 vs ISO_A4 595x842)
        // must still passthrough at exact 1:1 physical scale without OEM fit-shrink
        val truncatedA4 = listOf(595 to 841)
        assertTrue(
            PdfPrintLayoutHelper.canPassthroughDirectly(
                pageSizesPts = truncatedA4,
                selectedIndices = listOf(0),
                totalPages = 1,
                requestedMediaWidthPts = PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS,
                requestedMediaHeightPts = PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS
            )
        )
        val planTruncated = PdfPrintLayoutHelper.planPage(
            pageIndex = 0,
            srcWidthPts = 595,
            srcHeightPts = 841,
            requestedMediaWidthPts = PdfPrintLayoutHelper.A4_PORTRAIT_WIDTH_PTS,
            requestedMediaHeightPts = PdfPrintLayoutHelper.A4_PORTRAIT_HEIGHT_PTS
        )
        assertEquals(1.0f, planTruncated.scale, 0.005f)
    }
}
