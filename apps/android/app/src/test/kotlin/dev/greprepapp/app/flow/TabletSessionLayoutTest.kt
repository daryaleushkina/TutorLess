package dev.greprepapp.app.flow

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.WindowInfo
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.IntSize
import dev.greprepapp.api.models.DataSeries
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

    private fun show(question: Question) = compose.setContent { Session(question) }

    @Composable
    private fun Session(question: Question) {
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
        // Во главе своей колонки разбор — в линию с вердиктом слева, без отступа под вопросом (у сайта от 900 px
        // `.explanation` без отступов; обзор интерфейса 15.12.2026).
        assertEquals("разбор в линию с вердиктом", bounds("question.right").top, bounds("explanation").top, 0.5f)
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

    // Reading: правая колонка с вопросом листается своим состоянием, и «Проверить» поднимает её к вердикту, как у
    // остальных вопросов; текст слева остаётся на месте (внешнее ревью).
    @Test fun checkRaisesTheReadingQuestionColumnToTheVerdict() {
        val passage = Q.passage.copy(paragraphs = List(4) { Q.passage.paragraphs }.flatten())
        show(Q.rc.copy(prompt = List(14) { Q.rc.prompt }.joinToString(" "), passage = passage))
        compose.onNodeWithTag("question.right").performTouchInput { swipeUp() }
        compose.onNodeWithTag("question.left").performTouchInput { swipeUp() }
        val text = scroll("question.left")
        assertTrue("колонку вопроса прокрутили: ${scroll("question.right")}", scroll("question.right") > 0f)
        assertTrue("текст прокрутили: $text", text > 0f)
        answered = true
        compose.waitForIdle()
        assertEquals(0f, scroll("question.right"))
        assertEquals(text, scroll("question.left"))
    }

    private fun scroll(tag: String) =
        compose
            .onNodeWithTag(tag)
            .fetchSemanticsNode()
            .config[SemanticsProperties.VerticalScrollAxisRange]
            .value()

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

    // Окно пересекло 900 dp (поворот, многоконный режим) — экран пересоздаётся (configChanges держит только uiMode) уже в
    // другой ветке раскладки; всё, что человек успел, остаётся (внешнее ревью).
    private fun acrossTheBreakpoint(
        question: Question,
        before: () -> Unit,
        after: () -> Unit,
    ) {
        var width = 1280
        val restorer = StateRestorationTester(compose)
        restorer.setContent {
            val window = LocalWindowInfo.current
            val resized =
                object : WindowInfo by window {
                    override val containerSize: IntSize get() = IntSize(width, 800)
                }
            CompositionLocalProvider(LocalWindowInfo provides resized) { Session(question) }
        }
        compose.onNodeWithTag("question.left").assertExists()
        before()
        width = 600
        restorer.emulateSavedInstanceStateRestore()
        compose.onNodeWithTag("question.left").assertDoesNotExist()
        after()
    }

    // Недописанная дробь в модели — пустой ответ: её держит только черновик над развилкой.
    @Test fun aDraftFractionSurvivesTheWindowCrossingTheBreakpoint() =
        acrossTheBreakpoint(
            Q.fraction,
            { compose.onNodeWithTag("numeric.numerator").performTextInput("3") },
            { compose.onNodeWithTag("numeric.numerator").assertTextEquals("3", includeEditableText = true) },
        )

    @Test fun aQuestionKeepsItsScrollAcrossTheBreakpoint() =
        acrossTheBreakpoint(
            Fixtures.mc.copy(prompt = List(14) { Fixtures.mc.prompt }.joinToString(" ")),
            {
                compose.onNodeWithTag("question.left").performTouchInput { swipeUp() }
                assertTrue("колонку вопроса прокрутили: ${scroll("question.left")}", scroll("question.left") > 0f)
            },
            { assertTrue("вопрос там же, где читали: ${scroll("question")}", scroll("question") > 0f) },
        )

    // Десять столбцов: шесть с переносом заголовков (#133) в одноколоночной раскладке помещаются целиком — листать нечего.
    private val widest =
        Q.figureWide.copy(
            figure =
                Q.wideTable.copy(
                    series =
                        (0 until 10).map { i ->
                            DataSeries("s$i", "Depot ${i + 1} — weekly parcels", listOf(i * 5.0, 0.0, -i * 10.0))
                        },
                ),
        )

    @Test fun aFigureKeepsItsSideScrollAcrossTheBreakpoint() =
        acrossTheBreakpoint(
            widest,
            {
                compose.onNodeWithTag("figure.scroll").performSemanticsAction(SemanticsActions.ScrollBy) { it(Float.MAX_VALUE, 0f) }
                compose.waitForIdle()
                assertTrue("рисунок пролистали: ${sideScroll()}", sideScroll() > 0f)
            },
            { assertTrue("рисунок там же, где смотрели: ${sideScroll()}", sideScroll() > 0f) },
        )

    private fun sideScroll() =
        compose
            .onNodeWithTag("figure.scroll")
            .fetchSemanticsNode()
            .config[SemanticsProperties.HorizontalScrollAxisRange]
            .value()
}
