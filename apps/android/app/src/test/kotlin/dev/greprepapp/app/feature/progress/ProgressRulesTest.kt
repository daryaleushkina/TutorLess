package dev.greprepapp.app.feature.progress

import dev.greprepapp.api.models.AnswerCounts
import dev.greprepapp.api.models.CalendarDay
import dev.greprepapp.api.models.ProgressSection
import dev.greprepapp.api.models.ProgressWeek
import dev.greprepapp.api.models.QuestionType
import dev.greprepapp.api.models.Section
import dev.greprepapp.api.models.TrainingHistoryItem
import dev.greprepapp.api.models.TrainingMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.util.Locale

/** Те же случаи, что у веба (apps/web/src/screens/progress/progress.test.ts): цифры и подписи на платформах совпадают. */
@RunWith(RobolectricTestRunner::class)
class ProgressRulesTest {
    private val ru = Locale.forLanguageTag("ru")
    private val en = Locale.ENGLISH

    private fun section(
        correct: Int,
        total: Int,
        beforeCorrect: Int,
        beforeTotal: Int,
    ) = ProgressSection(Section.VERBAL, total, correct, AnswerCounts(beforeTotal, beforeCorrect), emptyList())

    private fun weeks(vararg points: Pair<Int, Int>?) =
        points.mapIndexed { index, point ->
            ProgressWeek(LocalDate.of(2026, 10, 12).plusWeeks(index.toLong()).toString(), point?.second ?: 0, point?.first ?: 0)
        }

    @Test
    fun `whole percents as on home, no answers is no number`() {
        assertEquals(29, ProgressRules.accuracyPercent(57, 200))
        assertEquals(74, ProgressRules.accuracyPercent(37, 50))
        assertNull(ProgressRules.accuracyPercent(0, 0))
    }

    @Test
    fun `delta is the difference of rounded accuracies both ways and zero`() {
        assertEquals(6, ProgressRules.sectionDelta(section(68, 100, 31, 50)))
        assertEquals(-3, ProgressRules.sectionDelta(section(2, 3, 7, 10)))
        assertEquals(0, ProgressRules.sectionDelta(section(7, 10, 7, 10)))
        // Две недели назад ответов не было — изменения нет.
        assertNull(ProgressRules.sectionDelta(section(5, 8, 0, 0)))
    }

    @Test
    fun `only sections with answers are shown`() {
        val essay = ProgressSection(Section.ESSAY, 0, 0, AnswerCounts(0, 0), emptyList())
        assertEquals(listOf(Section.VERBAL), ProgressRules.answeredSections(listOf(section(2, 3, 0, 0), essay)).map { it.section })
    }

    @Test
    fun `a week without answers is a gap, not zero`() {
        assertEquals(listOf(null, null, 50, 75), ProgressRules.weekPoints(weeks(null, null, 1 to 2, 3 to 4)))
    }

    @Test
    fun `ticks follow the data, at least three, inside 0 to 100`() {
        assertEquals(listOf(80, 70, 60, 50), ProgressRules.trendTicks(listOf(58, 74)))
        assertEquals(listOf(80, 70, 60), ProgressRules.trendTicks(listOf(68)))
        assertEquals(listOf(100, 90, 80), ProgressRules.trendTicks(listOf(100)))
        assertEquals(listOf(20, 10, 0), ProgressRules.trendTicks(listOf(0)))
        assertEquals(listOf(100, 75, 50, 25, 0), ProgressRules.trendTicks(listOf(0, 100)))
        assertEquals(listOf(80, 60, 40, 20, 0), ProgressRules.trendTicks(listOf(5, 62)))
        assertEquals(listOf(100, 50, 0), ProgressRules.trendTicks(emptyList()))
    }

    @Test
    fun `one week with answers is no trend`() {
        val single =
            listOf(
                ProgressSection(
                    Section.VERBAL,
                    10,
                    6,
                    AnswerCounts(0, 0),
                    weeks(
                        null,
                        null,
                        null,
                        null,
                        null,
                        null,
                        null,
                        6 to 10,
                    ),
                ),
            )
        assertFalse(ProgressRules.hasTrend(single))
        assertNull(ProgressRules.trendLayout(single, 300f, 100f))
    }

    @Test
    fun `segments only between neighbouring weeks, single week is a marker, last point is the end`() {
        val verbal =
            ProgressSection(
                Section.VERBAL,
                10,
                8,
                AnswerCounts(0, 0),
                weeks(
                    5 to 10,
                    null,
                    6 to 10,
                    null,
                    null,
                    7 to 10,
                    8 to 10,
                    8 to 10,
                ),
            )
        val quant = ProgressSection(Section.QUANT, 10, 7, AnswerCounts(0, 0), weeks(null, null, null, null, null, null, 3 to 4, 7 to 10))
        assertEquals(listOf(80, 70, 60, 50), ProgressRules.sectionTicks(listOf(verbal, quant)))
        val layout = ProgressRules.trendLayout(listOf(verbal, quant), 700f, 90f)!!
        assertEquals(listOf(0f, 100f, 200f, 300f, 400f, 500f, 600f, 700f), layout.x)
        assertEquals(listOf(80 to 0f, 70 to 30f, 60 to 60f, 50 to 90f), layout.ticks)
        val (v, q) = layout.series
        val p = ProgressRules::TrendPoint
        assertEquals(listOf(listOf(p(500f, 30f), p(600f, 0f), p(700f, 0f))), v.runs)
        assertEquals(listOf(p(0f, 90f), p(200f, 60f)), v.markers)
        assertEquals(p(700f, 0f), v.last)
        assertEquals(listOf(listOf(p(600f, 15f), p(700f, 30f))), q.runs)
        assertEquals(emptyList<ProgressRules.TrendPoint>(), q.markers)
        // Пока размер не измерен — геометрии нет.
        assertNull(ProgressRules.trendLayout(listOf(verbal), 0f, 100f))
    }

    @Test
    fun `week labels are short Monday dates`() {
        assertEquals("31 авг.", ProgressRules.weekDate("2026-08-31", ru))
        assertEquals("Oct 5", ProgressRules.weekDate("2026-10-05", en))
        assertEquals("not-a-date", ProgressRules.weekDate("not-a-date", en))
    }

    @Test
    fun `grid starts on Monday, December 2026 starts on Tuesday`() {
        val today = LocalDate.of(2026, 12, 4)
        val grid = ProgressRules.monthGrid(YearMonth.of(2026, 12), listOf(CalendarDay(1, 0), CalendarDay(3, 30), CalendarDay(4, 46)), today)
        assertEquals(6, grid.size)
        assertEquals(listOf(null, 1, 2, 3, 4, 5, 6), grid[0].map { it?.day })
        assertEquals(ProgressRules.MonthCell(1, 1, today = false, future = false), grid[0][1])
        assertEquals(ProgressRules.MonthCell(2, 0, today = false, future = false), grid[0][2])
        assertEquals(ProgressRules.MonthCell(3, 2, today = false, future = false), grid[0][3])
        assertEquals(ProgressRules.MonthCell(4, 3, today = true, future = false), grid[0][4])
        assertEquals(ProgressRules.MonthCell(5, 0, today = false, future = true), grid[0][5])
        assertEquals(listOf(28, 29, 30, 31, null, null, null), grid[4].map { it?.day })
        assertTrue(grid[5].all { it == null })
        // День длиннее суток (сессии на двух устройствах разом) — ответ сервера принимается.
        assertEquals(3, ProgressRules.monthGrid(YearMonth.of(2026, 12), listOf(CalendarDay(1, 1500)), today)[0][1]?.level)
    }

    @Test
    fun `a month starting on Sunday and a February from Monday`() {
        val today = LocalDate.of(2026, 12, 4)
        val november = ProgressRules.monthGrid(YearMonth.of(2026, 11), emptyList(), today)
        assertEquals(listOf(null, null, null, null, null, null, 1), november[0].map { it?.day })
        assertEquals(listOf(30, null, null, null, null, null, null), november[5].map { it?.day })
        assertTrue(november.flatten().filterNotNull().none { it.today || it.future })
        val february = ProgressRules.monthGrid(YearMonth.of(2027, 2), emptyList(), today)
        assertEquals(1, february[0][0]?.day)
        assertEquals(28, february[3][6]?.day)
        assertTrue(february.drop(4).flatten().all { it == null })
        assertTrue(february.flatten().filterNotNull().all { it.future })
    }

    @Test
    fun `day shade by minutes - under 15, 15 to 45 inclusive, over 45`() {
        assertEquals(listOf(1, 1, 2, 2, 3, 3), listOf(0, 14, 15, 45, 46, 1440).map(ProgressRules::practiceLevel))
    }

    @Test
    fun `arrows go back to the first answer month and forward to the current one`() {
        val m = { text: String -> YearMonth.parse(text) }
        assertEquals(true to false, ProgressRules.monthBounds(m("2026-12"), m("2026-12"), m("2026-10")))
        assertEquals(false to true, ProgressRules.monthBounds(m("2026-10"), m("2026-12"), m("2026-10")))
        assertEquals(true to true, ProgressRules.monthBounds(m("2026-11"), m("2026-12"), m("2026-10")))
        assertEquals(false to false, ProgressRules.monthBounds(m("2026-12"), m("2026-12"), null))
        assertEquals(true to true, ProgressRules.monthBounds(m("2026-01"), m("2026-12"), m("2025-12")))
        assertEquals(YearMonth.of(2026, 10), ProgressRules.parseMonth("2026-10"))
        assertNull(ProgressRules.parseMonth("октябрь"))
        assertNull(ProgressRules.parseMonth(null))
    }

    @Test
    fun `month title in the interface language, another year with the year`() {
        val current = YearMonth.of(2026, 12)
        assertEquals("Декабрь", ProgressRules.monthTitle(YearMonth.of(2026, 12), current, ru))
        assertEquals("Декабрь 2025 г.", ProgressRules.monthTitle(YearMonth.of(2025, 12), current, ru).replace(' ', ' '))
        assertEquals("November", ProgressRules.monthTitle(YearMonth.of(2026, 11), current, en))
    }

    @Test
    fun `weekdays from Monday and practice days in one phrase`() {
        assertEquals(listOf("Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"), ProgressRules.weekdays(ru).map { it.short })
        assertEquals(ProgressRules.Weekday("Mon", "Monday"), ProgressRules.weekdays(en)[0])
        assertEquals("1, 3 и 4 декабря", ProgressRules.practiceDates(YearMonth.of(2026, 12), listOf(1, 3, 4), ru))
        assertEquals("December 1, 3, and 4", ProgressRules.practiceDates(YearMonth.of(2026, 12), listOf(1, 3, 4), en))
    }

    private val zone = ZoneId.of("Europe/Moscow")

    private fun at(
        year: Int,
        month: Int,
        day: Int,
        hour: Int,
        minute: Int,
    ) = java.time.ZonedDateTime
        .of(year, month, day, hour, minute, 0, 0, zone)
        .toInstant()
        .toString()

    @Test
    fun `relative days compare local dates, not 24 hours`() {
        val today = LocalDate.of(2026, 12, 4)
        assertEquals(ProgressRules.RelativeDay.Today, ProgressRules.relativeDay(LocalDate.of(2026, 12, 4), today))
        assertEquals(ProgressRules.RelativeDay.Yesterday, ProgressRules.relativeDay(LocalDate.of(2026, 12, 3), today))
        assertNull(ProgressRules.relativeDay(LocalDate.of(2026, 12, 2), today))
        // Новый год: 31 декабря — вчера.
        assertEquals(ProgressRules.RelativeDay.Yesterday, ProgressRules.relativeDay(LocalDate.of(2026, 12, 31), LocalDate.of(2027, 1, 1)))
        assertEquals(LocalDate.of(2026, 12, 4), ProgressRules.localDate(at(2026, 12, 4, 0, 5), zone))
        assertNull(ProgressRules.localDate("вчера", zone))
    }

    @Test
    fun `long dates and times follow the language`() {
        val today = LocalDate.of(2026, 12, 4)
        assertEquals("2 октября", ProgressRules.longDate(LocalDate.of(2026, 10, 2), today, ru))
        assertEquals("December 30, 2025", ProgressRules.longDate(LocalDate.of(2025, 12, 30), today, en))
        assertEquals("31 декабря 2025 г.", ProgressRules.longDate(LocalDate.of(2025, 12, 31), today, ru).replace(' ', ' '))
        assertEquals("14:20", ProgressRules.historyTime(at(2026, 12, 4, 14, 20), zone, ru))
        assertEquals("9:05 AM", ProgressRules.historyTime(at(2026, 12, 4, 9, 5), zone, en).replace('\u00a0', ' '))
        assertEquals("", ProgressRules.historyTime("потом", zone, en))
    }

    private fun item(
        id: Int,
        startedAt: String,
    ) = TrainingHistoryItem(
        id = "00000000-0000-4000-8000-%012d".format(id),
        section = Section.VERBAL,
        questionTypes = setOf(QuestionType.TEXT_COMPLETION),
        mode = TrainingMode.PRACTICE,
        startedAt = startedAt,
        propertySize = 10,
        answered = 10,
        correct = 8,
        resumable = false,
        finishedAt = startedAt,
        durationSeconds = 720,
    )

    @Test
    fun `history days split at local midnight and keep a day torn by pages whole`() {
        val items =
            listOf(
                item(1, at(2026, 12, 4, 0, 0)),
                item(2, at(2026, 12, 3, 23, 59)),
                item(3, at(2026, 12, 3, 0, 1)),
                item(4, at(2026, 12, 2, 23, 59)),
                item(5, at(2025, 12, 31, 12, 0)),
            )
        val days = ProgressRules.historyDays(items, zone)
        assertEquals(
            listOf(
                LocalDate.of(2026, 12, 4),
                LocalDate.of(2026, 12, 3),
                LocalDate.of(2026, 12, 2),
                LocalDate.of(2025, 12, 31),
            ),
            days.map {
                it.date
            },
        )
        assertEquals(listOf(listOf(1), listOf(2, 3), listOf(4), listOf(5)), days.map { day -> day.items.map { it.id.takeLast(1).toInt() } })
        assertEquals(emptyList<ProgressRules.HistoryDay>(), ProgressRules.historyDays(emptyList(), zone))
    }

    @Test
    fun `filter keeps sections with questions in catalogue order and the chosen one`() {
        val sections = listOf(Section.VERBAL, Section.VERBAL, Section.QUANT)
        assertEquals(listOf(Section.VERBAL, Section.QUANT), ProgressRules.historyFilters(sections, null))
        assertEquals(listOf(Section.VERBAL, Section.QUANT), ProgressRules.historyFilters(sections, Section.QUANT))
        assertEquals(listOf(Section.VERBAL, Section.QUANT), ProgressRules.historyFilters(listOf(Section.VERBAL), Section.QUANT))
        assertEquals(emptyList<Section>(), ProgressRules.historyFilters(emptyList(), null))
        assertEquals(listOf(Section.ESSAY), ProgressRules.historyFilters(emptyList(), Section.ESSAY))
    }
}
