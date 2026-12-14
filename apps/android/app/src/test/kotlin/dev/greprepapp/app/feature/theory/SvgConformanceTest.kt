package dev.greprepapp.app.feature.theory

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.font.createFontFamilyResolver
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.test.core.app.ApplicationProvider
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Общие случаи схемы теории (api/conformance/svg.json): сервер пропускает при импорте ровно те значения, которые рисуют
 * веб, Android и Apple, а схема целиком рисуется или заменяется описанием одинаково на всех клиентах.
 */
@RunWith(RobolectricTestRunner::class)
class SvgConformanceTest {
    private val fixture: JsonObject =
        checkNotNull(javaClass.getResourceAsStream("/svg.json")) { "Missing api/conformance/svg.json test resource" }
            .bufferedReader()
            .use { Json.parseToJsonElement(it.readText()).jsonObject }

    /** Вид значения → «рисуется ли»: та же грамматика, что у сервера (theory/svgcheck/values.go). */
    private val grammar: Map<String, (String) -> Boolean> =
        mapOf(
            "number" to { value -> SvgValues.number(value) != null },
            "size" to { value -> SvgValues.size(value) != null },
            "points" to { value -> SvgValues.points(value) != null },
            "path" to SvgValues::path,
            "transform" to { value -> SvgValues.transform(value) != null },
            "viewBox" to { value -> SvgValues.viewBox(value) != null },
        )

    @Test fun everyValueIsReadLikeTheServerReadsIt() {
        val values = fixture.getValue("values").jsonObject
        // Новый вид в общем файле без проверки здесь — ошибка теста, а не тихий пропуск.
        assertEquals(grammar.keys, values.keys)
        val wrong =
            values.flatMap { (kind, cases) ->
                val accepts = grammar.getValue(kind)
                val valid =
                    cases.jsonObject
                        .getValue("valid")
                        .jsonArray
                        .map { it.jsonPrimitive.content }
                val invalid =
                    cases.jsonObject
                        .getValue("invalid")
                        .jsonArray
                        .map { it.jsonPrimitive.content }
                check(valid.isNotEmpty() && invalid.isNotEmpty())
                valid.filterNot(accepts).map { "$kind «$it» должно рисоваться" } +
                    invalid.filter(accepts).map { "$kind «$it» не должно рисоваться" }
            }
        assertEquals(emptyList<String>(), wrong)
    }

    /** Что от схемы рисуется: число фигур (в группах тоже) и текст каждой подписи — так же это сводят веб и Apple. */
    private fun marks(nodes: List<SvgNode>): Pair<Int, List<String>> {
        var shapes = 0
        val labels = mutableListOf<String>()
        for (node in nodes) {
            when (node) {
                is SvgNode.Group -> {
                    val (inner, innerLabels) = marks(node.children)
                    shapes += inner
                    labels += innerLabels
                }

                is SvgNode.Text -> {
                    labels += node.runs.joinToString("") { it.text }
                }

                else -> {
                    shapes += 1
                }
            }
        }
        return shapes to labels
    }

    /**
     * Схема рисуется или заменяется описанием, как на всех клиентах; у рисуемой — то, что остаётся: от враждебной
     * разметки (script, on*, href, use, foreignObject, style) — только фигуры и подписи белого списка.
     */
    @Test fun documentsAreDrawnOrDescribedLikeOnEveryClient() {
        val documents = fixture.getValue("documents").jsonArray
        check(documents.isNotEmpty())
        val wrong =
            documents.mapNotNull { document ->
                val case = document.jsonObject
                val name = case.getValue("name").jsonPrimitive.content
                val drawn = case.getValue("drawn").jsonPrimitive.boolean
                val parsed = SvgDiagramParser.parse(case.getValue("svg").jsonPrimitive.content)
                if ((parsed != null) != drawn) {
                    return@mapNotNull "$name: drawn=$drawn, а разбор ${if (parsed != null) "рисует" else "не рисует"}"
                }
                val draws = case["draws"]?.jsonObject ?: return@mapNotNull null
                val shapes =
                    draws
                        .getValue("shapes")
                        .jsonPrimitive.content
                        .toInt()
                val labels = draws.getValue("labels").jsonArray.map { it.jsonPrimitive.content }
                val want = shapes to labels
                val got = marks(checkNotNull(parsed).nodes)
                if (got == want) null else "$name: рисует $got, а нужно $want"
            }
        assertEquals(emptyList<String>(), wrong)
    }

    @Test fun parsedValuesKeepTheirNumbers() {
        assertEquals(-0.5f, SvgValues.number("-.5"))
        assertEquals(listOf(0f, 0f, 10f, 10f), SvgValues.points(" 0 , 0 10,10 "))
        assertEquals(360f to 0.5f, SvgValues.viewBox("0 0 360 .5"))
        assertEquals(
            listOf(SvgTransform.Translate(1f, 2f), SvgTransform.Rotate(-90f, 8f, 90f), SvgTransform.Translate(3f, 0f)),
            SvgValues.transform(" translate( 1 , 2 ) rotate(-90, 8, 90),translate(3)"),
        )
    }

    /** Цвета палитры — разные, чтобы по цвету узнать токен темы (accent — *-ink раздела, accent-soft — *-soft). */
    private val palette =
        DiagramPalette(
            line = Color(0xFF000001),
            strong = Color(0xFF000002),
            muted = Color(0xFF000003),
            accent = Color(0xFF000004),
            accentText = Color(0xFF000005),
            area = Color(0xFF000006),
            areaAccent = Color(0xFF000007),
            label = Color(0xFF000008),
            labelSmall = Color(0xFF000009),
        )

    private val tokens =
        mapOf(
            palette.line to "text-2",
            palette.strong to "text",
            palette.muted to "text-3",
            palette.accent to "accent",
            palette.accentText to "accent",
            palette.area to "surface-3",
            palette.areaAccent to "accent-soft",
            palette.label to "text",
            palette.labelSmall to "text-2",
        )

    private fun token(color: Color?) = if (color == null) "none" else tokens[color] ?: "?$color"

    // Плотность 1: единица схемы — один пиксель, кегль подписи в пикселях равен её размеру в единицах.
    private val measurer =
        TextMeasurer(createFontFamilyResolver(ApplicationProvider.getApplicationContext()), Density(1f), LayoutDirection.Ltr)

    /**
     * Оформление каждого элемента по пути «индексы от корня svg через /» (текст не считается): фигуры и подписи — как их
     * нарисует DiagramCanvas, в порядке документа.
     */
    private fun looks(svg: String): Map<String, Map<String, Any>> {
        val diagram = checkNotNull(SvgDiagramParser.parse(svg))
        val ops = diagramOps(diagram, palette, measurer, Density(1f), TextStyle()).iterator()
        val out = mutableMapOf<String, Map<String, Any>>()

        fun label(style: TextStyle) =
            mapOf("size" to style.fontSize.value.toDouble(), "color" to token(style.color), "bold" to (style.fontWeight == FontWeight.Bold))

        fun walk(
            nodes: List<SvgNode>,
            prefix: String,
        ) {
            nodes.forEachIndexed { index, node ->
                val path = if (prefix.isEmpty()) "$index" else "$prefix/$index"
                when (node) {
                    is SvgNode.Group -> {
                        walk(node.children, path)
                    }

                    is SvgNode.Text -> {
                        val pieces = (ops.next() as DrawOp.Label).pieces.map { it.first.layoutInput.style }
                        node.runs.forEachIndexed { at, run -> if (!run.span) out.putIfAbsent(path, label(pieces[at])) }
                        node.runs.filter { it.span }.forEachIndexed { span, run ->
                            out["$path/$span"] =
                                label(pieces[node.runs.indexOf(run)])
                        }
                    }

                    else -> {
                        val shape = ops.next() as DrawOp.Shape
                        out[path] =
                            mapOf(
                                "stroke" to token(shape.stroke),
                                "width" to (if (shape.stroke == null) 0.0 else shape.strokeWidth.toDouble()),
                                "dashed" to shape.dashed,
                                "fill" to token(shape.fill),
                            )
                    }
                }
            }
        }
        walk(diagram.nodes, "")
        return out
    }

    // Каскад классов — как CSS веба (styles в общем файле): свои классы задают свои свойства, остальное — от родителя.
    @Test fun classesCascadeLikeTheWebCss() {
        val styles = fixture.getValue("styles").jsonObject
        val cases = styles.getValue("cases").jsonArray
        check(cases.isNotEmpty())
        val wrong =
            cases.flatMap { element ->
                val case = element.jsonObject
                val name = case.getValue("name").jsonPrimitive.content
                val looks = looks(case.getValue("svg").jsonPrimitive.content)
                case.getValue("expect").jsonArray.mapNotNull { expected ->
                    val want = expected.jsonObject
                    val path = want.getValue("path").jsonPrimitive.content
                    val got = looks[path]
                    val expectedLook =
                        want
                            .filterKeys { it != "path" }
                            .mapValues { (_, value) ->
                                val primitive = value.jsonPrimitive
                                primitive.booleanOrNull ?: primitive.doubleOrNull ?: primitive.content
                            }
                    if (got == expectedLook) null else "$name $path: ждали $expectedLook, а вышло $got"
                }
            }
        assertEquals(emptyList<String>(), wrong)
    }
}
