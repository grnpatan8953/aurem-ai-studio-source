package com.aurem.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SvgVectorParserTest {

    @Test
    fun parsesCoreBoardWithPathGlyphsTransformsAndTspanFooter() {
        val svg = """
            <svg xmlns="http://www.w3.org/2000/svg" width="1000" height="705" viewBox="0 0 1000 705">
              <rect width="1000" height="705" fill="white"/>
              <rect x="9" y="9" width="982" height="687" fill="none" stroke="#000" stroke-width="14"/>
              <g data-zone="offer-number" transform="translate(308.000 345.450) scale(0.4116544 -0.1978436) translate(-36 -0)">
                <path d="M935 542V1456H641L36 491L50 348H644V205L488 175V0H1090V175L935 205V348H1100V542ZM309 542 614 1027 638 1069 644 1067V542Z" transform="translate(0 0)" fill="black"/>
              </g>
              <g data-zone="ribbon" transform="translate(29.00 203.04) rotate(-35)">
                <rect x="0" y="0" width="250" height="57.105" fill="white" stroke="#000" stroke-width="3.5"/>
                <text x="125" y="39.97" fill="#000" font-family="'DejaVu Serif',serif" font-size="22.56" font-weight="900" text-anchor="middle" textLength="235.00" lengthAdjust="spacingAndGlyphs">₹ 10.00 Per pcs</text>
              </g>
              <text x="500.00" y="593.61" fill="#000" font-family="'DejaVu Serif',serif" font-size="81.78" font-weight="900" text-anchor="middle" textLength="495.50" lengthAdjust="spacingAndGlyphs" stroke="#000" stroke-width="1.7" paint-order="stroke">MRP ₹ <tspan font-family="'Arial Black',sans-serif" font-size="1.055em" font-weight="900" stroke-width="1.05">120</tspan>/-</text>
              <polygon data-zone="focus" points="900,40 910,60 930,65 912,80 918,100 900,88 882,100 888,80 870,65 890,60 " fill="#000" stroke="#fff" stroke-width="3"/>
            </svg>
        """.trimIndent()

        val parsed = SvgVectorParser.parse(svg)
        assertEquals(0f, parsed.viewBox.minX, 0.01f)
        assertEquals(1000f, parsed.viewBox.width, 0.01f)
        assertEquals(705f, parsed.viewBox.height, 0.01f)

        val groups = parsed.nodes.filterIsInstance<SvgVectorParser.VectorNode.Group>()
        assertEquals(2, groups.size)

        val numGroup = groups[0]
        assertEquals(3, numGroup.transforms.size)
        val scale = numGroup.transforms[1] as SvgVectorParser.TransformOp.Scale
        assertTrue(scale.sy < 0f)
        val digit4Path = numGroup.children.single() as SvgVectorParser.VectorNode.PathNode
        assertTrue(digit4Path.commands.any { it is SvgVectorParser.PathCmd.Close })
        // Implicit L coordinates inside digit '4' counter ('M309 542 614 1027 638 1069 644 1067V542Z')
        val lineCount = digit4Path.commands.count { it is SvgVectorParser.PathCmd.LineTo }
        assertTrue("Expected implicit + explicit LineTo commands in digit 4 path", lineCount >= 14)

        val ribbonGroup = groups[1]
        val rot = ribbonGroup.transforms[1] as SvgVectorParser.TransformOp.Rotate
        assertEquals(-35f, rot.angleDeg, 0.01f)

        val footerText = parsed.nodes.filterIsInstance<SvgVectorParser.VectorNode.TextNode>().single()
        assertEquals(3, footerText.spans.size)
        assertEquals("MRP ₹ ", footerText.spans[0].text)
        assertEquals("120", footerText.spans[1].text)
        assertEquals(81.78f * 1.055f, footerText.spans[1].fontSize, 0.05f)
        assertEquals("/-", footerText.spans[2].text)
        assertTrue(footerText.spans[0].paintOrderStrokeFirst)
        assertNotNull(footerText.textLength)

        val polygon = parsed.nodes.filterIsInstance<SvgVectorParser.VectorNode.PolygonNode>().single()
        assertEquals(10, polygon.points.size)
    }

    @Test
    fun parsesNotebookSpacingAndRoundBoardEllipse() {
        val svg = """
            <svg xmlns="http://www.w3.org/2000/svg" width="70" height="59.4" viewBox="0 0 70 59.4">
              <ellipse cx="35" cy="29.7" rx="33.2" ry="27.8" fill="white" stroke="black" stroke-width="1.65"/>
              <line x1="8" y1="565" x2="992" y2="565" stroke="black" stroke-width="8"/>
              <text x="500" y="405" text-anchor="middle" font-size="68" font-weight="900" style="word-spacing:4.5px;letter-spacing:1.25px" textLength="880" lengthAdjust="spacingAndGlyphs">A4 NOTEBOOK</text>
            </svg>
        """.trimIndent()

        val parsed = SvgVectorParser.parse(svg)
        assertEquals(70f, parsed.viewBox.width, 0.01f)
        assertEquals(59.4f, parsed.viewBox.height, 0.01f)

        val ellipse = parsed.nodes.filterIsInstance<SvgVectorParser.VectorNode.EllipseNode>().single()
        assertEquals(35f, ellipse.cx, 0.01f)
        assertEquals(33.2f, ellipse.rx, 0.01f)
        assertEquals(0xFFFFFFFF.toInt(), ellipse.fillColor)
        assertEquals(0xFF000000.toInt(), ellipse.strokeColor)

        val line = parsed.nodes.filterIsInstance<SvgVectorParser.VectorNode.LineNode>().single()
        assertEquals(565f, line.y1, 0.01f)

        val title = parsed.nodes.filterIsInstance<SvgVectorParser.VectorNode.TextNode>().single()
        assertEquals(4.5f, title.wordSpacing, 0.01f)
        assertEquals(1.25f, title.letterSpacing, 0.01f)
        assertEquals(880f, title.textLength ?: 0f, 0.01f)
        assertNull(SvgVectorParser.parseColor("none", -1))
    }

    @Test
    fun parsesRelativeAndQuadraticSvgPathCommands() {
        val cmds = SvgVectorParser.parsePathData("M10 20 l5 5 h10 v-5 q2 4 6 0 c1 2 3 4 5 6 z")
        assertEquals(7, cmds.size)
        assertEquals(SvgVectorParser.PathCmd.MoveTo(10f, 20f), cmds[0])
        assertEquals(SvgVectorParser.PathCmd.LineTo(15f, 25f), cmds[1])
        assertEquals(SvgVectorParser.PathCmd.LineTo(25f, 25f), cmds[2])
        assertEquals(SvgVectorParser.PathCmd.LineTo(25f, 20f), cmds[3])
        assertEquals(SvgVectorParser.PathCmd.QuadTo(27f, 24f, 31f, 20f), cmds[4])
        assertEquals(SvgVectorParser.PathCmd.CubicTo(32f, 22f, 34f, 24f, 36f, 26f), cmds[5])
        assertEquals(SvgVectorParser.PathCmd.Close, cmds[6])
    }

    @Test
    fun parsesGradientCirclesRoundedRectsImagesAndExtendedColors() {
        val svg = """
            <svg xmlns="http://www.w3.org/2000/svg" width="1000" height="705" viewBox="0 0 1000 705">
              <defs>
                <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
                  <stop stop-color="#fff4b8"/>
                  <stop offset="50%" stop-color="yellow"/>
                  <stop offset="100%" stop-color="rgb(245, 196, 49)"/>
                </linearGradient>
              </defs>
              <rect x="10" y="10" width="980" height="685" rx="18" ry="18" fill="url(#gold)" stroke="rgba(16, 20, 28, 0.8)" stroke-width="6"/>
              <circle cx="820" cy="180" r="75" fill="orange" stroke="#000" stroke-width="4"/>
              <image href="data:image/png;base64,iVBORw0KGgo=" x="100" y="120" width="240" height="240" preserveAspectRatio="xMidYMid slice" opacity="0.9"/>
            </svg>
        """.trimIndent()

        val parsed = SvgVectorParser.parse(svg)
        val grad = parsed.gradients["gold"]
        assertNotNull(grad)
        assertEquals(3, grad!!.stops.size)
        assertEquals(0f, grad.stops[0].offset, 0.001f)
        assertEquals(0.5f, grad.stops[1].offset, 0.001f)
        assertEquals(1f, grad.stops[2].offset, 0.001f)
        assertEquals(0xFFFFF4B8.toInt(), grad.stops[0].color)
        assertEquals(0xFFFFFF00.toInt(), grad.stops[1].color)
        assertEquals(0xFFF5C431.toInt(), grad.stops[2].color)

        val rect = parsed.nodes.filterIsInstance<SvgVectorParser.VectorNode.RectNode>().single()
        assertEquals("gold", rect.fillUrlId)
        assertEquals(18f, rect.rx, 0.01f)
        assertEquals(18f, rect.ry, 0.01f)
        assertNotNull(rect.strokeColor)

        val circle = parsed.nodes.filterIsInstance<SvgVectorParser.VectorNode.CircleNode>().single()
        assertEquals(820f, circle.cx, 0.01f)
        assertEquals(180f, circle.cy, 0.01f)
        assertEquals(75f, circle.r, 0.01f)
        assertEquals(0xFFFFA500.toInt(), circle.fillColor)

        val img = parsed.nodes.filterIsInstance<SvgVectorParser.VectorNode.ImageNode>().single()
        assertEquals("data:image/png;base64,iVBORw0KGgo=", img.href)
        assertEquals(240f, img.width, 0.01f)
        assertEquals("xMidYMid slice", img.preserveAspectRatio)
        assertEquals(0.9f, img.opacity, 0.01f)
    }
}
