package dev.greprepapp.app.feature.training.calculator

import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import org.junit.Assert.assertEquals
import org.junit.Test

/** Место окна калькулятора на планшете — как moveTo и swapSide у веба (Calculator.tsx). */
class CalculatorWindowTest {
    // Экран 1000 × 800: шапка до 100, панель действий от 700; окно 300 × 400, поля по 16.
    private val area = IntRect(0, 100, 1000, 700)
    private val size = IntSize(300, 400)
    private val gutter = 16

    private fun place(
        desired: IntOffset? = null,
        field: IntRect? = null,
        avoid: Boolean = true,
    ) = placeCalculatorWindow(desired, size, area, gutter, field, avoid)

    @Test fun opensAtTheRightUnderTheHeaderAndStaysInside() {
        assertEquals(IntOffset(684, 116), place())
        // Дальше краёв не уходит ни при каком желании; выше шапки и ниже панели действий — тоже.
        assertEquals(IntOffset(16, 116), place(IntOffset(-500, -500)))
        assertEquals(IntOffset(684, 284), place(IntOffset(5000, 5000)))
    }

    @Test fun stepsAsideFromTheAnswerFieldInTheOrderOfTheWeb() {
        // Справа от поля есть место — туда.
        assertEquals(IntOffset(366, 116), place(IntOffset(100, 116), IntRect(50, 150, 350, 210)))
        // Справа нет, слева есть.
        assertEquals(IntOffset(334, 116), place(IntOffset(500, 116), IntRect(650, 150, 950, 210)))
        // Ни справа, ни слева — над полем, если хватает высоты.
        assertEquals(IntOffset(684, 184), place(IntOffset(684, 284), IntRect(20, 600, 990, 650)))
        // Нигде — под полем, но не ниже панели действий.
        assertEquals(IntOffset(684, 226), place(field = IntRect(20, 150, 990, 210)))
        // Перетаскиваемое окно встаёт, куда тянут, даже поверх поля.
        assertEquals(IntOffset(100, 116), place(IntOffset(100, 116), IntRect(50, 150, 350, 210), avoid = false))
        // Поле в стороне — окно не двигается.
        assertEquals(IntOffset(684, 116), place(field = IntRect(20, 150, 300, 210)))
    }

    @Test fun swapGoesToTheOtherSideAndRemembersIt() {
        val (left, sideLeft) = swapCalculatorSide(IntOffset(684, 200), size, area, gutter, null)
        assertEquals(IntOffset(16, 200) to CalculatorSide.Left, left to sideLeft)
        val (right, sideRight) = swapCalculatorSide(left, size, area, gutter, sideLeft)
        assertEquals(IntOffset(684, 200) to CalculatorSide.Right, right to sideRight)
        // После перетаскивания стороны нет: окно в левой половине уходит вправо.
        assertEquals(CalculatorSide.Right, swapCalculatorSide(IntOffset(100, 200), size, area, gutter, null).second)
        // Сторона помнится, даже если обход поля сдвинул «левое» окно в правую половину.
        assertEquals(CalculatorSide.Right, swapCalculatorSide(IntOffset(600, 200), size, area, gutter, CalculatorSide.Left).second)
    }
}
