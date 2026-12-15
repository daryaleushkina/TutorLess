package dev.greprepapp.app.feature.training

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.pressKey
import androidx.compose.ui.unit.LayoutDirection
import dev.greprepapp.api.models.DataFigure
import dev.greprepapp.api.models.DataSeries
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import dev.greprepapp.app.testing.NewQuestionFixtures as Q

/** Карточка рисунка вне экрана сессии: пределы договора и то, что слышит диктор. */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-w411dp-h914dp-420dpi")
class DataFigureTest {
    @get:Rule val compose = createAppComposeRule()

    // Самый большой график по договору (100 категорий × 20 рядов, длинные числа, «Крупнее») шире, чем умеют Constraints
    // (около 262 тыс. px): он рисуется и листается, а не роняет экран (внешнее ревью).
    @Test fun theLargestContractChartIsDrawn() {
        val figure =
            Q.parcels.copy(
                categories = List(100) { "Category $it" },
                series = List(20) { s -> DataSeries("s$s", "Series $s", List(100) { -123456.789 - it - s }) },
            )
        compose.setContent { GpTheme(darkTheme = false, largeText = true) { DataFigureCard(figure) } }
        val chart = compose.onNodeWithTag("figure.chart").fetchSemanticsNode()
        assertTrue("ширина ${chart.size.width}", chart.size.width > 262_143)
        val scroll = compose.onNodeWithTag("figure.scroll").fetchSemanticsNode().config
        assertEquals(
            listOf("Данные рисунка «${figure.title}»: можно листать по горизонтали"),
            scroll.getOrNull(SemanticsProperties.ContentDescription),
        )
    }

    // Ячейка таблицы — один узел с текстом и координатами, заголовки — заголовками; рамка по ширине — без подписи прокрутки.
    @Test fun tableCellsCarryTheirPosition() {
        compose.setContent { GpTheme(darkTheme = false) { DataFigureCard(Q.parcelsTable) } }
        val cell = compose.onNode(hasText("24") and hasTestTag("figure.cell")).fetchSemanticsNode().config
        val position = cell[SemanticsProperties.CollectionItemInfo]
        assertEquals(listOf(2, 1), listOf(position.rowIndex, position.columnIndex))
        val header = compose.onNode(hasText("Tuesday") and hasTestTag("figure.cell")).fetchSemanticsNode().config
        assertTrue(header.contains(SemanticsProperties.Heading))
        val scroll = compose.onNodeWithTag("figure.scroll").fetchSemanticsNode().config
        assertEquals(null, scroll.getOrNull(SemanticsProperties.ContentDescription))
    }

    // График диктору не виден: узел графика — лист с описанием задания по-английски (язык в самом тексте, LocaleSpan).
    @Test fun theChartIsNamedByTheDescriptionInEnglish() {
        compose.setContent { GpTheme(darkTheme = false) { DataFigureCard(Q.parcels) } }
        val chart = compose.onNodeWithTag("figure.chart").fetchSemanticsNode()
        val text = chart.config[SemanticsProperties.Text].single()
        assertEquals(Q.parcels.description, text.text)
        assertEquals(
            English,
            text.spanStyles
                .single()
                .item.localeList,
        )
        assertTrue(chart.children.isEmpty())
        assertEquals(null, chart.config.getOrNull(SemanticsProperties.StateDescription))
    }

    // Рамку, которую есть куда листать, можно выбрать с клавиатуры и листать стрелками, как region у веба; стрелки не
    // уходят экрану (там они листают вопросы).
    @Test fun arrowsScrollAFocusedFrame() {
        compose.setContent { GpTheme(darkTheme = false, largeText = true) { DataFigureCard(Q.wideTable) } }
        val frame = compose.onNodeWithTag("figure.scroll")
        frame.performSemanticsAction(SemanticsActions.RequestFocus)
        frame.assertIsFocused()
        frame.performKeyInput { pressKey(Key.DirectionRight) }
        compose.waitForIdle()
        val range = frame.fetchSemanticsNode().config[SemanticsProperties.HorizontalScrollAxisRange]
        assertTrue("прокрутка ${range.value()}", range.value() > 0f)
        frame.performKeyInput { pressKey(Key.DirectionLeft) }
        compose.waitForIdle()
        assertEquals(0f, frame.fetchSemanticsNode().config[SemanticsProperties.HorizontalScrollAxisRange].value())
    }

    // #116: подписи строк не уезжают от чисел — первый столбец стоит у края рамки при любой прокрутке, остальные уходят под него.
    @Test fun theFirstTableColumnStaysWhileTheTableScrolls() = firstColumnStays(LayoutDirection.Ltr)

    // Английская таблица и в интерфейсе справа налево листается слева направо, первый столбец — у левого края (внешнее ревью).
    @Test fun theFirstTableColumnStaysInARightToLeftInterface() = firstColumnStays(LayoutDirection.Rtl)

    private fun firstColumnStays(direction: LayoutDirection) {
        compose.setContent {
            CompositionLocalProvider(LocalLayoutDirection provides direction) { GpTheme(darkTheme = false) { DataFigureCard(Q.wideTable) } }
        }

        fun left(text: String) =
            compose
                .onNode(hasText(text) and hasTestTag("figure.cell"))
                .fetchSemanticsNode()
                .positionInRoot.x // без обрезки рамкой: ушедшая за край ячейка сохраняет своё место
        val frame =
            compose
                .onNodeWithTag("figure.scroll")
                .fetchSemanticsNode()
                .positionInRoot.x
        val number = left("Depot 1 — weekly parcels")
        assertEquals(frame, left("Monday"), 0.5f)
        compose.onNodeWithTag("figure.scroll").performSemanticsAction(SemanticsActions.ScrollBy) { it(Float.MAX_VALUE, 0f) }
        compose.waitForIdle()
        val range = compose.onNodeWithTag("figure.scroll").fetchSemanticsNode().config[SemanticsProperties.HorizontalScrollAxisRange]
        assertTrue("прокрутка ${range.value()}", range.value() > 0f)
        assertEquals(frame, left("Monday"), 0.5f)
        assertEquals(frame, left("Day"), 0.5f)
        assertEquals(number - range.value(), left("Depot 1 — weekly parcels"), 0.5f)
    }

    // Длинные подписи строк не съедают узкую рамку: закреплённый столбец не шире её половины.
    @Test fun thePinnedColumnTakesAtMostHalfTheFrame() {
        val long = Q.wideTable.copy(categories = listOf("Synthetic category with a very long name that wraps", "B", "C"))
        compose.setContent { GpTheme(darkTheme = false) { DataFigureCard(long) } }
        val frame =
            compose
                .onNodeWithTag("figure.scroll")
                .fetchSemanticsNode()
                .boundsInRoot.width
        val cell =
            compose
                .onNode(hasText(long.categories[0]) and hasTestTag("figure.cell"))
                .fetchSemanticsNode()
                .boundsInRoot.width
        assertTrue("столбец $cell при рамке $frame", cell <= frame / 2 + 0.5f)
    }

    @Test fun malformedDataShowsTheDescription() {
        val broken = Q.parcels.copy(kind = DataFigure.Kind.LINE, series = listOf(DataSeries("s", "S", listOf(1.0))))
        compose.setContent { GpTheme(darkTheme = true) { DataFigureCard(broken) } }
        compose.onNodeWithTag("figure.unavailable").assertExists()
        compose.onNode(hasText(Q.parcels.description)).assertExists()
    }
}
