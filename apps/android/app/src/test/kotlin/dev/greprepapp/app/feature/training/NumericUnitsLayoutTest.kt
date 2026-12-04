package dev.greprepapp.app.feature.training

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import dev.greprepapp.api.models.NumericEntry
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import greprep.design.GpLayout
import greprep.design.GpSize
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import dev.greprepapp.app.testing.NewQuestionFixtures as Q

/** #45: длинная единица (до 16 знаков по договору) не сжимает поле числа — подпись переносится сама. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-w320dp-h800dp-160dpi")
class NumericUnitsLayoutTest {
    @get:Rule val compose = createAppComposeRule()

    @Test fun longUnitKeepsTheFieldWide() = check(1f)

    @Test fun longUnitKeepsTheFieldWideAtDoubleFont() = check(2f)

    private fun check(fontScale: Float) {
        val question =
            Q.number.copy(
                numericEntry = NumericEntry(NumericEntry.Format.NUMBER, unitBefore = "$", unitAfter = "per square meter"),
            )
        compose.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                GpTheme {
                    Column(Modifier.fillMaxWidth().padding(horizontal = GpLayout.gutter)) {
                        NumericResponse(question, Response.Options(), revealed = false, onEdit = {})
                    }
                }
            }
        }
        val field = compose.onNodeWithTag("numeric.number").getUnclippedBoundsInRoot()
        val unit = compose.onNodeWithTag("numeric.unitAfter", useUnmergedTree = true).getUnclippedBoundsInRoot()
        val width = field.right - field.left
        assertTrue("Поле сжалось до $width при масштабе $fontScale", width >= GpSize.button * 2)
        assertTrue("Подпись вылезла за экран: ${unit.right}", unit.right <= 320.dp)
        // Пустая подпись тоже «внутри экрана»: её надо видеть хотя бы на слово.
        assertTrue("Подпись сжалась до ${unit.right - unit.left} при масштабе $fontScale", unit.right - unit.left >= 40.dp * fontScale)
    }
}
