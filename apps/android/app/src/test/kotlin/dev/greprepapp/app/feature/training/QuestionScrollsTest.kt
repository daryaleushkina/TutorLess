package dev.greprepapp.app.feature.training

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.unit.dp
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Прокрутка колонок вопроса на планшете (#115): «Проверить» поднимает колонку вопроса к вердикту, а пересозданный экран
 * (размер шрифта, окно в многооконном режиме, клавиатура — configChanges держит только uiMode) оставляет разобранный
 * вопрос там, где его читали (обзор интерфейса 15.12.2026). Телефон прокрутку на «Проверить» не трогает.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-w1280dp-h800dp-land-160dpi")
class QuestionScrollsTest {
    @get:Rule val compose = createAppComposeRule()

    private var revealed by mutableStateOf(false)
    private lateinit var scrolls: QuestionScrolls

    private fun StateRestorationTester.show() =
        setContent {
            GpTheme {
                scrolls = rememberQuestionScrolls("q1", null, revealed)
                Column(Modifier.height(100.dp).verticalScroll(scrolls.question)) { Spacer(Modifier.height(1000.dp)) }
            }
        }

    @Test fun checkRaisesTheQuestionColumnToTheVerdict() {
        StateRestorationTester(compose).show()
        compose.runOnIdle { scrolls.question.dispatchRawDelta(300f) }
        compose.runOnIdle { assertEquals(300, scrolls.question.value) }
        revealed = true
        compose.runOnIdle { assertEquals(0, scrolls.question.value) }
    }

    @Test
    @Config(qualifiers = "ru-w411dp-h914dp-420dpi")
    fun checkKeepsThePhoneColumnWhereItWas() {
        StateRestorationTester(compose).show()
        compose.runOnIdle { scrolls.question.dispatchRawDelta(300f) }
        revealed = true
        compose.runOnIdle { assertEquals(300, scrolls.question.value) }
    }

    @Test fun aRecreatedScreenKeepsTheRevealedQuestionWhereItWasRead() {
        revealed = true
        val restorer = StateRestorationTester(compose)
        restorer.show()
        compose.runOnIdle { scrolls.question.dispatchRawDelta(300f) }
        restorer.emulateSavedInstanceStateRestore()
        compose.runOnIdle { assertEquals(300, scrolls.question.value) }
    }
}
