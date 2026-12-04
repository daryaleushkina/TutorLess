package dev.greprepapp.app.feature.training

import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onNodeWithTag
import dev.greprepapp.api.models.NumericAnswer
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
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

    @Test fun unansweredWithAKeyNamesItWithItsUnit() {
        verdict(NumericAnswer(number = "22.50"), Response.Options())
        compose.onNodeWithTag("explanation.verdict").assertTextEquals("Верный ответ — $22.50.")
    }
}
