package dev.greprepapp.app.feature.training

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import dev.greprepapp.api.models.NumericAnswer
import dev.greprepapp.app.testing.assertShownText
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import dev.greprepapp.app.testing.NewQuestionFixtures as Q

/** Вердикт разбора ввода числа без годного ключа (#47): ни «Неверно», ни пустого «Верный ответ — .». */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru")
class AnswerVerdictTest {
    @get:Rule val compose = createAppComposeRule()

    private fun verdict(
        key: NumericAnswer?,
        response: Response,
    ) {
        compose.setContent {
            GpTheme {
                AnswerVerdict(
                    Q.number.copy(numericAnswer = key),
                    RecordedAnswer(0, response, dontKnow = false, flagged = false, answeredAt = "2026-12-05T00:00:00Z", elapsedMs = 1000),
                    english = false,
                )
            }
        }
    }

    @Test fun unansweredWithoutAKeySaysNothingAboutTheKey() {
        verdict(null, Response.Options())
        compose.onNodeWithTag("explanation.verdict").assertTextEquals("без ответа")
    }

    @Test fun unansweredWithAWrongShapeKeySaysNothingAboutTheKey() {
        verdict(NumericAnswer(numerator = "1", denominator = "2"), Response.Options())
        compose.onNodeWithTag("explanation.verdict").assertTextEquals("без ответа")
    }

    // #134 (решение Даши 16.12.2026): у вердикта в несколько строк значок — по центру первой строки, рядом с «Неверно.»,
    // а не по центру всего блока (так у GOV.UK, GitHub Primer, Atlassian, Khan Academy).
    @Test fun theIconSitsByTheFirstLineOfALongVerdict() {
        compose.setContent {
            GpTheme {
                Box(Modifier.width(140.dp)) {
                    AnswerVerdict(
                        Q.number.copy(numericAnswer = NumericAnswer(number = "22.50")),
                        RecordedAnswer(
                            0,
                            Response.Options(),
                            dontKnow = false,
                            flagged = false,
                            answeredAt = "2026-12-05T00:00:00Z",
                            elapsedMs = 1000,
                        ),
                        english = false,
                    )
                }
            }
        }
        val layouts = mutableListOf<TextLayoutResult>()
        val text = compose.onNodeWithTag("explanation.verdict")
        text.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
        val layout = layouts.single()
        assertTrue("вердикт в несколько строк: ${layout.lineCount}", layout.lineCount > 1)
        val firstLine = text.fetchSemanticsNode().boundsInRoot.top + (layout.getLineTop(0) + layout.getLineBottom(0)) / 2
        val icon =
            compose
                .onNodeWithTag("explanation.verdictIcon")
                .fetchSemanticsNode()
                .boundsInRoot.center.y
        assertEquals("центр значка против центра первой строки", firstLine, icon, 1f)
    }

    @Test fun unansweredWithAKeyNamesItWithItsUnit() {
        verdict(NumericAnswer(number = "22.50"), Response.Options())
        compose.onNodeWithTag("explanation.verdict").assertShownText("Верный ответ — $22.50.")
    }
}
