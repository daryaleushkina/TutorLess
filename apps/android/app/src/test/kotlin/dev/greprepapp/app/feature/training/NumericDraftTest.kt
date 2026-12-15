package dev.greprepapp.app.feature.training

import androidx.compose.ui.test.junit4.StateRestorationTester
import dev.greprepapp.api.models.NumericAnswer
import dev.greprepapp.app.testing.createAppComposeRule
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import dev.greprepapp.app.testing.NewQuestionFixtures as Q

/**
 * Черновик числа над развилкой раскладки (#115). rememberSaveable не сверяет свои входы при восстановлении, а после
 * выгрузки процесса модель открывает своё задание (человек мог листать прошлое): черновик другого задания в поля не
 * встаёт, они берутся из ответа (внешнее ревью).
 */
@RunWith(RobolectricTestRunner::class)
class NumericDraftTest {
    @get:Rule val compose = createAppComposeRule()

    private var question = Q.fraction
    private var response: Response = emptyResponse(Q.fraction)
    private lateinit var draft: NumericDraft

    private fun restored(change: () -> Unit) {
        val restorer = StateRestorationTester(compose)
        restorer.setContent { draft = rememberNumericDraft(question, response) }
        compose.runOnIdle { draft.numerator = "3" }
        change()
        restorer.emulateSavedInstanceStateRestore()
    }

    @Test fun theSameQuestionGetsItsDraftBack() {
        restored {}
        compose.runOnIdle { assertEquals("3", draft.numerator) }
    }

    @Test fun anotherQuestionTakesItsOwnResponseInsteadOfTheDraft() {
        restored {
            question = Q.fraction.copy(id = "00000000-0000-4000-8000-000000000099")
            response = Response.Numeric(NumericAnswer(numerator = "7", denominator = "9"))
        }
        compose.runOnIdle {
            assertEquals("7", draft.numerator)
            assertEquals("9", draft.denominator)
        }
    }
}
