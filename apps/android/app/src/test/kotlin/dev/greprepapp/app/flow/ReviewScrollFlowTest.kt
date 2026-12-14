package dev.greprepapp.app.flow

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import dev.greprepapp.api.models.GivenAnswer
import dev.greprepapp.api.models.TrainingFinish
import dev.greprepapp.app.feature.training.ReviewContent
import dev.greprepapp.app.feature.training.ReviewViewModel
import dev.greprepapp.app.feature.training.TrainingRules
import dev.greprepapp.app.feature.training.revealReviewRow
import dev.greprepapp.app.snapshots.TrainingScreens
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import greprep.design.GpSize
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import dev.greprepapp.app.testing.NewQuestionFixtures as Q

/** Проверка геометрии без побочной прокрутки, которую вызывает переход фокуса в режим клавиатуры. */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-w1000dp-h800dp-land-mdpi-keyshidden-nokeys")
class ReviewScrollFlowTest {
    @get:Rule val compose = createAppComposeRule()

    @Test
    fun rowBelowTheViewportAppearsAtTheBottomInsteadOfTheTop() {
        lateinit var state: LazyListState
        lateinit var scope: CoroutineScope
        compose.setContent {
            state = rememberLazyListState()
            scope = rememberCoroutineScope()
            GpTheme {
                LazyColumn(state = state, modifier = Modifier.fillMaxSize().testTag("list")) {
                    items((0 until 40).toList(), key = { it }) { index ->
                        Text("Вопрос ${index + 1}", modifier = Modifier.fillMaxWidth().height(GpSize.opt).testTag("row.$index"))
                    }
                }
            }
        }
        compose.runOnIdle { scope.launch { revealReviewRow(state, 20, 40) } }
        compose.waitUntilAtLeastOneExists(hasTestTag("row.20"), 10_000)
        compose.waitForIdle()
        val viewport = compose.onNodeWithTag("list").fetchSemanticsNode().boundsInRoot
        val row = compose.onNodeWithTag("row.20").fetchSemanticsNode().boundsInRoot
        assertEquals(viewport.bottom, row.bottom, 1f)
    }

    // Рисунок выше окна списка: выбранная под ним строка остаётся на виду, а не уезжает вниз вслед за началом рисунка
    // (внешнее ревью 3б-2).
    @Test
    fun aRowUnderATallFigureStaysVisibleWhenSelected() {
        val tall =
            Q.parcelsTable.copy(
                categories =
                    List(20) {
                        "Day ${it + 1}"
                    },
                series = Q.parcelsTable.series.map { it.copy(propertyValues = List(20) { 1.0 }) },
            )
        val questions = List(3) { Q.figureTable.copy(id = "00000000-0000-4000-8000-0000000000a$it", figure = tall.copy(id = "tall-$it")) }
        val training =
            TrainingScreens.stored(
                *questions.toTypedArray(),
                answers = questions.indices.map { GivenAnswer(it, listOf("A"), false, false, "2026-10-06T09:02:00Z", 30_000) },
                finish = TrainingFinish("2026-10-06T09:04:00Z", false),
            )
        compose.setContent {
            GpTheme { ReviewContent(ReviewViewModel.UiState.Ready(training, TrainingRules.result(training)), onBack = {}, onOpen = {}) }
        }
        compose.onNodeWithTag("review.list").performScrollToNode(hasTestTag("review.item.2"))
        compose.onNodeWithTag("review.item.2").performClick()
        compose.waitForIdle()
        val viewport = compose.onNodeWithTag("review.list").fetchSemanticsNode().boundsInRoot
        val row = compose.onNodeWithTag("review.item.2").fetchSemanticsNode().boundsInRoot
        assertTrue("строка $row, окно $viewport", row.top >= viewport.top - 1f && row.bottom <= viewport.bottom + 1f)
    }
}
