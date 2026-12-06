package dev.greprepapp.app.feature.math

import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.sp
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
}
