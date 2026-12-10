package dev.greprepapp.app.feature.essay

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.height
import dev.greprepapp.app.feature.essay.EssayViewModel.Content
import dev.greprepapp.app.feature.essay.EssayViewModel.UiState
import dev.greprepapp.app.testing.EssayFixtures
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.Gp
import dev.greprepapp.design.GpTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Duration

/**
 * Письмо (X9) на маленьком телефоне с открытой клавиатурой (окно ниже 420 dp), «Крупнее» и крупным системным шрифтом и
 * длинной темой: поле не сжимается меньше пяти строк, тема листается внутри своей карточки.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-w320dp-h400dp")
class EssayWritingLayoutTest {
    @get:Rule val compose = createAppComposeRule()

    @Test fun fieldKeepsFiveLinesAndALongTopicScrollsInItsCard() {
        val claim = (1..12).joinToString(" ") { "A long claim sentence number $it keeps going so the topic card grows tall." }
        val essay = EssayFixtures.writing.copy(claim = claim)
        var lineHeight = 0f
        compose.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, LARGE_SYSTEM_FONT)) {
                GpTheme(largeText = true) {
                    lineHeight =
                        with(LocalDensity.current) {
                            Gp.type.explainBody.lineHeight
                                .toDp()
                                .value
                        }
                    EssayContent(
                        UiState(Content.Writing(essay), quota = EssayFixtures.quota),
                        EssayTexts(body = EssayFixtures.body, words = countWords(EssayFixtures.body)),
                        EssayViewModel.Timer(Duration.ofMinutes(12)),
                        EssayActions(),
                    )
                }
            }
        }
        val field =
            compose
                .onNodeWithTag("essay.body")
                .getBoundsInRoot()
                .height.value
        assertTrue("поле $field dp при строке $lineHeight dp", field >= lineHeight * FIVE_LINES)
        compose.onNodeWithTag("essay.prompt.scroll").assert(SemanticsMatcher.keyIsDefined(SemanticsActions.ScrollBy))
    }

    private companion object {
        const val LARGE_SYSTEM_FONT = 1.3f
        const val FIVE_LINES = 5
    }
}
