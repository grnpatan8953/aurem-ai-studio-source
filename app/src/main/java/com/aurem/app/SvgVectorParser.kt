package com.aurem.app

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * Pure-Kotlin lightweight SVG subset parser for AUREM vector boards.
 * Supports:
 * - <svg viewBox="..." width="..." height="...">
 * - <g transform="translate(...) scale(...) rotate(...)">
 * - <rect>, <line>, <ellipse>, <polygon>, <path> (M/m/L/l/H/h/V/v/C/c/Q/q/Z/z + implicit L)
 * - <text> & nested <tspan> with text-anchor, font-family, font-size (px/em), font-weight,
 *   stroke, stroke-width, paint-order, textLength, lengthAdjust, style(word-spacing, letter-spacing)
 *
 * Intentionally pure Kotlin (no android.* imports) so unit tests validate every glyph/path on JVM.
 */
object SvgVectorParser {

    data class ViewBox(val minX: Float, val minY: Float, val width: Float, val height: Float)

    sealed class TransformOp {
        data class Translate(val dx: Float, val dy: Float) : TransformOp()
        data class Scale(val sx: Float, val sy: Float) : TransformOp()
        data class Rotate(val angleDeg: Float, val cx: Float = 0f, val cy: Float = 0f) : TransformOp()
    }

    sealed class PathCmd {
        data class MoveTo(val x: Float, val y: Float) : PathCmd()
        data class LineTo(val x: Float, val y: Float) : PathCmd()
        data class CubicTo(val x1: Float, val y1: Float, val x2: Float, val y2: Float, val x: Float, val y: Float) : PathCmd()
        data class QuadTo(val x1: Float, val y1: Float, val x: Float, val y: Float) : PathCmd()
        object Close : PathCmd()
    }

    data class TextSpanStyle(
        val text: String,
        val fontFamily: String,
        val fontSize: Float,
        val fontWeight: Int,
        val fillColor: Int?,
        val strokeColor: Int?,
        val strokeWidth: Float,
        val paintOrderStrokeFirst: Boolean
    )

    sealed class VectorNode {
        data class Group(
            val transforms: List<TransformOp>,
            val children: List<VectorNode>
        ) : VectorNode()

        data class RectNode(
            val x: Float,
            val y: Float,
            val width: Float,
            val height: Float,
            val fillColor: Int?,
            val strokeColor: Int?,
            val strokeWidth: Float
        ) : VectorNode()

        data class LineNode(
            val x1: Float,
            val y1: Float,
            val x2: Float,
            val y2: Float,
            val strokeColor: Int?,
            val strokeWidth: Float
        ) : VectorNode()

        data class EllipseNode(
            val cx: Float,
            val cy: Float,
            val rx: Float,
            val ry: Float,
            val fillColor: Int?,
            val strokeColor: Int?,
            val strokeWidth: Float
        ) : VectorNode()

        data class PolygonNode(
            val points: List<Pair<Float, Float>>,
            val fillColor: Int?,
            val strokeColor: Int?,
            val strokeWidth: Float
        ) : VectorNode()

        data class PathNode(
            val commands: List<PathCmd>,
            val evenOdd: Boolean,
            val transforms: List<TransformOp>,
            val fillColor: Int?,
            val strokeColor: Int?,
            val strokeWidth: Float
        ) : VectorNode()

        data class TextNode(
            val x: Float,
            val y: Float,
            val anchor: String,
            val textLength: Float?,
            val wordSpacing: Float,
            val letterSpacing: Float,
            val transforms: List<TransformOp>,
            val spans: List<TextSpanStyle>
        ) : VectorNode()
    }

    data class ParsedSvg(
        val viewBox: ViewBox,
        val nodes: List<VectorNode>
    )

    fun parse(svg: String): ParsedSvg {
        val len = svg.length
        var pos = 0

        fun skipWs() {
            while (pos < len && svg[pos].isWhitespace()) pos++
        }

        fun parseAttributes(endExclusive: Int): Map<String, String> {
            val attrs = LinkedHashMap<String, String>()
            var p = pos
            while (p < endExclusive) {
                while (p < endExclusive && svg[p].isWhitespace()) p++
                if (p >= endExclusive || svg[p] == '/' || svg[p] == '>') break
                val nameStart = p
                while (p < endExclusive && !svg[p].isWhitespace() && svg[p] != '=' && svg[p] != '>' && svg[p] != '/') p++
                val name = svg.substring(nameStart, p)
                while (p < endExclusive && svg[p].isWhitespace()) p++
                if (p < endExclusive && svg[p] == '=') {
                    p++
                    while (p < endExclusive && svg[p].isWhitespace()) p++
                    if (p < endExclusive && (svg[p] == '"' || svg[p] == '\'')) {
                        val quote = svg[p++]
                        val valStart = p
                        while (p < endExclusive && svg[p] != quote) p++
                        val rawVal = svg.substring(valStart, p)
                        if (p < endExclusive) p++
                        attrs[name] = unescapeXml(rawVal)
                    } else {
                        val valStart = p
                        while (p < endExclusive && !svg[p].isWhitespace() && svg[p] != '>' && svg[p] != '/') p++
                        attrs[name] = unescapeXml(svg.substring(valStart, p))
                    }
                } else if (name.isNotEmpty()) {
                    attrs[name] = ""
                }
            }
            return attrs
        }

        var rootViewBox: ViewBox? = null
        val rootChildren = ArrayList<VectorNode>()
        val groupStack = ArrayDeque<Pair<List<TransformOp>, MutableList<VectorNode>>>()

        fun currentList(): MutableList<VectorNode> = groupStack.lastOrNull()?.second ?: rootChildren

        while (pos < len) {
            val lt = svg.indexOf('<', pos)
            if (lt < 0) break
            pos = lt
            if (svg.startsWith("<!--", pos)) {
                val close = svg.indexOf("-->", pos + 4)
                pos = if (close < 0) len else close + 3
                continue
            }
            if (svg.startsWith("<?", pos)) {
                val close = svg.indexOf("?>", pos + 2)
                pos = if (close < 0) len else close + 2
                continue
            }
            if (svg.startsWith("</", pos)) {
                val gt = svg.indexOf('>', pos + 2)
                if (gt < 0) break
                val closeTag = svg.substring(pos + 2, gt).trim().lowercase()
                pos = gt + 1
                if (closeTag == "g" && groupStack.isNotEmpty()) {
                    val (tOps, kids) = groupStack.removeLast()
                    currentList().add(VectorNode.Group(tOps, kids))
                }
                continue
            }

            val gt = findTagEnd(svg, pos + 1)
            if (gt < 0) break
            val selfClosing = gt > pos + 1 && svg[gt - 1] == '/'
            val tagHeaderEnd = if (selfClosing) gt - 1 else gt
            var nameEnd = pos + 1
            while (nameEnd < tagHeaderEnd && !svg[nameEnd].isWhitespace()) nameEnd++
            val tagName = svg.substring(pos + 1, nameEnd).lowercase()
            pos = nameEnd
            val attrs = parseAttributes(tagHeaderEnd)
            pos = gt + 1

            when (tagName) {
                "svg" -> {
                    if (rootViewBox == null) {
                        val vb = parseViewBox(attrs["viewBox"])
                        if (vb != null) {
                            rootViewBox = vb
                        } else {
                            val w = parseNumberAttr(attrs["width"], 1000f)
                            val h = parseNumberAttr(attrs["height"], 705f)
                            rootViewBox = ViewBox(0f, 0f, w, h)
                        }
                    }
                }
                "g" -> {
                    val transforms = parseTransforms(attrs["transform"])
                    if (!selfClosing) {
                        groupStack.addLast(transforms to ArrayList())
                    }
                }
                "rect" -> {
                    val node = VectorNode.RectNode(
                        x = parseNumberAttr(attrs["x"], 0f),
                        y = parseNumberAttr(attrs["y"], 0f),
                        width = parseNumberAttr(attrs["width"], 0f),
                        height = parseNumberAttr(attrs["height"], 0f),
                        fillColor = parseColor(attrs["fill"], 0xFF000000.toInt()),
                        strokeColor = parseColor(attrs["stroke"], null),
                        strokeWidth = parseNumberAttr(attrs["stroke-width"], 1f)
                    )
                    currentList().add(node)
                }
                "line" -> {
                    val node = VectorNode.LineNode(
                        x1 = parseNumberAttr(attrs["x1"], 0f),
                        y1 = parseNumberAttr(attrs["y1"], 0f),
                        x2 = parseNumberAttr(attrs["x2"], 0f),
                        y2 = parseNumberAttr(attrs["y2"], 0f),
                        strokeColor = parseColor(attrs["stroke"], 0xFF000000.toInt()),
                        strokeWidth = parseNumberAttr(attrs["stroke-width"], 1f)
                    )
                    currentList().add(node)
                }
                "ellipse" -> {
                    val node = VectorNode.EllipseNode(
                        cx = parseNumberAttr(attrs["cx"], 0f),
                        cy = parseNumberAttr(attrs["cy"], 0f),
                        rx = parseNumberAttr(attrs["rx"], 0f),
                        ry = parseNumberAttr(attrs["ry"], 0f),
                        fillColor = parseColor(attrs["fill"], 0xFF000000.toInt()),
                        strokeColor = parseColor(attrs["stroke"], null),
                        strokeWidth = parseNumberAttr(attrs["stroke-width"], 1f)
                    )
                    currentList().add(node)
                }
                "polygon" -> {
                    val node = VectorNode.PolygonNode(
                        points = parsePoints(attrs["points"]),
                        fillColor = parseColor(attrs["fill"], 0xFF000000.toInt()),
                        strokeColor = parseColor(attrs["stroke"], null),
                        strokeWidth = parseNumberAttr(attrs["stroke-width"], 1f)
                    )
                    currentList().add(node)
                }
                "path" -> {
                    val cmds = parsePathData(attrs["d"].orEmpty())
                    val node = VectorNode.PathNode(
                        commands = cmds,
                        evenOdd = attrs["fill-rule"].equals("evenodd", ignoreCase = true),
                        transforms = parseTransforms(attrs["transform"]),
                        fillColor = parseColor(attrs["fill"], 0xFF000000.toInt()),
                        strokeColor = parseColor(attrs["stroke"], null),
                        strokeWidth = parseNumberAttr(attrs["stroke-width"], 1f)
                    )
                    currentList().add(node)
                }
                "text" -> {
                    val innerEnd = if (selfClosing) pos else findClosingTextTag(svg, pos)
                    val innerRaw = if (selfClosing || innerEnd < pos) "" else svg.substring(pos, innerEnd)
                    if (!selfClosing && innerEnd >= pos) {
                        val nextGt = svg.indexOf('>', innerEnd)
                        pos = if (nextGt >= 0) nextGt + 1 else len
                    }
                    val node = buildTextNode(attrs, innerRaw)
                    if (node.spans.isNotEmpty()) {
                        currentList().add(node)
                    }
                }
            }
        }

        while (groupStack.isNotEmpty()) {
            val (tOps, kids) = groupStack.removeLast()
            currentList().add(VectorNode.Group(tOps, kids))
        }

        return ParsedSvg(
            viewBox = rootViewBox ?: ViewBox(0f, 0f, 1000f, 705f),
            nodes = rootChildren
        )
    }

    private fun findTagEnd(s: String, start: Int): Int {
        var i = start
        var quote: Char = 0.toChar()
        while (i < s.length) {
            val ch = s[i]
            if (quote.code != 0) {
                if (ch == quote) quote = 0.toChar()
            } else {
                if (ch == '"' || ch == '\'') quote = ch
                else if (ch == '>') return i
            }
            i++
        }
        return -1
    }

    private fun findClosingTextTag(svg: String, start: Int): Int {
        val idx = svg.indexOf("</text>", start, ignoreCase = true)
        return if (idx >= 0) idx else svg.length
    }

    private fun buildTextNode(attrs: Map<String, String>, innerRaw: String): VectorNode.TextNode {
        val baseFontFamily = attrs["font-family"] ?: "Arial,sans-serif"
        val baseFontSize = parseNumberAttr(attrs["font-size"], 16f)
        val baseWeight = parseFontWeight(attrs["font-weight"])
        val baseFill = parseColor(attrs["fill"], 0xFF000000.toInt())
        val baseStroke = parseColor(attrs["stroke"], null)
        val baseStrokeWidth = parseNumberAttr(attrs["stroke-width"], 0f)
        val paintOrderStrokeFirst = attrs["paint-order"]?.contains("stroke", ignoreCase = true) == true
        val anchor = (attrs["text-anchor"] ?: "start").lowercase()
        val textLength = attrs["textLength"]?.toFloatOrNull()?.takeIf { it > 0f }

        val styleMap = parseInlineStyle(attrs["style"])
        val wordSpacing = parseCssPx(styleMap["word-spacing"])
        val letterSpacing = parseCssPx(styleMap["letter-spacing"])

        val spans = parseTextSpans(
            innerRaw = innerRaw,
            baseFamily = baseFontFamily,
            baseSize = baseFontSize,
            baseWeight = baseWeight,
            baseFill = baseFill,
            baseStroke = baseStroke,
            baseStrokeWidth = baseStrokeWidth,
            paintOrderStrokeFirst = paintOrderStrokeFirst
        )

        return VectorNode.TextNode(
            x = parseNumberAttr(attrs["x"], 0f),
            y = parseNumberAttr(attrs["y"], 0f),
            anchor = anchor,
            textLength = textLength,
            wordSpacing = wordSpacing,
            letterSpacing = letterSpacing,
            transforms = parseTransforms(attrs["transform"]),
            spans = spans
        )
    }

    private fun parseTextSpans(
        innerRaw: String,
        baseFamily: String,
        baseSize: Float,
        baseWeight: Int,
        baseFill: Int?,
        baseStroke: Int?,
        baseStrokeWidth: Float,
        paintOrderStrokeFirst: Boolean
    ): List<TextSpanStyle> {
        val spans = ArrayList<TextSpanStyle>()
        var i = 0
        val len = innerRaw.length
        while (i < len) {
            val lt = innerRaw.indexOf('<', i)
            if (lt < 0) {
                val tail = unescapeXml(innerRaw.substring(i))
                if (tail.isNotEmpty()) {
                    spans.add(
                        TextSpanStyle(
                            text = tail,
                            fontFamily = baseFamily,
                            fontSize = baseSize,
                            fontWeight = baseWeight,
                            fillColor = baseFill,
                            strokeColor = baseStroke,
                            strokeWidth = baseStrokeWidth,
                            paintOrderStrokeFirst = paintOrderStrokeFirst
                        )
                    )
                }
                break
            }
            if (lt > i) {
                val plain = unescapeXml(innerRaw.substring(i, lt))
                if (plain.isNotEmpty()) {
                    spans.add(
                        TextSpanStyle(
                            text = plain,
                            fontFamily = baseFamily,
                            fontSize = baseSize,
                            fontWeight = baseWeight,
                            fillColor = baseFill,
                            strokeColor = baseStroke,
                            strokeWidth = baseStrokeWidth,
                            paintOrderStrokeFirst = paintOrderStrokeFirst
                        )
                    )
                }
            }
            val gt = findTagEnd(innerRaw, lt + 1)
            if (gt < 0) break
            val header = innerRaw.substring(lt + 1, gt).trim()
            if (header.lowercase().startsWith("tspan")) {
                val attrMap = parseAttributesSimple(header.substring(5))
                val closeIdx = innerRaw.indexOf("</tspan>", gt + 1, ignoreCase = true)
                val body = if (closeIdx >= 0) innerRaw.substring(gt + 1, closeIdx) else ""
                val text = unescapeXml(body.replace(Regex("<[^>]*>"), ""))
                val spanSize = parseSpanFontSize(attrMap["font-size"], baseSize)
                if (text.isNotEmpty()) {
                    spans.add(
                        TextSpanStyle(
                            text = text,
                            fontFamily = attrMap["font-family"] ?: baseFamily,
                            fontSize = spanSize,
                            fontWeight = attrMap["font-weight"]?.let { parseFontWeight(it) } ?: baseWeight,
                            fillColor = if (attrMap.containsKey("fill")) parseColor(attrMap["fill"], baseFill) else baseFill,
                            strokeColor = if (attrMap.containsKey("stroke")) parseColor(attrMap["stroke"], baseStroke) else baseStroke,
                            strokeWidth = parseNumberAttr(attrMap["stroke-width"], baseStrokeWidth),
                            paintOrderStrokeFirst = paintOrderStrokeFirst
                        )
                    )
                }
                i = if (closeIdx >= 0) closeIdx + 8 else len
            } else {
                i = gt + 1
            }
        }
        return spans
    }

    private fun parseAttributesSimple(raw: String): Map<String, String> {
        val attrs = LinkedHashMap<String, String>()
        var p = 0
        val len = raw.length
        while (p < len) {
            while (p < len && raw[p].isWhitespace()) p++
            if (p >= len) break
            val ns = p
            while (p < len && !raw[p].isWhitespace() && raw[p] != '=') p++
            val name = raw.substring(ns, p)
            while (p < len && raw[p].isWhitespace()) p++
            if (p < len && raw[p] == '=') {
                p++
                while (p < len && raw[p].isWhitespace()) p++
                if (p < len && (raw[p] == '"' || raw[p] == '\'')) {
                    val q = raw[p++]
                    val vs = p
                    while (p < len && raw[p] != q) p++
                    attrs[name] = unescapeXml(raw.substring(vs, p))
                    if (p < len) p++
                }
            }
        }
        return attrs
    }

    private fun parseSpanFontSize(raw: String?, parentSize: Float): Float {
        if (raw.isNullOrBlank()) return parentSize
        val t = raw.trim().lowercase()
        return if (t.endsWith("em")) {
            val mult = t.removeSuffix("em").trim().toFloatOrNull() ?: 1f
            parentSize * mult
        } else {
            parseNumberAttr(t, parentSize)
        }
    }

    private fun parseInlineStyle(style: String?): Map<String, String> {
        if (style.isNullOrBlank()) return emptyMap()
        val out = HashMap<String, String>()
        for (decl in style.split(';')) {
            val idx = decl.indexOf(':')
            if (idx > 0) {
                out[decl.substring(0, idx).trim().lowercase()] = decl.substring(idx + 1).trim()
            }
        }
        return out
    }

    private fun parseCssPx(v: String?): Float {
        if (v.isNullOrBlank()) return 0f
        return v.trim().lowercase().removeSuffix("px").trim().toFloatOrNull() ?: 0f
    }

    fun parseViewBox(raw: String?): ViewBox? {
        if (raw.isNullOrBlank()) return null
        val nums = raw.trim().split(Regex("[\\s,]+")).mapNotNull { it.toFloatOrNull() }
        if (nums.size < 4) return null
        return ViewBox(nums[0], nums[1], nums[2].coerceAtLeast(1f), nums[3].coerceAtLeast(1f))
    }

    fun parseTransforms(raw: String?): List<TransformOp> {
        if (raw.isNullOrBlank()) return emptyList()
        val out = ArrayList<TransformOp>()
        val regex = Regex("""(translate|scale|rotate)\s*\(([^)]*)\)""", RegexOption.IGNORE_CASE)
        for (match in regex.findAll(raw)) {
            val op = match.groupValues[1].lowercase()
            val args = match.groupValues[2]
                .trim()
                .split(Regex("""[\s,]+"""))
                .filter { it.isNotEmpty() }
                .mapNotNull { it.toFloatOrNull() }
            when (op) {
                "translate" -> if (args.isNotEmpty()) {
                    out.add(TransformOp.Translate(args[0], args.getOrElse(1) { 0f }))
                }
                "scale" -> if (args.isNotEmpty()) {
                    out.add(TransformOp.Scale(args[0], args.getOrElse(1) { args[0] }))
                }
                "rotate" -> if (args.isNotEmpty()) {
                    out.add(TransformOp.Rotate(args[0], args.getOrElse(1) { 0f }, args.getOrElse(2) { 0f }))
                }
            }
        }
        return out
    }

    fun parsePoints(raw: String?): List<Pair<Float, Float>> {
        if (raw.isNullOrBlank()) return emptyList()
        val nums = raw.trim().split(Regex("""[\s,]+""")).filter { it.isNotEmpty() }.mapNotNull { it.toFloatOrNull() }
        val pts = ArrayList<Pair<Float, Float>>(nums.size / 2)
        var i = 0
        while (i + 1 < nums.size) {
            pts.add(nums[i] to nums[i + 1])
            i += 2
        }
        return pts
    }

    fun parseColor(raw: String?, defaultColor: Int?): Int? {
        if (raw == null) return defaultColor
        val s = raw.trim().lowercase()
        if (s.isEmpty()) return defaultColor
        if (s == "none" || s == "transparent") return null
        return when (s) {
            "black" -> 0xFF000000.toInt()
            "white" -> 0xFFFFFFFF.toInt()
            "red" -> 0xFFFF0000.toInt()
            "gray", "grey" -> 0xFF808080.toInt()
            else -> if (s.startsWith("#")) {
                val hex = s.substring(1)
                when (hex.length) {
                    3 -> {
                        val r = hex[0].digitToInt(16) * 17
                        val g = hex[1].digitToInt(16) * 17
                        val b = hex[2].digitToInt(16) * 17
                        (0xFF shl 24) or (r shl 16) or (g shl 8) or b
                    }
                    6 -> (0xFF000000.toInt()) or hex.toInt(16)
                    8 -> hex.toLong(16).toInt()
                    else -> defaultColor
                }
            } else {
                defaultColor
            }
        }
    }

    private fun parseNumberAttr(raw: String?, fallback: Float): Float {
        if (raw.isNullOrBlank()) return fallback
        val clean = raw.trim().lowercase().removeSuffix("px").removeSuffix("mm").trim()
        return clean.toFloatOrNull() ?: fallback
    }

    private fun parseFontWeight(raw: String?): Int {
        if (raw.isNullOrBlank()) return 900
        return when (raw.trim().lowercase()) {
            "bold" -> 700
            "normal" -> 400
            else -> raw.trim().toIntOrNull() ?: 900
        }
    }

    private fun unescapeXml(s: String): String {
        if (!s.contains('&')) return s
        return s
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&apos;", "'")
            .replace("&#39;", "'")
    }

    /**
     * Full SVG path `d` parser supporting M/m, L/l, H/h, V/v, C/c, Q/q, Z/z and implicit repeated coordinates.
     */
    fun parsePathData(d: String): List<PathCmd> {
        val cmds = ArrayList<PathCmd>(64)
        val n = d.length
        var i = 0
        var curCmd = ' '
        var curX = 0f
        var curY = 0f
        var startX = 0f
        var startY = 0f

        fun skipSep() {
            while (i < n && (d[i].isWhitespace() || d[i] == ',')) i++
        }

        fun hasNumberNext(): Boolean {
            skipSep()
            if (i >= n) return false
            val ch = d[i]
            return ch.isDigit() || ch == '-' || ch == '+' || ch == '.'
        }

        fun nextFloat(): Float {
            skipSep()
            val start = i
            if (i < n && (d[i] == '-' || d[i] == '+')) i++
            var seenDot = false
            while (i < n) {
                val ch = d[i]
                if (ch.isDigit()) {
                    i++
                } else if (ch == '.' && !seenDot) {
                    seenDot = true
                    i++
                } else if ((ch == 'e' || ch == 'E') && i > start) {
                    i++
                    if (i < n && (d[i] == '-' || d[i] == '+')) i++
                } else {
                    break
                }
            }
            return d.substring(start, i).toFloatOrNull() ?: 0f
        }

        while (i < n) {
            skipSep()
            if (i >= n) break
            val ch = d[i]
            if (ch.isLetter()) {
                curCmd = ch
                i++
                if (curCmd == 'Z' || curCmd == 'z') {
                    cmds.add(PathCmd.Close)
                    curX = startX
                    curY = startY
                    continue
                }
            } else if (curCmd == ' ') {
                break
            }

            when (curCmd) {
                'M', 'm' -> {
                    if (!hasNumberNext()) continue
                    var x = nextFloat()
                    var y = nextFloat()
                    if (curCmd == 'm') {
                        x += curX
                        y += curY
                    }
                    cmds.add(PathCmd.MoveTo(x, y))
                    curX = x; curY = y
                    startX = x; startY = y
                    // Subsequent coordinate pairs after M/m are treated as implicit L/l
                    curCmd = if (curCmd == 'M') 'L' else 'l'
                    while (hasNumberNext()) {
                        var lx = nextFloat()
                        var ly = nextFloat()
                        if (curCmd == 'l') {
                            lx += curX
                            ly += curY
                        }
                        cmds.add(PathCmd.LineTo(lx, ly))
                        curX = lx; curY = ly
                    }
                }
                'L', 'l' -> {
                    while (hasNumberNext()) {
                        var x = nextFloat()
                        var y = nextFloat()
                        if (curCmd == 'l') {
                            x += curX
                            y += curY
                        }
                        cmds.add(PathCmd.LineTo(x, y))
                        curX = x; curY = y
                    }
                }
                'H', 'h' -> {
                    while (hasNumberNext()) {
                        var x = nextFloat()
                        if (curCmd == 'h') x += curX
                        cmds.add(PathCmd.LineTo(x, curY))
                        curX = x
                    }
                }
                'V', 'v' -> {
                    while (hasNumberNext()) {
                        var y = nextFloat()
                        if (curCmd == 'v') y += curY
                        cmds.add(PathCmd.LineTo(curX, y))
                        curY = y
                    }
                }
                'C', 'c' -> {
                    while (hasNumberNext()) {
                        var x1 = nextFloat(); var y1 = nextFloat()
                        var x2 = nextFloat(); var y2 = nextFloat()
                        var x = nextFloat(); var y = nextFloat()
                        if (curCmd == 'c') {
                            x1 += curX; y1 += curY
                            x2 += curX; y2 += curY
                            x += curX; y += curY
                        }
                        cmds.add(PathCmd.CubicTo(x1, y1, x2, y2, x, y))
                        curX = x; curY = y
                    }
                }
                'Q', 'q' -> {
                    while (hasNumberNext()) {
                        var x1 = nextFloat(); var y1 = nextFloat()
                        var x = nextFloat(); var y = nextFloat()
                        if (curCmd == 'q') {
                            x1 += curX; y1 += curY
                            x += curX; y += curY
                        }
                        cmds.add(PathCmd.QuadTo(x1, y1, x, y))
                        curX = x; curY = y
                    }
                }
                else -> {
                    i++
                }
            }
        }
        return cmds
    }
}
