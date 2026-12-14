package dev.greprepapp.app.snapshots

import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Калькулятор на низком экране (обзоры 3б-2): телефон в ландшафте шире 900 dp — окно, оно не выше места между шапкой и
 * «Проверить» и листается внутри; уже 900 dp — шторка не выше экрана без шапки вопроса.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "ru-w923dp-h411dp-land-420dpi")
class CalculatorLandscapeSnapshotTest(
    theme: String,
) : SnapshotBase(theme) {
    @Test fun window() = snap("landscape-b-calculator") { NewTrainingScreens.Screen("calculator") }

    @Config(qualifiers = "ru-w800dp-h360dp-land-420dpi")
    @Test
    fun sheet() = snap("landscape-b-calculator-sheet") { NewTrainingScreens.Screen("calculator") }

    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun themes() = listOf(arrayOf("light"), arrayOf("dark"))
    }
}
