package dev.greprepapp.app.feature.theory

import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollToNode
import dev.greprepapp.api.models.NumericAnswer
import dev.greprepapp.api.models.TheoryBlock
import dev.greprepapp.app.feature.theory.TheoryViewModel.Check
import dev.greprepapp.app.feature.theory.TheoryViewModel.Content
import dev.greprepapp.app.feature.theory.TheoryViewModel.UiState
import dev.greprepapp.app.feature.training.Response
import dev.greprepapp.app.testing.TheoryFixtures
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Мини-проверка теории без годного ключа (#47): ответ здесь никуда не сохраняется, поэтому вердикт не «Ответ сохранён —
 * проверить не удалось», как в тренировке, а «Проверить не удалось: у задания нет ключа» (#131, как у веба и Apple).
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-w411dp-h914dp-420dpi")
class TheoryCheckVerdictTest {
    @get:Rule val compose = createAppComposeRule()

    private val noKey = TheoryFixtures.fractionCheck.copy(id = "7e000000-0000-4000-8000-000000000014", numericAnswer = null)

    private fun show(english: Boolean) {
        val article =
            TheoryFixtures.geometry.copy(
                sections =
                    TheoryFixtures.geometry.sections.map {
                        it.copy(blocks = listOf(TheoryBlock(TheoryKind.CHECK, question = noKey)))
                    },
            )
        val answered = Check(Response.Numeric(NumericAnswer(numerator = "9", denominator = "15")), revealed = true)
        compose.setContent {
            GpTheme {
                TheoryContent(UiState(Content.Ready(article), english = english, checks = mapOf(noKey.id to answered)), TheoryActions())
            }
        }
        compose.onNodeWithTag("theory").performScrollToNode(hasTestTag("theory.check.${noKey.id}"))
    }

    private fun verdict() =
        compose.onNode(
            hasTestTag("explanation.verdict") and hasAnyAncestor(hasTestTag("theory.check.${noKey.id}")),
            useUnmergedTree = true,
        )

    @Test fun withoutAKeyTheCheckSaysItCouldNotCheckAndNotThatTheAnswerWasSaved() {
        show(english = false)
        verdict().assertTextEquals("Проверить не удалось: у задания нет ключа")
    }

    @Test fun inEnglishTooTheCheckDoesNotClaimTheAnswerWasSaved() {
        show(english = true)
        verdict().assertTextEquals("Couldn’t check: the question has no answer key")
    }
}
