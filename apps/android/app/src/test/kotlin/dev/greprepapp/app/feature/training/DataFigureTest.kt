package dev.greprepapp.app.feature.training

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pressKey
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import dev.greprepapp.api.models.DataFigure
import dev.greprepapp.api.models.DataSeries
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.app.testing.hasShownText
import dev.greprepapp.design.GpTheme
import greprep.design.GpLightColors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.math.abs
import dev.greprepapp.app.testing.NewQuestionFixtures as Q

/** Карточка рисунка вне экрана сессии: пределы договора и то, что слышит диктор. */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-w411dp-h914dp-420dpi")
class DataFigureTest {
    @get:Rule val compose = createAppComposeRule()

    // Короткие заголовки: столбцы уже предела 216 dp, и «Крупнее» меняет начала столбцов.
    private val growing =
        Q.wideTable.copy(series = (0 until 6).map { DataSeries("s$it", "Depot ${it + 1} parcels", listOf(it * 5.0, 0.0, -it * 10.0)) })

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
        val cell = compose.onNode(hasShownText("24") and hasTestTag("figure.cell")).fetchSemanticsNode().config
        val position = cell[SemanticsProperties.CollectionItemInfo]
        assertEquals(listOf(2, 1), listOf(position.rowIndex, position.columnIndex))
        val header = compose.onNode(hasShownText("Tuesday") and hasTestTag("figure.cell")).fetchSemanticsNode().config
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
                .onNode(hasShownText(text) and hasTestTag("figure.cell"))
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

    // #133 (решение Даши 16.12.2026, вариант C): у края рамки не бывает обрезанного столбца — «−10» читался как «−1».
    // Длинные заголовки чисел переносятся, столбцы данных одной ширины, окно — закреплённый столбец и целые столбцы.
    private fun tableCell(text: String) = compose.onNode(hasShownText(text) and hasTestTag("figure.cell")).fetchSemanticsNode()

    @Test fun tableDataColumnsShareOneWidthAndLongHeadersWrap() {
        // Ширина колонки сессии на телефоне: 411 dp минус поля 2 × 20.
        compose.setContent { GpTheme(darkTheme = false) { Box(Modifier.width(371.dp)) { DataFigureCard(Q.wideTable) } } }
        val widths = Q.wideTable.series.map { tableCell(it.label).size.width }
        assertEquals("ширины столбцов $widths", 1, widths.distinct().size)
        val header = tableCell(Q.wideTable.series[0].label).size.height
        assertTrue("заголовок $header в несколько строк", header > tableCell("Monday").size.height * 1.5f)
        // Заголовок переносится в 2–3 строки, а не держит столбец широким: на телефоне рядом с «Day» два столбца.
        val window = compose.onNodeWithTag("figure.scroll").fetchSemanticsNode().let { it.positionInRoot.x + it.size.width }
        val whole = Q.wideTable.series.count { tableCell(it.label).let { cell -> cell.positionInRoot.x + cell.size.width } <= window + 1f }
        assertTrue("целых столбцов в окне: $whole", whole >= 2)
    }

    @Test fun theTableWindowShowsOnlyWholeColumnsAtEveryStop() {
        compose.setContent { GpTheme(darkTheme = false) { DataFigureCard(Q.wideTable) } }
        val frame = compose.onNodeWithTag("figure.scroll")

        fun right() = frame.fetchSemanticsNode().let { it.positionInRoot.x + it.size.width }

        fun edges() = Q.wideTable.series.map { tableCell(it.label).let { cell -> cell.positionInRoot.x + cell.size.width } }
        // Столбцы растянуты поровну на всё место рядом с закреплённым: пустой полосы у края окна нет.
        val card = compose.onNodeWithTag("figure.frame").fetchSemanticsNode().let { it.positionInRoot.x + it.size.width }
        assertTrue("пустая полоса: окно ${right()}, рамка $card", card - right() < 2f)
        frame.performSemanticsAction(SemanticsActions.RequestFocus)
        repeat(Q.wideTable.series.size) { step ->
            compose.waitForIdle()
            assertTrue("шаг $step: край окна ${right()}, края столбцов ${edges()}", edges().any { abs(it - right()) < 1f })
            frame.performKeyInput { pressKey(Key.DirectionRight) }
        }
    }

    @Test fun aCaptionNamesTheColumnsBeyondTheEdgesForTheEyesOnly() {
        compose.setContent { GpTheme(darkTheme = false) { DataFigureCard(Q.wideTable) } }

        fun caption() =
            compose
                .onNodeWithTag("figure.more")
                .fetchSemanticsNode()
                .config

        fun text() = caption()[SemanticsProperties.Text].joinToString(" ")
        assertTrue("подпись «${text()}»", Regex("""ещё \d+[\s\u00a0]+столбц""").containsMatchIn(text()) && "слева" !in text())
        assertTrue("диктор читает таблицу, подпись ему не нужна", SemanticsProperties.HideFromAccessibility in caption())
        compose.onNodeWithTag("figure.scroll").performSemanticsAction(SemanticsActions.ScrollBy) { it(Float.MAX_VALUE, 0f) }
        compose.waitForIdle()
        assertTrue("подпись в конце «${text()}»", "слева" in text() && "ещё" !in text())
    }

    // Обзор интерфейса #133: заголовок числа переносится в 2–3 строки, не больше (решение Даши) — настоящий заголовок пакета
    // на телефоне уходил в четыре; и вся шапка стоит по низу: «Day» — вровень с последней строкой заголовков чисел.
    @Test fun aNumberHeaderTakesAtMostThreeLinesAndTheHeadSitsAtTheBottom() {
        val books =
            Q.wideTable.copy(
                series =
                    (0 until 4).map {
                        DataSeries(
                            "b$it",
                            "Books loaned in ${2020 + it} (thousands)",
                            listOf(100.0 + it, 101.0, 102.0),
                        )
                    },
            )
        compose.setContent { GpTheme(darkTheme = false) { Box(Modifier.width(360.dp)) { DataFigureCard(books) } } }

        fun layout(text: String): TextLayoutResult {
            val layouts = mutableListOf<TextLayoutResult>()
            compose.onNode(hasShownText(text) and hasTestTag("figure.cell")).performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
                it(layouts)
            }
            return layouts.single()
        }
        books.series.forEach { assertTrue("${it.label}: ${layout(it.label).lineCount} строк", layout(it.label).lineCount <= 3) }

        // Низ строки текста, а не ячейки: узлы текста в неслитом дереве, ячейки шапки одной высоты.
        fun textBottom(text: String) =
            compose
                .onNode(hasShownText(text) and !hasTestTag("figure.cell"), useUnmergedTree = true)
                .fetchSemanticsNode()
                .boundsInRoot.bottom
        assertEquals("низ «Day» против низа заголовка", textBottom(books.series[0].label), textBottom("Day"), 1f)
    }

    // Решение Даши 15.12.2026: прокрутка таблицы прилипает к началам столбцов — после броска, после стрелки и в крайнем
    // положении столбец встаёт ровно за закреплённым, а не наполовину под ним.
    @Test fun tableScrollingStopsAtColumnStarts() {
        compose.setContent { GpTheme(darkTheme = false) { DataFigureCard(Q.wideTable) } }

        fun cell(text: String) = compose.onNode(hasShownText(text) and hasTestTag("figure.cell")).fetchSemanticsNode()
        val pinnedRight = cell("Day").positionInRoot.x + cell("Day").size.width
        val headers = Q.wideTable.series.map { it.label }

        fun offset() =
            compose
                .onNodeWithTag("figure.scroll")
                .fetchSemanticsNode()
                .config[SemanticsProperties.HorizontalScrollAxisRange]
                .value()

        fun assertAligned(step: String) {
            compose.waitForIdle()
            assertTrue("$step: прокрутка ${offset()}", offset() > 0f)
            val starts = headers.map { cell(it).positionInRoot.x }
            assertTrue("$step: начала столбцов $starts, край закреплённого $pinnedRight", starts.any { abs(it - pinnedRight) < 1f })
        }
        val frame = compose.onNodeWithTag("figure.scroll")
        // Короткий медленный жест не дотягивает до середины столбца — прокрутка возвращается к началу.
        frame.performTouchInput { swipeLeft(startX = centerX, endX = centerX - width / 10, durationMillis = 600) }
        compose.waitForIdle()
        assertEquals(0f, offset())
        frame.performTouchInput { swipeLeft(startX = right - 1f, endX = left + width / 5, durationMillis = 600) }
        assertAligned("бросок")
        frame.performSemanticsAction(SemanticsActions.RequestFocus)
        frame.performKeyInput { pressKey(Key.DirectionRight) }
        assertAligned("стрелка")
        frame.performSemanticsAction(SemanticsActions.ScrollBy) { it(Float.MAX_VALUE, 0f) }
        assertAligned("конец")
    }

    // Внешнее ревью: TalkBack листает без броска, а новая раскладка («Крупнее») меняет начала столбцов — прокрутка всё
    // равно встаёт на начало столбца, после раскладки — на тот же столбец.
    @Test fun tableScrollingRealignsAfterAccessibilityScrollAndRelayout() {
        var large by mutableStateOf(false)
        compose.setContent { GpTheme(darkTheme = false, largeText = large) { DataFigureCard(growing) } }

        fun cell(text: String) = compose.onNode(hasShownText(text) and hasTestTag("figure.cell")).fetchSemanticsNode()

        fun pinnedRight() = cell("Day").positionInRoot.x + cell("Day").size.width
        val frame = compose.onNodeWithTag("figure.scroll")
        frame.performSemanticsAction(SemanticsActions.ScrollBy) { it(cell("Depot 1 parcels").size.width * 1.3f, 0f) }
        compose.waitForIdle()
        assertEquals(pinnedRight(), cell("Depot 2 parcels").positionInRoot.x, 1f)
        val before = cell("Depot 1 parcels").size.width
        large = true
        compose.waitForIdle()
        // Раскладка сменилась — начала столбцов другие. Ширина столбца — доля места рядом с закреплённым (#133), и с
        // «Крупнее» она может и уменьшиться: растёт закреплённый столбец.
        assertTrue("ширина столбца не изменилась: $before", cell("Depot 1 parcels").size.width != before)
        assertEquals(pinnedRight(), cell("Depot 2 parcels").positionInRoot.x, 1f)
    }

    // Внешнее ревью: TalkBack листает на ширину рамки, а рядом с закреплённым столбцом видна только её часть — столбцы не
    // перескакиваются, лист за листом видно каждый.
    @Test fun accessibilityPagesShowEveryColumn() {
        compose.setContent { GpTheme(darkTheme = false) { DataFigureCard(Q.wideTable) } }

        fun cell(text: String) = compose.onNode(hasShownText(text) and hasTestTag("figure.cell")).fetchSemanticsNode()
        val frame = compose.onNodeWithTag("figure.scroll")
        val width =
            frame
                .fetchSemanticsNode()
                .size.width
                .toFloat()
        val right = frame.fetchSemanticsNode().positionInRoot.x + width
        val seen = HashSet<String>()
        repeat(Q.wideTable.series.size + 1) {
            val pinnedRight = cell("Day").positionInRoot.x + cell("Day").size.width
            Q.wideTable.series.map { it.label }.filterTo(seen) {
                cell(it).positionInRoot.x >= pinnedRight - 1f &&
                    cell(it).positionInRoot.x + cell(it).size.width <= right + 1f
            }
            frame.performSemanticsAction(SemanticsActions.ScrollBy) { it(width, 0f) }
            compose.waitForIdle()
        }
        assertEquals(
            Q.wideTable.series
                .map { it.label }
                .toSet(),
            seen,
        )
    }

    // Внешнее ревью: в рамке уже двух наименьших столбцов закрепления нет — рядом с ним не поместилось бы ни одно число, а
    // крайнее положение было бы недостижимо. Таблица листается целиком, и конец виден.
    @Test fun aVeryNarrowTableScrollsWholeAndReachesItsEnd() {
        compose.setContent { GpTheme(darkTheme = false) { Box(Modifier.width(190.dp)) { DataFigureCard(Q.wideTable) } } }

        fun cell(text: String) = compose.onNode(hasShownText(text) and hasTestTag("figure.cell")).fetchSemanticsNode()
        val frame = compose.onNodeWithTag("figure.scroll")
        val monday = cell("Monday").positionInRoot.x
        frame.performSemanticsAction(SemanticsActions.ScrollBy) { it(Float.MAX_VALUE, 0f) }
        compose.waitForIdle()
        val range = frame.fetchSemanticsNode().config[SemanticsProperties.HorizontalScrollAxisRange]
        assertEquals(range.maxValue(), range.value())
        assertTrue(
            "подпись строки ушла вместе с таблицей: ${cell("Monday").positionInRoot.x}",
            cell("Monday").positionInRoot.x < monday - 1f,
        )
        val last = cell("−50")
        val right = frame.fetchSemanticsNode().positionInRoot.x + frame.fetchSemanticsNode().size.width
        assertTrue(
            "последнее число ${last.positionInRoot.x + last.size.width} за краем $right",
            last.positionInRoot.x + last.size.width <= right + 1f,
        )
    }

    // Любое число можно увидеть целиком: столбец не шире того, что видно рядом с закреплённым (внешнее ревью).
    @Test fun aNumberColumnFitsBesideThePinnedOne() {
        val long =
            Q.wideTable.copy(
                categories = listOf("Synthetic category with a very long name", "B", "C"),
                series = listOf(DataSeries("n", "N", listOf(9007199254740991.0, 1.0, 2.0)), DataSeries("m", "M", listOf(1.0, 2.0, 3.0))),
            )
        compose.setContent { GpTheme(darkTheme = false) { Box(Modifier.width(300.dp)) { DataFigureCard(long) } } }
        val frame =
            compose
                .onNodeWithTag("figure.scroll")
                .fetchSemanticsNode()
                .size.width
        val pinned =
            compose
                .onNode(hasShownText(long.categories[0]) and hasTestTag("figure.cell"))
                .fetchSemanticsNode()
                .size.width
        val number =
            compose
                .onNode(hasShownText("9007199254740991") and hasTestTag("figure.cell"))
                .fetchSemanticsNode()
                .size.width
        assertTrue("столбец $number при рамке $frame и закреплённом $pinned", number <= frame - pinned)
    }

    // До первого замера ScrollState считает, что листать есть куда; таблица, которая помещается, не мелькает тенью
    // в первом кадре (внешнее ревью).
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    @Test
    fun aFittingTableShowsNoShadowOnItsFirstFrame() {
        compose.mainClock.autoAdvance = false
        compose.setContent { GpTheme(darkTheme = false) { DataFigureCard(Q.parcelsTable) } }
        compose.mainClock.advanceTimeByFrame()
        val image = compose.onNodeWithTag("figure.scroll").captureToImage().toPixelMap()
        val surface = GpLightColors.surface
        val edge = image[image.width - 1, image.height / 2]
        assertEquals("край ${edge.toArgb().toUInt().toString(16)}", surface.toArgb(), edge.toArgb())
    }

    // Длинные подписи строк не съедают узкую рамку: закреплённый столбец не шире её половины.
    @Test fun thePinnedColumnTakesAtMostHalfTheFrame() {
        val long = Q.wideTable.copy(categories = listOf("Synthetic category with a very long name that wraps", "B", "C"))
        compose.setContent { GpTheme(darkTheme = false) { DataFigureCard(long) } }
        // Половина рамки, а не окна прокрутки: окно таблицы — целые столбцы (#133) и бывает уже рамки.
        val frame =
            compose
                .onNodeWithTag("figure.frame")
                .fetchSemanticsNode()
                .boundsInRoot.width
        val cell =
            compose
                .onNode(hasShownText(long.categories[0]) and hasTestTag("figure.cell"))
                .fetchSemanticsNode()
                .boundsInRoot.width
        assertTrue("столбец $cell при рамке $frame", cell <= frame / 2 + 0.5f)
    }

    @Test fun malformedDataShowsTheDescription() {
        val broken = Q.parcels.copy(kind = DataFigure.Kind.LINE, series = listOf(DataSeries("s", "S", listOf(1.0))))
        compose.setContent { GpTheme(darkTheme = true) { DataFigureCard(broken) } }
        compose.onNodeWithTag("figure.unavailable").assertExists()
        compose.onNode(hasShownText(Q.parcels.description)).assertExists()
    }
}
