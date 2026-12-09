package dev.greprepapp.app.feature.math

import android.content.res.Configuration
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFontFamilyResolver
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.greprepapp.app.feature.training.PromptText
import dev.greprepapp.app.testing.Fixtures
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.Gp
import dev.greprepapp.design.GpTheme
import dev.greprepapp.design.MathFamily
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor

/** Формулы в тексте (#23): TalkBack слышит слова, длинная формула делится для переноса, вёрстка — как на вебе. */
@RunWith(RobolectricTestRunner::class)
class MathTextTest {
    @get:Rule val compose = createAppComposeRule()

    @Composable
    private fun Sample(
        text: String,
        english: Boolean = true,
        marks: Boolean = false,
    ) = GpTheme {
        MathAwareText(text, Gp.type.qText, Gp.colors.text, english, marks = marks, tag = "text")
    }

    @Test fun talkBackHearsTheFormulaInWords() {
        compose.setContent { Sample("If \\(x^2 = 9\\) and \\(\\frac{x+1}{2} > 0\\), what is \\(x\\)?") }
        compose.onNodeWithTag("text").assertTextEquals(
            "If x squared equals 9 and fraction, numerator x plus 1, denominator 2, end fraction, is greater than 0, what is x?",
        )
    }

    @Test fun russianExplanationSpeaksRussianAndKeepsEmphasisAroundAFormula() {
        compose.setContent { Sample("Корень: *\\(\\sqrt[3]{8} = 2\\)*.", english = false, marks = true) }
        compose.onNodeWithTag("text").assertTextEquals("Корень: кубический корень из 8 равно 2.")
    }

    // Решение Даши 07.12.2026: *выделение* — маркером, как <mark> на вебе (DESIGN.md, «Маркер»), а не курсивом: у Onest
    // курсива нет, а у Apple его не видно вовсе. Звёздочки уходят, текст и озвучка — прежние; сам маркер — тесты ниже.
    @Test fun emphasisIsNotItalicAndLosesItsStars() {
        compose.setContent {
            GpTheme {
                androidx.compose.foundation.layout.Column {
                    MathAwareText("Слова *although* и *yet*.", Gp.type.explainBody, Gp.colors.text, false, marks = true, tag = "plain")
                    MathAwareText("Корень *\\(x\\) больше* нуля.", Gp.type.explainBody, Gp.colors.text, false, marks = true, tag = "math")
                }
            }
        }
        for (tag in listOf("plain", "math")) {
            val text =
                compose
                    .onNodeWithTag(tag)
                    .fetchSemanticsNode()
                    .config[androidx.compose.ui.semantics.SemanticsProperties.Text]
                    .single()
            assertTrue(text.text, '*' !in text.text)
            assertTrue(text.spanStyles.none { it.item.fontStyle == androidx.compose.ui.text.font.FontStyle.Italic })
        }
    }

    /**
     * Полосы маркера в кадре текста на белом: ряды пикселей, где не меньше трёх точек цвета маркера поверх белого, —
     * сплошными кусками сверху вниз. Robolectric изредка отдаёт кадр, где окно ещё не нарисовано (одноцветный, как в
     * SnapshotBase): тогда текст собирается заново, до трёх попыток.
     */
    private fun highlightBands(text: String): List<IntRange> {
        var highlight = Color.Unspecified
        val attempt = androidx.compose.runtime.mutableIntStateOf(0)
        compose.setContent {
            androidx.compose.runtime.key(attempt.intValue) {
                GpTheme(darkTheme = false) {
                    highlight = Gp.colors.highlight
                    Box(Modifier.background(Color.White).width(220.dp)) {
                        MathAwareText(text, Gp.type.explainBody, Gp.colors.text, english = false, marks = true, tag = "marked")
                    }
                }
            }
        }
        repeat(CAPTURE_ATTEMPTS) {
            compose.waitForIdle()
            val image =
                compose
                    .onNodeWithTag("marked")
                    .captureToImage()
                    .asAndroidBitmap()
            if ((0 until image.height).any { y -> (0 until image.width).any { x -> image.getPixel(x, y) != image.getPixel(0, 0) } }) {
                return bands(image, highlight)
            }
            attempt.intValue++
        }
        error("кадр текста так и не нарисовался за $CAPTURE_ATTEMPTS попытки")
    }

    private fun bands(
        image: android.graphics.Bitmap,
        highlight: Color,
    ): List<IntRange> {
        val expected = highlight.compositeOver(Color.White)
        val target = intArrayOf((expected.red * 255).toInt(), (expected.green * 255).toInt(), (expected.blue * 255).toInt())
        val rows =
            (0 until image.height).filter { y ->
                (0 until image.width).count { x ->
                    val p = image.getPixel(x, y)
                    abs(android.graphics.Color.red(p) - target[0]) <= 3 &&
                        abs(android.graphics.Color.green(p) - target[1]) <= 3 &&
                        abs(android.graphics.Color.blue(p) - target[2]) <= 3
                } >= 3
            }
        val bands = mutableListOf<IntRange>()
        for (y in rows) {
            val last = bands.lastOrNull()
            if (last != null && last.last + 1 == y) bands[bands.lastIndex] = last.first..y else bands += y..y
        }
        return bands
    }

    // Формула внутри *выделения* (в бою: «*\(2\pi r\) или \(\pi r^2\).*») — тоже под маркером: у места формулы свой фон.
    @Test fun formulaInsideEmphasisIsHighlightedToo() {
        assertTrue(highlightBands("*\\(2\\pi r^2\\)*").isNotEmpty())
    }

    // Как <mark> у веба: маркер — по высоте букв, а не на всю строку, поэтому выделения соседних строк не слипаются.
    @Test fun highlightCoversLettersNotTheWholeLineSoNeighbourLinesNeverTouch() {
        val bands = highlightBands("*" + List(10) { "слово" }.joinToString(" ") + "*")
        assertTrue(bands.toString(), bands.size >= 2)
        val gap = with(compose.density) { 3.dp.toPx() }
        bands.zipWithNext().forEach { (upper, lower) -> assertTrue("$bands", lower.first - upper.last > gap) }
    }

    @Test fun brokenMarkupStaysReadableAsTyped() {
        compose.setContent { Sample("If \\(x > 1, then") }
        compose.onNodeWithTag("text").assertTextEquals("If \\(x > 1, then")
    }

    @Test fun brokenMarkupInAnExplanationKeepsItsEmphasis() {
        compose.setContent { Sample("*Hedging* \\(x > 1, then", marks = true) }
        compose.onNodeWithTag("text").assertTextEquals("Hedging \\(x > 1, then")
    }

    @Test fun formulaChosenForABlankShowsAsThePlainLine() {
        val group = Fixtures.tc1.groups[0]
        val question =
            Fixtures.tc1.copy(
                groups =
                    listOf(
                        group.copy(
                            options =
                                group.options.map {
                                    if (it.id ==
                                        "A"
                                    ) {
                                        it.copy(text = "\\(x^2\\)")
                                    } else {
                                        it
                                    }
                                },
                        ),
                    ),
            )
        compose.setContent { GpTheme { PromptText(question, listOf("A")) } }
        compose.onNodeWithTag("question.prompt").assertTextContains("were oddly x², hedging", substring = true)
    }

    /** Вёрстка формул в стиле style и кегле emPx, как в MathText: тот же шрифт, а краска — по шрифтам Compose. */
    @Composable
    private fun mathLayouter(
        style: TextStyle,
        emPx: Float,
        color: Color = Color.Black,
    ) = MathLayouter(rememberTextMeasurer(), style, MathFamily, emPx, color, 1f, LocalFontFamilyResolver.current)

    private fun withLayouter(
        fontSize: Float,
        block: (MathLayouter) -> Unit,
    ) {
        compose.setContent {
            block(mathLayouter(Gp.type.qText.copy(fontSize = fontSize.sp), fontSize))
            Text("")
        }
        compose.waitForIdle()
    }

    @Test fun formulasFitTheColumn() {
        var short = emptyList<Chunk>()
        var narrow = emptyList<Chunk>()
        var wide = emptyList<Chunk>()
        var bars = emptyList<Chunk>()
        withLayouter(32f) { layouter ->
            short = planChunks(parseMath("AB = 1"), layouter, 1000f)
            // Ячейка величины QC на телефоне при «Крупнее»: формула шире колонки делится по знакам и не вылезает.
            narrow = planChunks(parseMath("m+m+m+m"), layouter, 120f)
            wide = planChunks(parseMath("\\frac{a+b+c+d+e+f+g+h}{2}"), layouter, 120f)
            // Шестнадцать модулей подряд: ни одного знака, где можно перенести.
            bars = planChunks(parseMath("|x|".repeat(16)), layouter, 120f)
        }
        assertEquals(1, short.size)
        assertTrue(narrow.size > 1)
        assertTrue(narrow.all { it.box.width <= 120.5f })
        // Неделимая дробь шире колонки уменьшается до её ширины.
        assertEquals(1, wide.size)
        assertTrue(wide[0].scale < 1f && wide[0].box.width <= 120.01f)
        assertEquals(1, bars.size)
        assertTrue("scaled width ${bars[0].box.width}", bars[0].box.width <= 120.01f)
    }

    @Test fun unaryMinusStaysWithItsArgument() {
        // x = −(a+b)/(c+d): перенос — после «=», но не после минуса числа.
        val parts = pieces(parseMath("x=-\\frac{a+b}{c+d}"))
        assertEquals(2, parts.size)
        assertEquals(MathLeaf("op", "−"), parts[1].first())
    }

    @Test fun signsAreTightOnlyInScriptsAndNestedFractionsShrinkLikeTheWeb() {
        var nested = 0f
        var expectedNested = 0f
        var tight = 0f
        var expectedTight = 0f
        withLayouter(32f) { layouter ->
            // \frac{\frac{\frac{a+b}{2}}{1}}{1}: третий уровень — 0,92 · 0,86 · 0,86 кегля (.frac .frac на вебе), а «+»
            // в нём с обычными отступами: тесные — только в показателе и индексе.
            fun width(inner: String) = layouter.layout(parseMath("\\frac{\\frac{\\frac{$inner}{2}}{1}}{1}")).width
            val scale = 0.92f * 0.86f * 0.86f
            nested = width("a+b") - width("ab")
            expectedNested = layouter.layout(MathLeaf("op", "+"), scale).width + 2 * 0.22f * 32f * scale
            tight = layouter.layout(parseMath("x^{a+b}")).width - layouter.layout(parseMath("x^{ab}")).width
            expectedTight = layouter.layout(MathLeaf("op", "+"), 0.7f).width + 2 * 0.08f * 32f * 0.7f
        }
        assertEquals(expectedNested, nested, 0.01f)
        assertEquals(expectedTight, tight, 0.01f)
    }

    @Test fun fractionalExponentSitsAboveTheBase() {
        var bottom = 0f
        withLayouter(EM) { layouter ->
            val up = layouter.layout(parseMath("\\frac{2}{3}"), SCRIPT, MathPlace(script = true))
            bottom = layouter.raiseOf("27^{\\frac{2}{3}}", "\\frac{2}{3}") - up.descent
        }
        // Низ дробного показателя — над серединой строчных букв основания (27^{2/3}).
        assertTrue("bottom of the exponent above the baseline: $bottom", bottom >= 0.3f * EM - 0.01f)
    }

    @Test fun exponentOverATallBaseRisesAboveIt() {
        var plain = 0f
        var tall = 0f
        var fractionAscent = 0f
        compose.setContent {
            val layouter = mathLayouter(Gp.type.qText.copy(fontSize = 20.sp), 20f)
            val x = layouter.layout(parseMath("x"))
            val xSquared = layouter.layout(parseMath("x^2"))
            val fraction = layouter.layout(parseMath("\\frac{1}{2}"))
            val fractionCubed = layouter.layout(parseMath("\\frac{1}{2}^3"))
            plain = xSquared.ascent - x.ascent
            tall = fractionCubed.ascent - fraction.ascent
            fractionAscent = fraction.ascent
            Text("")
        }
        compose.waitForIdle()
        // Показатель над дробью поднимается выше её числителя, а не на высоту обычной степени (#54 на Android).
        assertTrue("tall base: $tall, plain base: $plain", tall > plain && fractionAscent > 0f)
    }

    /**
     * Подъём показателя в готовом боксе: верх бокса — верх показателя (он выше основания), значит подъём — это верх
     * бокса минус высота показателя над его базовой линией.
     */
    private fun MathLayouter.raiseOf(
        source: String,
        exponent: String,
    ): Float {
        val box = layout(parseMath(source))
        val up = layout(parseMath(exponent), SCRIPT, MathPlace(script = true))
        // Иначе верх бокса — верх основания, и разность ниже была бы не подъёмом.
        assertTrue("$source: the exponent must top the box", box.ascent > layout(parseMath(source.substringBeforeLast('^'))).ascent)
        return box.ascent - up.ascent
    }

    @Test fun exponentOverALetterOrABracketSitsAtTheWebHeight() {
        // На вебе .sup поднят на 0,62 своего кегля (0,7) ≈ 0,43 кегля основания над любой буквой, цифрой и скобкой
        // (решение Даши 06.12.2026: веб — образец). Поля шрифта над строчной «x» и над «)» показатель не поднимают.
        val raises = mutableMapOf<String, Float>()
        withLayouter(EM) { layouter ->
            for (source in listOf("x^2", "7^2", "(x+1)^2", "{x_1}^2")) raises[source] = layouter.raiseOf(source, "2")
        }
        raises.forEach { (source, raise) -> assertEquals("$source: raise ${raise / EM} em", 0.42f * EM, raise, 0.01f * EM) }
    }

    @Test fun exponentOverAFractionRootOrPowerRisesFromItsTop() {
        // Дробь, корень и вложенная степень выше букв: показатель встаёт от их верха (#54), а не на высоту буквенного.
        val raises = mutableMapOf<String, Float>()
        val expected = mutableMapOf<String, Float>()
        withLayouter(EM) { layouter ->
            val three = layouter.layout(parseMath("3"), SCRIPT, MathPlace(script = true))
            for ((source, base) in listOf("\\frac{1}{2}^3" to "\\frac{1}{2}", "\\sqrt{x}^3" to "\\sqrt{x}")) {
                raises[source] = layouter.raiseOf(source, "3")
                expected[source] = layouter.layout(parseMath(base)).ascent - 0.55f * three.ascent
            }
            raises["{x^2}^3"] = layouter.raiseOf("{x^2}^3", "3")
        }
        expected.forEach { (source, value) -> assertEquals(source, value, raises.getValue(source), 0.01f) }
        raises.forEach { (source, raise) -> assertTrue("$source: raise ${raise / EM} em", raise > 0.5f * EM) }
    }

    @Test fun letterExponentUnderARootDoesNotLiftTheBar() {
        // #61 (решение Даши 07.12.2026, вариант «А», как на вебе): показатель из букв и цифр строку не раздвигает — у .sup
        // на вебе line-height 0, — поэтому черта √(x²+y²) стоит там же, где у √(x+y), и строки текста с корнем ровные.
        // «2» при этом под чертой, с зазором, а не сквозь неё.
        var squares = 0f
        var plain = 0f
        var gap = 0
        withLayouter(BAR_EM) { layouter ->
            val box = layouter.layout(parseMath("\\sqrt{x^2+y^2}"))
            squares = box.ascent
            plain = layouter.layout(parseMath("\\sqrt{x+y}")).ascent
            // Столбцы подкоренного выражения: правее знака корня (0,62 кегля) и его поля, левее правого поля черты.
            gap = box.ink().gapUnderTheTop(ceil((0.62f + 0.06f) * BAR_EM).toInt() + 1, floor(box.width - 0.12f * BAR_EM).toInt())
        }
        assertTrue("bar of √(x²+y²) at ${squares / BAR_EM} em, of √(x+y) at ${plain / BAR_EM} em", squares <= plain + 0.02f * BAR_EM)
        assertTrue("gap between the bar and the 2 under it: ${gap / BAR_EM} em", gap >= 0.1f * BAR_EM)
    }

    @Test fun exponentOverAFrameUnderARootLiftsTheBarByItsInkOnly() {
        // Показатель, поднятый от верха рамки или пары с индексом, поднимает черту корня своей краской, а не строкой шрифта —
        // как на Apple (inkAscent) и на вебе (.tall > .sup с margin-top −0.19em): между «2» и чертой — поле над выражением,
        // около 0,1 кегля, а не 0,36.
        val gaps = mutableMapOf<String, Int>()
        withLayouter(BAR_EM) { layouter ->
            for (source in listOf("\\sqrt{\\left(\\frac{3}{2}\\right)^2+1}", "\\sqrt{|x|^2+1}", "\\sqrt{x_1^2+x_2^2}")) {
                val box = layouter.layout(parseMath(source))
                // Столбцы подкоренного выражения: правее знака корня и его поля, левее правого поля черты.
                val right = floor(box.width - 0.12f * BAR_EM).toInt()
                gaps[source] = box.ink().gapUnderTheTop(ceil((0.62f + 0.06f) * BAR_EM).toInt() + 1, right)
            }
        }
        gaps.forEach { (source, gap) ->
            assertTrue("$source: gap under the bar ${gap / BAR_EM} em", gap >= 0.05f * BAR_EM && gap <= 0.2f * BAR_EM)
        }
    }

    @Test fun exponentOverARootStaysAboveTheExponentUnderIt() {
        // \sqrt{x^2}^3: внешняя «3» по-прежнему от верха бокса корня — от черты, — и выше внутренней «2», хотя черта и
        // опустилась (#61).
        var outer = 0f
        var inner = 0f
        var expected = 0f
        withLayouter(EM) { layouter ->
            val three = layouter.layout(parseMath("3"), SCRIPT, MathPlace(script = true))
            outer = layouter.raiseOf("\\sqrt{x^2}^3", "3")
            inner = layouter.raiseOf("x^2", "2")
            expected = layouter.layout(parseMath("\\sqrt{x^2}")).ascent - 0.55f * three.ascent
        }
        assertEquals(expected, outer, 0.01f)
        assertTrue("outer exponent raised ${outer / EM} em, inner ${inner / EM} em", outer >= inner + 0.25f * EM)
    }

    @Test fun longGroupInStretchedBracketsWrapsInsideThem() {
        // #62 (решение Даши 07.12.2026: как на вебе, .fence и .fenced): группа шире колонки переносится внутри скобок
        // после знаков, а не уменьшается целиком; скобки — на высоту всех строк, показатель после «)» — от верха группы.
        // Ячейка величины QC на телефоне при «Крупнее»: 136 px.
        var chunks = emptyList<Chunk>()
        var oneLine = 0f
        var exponent: MathBoxLayout? = null
        var drawn: Ink? = null
        withLayouter(32f) { layouter ->
            chunks = planChunks(parseMath(LONG_GROUP), layouter, 136f)
            val single = layouter.layout(parseMath("\\left(\\frac{1}{2}\\right)"))
            oneLine = single.ascent + single.descent
            exponent = layouter.layout(parseMath("2"), SCRIPT, MathPlace(script = true))
            drawn = chunks.single().box.ink()
        }
        val chunk = chunks.single()
        val box = chunk.box
        val height = box.ascent + box.descent
        assertEquals("the group keeps the font size", 1f, chunk.scale, 0f)
        assertTrue("width ${box.width}", box.width <= 136.01f)
        // Дроби — на разных строках, и строки не налезают друг на друга: группа не ниже двух строк с дробью.
        assertTrue("group height $height, one line with a fraction $oneLine", height >= 2 * oneLine - 1f)
        val ink = drawn!!
        val up = exponent!!
        val tolerance = 0.02f * height + 1f
        // Левая скобка — от верха группы до низа последней строки. Верх группы ниже верха бокса на выступ показателя: он
        // поднят от верха группы так, что выступает над ней на 0,45 своей высоты (#54). Кончики скобки тоньше пикселя —
        // краска считается с малой альфы; вершина контура и так ниже верха бокса на 0,6/40 его высоты (допуск 2 %).
        val bracket = ink.rowsWithInk(0, (0.34f * 32f).toInt(), alpha = 0.1f)!!
        assertEquals("bracket top", 0.45f * up.ascent, bracket.first.toFloat(), tolerance)
        assertEquals("bracket bottom", height, bracket.last + 1f, tolerance)
        // Показатель — у верха группы, над базовой линией первой строки, а не у последней строки.
        val scripts = ink.rowsWithInk(ceil(box.width - up.width).toInt() + 1, ink.width)!!
        assertTrue("exponent rows $scripts, first baseline ${box.ascent}", scripts.last < box.ascent)
    }

    @Test fun groupThatFitsTheColumnStaysWholeAndItsPieceShrinks() {
        // Как на вебе (.fence — строчный бокс с max-width 100 %) и на Apple: группа переносится внутри скобок, только если
        // сама шире колонки. Помещается, а кусок с соседями («2(x/3 − 1) =») или две группы подряд без знака — нет: «(x/3 −»
        // не отрывается от «1)», кусок уменьшается целиком, как прежде (#64).
        // Формула, её группы и колонка, px.
        val cases =
            listOf(
                Triple("2\\left(\\frac{x}{3}-1\\right)=5", listOf("\\left(\\frac{x}{3}-1\\right)"), 130f),
                Triple(
                    "\\left(1+\\frac{1}{2}+\\frac{1}{3}\\right)\\left(1+\\frac{1}{4}+\\frac{1}{5}\\right)",
                    listOf("\\left(1+\\frac{1}{2}+\\frac{1}{3}\\right)", "\\left(1+\\frac{1}{4}+\\frac{1}{5}\\right)"),
                    200f,
                ),
            )
        // Первый кусок раскладки, тот же кусок в строку и самая широкая группа.
        val laidOut = mutableListOf<Triple<Chunk, MathBoxLayout, Float>>()
        withLayouter(32f) { layouter ->
            for ((source, groups, column) in cases) {
                laidOut +=
                    Triple(
                        planChunks(parseMath(source), layouter, column).first(),
                        layouter.row(pieces(parseMath(source)).first(), 1f),
                        groups.maxOf { layouter.layout(parseMath(it)).width },
                    )
            }
        }
        for ((case, result) in cases.zip(laidOut)) {
            val (source, _, column) = case
            val (laid, whole, widest) = result
            // Условие случая: каждая группа в колонку помещается, а кусок с ней — нет.
            assertTrue("$source: group $widest, piece ${whole.width}", widest <= column && whole.width > column)
            assertEquals("$source: the piece shrinks whole", column / whole.width, laid.scale, 0.001f)
            val height = laid.box.ascent + laid.box.descent
            assertEquals("$source: one line, not wrapped", laid.scale * (whole.ascent + whole.descent), height, 0.5f)
        }
    }

    @Test fun groupsWiderThanTheColumnWrapEvenSideBySide() {
        // Каждая из двух групп подряд шире ячейки: переносятся обе, и уменьшается уже перенесённое — кегль крупнее, чем у
        // куска, уменьшенного целиком.
        val source = "\\left(1+\\frac{1}{2}+\\frac{1}{3}\\right)\\left(1+\\frac{1}{4}+\\frac{1}{5}\\right)"
        var chunk: Chunk? = null
        var whole = 0f
        withLayouter(32f) { layouter ->
            chunk = planChunks(parseMath(source), layouter, NARROW.toFloat()).single()
            whole = layouter.layout(parseMath(source)).width
        }
        val cell = chunk!!
        assertTrue("scale ${cell.scale}, whole ${NARROW / whole}", cell.scale > 1.2f * NARROW / whole)
        assertTrue("width ${cell.box.width}", cell.box.width <= NARROW + 0.01f)
    }

    @Test fun groupWhoseLineStillDoesNotFitShrinksToTheColumn() {
        // Внутри скобок есть перенос, но одна дробь шире колонки и на своей строке — или переносить внутри негде: остаётся
        // уменьшение, как прежде.
        val chunks = mutableListOf<Chunk>()
        withLayouter(32f) { layouter ->
            for (source in listOf("\\left(\\frac{a+b+c+d+e+f+g+h}{2}+1\\right)^2", "\\left(\\frac{a+b+c+d+e+f+g+h}{2}\\right)^2")) {
                chunks += planChunks(parseMath(source), layouter, 120f).single()
            }
        }
        chunks.forEach { assertTrue("scale ${it.scale}, width ${it.box.width}", it.scale < 1f && it.box.width <= 120.01f) }
    }

    @Test fun wrappedGroupTakesExactlyItsHeightInTheText() {
        // Группа в несколько строк — во всю колонку и стоит в строке текста одна: место под неё ровно её высоты. С базовой
        // линией по первой строке место по середине строки текста вышло бы выше группы на всю её глубину — пустая полоса.
        var chunk: Chunk? = null
        var oneLine = 0f
        compose.setContent {
            GpTheme {
                val style = Gp.type.qText
                // Кегль формулы — на 8 % крупнее текста, как MATH_SIZE в MathText.
                val emPx = with(LocalDensity.current) { style.fontSize.toPx() } * 1.08f
                val layouter = mathLayouter(style.copy(fontSize = style.fontSize * 1.08f), emPx, Gp.colors.text)
                chunk = planChunks(parseMath(LONG_GROUP), layouter, NARROW.toFloat()).single()
                val single = layouter.layout(parseMath("\\left(\\frac{1}{2}\\right)"))
                oneLine = single.ascent + single.descent
                Box(Modifier.width(with(LocalDensity.current) { NARROW.toDp() })) {
                    MathAwareText("\\($LONG_GROUP\\)", style, Gp.colors.text, english = true, tag = "text")
                }
            }
        }
        val results = mutableListOf<TextLayoutResult>()
        compose.onNodeWithTag("text").performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(results) }
        val rect = results.single().placeholderRects.single()!!
        val box = chunk!!.box
        assertTrue("place $rect, one line with a fraction $oneLine", rect.height >= 2 * oneLine - 1f)
        assertTrue("place $rect outside 0..$NARROW", rect.left >= -0.5f && rect.right <= NARROW + 0.5f)
        assertEquals("place height", box.ascent + box.descent, rect.height, 1f)
    }

    @Test fun wrappedGroupDrawingLandsWhereTextPutsALineOfItsWidth() {
        // Как Layout.getLineStartPos: ширина строки — целые пиксели, у середины — чётные, отступ целый.
        assertEquals(0f, alignedShift(136f, 100.7f, 0f), 0f)
        assertEquals(18f, alignedShift(136f, 100.7f, 0.5f), 0f)
        assertEquals(18f, alignedShift(136f, 101.2f, 0.5f), 0f)
        assertEquals(35f, alignedShift(136f, 101.2f, 1f), 0f)
    }

    @Test fun pieceAfterAWrappedGroupStartsOnTheNextLine() {
        // Перенесённая группа занимает место во всю колонку и стоит в строке одна: следующий кусок формулы («5») встаёт с
        // новой строки, а не сбоку на середине группы.
        val laid = layOut("\\(\\left(1+\\frac{1}{2}+\\frac{1}{3}+\\frac{1}{4}\\right)^2 = 5\\)", NARROW)
        val rects = laid.layout.placeholderRects.map { it!! }
        assertEquals("places: $rects", 2, rects.size)
        val (group, next) = rects
        assertTrue("group $group, next piece $next", next.top >= group.bottom - 0.5f)
    }

    // Строки перенесённой группы выравниваются по ячейке, как text-align на вебе и align на Apple: в величинах QC
    // (text-align: center у .quantities) — по центру, у конца — к концу, иначе — от начала.
    @Test fun wrappedGroupLinesAreCenteredInACenteredColumn() = assertShortLineShift(0.5f)

    @Test fun wrappedGroupLinesGoToTheEndInAnEndAlignedColumn() = assertShortLineShift(1f)

    @Test fun wrappedGroupLinesStartAtTheStartByDefault() = assertShortLineShift(0f)

    @Test fun lineAlignFollowsTheTextAlignAndItsDirection() {
        // Доля строк группы — из выравнивания текста: середина — 0,5, лево и право — по краю, начало и конец — по направлению
        // текста; без выравнивания и по ширине — как начало.
        val aligns =
            listOf(
                TextAlign.Center,
                TextAlign.Left,
                TextAlign.Right,
                TextAlign.Start,
                TextAlign.End,
                TextAlign.Justify,
                TextAlign.Unspecified,
            )
        val shares = mutableMapOf<LayoutDirection, List<Float>>()
        compose.setContent {
            for (direction in LayoutDirection.entries) {
                CompositionLocalProvider(LocalLayoutDirection provides direction) { shares[direction] = aligns.map { lineAlign(it) } }
            }
        }
        compose.waitForIdle()
        assertEquals(listOf(0.5f, 0f, 1f, 0f, 1f, 0f, 0f), shares[LayoutDirection.Ltr])
        assertEquals(listOf(0.5f, 0f, 1f, 1f, 0f, 1f, 1f), shares[LayoutDirection.Rtl])
    }

    /**
     * (½ + ½ + ½) в колонке 70 px — три строки «½ +», «½ +», «½»: короткая последняя сдвинута на share разницы ширин, и её
     * черта дроби на столько правее черт двух первых. Группа рисуется в растр сама (ink), а не снимком окна: Robolectric с
     * графикой NATIVE в длинной серии отдаёт часть снимков окна однотонными — окно ещё не нарисовано (из 80 подряд — 13).
     */
    private fun assertShortLineShift(share: Float) {
        var short = 0f
        var wide = 0f
        var bar = 0f
        var drawn: Ink? = null
        compose.setContent {
            GpTheme {
                val style = Gp.type.qText
                // Кегль формулы — на 8 % крупнее текста, как MATH_SIZE в MathText.
                val emPx = with(LocalDensity.current) { style.fontSize.toPx() } * 1.08f
                val layouter = mathLayouter(style.copy(fontSize = style.fontSize * 1.08f), emPx)
                val half = layouter.layout(parseMath("\\frac{1}{2}"))
                short = half.width
                // Поля дроби — по 0,12 кегля с каждой стороны черты (.frac).
                bar = half.width - 2 * 0.12f * emPx
                wide = layouter.row((parseMath("\\frac{1}{2}+\\frac{1}{2}") as MathBox).c.take(2), 1f).width
                drawn = planChunks(parseMath(HALVES), layouter, CENTERED.toFloat(), share).single().box.ink()
            }
        }
        compose.waitForIdle()
        val ink = drawn!!
        // Черты дробей: отрезки краски не короче 0,8 черты (горизонталь «+» короче), по одной на строку.
        val bars = mutableListOf<Pair<Int, Int>>()
        for (y in ink.rows.indices) {
            var x = 0
            while (x < ink.width) {
                val start = x
                while (x < ink.width && ink.rows[y][x] > 0.5f) x++
                if (x - start >= 0.8f * bar && bars.none { (top, left) -> y - top <= 2 && abs(left - start) <= 1 }) {
                    bars += y to start
                }
                x++
            }
        }
        assertEquals("bars (row to left edge): $bars", 3, bars.size)
        val (first, second, last) = bars.map { it.second }
        assertEquals("first two lines are equally wide", first.toFloat(), second.toFloat(), 1f)
        assertEquals("the short line moves by $share of the difference", share * (wide - short), (last - first).toFloat(), 1.5f)
    }

    @Test fun bracketsAroundAFractionStretchAndCarryTheExponentAboveThem() {
        // \left(\frac{1}{2}\right)^3: скобки во всю высоту дроби, показатель — от их верха, как над самой дробью, а не на
        // высоте буквенного над «)» (#54, как на вебе).
        val raises = mutableMapOf<String, Float>()
        var expected = 0f
        var fraction = 0f
        var group = 0f
        withLayouter(EM) { layouter ->
            val three = layouter.layout(parseMath("3"), SCRIPT, MathPlace(script = true))
            expected = layouter.layout(parseMath("\\frac{1}{2}")).ascent - 0.55f * three.ascent
            for (source in listOf("\\left(\\frac{1}{2}\\right)^3", "\\left[\\frac{1}{2}\\right]^3", "{\\frac{1}{2}+1}^3")) {
                raises[source] = layouter.raiseOf(source, "3")
            }
            fraction = layouter.layout(parseMath("\\frac{1}{2}")).width
            group = layouter.layout(parseMath("\\left(\\frac{1}{2}\\right)")).width
        }
        raises.forEach { (source, raise) -> assertEquals(source, expected, raise, 0.01f) }
        // Две скобки по 0,34 кегля и поля по 0,05 — как на вебе.
        assertEquals(fraction + 2 * (0.34f + 0.05f) * EM, group, 0.01f)
    }

    @Test fun formulaDoesNotWrapInsideBracketsStretchedOverAFraction() {
        // Перенос после «−» внутри скобок оторвал бы «1)» от «(x/3» — группа переносится только целиком.
        val parts = pieces(parseMath("2\\left(\\frac{x}{3} - 1\\right) = 5 - x"))
        assertEquals(listOf(7, 2, 1), parts.map { it.size })
        // Без дроби внутри скобки — обычные знаки, и перенос внутри них возможен, как раньше.
        assertEquals(3, pieces(parseMath("2(x - 1) = 5")).size)
        // Полуоткрытые промежутки: «(» первого не пара «)» второго — скобки не растягиваются, перенос после запятых возможен.
        assertEquals(3, pieces(parseMath("(\\frac{1}{2}, 1] \\text{ or } [2, 3)")).size)
    }

    @Test fun textWithALineBreakKeepsEveryWordAndTallSubscriptsStayInsideTheBox() {
        var broken = 0f
        var spaced = 0f
        var plainX = 0f
        var tallSub = 0f
        withLayouter(20f) { layouter ->
            broken = layouter.layout(parseMath("\\text{is\nprime}")).width
            spaced = layouter.layout(parseMath("\\text{is prime}")).width
            plainX = layouter.layout(parseMath("x")).ascent
            tallSub = layouter.layout(parseMath("x_{\\frac{\\frac{\\frac{1}{2}}{3}}{4}}")).ascent
        }
        assertEquals(spaced, broken, 0.5f)
        assertTrue("tall subscript ascent $tallSub, base $plainX", tallSub > plainX)
    }

    private class Laid(
        val layout: TextLayoutResult,
        val placesPx: List<Float>,
        val density: Density,
        val lineHeightPx: Float,
    )

    /**
     * Раскладка MathAwareText в колонке ширины widthPx — та, что видит человек (из семантики Text). fontScale — системный
     * масштаб шрифта: на Android 14+ он нелинейный.
     */
    private fun layOut(
        text: String,
        widthPx: Int,
        textAlign: TextAlign? = null,
        fontScale: Float = 1f,
        style: @Composable () -> TextStyle = { Gp.type.qText },
    ): Laid {
        var places = emptyList<Float>()
        var used: Density? = null
        var lineHeight = 0f
        compose.setContent {
            GpTheme {
                val context = LocalContext.current
                val density =
                    if (fontScale == 1f) {
                        LocalDensity.current
                    } else {
                        val config = Configuration(LocalConfiguration.current).apply { this.fontScale = fontScale }
                        Density(context.createConfigurationContext(config))
                    }
                CompositionLocalProvider(LocalDensity provides density) {
                    val style = style()
                    used = density
                    lineHeight = with(density) { style.lineHeight.toPx() }
                    // Те же места, что строит MathAwareText: по ним сверяется раскладка.
                    places = rememberMathString(text, style, Gp.colors.text, english = true, maxWidthPx = widthPx.toFloat()).placesPx
                    Box(Modifier.width(with(density) { widthPx.toDp() })) {
                        MathAwareText(text, style, Gp.colors.text, english = true, textAlign = textAlign, tag = "text")
                    }
                }
            }
        }
        val results = mutableListOf<TextLayoutResult>()
        compose.onNodeWithTag("text").performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(results) }
        return Laid(results.single(), places, used!!, lineHeight)
    }

    private fun assertWrapsInside(align: TextAlign?) {
        val laid = layOut("\\(a+b+c+d+e+f+g+h+i+j+k+l+m+n+p\\)", 220, textAlign = align)
        assertTrue("places: ${laid.placesPx}", laid.placesPx.size > 1)
        assertTrue("lines: ${laid.layout.lineCount}", laid.layout.lineCount > 1)
        laid.layout.placeholderRects.forEach { rect ->
            assertTrue("$align: place $rect outside 0..220", rect != null && rect.left >= -0.5f && rect.right <= 220.5f)
        }
    }

    @Test fun longFormulaWrapsBetweenItsPiecesInsideTheColumn() = assertWrapsInside(null)

    // Ячейка величины QC: текст по центру. Кусок формулы в начале строки не должен уезжать за край.
    @Test fun centeredLongFormulaWrapsInsideTheColumn() = assertWrapsInside(TextAlign.Center)

    @Test fun formulaPlaceMatchesItsBoxAtLargeSystemFont() {
        val laid = layOut("If \\(\\frac{a+b}{2} = 3\\)", 2000, fontScale = 2f)
        // Проверка имеет смысл, только если пересчёт sp в пиксели нелинейный.
        val linear = 40f * laid.density.density * laid.density.fontScale
        assertTrue("40 sp is ${with(laid.density) { 40.sp.toPx() }} px, linear $linear", with(laid.density) { 40.sp.toPx() } < linear - 1f)
        assertEquals(
            laid.placesPx.single(),
            laid.layout.placeholderRects
                .single()!!
                .width,
            1f,
        )
    }

    private fun assertDesignedLineHeight(style: @Composable () -> TextStyle) {
        val text = "$PROSE \\(x = 3\\), $PROSE"
        val laid = layOut(text, 300, style = style)
        val layout = laid.layout
        assertTrue("lines: ${layout.lineCount}", layout.lineCount > 5)
        // Средние строки абзаца — ровно расчётного интервала, с простой формулой или без.
        for (line in 1 until layout.lineCount - 1) {
            assertEquals("line $line", laid.lineHeightPx, layout.getLineBottom(line) - layout.getLineTop(line), 1f)
        }
    }

    @Test fun optionWithAFlatFormulaKeepsTheDesignedLineHeight() = assertDesignedLineHeight { Gp.type.opt }

    @Test fun explanationWithAFlatFormulaKeepsTheDesignedLineHeight() = assertDesignedLineHeight { Gp.type.explainBody }

    @Test fun fractionGetsALineTallEnoughForIt() {
        val text = "$PROSE \\(\\frac{a+b}{c+d}\\), $PROSE"
        val laid = layOut(text, 300, style = { Gp.type.explainBody })
        val layout = laid.layout
        val rect = layout.placeholderRects.single()!!
        val line = layout.getLineForVerticalPosition(rect.center.y)
        // Дробь целиком в своей строке: не налезает на соседние строки.
        assertTrue(
            "fraction $rect, line ${layout.getLineTop(line)}..${layout.getLineBottom(line)}",
            rect.top >= layout.getLineTop(line) - 0.5f,
        )
        assertTrue(
            "fraction $rect, line ${layout.getLineTop(line)}..${layout.getLineBottom(line)}",
            rect.bottom <= layout.getLineBottom(line) + 0.5f,
        )
    }

    /** Нарисованный бокс: альфа краски по строкам пикселей сверху вниз. */
    private class Ink(
        val rows: Array<FloatArray>,
    ) {
        val width get() = rows[0].size

        private fun inked(
            y: Int,
            from: Int,
            to: Int,
            alpha: Float = 0.5f,
        ) = (from until to).any { rows[y][it] > alpha }

        /** Строки с краской гуще alpha в столбцах from until to — от первой до последней; null — пусто. */
        fun rowsWithInk(
            from: Int,
            to: Int,
            alpha: Float = 0.5f,
        ): IntRange? {
            val inked = rows.indices.filter { inked(it, from, to, alpha) }
            return if (inked.isEmpty()) null else inked.first()..inked.last()
        }

        /** Пустые строки между верхней полосой краски (черта корня) и тем, что под ней, в столбцах from until to. */
        fun gapUnderTheTop(
            from: Int,
            to: Int,
        ): Int {
            var y = rows.indices.first { inked(it, from, to) }
            while (inked(y, from, to)) y++
            return (y until rows.size).first { inked(it, from, to) } - y
        }
    }

    /** Рисует бокс так, как его рисует место формулы: верх бокса — верх картинки, базовая линия — на ascent. */
    private fun MathBoxLayout.ink(): Ink {
        val w = ceil(width).toInt() + 1
        val h = ceil(ascent + descent).toInt() + 1
        val bitmap = ImageBitmap(w, h)
        CanvasDrawScope().draw(Density(1f), LayoutDirection.Ltr, Canvas(bitmap), Size(w.toFloat(), h.toFloat())) { draw(this, 0f, ascent) }
        val pixels = bitmap.toPixelMap()
        return Ink(Array(h) { y -> FloatArray(w) { x -> pixels[x, y].alpha } })
    }

    private companion object {
        const val CAPTURE_ATTEMPTS = 3
        const val EM = 20f
        const val BAR_EM = 30f // кегль, при котором сверялся веб: зазор между «2» и чертой там около 0,17 кегля
        const val NARROW = 136 // ячейка величины QC на телефоне при «Крупнее», px
        const val CENTERED = 70 // колонка, где (½ + ½ + ½) ложится по «½ +» в строку, px
        const val HALVES = "\\left(\\frac{1}{2}+\\frac{1}{2}+\\frac{1}{2}\\right)"
        const val LONG_GROUP = "\\left(1+\\frac{1}{2}+\\frac{1}{3}+\\frac{1}{4}\\right)^2"
        const val SCRIPT = 0.7f // .sup на вебе: font-size 0.7em
        const val PROSE = "Long words of a paragraph wrap here and there and keep wrapping across several lines of plain text,"
    }
}
