package dev.greprepapp.app.feature.math

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.Gp
import dev.greprepapp.design.GpTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * «Красивый» перенос в тренировке (#142, решение Даши 16.12.2026): последняя строка условия, варианта, вердикта и разбора —
 * не одно слово, как text-wrap: pretty у веба. LineBreak.Paragraph у Compose висячее слово не убирает (проверено на этих
 * же ширинах), поэтому пробел перед ним становится неразрывным. Ширина подбирается перебором: там, где обычный перенос
 * оставляет одно слово, «красивый» — нет; и с формулами тоже.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-w411dp-h914dp-420dpi")
class PrettyWrapTest {
    @get:Rule val compose = createAppComposeRule()

    private val widths = (200..400 step 6).toList()

    private fun lastLineWords(tag: String): Int {
        val layouts = mutableListOf<TextLayoutResult>()
        compose.onNodeWithTag(tag).performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
        val layout = layouts.single()
        if (layout.lineCount < 2) return 2
        val last = layout.lineCount - 1
        val line =
            layout.layoutInput.text.text
                .substring(layout.getLineStart(last), layout.getLineEnd(last))
        return line.trim().split(Regex("[ \u00a0]+")).count { it.isNotEmpty() }
    }

    private fun assertPretty(text: String) {
        compose.setContent {
            GpTheme {
                Column {
                    for (width in widths) {
                        for (pretty in listOf(false, true)) {
                            MathAwareText(
                                text,
                                Gp.type.qText,
                                Gp.colors.text,
                                english = true,
                                modifier = Modifier.width(width.dp),
                                tag = "w$width-$pretty",
                                pretty = pretty,
                            )
                        }
                    }
                }
            }
        }
        val plainOrphans = widths.filter { lastLineWords("w$it-false") == 1 }
        assertTrue("обычный перенос нигде не оставляет одно слово — проверка ничего не проверяет", plainOrphans.isNotEmpty())
        val prettyOrphans = widths.filter { lastLineWords("w$it-true") == 1 }
        assertTrue("висячее слово на ширинах $prettyOrphans", prettyOrphans.isEmpty())
    }

    @Test fun aPlainParagraphEndsWithMoreThanOneWord() =
        assertPretty("A ribbon 14 meters long is cut into 4 equal pieces. What is the length, in meters, of each piece?")

    // Внешнее ревью: формула, разбитая на два места, кончает абзац вторым местом (его текст — соединитель U+2060), а в
    // озвучке первого места есть пробелы. Связка не берёт пробел внутри места: иначе место резалось бы надвое, и Compose
    // рисовал бы кусок формулы дважды.
    @Test fun aFormulaSplitIntoPlacesKeepsItsPlacesWhole() {
        lateinit var measurer: TextMeasurer
        lateinit var style: TextStyle
        compose.setContent {
            GpTheme {
                measurer = rememberTextMeasurer()
                style = Gp.type.qText
            }
        }
        val text =
            buildAnnotatedString {
                append("The value is ")
                appendInlineContent("a", "x plus y")
                appendInlineContent("b", "\u2060")
            }
        val inline = "androidx.compose.foundation.text.inlineContent"

        fun places(of: AnnotatedString) = of.getStringAnnotations(inline, 0, of.length).map { it.start until it.end }
        val placeholder = Placeholder(120.sp, 20.sp, PlaceholderVerticalAlign.TextCenter)
        val ranges = places(text).map { AnnotatedString.Range(placeholder, it.first, it.last + 1) }
        var tried = 0
        compose.runOnIdle {
            for (width in 300..1600 step 10) {
                fun measure(of: AnnotatedString) =
                    measurer.measure(of, style, constraints = Constraints(maxWidth = width), placeholders = ranges)
                val layout = measure(text)
                // Только второе место в последней строке — ровно тот случай.
                if (layout.lineCount < 2 || layout.getLineStart(layout.lineCount - 1) != places(text)[1].first) continue
                tried++
                val result = text.withoutOrphan { measure(it) }
                assertEquals("места формулы на ширине $width", places(text), places(result))
            }
        }
        assertTrue("ни на одной ширине второе место не ушло в последнюю строку одно", tried > 0)
    }

    @Test fun aParagraphWithFormulasEndsWithMoreThanOneWord() =
        assertPretty("If \\(x = 3\\) and \\(y = 2x + 1\\), what is the value of \\(x + y\\) when both are doubled at once?")
}
