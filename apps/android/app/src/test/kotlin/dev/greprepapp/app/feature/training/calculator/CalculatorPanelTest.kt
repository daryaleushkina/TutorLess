package dev.greprepapp.app.feature.training.calculator

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.pressKey
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Клавиатура и диктор у панели калькулятора (обзоры 3б-2): что панель забирает себе, а что отпускает. */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-w411dp-h914dp-420dpi")
class CalculatorPanelTest {
    @get:Rule val compose = createAppComposeRule()

    private val reached = mutableListOf<Key>()
    private val pressed = mutableListOf<String>()

    private fun show(state: CalculatorState = CalculatorState()) {
        compose.setContent {
            GpTheme(darkTheme = false) {
                // Родитель — как TrainingKeyboard экрана: сюда доходит только то, что панель не забрала.
                Box(
                    Modifier.onKeyEvent { event ->
                        if (event.type == KeyEventType.KeyDown) reached += event.key
                        false
                    },
                ) {
                    CalculatorPanel(
                        CalculatorUi(open = true, state = state),
                        window = false,
                        onKey = { pressed += it },
                        onClose = {},
                        onCollapse = {},
                    )
                }
            }
        }
        compose.waitForIdle()
    }

    // Tab и «Назад» уходят системе (обход фокуса, закрыть калькулятор); буквы и цифры — калькулятору, не сессии.
    @Test fun tabAndBackPassTheRestStays() {
        show()
        compose.onNodeWithTag("calculator").performKeyInput {
            pressKey(Key.Tab)
            pressKey(Key.Back)
            pressKey(Key.A)
            pressKey(Key.Seven)
            pressKey(Key.Enter)
        }
        assertEquals(listOf(Key.Tab, Key.Back), reached)
        assertEquals(listOf("7", "="), pressed)
    }

    // Стрелки калькулятор оставляет себе (ходят фокусом по его клавишам): до сессии они не доходят и вопросы под ним не
    // листают. Сам переход фокуса — дело системы в режиме клавиатуры, в Robolectric его нет.
    @Test fun arrowsStayWithTheCalculator() {
        show()
        compose.onNodeWithTag("calculator").performKeyInput {
            pressKey(Key.DirectionDown)
            pressKey(Key.DirectionRight)
            pressKey(Key.DirectionLeft)
        }
        assertTrue(reached.isEmpty())
        assertTrue(pressed.isEmpty())
    }

    // Диктору — результат и ошибка, а следующее нажатие без них очищает объявление: тот же результат подряд прозвучит снова.
    @Test fun onlyResultsAndErrorsAreAnnounced() {
        var state by mutableStateOf(CalculatorState())
        compose.setContent {
            GpTheme(darkTheme = false) {
                CalculatorPanel(CalculatorUi(open = true, state = state), window = false, onKey = {}, onClose = {}, onCollapse = {})
            }
        }

        fun press(keys: String) {
            state = keys.map { it.toString() }.fold(state, ::pressCalculator)
            compose.waitForIdle()
        }

        fun announced() =
            compose
                .onNode(hasTestTag("calculator.announcement"))
                .fetchSemanticsNode()
                .config[SemanticsProperties.ContentDescription]
                .single()
        compose.waitForIdle()
        assertEquals("", announced())
        press("2+3")
        assertEquals("", announced())
        press("=")
        assertEquals("Результат: 5", announced())
        press("7")
        assertEquals("", announced())
        press("÷0=")
        assertEquals("На\u00a0ноль делить нельзя", announced())
    }
}
