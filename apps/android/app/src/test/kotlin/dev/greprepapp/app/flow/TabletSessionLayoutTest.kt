package dev.greprepapp.app.flow

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.test.onNodeWithTag
import dev.greprepapp.api.models.GivenAnswer
import dev.greprepapp.api.models.Question
import dev.greprepapp.app.feature.training.SessionActions
import dev.greprepapp.app.feature.training.SessionContent
import dev.greprepapp.app.feature.training.SessionViewModel
import dev.greprepapp.app.feature.training.emptyResponse
import dev.greprepapp.app.snapshots.TrainingScreens
import dev.greprepapp.app.testing.Fixtures
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import greprep.design.GpLayout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import dev.greprepapp.app.testing.NewQuestionFixtures as Q

/**
 * Две колонки тренировки на планшете (#115, решения Даши 15.12.2026): обычный вопрос слева с самого начала и не
 * сдвигается после «Проверить», разбор справа; рисунок слева, вопрос и разбор справа; кнопки справа по ширине подписей.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-w1280dp-h800dp-land-160dpi")
class TabletSessionLayoutTest {
    @get:Rule val compose = createAppComposeRule()

    private var answered by mutableStateOf(false)

    private fun show(question: Question) {
        compose.setContent {
            val answers =
                if (answered) {
                    listOf(
                        GivenAnswer(0, listOf(question.answer.first()), false, false, "2026-10-06T09:02:00Z", 30_000),
                    )
                } else {
                    emptyList()
                }
            val screen =
                SessionViewModel.Screen(
                    TrainingScreens.stored(question, answers = answers),
                    0,
                    emptyResponse(question),
                    null,
                    false,
                    false,
                    false,
                )
            GpTheme { SessionContent(SessionViewModel.UiState.Active(screen), SessionViewModel.RepeatState(), SessionActions()) }
        }
    }

    private fun bounds(tag: String) = compose.onNodeWithTag(tag, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot

    private fun assertInside(
        what: String,
        inner: Rect,
        outer: Rect,
    ) = assertTrue("$what $inner вне $outer", inner.left >= outer.left - 1f && inner.right <= outer.right + 1f)

    @Test fun aPlainQuestionStaysInTheLeftColumnFromTheStart() {
        show(Fixtures.mc)
        val prompt = bounds("question.prompt")
        assertInside("условие", prompt, bounds("question.left"))
        answered = true
        compose.waitForIdle()
        assertEquals(prompt.left, bounds("question.prompt").left, 0.5f)
        assertEquals(prompt.width, bounds("question.prompt").width, 0.5f)
        assertInside("разбор", bounds("explanation"), bounds("question.right"))
    }

    @Test fun aFigureSitsLeftOfTheQuestionAndItsExplanation() {
        show(Q.figureBar)
        assertInside("рисунок", bounds("figure"), bounds("question.left"))
        assertInside("условие", bounds("question.prompt"), bounds("question.right"))
        // Материал шире вопроса: 1,1 к 1, как у сайта.
        assertTrue(bounds("question.left").width > bounds("question.right").width)
        answered = true
        compose.waitForIdle()
        assertInside("разбор", bounds("explanation"), bounds("question.right"))
    }

    @Test fun actionsSitAtTheRightByTheirText() = assertActionsAtTheRight()

    // Между 900 и 1040 dp колонки уже sessionMax: поле панели — один раз, кнопки у края колонок (внешнее ревью).
    @Test
    @Config(qualifiers = "ru-w1000dp-h800dp-land-160dpi")
    fun actionsMeetTheColumnsEdgeOnANarrowerTablet() = assertActionsAtTheRight()

    private fun assertActionsAtTheRight() {
        show(Fixtures.mc)
        val screen = bounds("question.split")
        val check = bounds("question.check")
        val dontKnow = bounds("question.dontKnow")
        assertEquals("«Проверить» у правого края колонок", screen.right, check.right, 2f)
        assertTrue("«Не знаю» слева от «Проверить»", dontKnow.right <= check.left)
        assertTrue("кнопка по ширине подписи, а не на всю панель: ${check.width}", check.width < screen.width / 4)
    }

    // Разбор вопроса после итога (решение Даши 15.12.2026, после обзора интерфейса): шапка — в ширину колонок, как у
    // сессии, а кнопки — справа по ширине подписей, вровень с колонками; на экране один край, а не три.
    @Test fun reviewItemHeaderAndActionsMeetTheColumns() {
        compose.setContent { GpTheme { TrainingScreens.ReviewItem() } }
        val columns = bounds("reviewItem.split")
        // Шапка — поле sessionMax, колонки — ещё на gutter внутрь (при 160 dpi 1 dp = 1 px).
        val frame = columns.inflate(GpLayout.gutter.value)
        assertInside("шапка", bounds("reviewItem.close").copy(right = bounds("reviewItem.next").right), frame)
        val forward = bounds("reviewItem.forward")
        assertEquals("«Дальше» у правого края колонок", columns.right, forward.right, 2f)
        assertTrue("«Итог» слева от «Дальше»", bounds("reviewItem.summary").right <= forward.left)
        assertTrue("кнопка по ширине подписи: ${forward.width}", forward.width < columns.width / 4)
    }
}
