package dev.greprepapp.app.feature.math

import android.content.res.Configuration
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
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

    @Test fun brokenMarkupStaysReadableAsTyped() {
        compose.setContent { Sample("If \\(x > 1, then") }
        compose.onNodeWithTag("text").assertTextEquals("If \\(x > 1, then")
    }

    @Test fun brokenMarkupKeepsTheCallersFallbackStyle() {
        compose.setContent {
            GpTheme {
                MathAwareText(
                    "If \\(x > 1, then",
                    Gp.type.qText,
                    Gp.colors.text,
                    english = true,
                    tag = "text",
                    fallback = { AnnotatedString("legacy: $it") },
                )
            }
        }
        compose.onNodeWithTag("text").assertTextEquals("legacy: If \\(x > 1, then")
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

    private fun withLayouter(
        fontSize: Float,
        block: (MathLayouter) -> Unit,
    ) {
        compose.setContent {
            val measurer = rememberTextMeasurer()
            block(MathLayouter(measurer, Gp.type.qText.copy(fontSize = fontSize.sp), MathFamily, fontSize, Color.Black, 1f))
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
        var raise = 0f
        withLayouter(20f) { layouter ->
            val up = layouter.layout(parseMath("\\frac{2}{3}"), 0.7f)
            raise = supRaise(layouter.layout(parseMath("27")).ascent, up.ascent, up.descent, 20f) - up.descent
        }
        // Низ дробного показателя — над серединой строчных букв основания (27^{2/3}).
        assertTrue("bottom of the exponent above the baseline: $raise", raise >= 0.3f * 20f - 0.01f)
    }

    @Test fun exponentOverATallBaseRisesAboveIt() {
        var plain = 0f
        var tall = 0f
        var fractionAscent = 0f
        compose.setContent {
            val measurer = rememberTextMeasurer()
            val layouter = MathLayouter(measurer, Gp.type.qText.copy(fontSize = 20.sp), MathFamily, 20f, Color.Black, 1f)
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
        assertTrue("tall base: $tall, plain base: $plain", tall > 0f && fractionAscent > 0f)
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

    private companion object {
        const val PROSE = "Long words of a paragraph wrap here and there and keep wrapping across several lines of plain text,"
    }
}
