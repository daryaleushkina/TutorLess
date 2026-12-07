package dev.greprepapp.app.feature.theory

import android.util.Xml
import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserException
import java.io.IOException
import java.io.StringReader

/**
 * Схема статьи — разобранное дерево белого списка SVG (договор, TheoryBlock.svg; сервер — internal/theory/svg.go).
 * Разметка не вставляется как есть: из неё берутся только известные элементы, атрибуты и классы, остальное
 * пропускается. Цветов в дереве нет — их даёт тема приложения по классам (DiagramCanvas).
 */
data class SvgDiagram(
    val width: Float,
    val height: Float,
    val nodes: List<SvgNode>,
)

/** Сдвиг и поворот — других преобразований сервер не пропускает. */
sealed interface SvgTransform {
    data class Translate(
        val x: Float,
        val y: Float,
    ) : SvgTransform

    data class Rotate(
        val degrees: Float,
        val cx: Float,
        val cy: Float,
    ) : SvgTransform
}

sealed interface SvgNode {
    val classes: Set<String>
    val transforms: List<SvgTransform>

    data class Group(
        override val classes: Set<String>,
        override val transforms: List<SvgTransform>,
        val children: List<SvgNode>,
    ) : SvgNode

    data class Line(
        override val classes: Set<String>,
        override val transforms: List<SvgTransform>,
        val x1: Float,
        val y1: Float,
        val x2: Float,
        val y2: Float,
    ) : SvgNode

    data class Poly(
        override val classes: Set<String>,
        override val transforms: List<SvgTransform>,
        val points: List<Float>,
        val closed: Boolean,
    ) : SvgNode

    data class Path(
        override val classes: Set<String>,
        override val transforms: List<SvgTransform>,
        val d: String,
    ) : SvgNode

    data class Ellipse(
        override val classes: Set<String>,
        override val transforms: List<SvgTransform>,
        val cx: Float,
        val cy: Float,
        val rx: Float,
        val ry: Float,
    ) : SvgNode

    data class Rect(
        override val classes: Set<String>,
        override val transforms: List<SvgTransform>,
        val x: Float,
        val y: Float,
        val width: Float,
        val height: Float,
        val rx: Float,
        val ry: Float,
    ) : SvgNode

    data class Text(
        override val classes: Set<String>,
        override val transforms: List<SvgTransform>,
        val x: Float,
        val y: Float,
        val anchor: Anchor,
        val baseline: Baseline,
        val runs: List<TextRun>,
    ) : SvgNode
}

/** Кусок подписи: текст самого text или tspan (dx, dy — нижние и верхние индексы; x, y — новый кусок строки). */
data class TextRun(
    val text: String,
    val classes: Set<String>,
    val x: Float? = null,
    val y: Float? = null,
    val dx: Float = 0f,
    val dy: Float = 0f,
)

enum class Anchor { Start, Middle, End }

enum class Baseline { Alphabetic, Middle, Hanging }

object SvgDiagramParser {
    /** Классы договора; чужой класс пропускается, как и всё незнакомое. */
    val CLASSES =
        setOf(
            "line",
            "thin",
            "dashed",
            "bold",
            "accent",
            "area",
            "area-accent",
            "point",
            "label",
            "label-small",
            "label-accent",
            "muted",
        )

    private const val SVG_NS = "http://www.w3.org/2000/svg"
    private const val MAX_LENGTH = 20_000
    private const val MAX_SIDE = 640f
    private const val MAX_DEPTH = 16
    private val NUMBER = Regex("-?(?:[0-9]+(?:\\.[0-9]+)?|\\.[0-9]+)")
    private val VIEW_BOX = Regex("^0 0 (${NUMBER.pattern}) (${NUMBER.pattern})$")

    // Как на сервере (svgvalues.go): пробелы перед скобкой допустимы, между звеньями — пробелы и не больше одной запятой.
    private val TRANSFORM = Regex("^\\s*(translate|rotate)\\s*\\(([^()]*)\\)")
    private val ARGS = Regex("[\\s,]+")
    private val SPACES = Regex("\\s+")

    /** null — разметка не разбирается или корень не тот: экран покажет словесное описание вместо рисунка. */
    fun parse(svg: String): SvgDiagram? {
        // Предел договора — в символах (сервер считает руны), а не в единицах UTF-16: 𝑥 — один символ, но две единицы.
        if (svg.isBlank() || svg.codePointCount(0, svg.length) > MAX_LENGTH) return null
        // DOCTYPE со своими сущностями разбор XML раскрыл бы; сервер такие схемы не пропускает, здесь — тоже.
        if (svg.contains("<!DOCTYPE", ignoreCase = true) || svg.contains("<!ENTITY", ignoreCase = true)) return null
        return try {
            val parser = Xml.newPullParser()
            parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, true)
            parser.setInput(StringReader(svg))
            while (parser.next() != XmlPullParser.START_TAG) {
                if (parser.eventType == XmlPullParser.END_DOCUMENT) return null
            }
            if (!isSvg(parser) || parser.name != "svg") return null
            val box = VIEW_BOX.find(parser.getAttributeValue(null, "viewBox").orEmpty()) ?: return null
            val width = box.groupValues[1].toFloat()
            val height = box.groupValues[2].toFloat()
            if (width <= 0f || height <= 0f || width > MAX_SIDE || height > MAX_SIDE) return null
            SvgDiagram(width, height, children(parser, depth = 1))
        } catch (_: XmlPullParserException) {
            null
        } catch (_: IOException) {
            null
        }
    }

    private fun isSvg(parser: XmlPullParser): Boolean = parser.namespace.isNullOrEmpty() || parser.namespace == SVG_NS

    /** Дети текущего элемента до его конца; парсер стоит на START_TAG родителя. */
    private fun children(
        parser: XmlPullParser,
        depth: Int,
    ): List<SvgNode> {
        val nodes = mutableListOf<SvgNode>()
        while (true) {
            when (parser.next()) {
                XmlPullParser.END_TAG, XmlPullParser.END_DOCUMENT -> return nodes
                XmlPullParser.START_TAG -> element(parser, depth)?.let(nodes::add)
                else -> Unit
            }
        }
    }

    private fun element(
        parser: XmlPullParser,
        depth: Int,
    ): SvgNode? {
        if (!isSvg(parser) || depth > MAX_DEPTH) {
            skip(parser)
            return null
        }
        val classes = classes(parser.getAttributeValue(null, "class"))
        val transforms = transforms(parser.getAttributeValue(null, "transform"))

        fun num(name: String): Float? = parser.getAttributeValue(null, name)?.let(::number)
        val node: SvgNode? =
            when (parser.name) {
                "g" -> {
                    return SvgNode.Group(classes, transforms, children(parser, depth + 1))
                }

                "text" -> {
                    return text(parser, classes, transforms, num("x") ?: 0f, num("y") ?: 0f, num("dx") ?: 0f, num("dy") ?: 0f)
                }

                "line" -> {
                    SvgNode.Line(classes, transforms, num("x1") ?: 0f, num("y1") ?: 0f, num("x2") ?: 0f, num("y2") ?: 0f)
                }

                "polyline", "polygon" -> {
                    points(
                        parser.getAttributeValue(null, "points"),
                    )?.let { SvgNode.Poly(classes, transforms, it, parser.name == "polygon") }
                }

                "path" -> {
                    parser.getAttributeValue(null, "d")?.takeIf { it.isNotBlank() }?.let { SvgNode.Path(classes, transforms, it) }
                }

                "circle" -> {
                    num("r")?.takeIf { it > 0f }?.let { r -> SvgNode.Ellipse(classes, transforms, num("cx") ?: 0f, num("cy") ?: 0f, r, r) }
                }

                "ellipse" -> {
                    val rx = num("rx")
                    val ry = num("ry")
                    if (rx != null && ry != null && rx > 0f && ry > 0f) {
                        SvgNode.Ellipse(classes, transforms, num("cx") ?: 0f, num("cy") ?: 0f, rx, ry)
                    } else {
                        null
                    }
                }

                "rect" -> {
                    val w = num("width")
                    val h = num("height")
                    if (w != null && h != null && w > 0f && h > 0f) {
                        // Как в SVG: задан один радиус — второй такой же; больше половины стороны не бывает.
                        val rx = (num("rx") ?: num("ry") ?: 0f).coerceIn(0f, w / 2)
                        val ry = (num("ry") ?: num("rx") ?: 0f).coerceIn(0f, h / 2)
                        SvgNode.Rect(classes, transforms, num("x") ?: 0f, num("y") ?: 0f, w, h, rx, ry)
                    } else {
                        null
                    }
                }

                else -> {
                    null
                }
            }
        skip(parser)
        return node
    }

    /** Подпись: свой текст и tspan по порядку; пробелы схлопываются, как в SVG без xml:space. */
    private fun text(
        parser: XmlPullParser,
        classes: Set<String>,
        transforms: List<SvgTransform>,
        x: Float,
        y: Float,
        dx: Float,
        dy: Float,
    ): SvgNode.Text {
        val anchor =
            when (parser.getAttributeValue(null, "text-anchor")) {
                "middle" -> Anchor.Middle
                "end" -> Anchor.End
                else -> Anchor.Start
            }
        val baseline =
            when (parser.getAttributeValue(null, "dominant-baseline")) {
                "middle", "central" -> Baseline.Middle
                "hanging" -> Baseline.Hanging
                else -> Baseline.Alphabetic
            }
        val runs = mutableListOf<TextRun>()
        var first = true
        while (true) {
            when (parser.next()) {
                XmlPullParser.TEXT -> {
                    runs += TextRun(parser.text, classes, dx = if (first) dx else 0f, dy = if (first) dy else 0f)
                    first = false
                }

                XmlPullParser.START_TAG -> {
                    if (parser.name == "tspan" && isSvg(parser)) {
                        val own = classes(parser.getAttributeValue(null, "class"))

                        fun num(name: String): Float? = parser.getAttributeValue(null, name)?.let(::number)
                        // Атрибуты — до текста: nextText() уводит парсер на конец tspan.
                        val run =
                            TextRun(
                                text = "",
                                classes = own.ifEmpty { classes },
                                x = num("x"),
                                y = num("y"),
                                dx = (num("dx") ?: 0f) + if (first) dx else 0f,
                                dy = (num("dy") ?: 0f) + if (first) dy else 0f,
                            )
                        runs += run.copy(text = parser.nextText())
                        first = false
                    } else {
                        skip(parser)
                    }
                }

                else -> {
                    break
                }
            }
        }
        return SvgNode.Text(classes, transforms, x, y, anchor, baseline, collapse(runs))
    }

    /** Пробелы и переводы строк — один пробел; в начале и в конце подписи их нет. */
    private fun collapse(runs: List<TextRun>): List<TextRun> {
        val collapsed = runs.map { it.copy(text = it.text.replace(SPACES, " ")) }.toMutableList()
        if (collapsed.isNotEmpty()) {
            collapsed[0] = collapsed[0].copy(text = collapsed[0].text.trimStart())
            collapsed[collapsed.lastIndex] = collapsed.last().copy(text = collapsed.last().text.trimEnd())
        }
        return collapsed.filter { it.text.isNotEmpty() }
    }

    /** Пропустить элемент вместе с содержимым; парсер стоит на его START_TAG. */
    private fun skip(parser: XmlPullParser) {
        var depth = 1
        while (depth > 0) {
            when (parser.next()) {
                XmlPullParser.START_TAG -> depth++
                XmlPullParser.END_TAG -> depth--
                XmlPullParser.END_DOCUMENT -> return
            }
        }
    }

    private fun classes(value: String?): Set<String> =
        value
            .orEmpty()
            .split(SPACES)
            .filter { it in CLASSES }
            .toSet()

    private fun number(value: String): Float? = value.trim().takeIf { NUMBER.matches(it) }?.toFloatOrNull()

    private fun points(value: String?): List<Float>? {
        val numbers = NUMBER.findAll(value.orEmpty()).map { it.value.toFloat() }.toList()
        return numbers.takeIf { it.size >= MIN_POINT_NUMBERS && it.size % 2 == 0 }
    }

    /**
     * Цепочка translate(x[, y]) и rotate(a[, cx, cy]) — та же запись, что пропускает сервер; незнакомое или битое звено —
     * без преобразования вовсе.
     */
    private fun transforms(value: String?): List<SvgTransform> {
        var rest = value?.trim().orEmpty()
        val result = mutableListOf<SvgTransform>()
        while (rest.isNotEmpty()) {
            val match = TRANSFORM.find(rest) ?: return emptyList()
            val args =
                match.groupValues[2]
                    .trim()
                    .split(ARGS)
                    .map { number(it) ?: return emptyList() }
            result +=
                when {
                    match.groupValues[1] == "translate" && args.size in 1..2 -> SvgTransform.Translate(args[0], args.getOrElse(1) { 0f })
                    match.groupValues[1] == "rotate" && args.size == 1 -> SvgTransform.Rotate(args[0], 0f, 0f)
                    match.groupValues[1] == "rotate" && args.size == ROTATE_WITH_CENTER -> SvgTransform.Rotate(args[0], args[1], args[2])
                    else -> return emptyList()
                }
            rest = rest.substring(match.value.length).trim()
            if (rest.startsWith(",")) {
                rest = rest.substring(1).trim()
                if (rest.isEmpty()) return emptyList()
            }
        }
        return result
    }

    private const val MIN_POINT_NUMBERS = 4
    private const val ROTATE_WITH_CENTER = 3
}
