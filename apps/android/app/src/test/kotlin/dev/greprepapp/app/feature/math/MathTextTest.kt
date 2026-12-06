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
        MathAwareText(text, Gp.type.qText, Gp.colors.text, english, Modifier.testTag("text"), marks = marks)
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

    @Test fun shortFormulasStayWholeAndLongOnesSplitAfterOperators() {
        assertEquals(1, chunks(parseMath("AB = 1")).size)
        val long = chunks(parseMath("\\frac{a+b}{2} + \\frac{c+d}{3} + \\frac{e+f}{4} = 10"))
        assertEquals(4, long.size)
        assertTrue(long.dropLast(1).all { (it.last() as MathLeaf).k == "op" })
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
}
