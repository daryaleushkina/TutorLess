package dev.greprepapp.app.feature.math

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.Gp
import dev.greprepapp.design.GpTheme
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
        return line.trim().split(Regex("[  ]+")).count { it.isNotEmpty() }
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

    @Test fun aParagraphWithFormulasEndsWithMoreThanOneWord() =
        assertPretty("If \\(x = 3\\) and \\(y = 2x + 1\\), what is the value of \\(x + y\\) when both are doubled at once?")
}
