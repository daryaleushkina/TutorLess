package dev.greprepapp.app.feature.progress

import dev.greprepapp.api.models.CalendarDay
import dev.greprepapp.api.models.ProgressSection
import dev.greprepapp.api.models.ProgressWeek
import dev.greprepapp.api.models.Section
import dev.greprepapp.api.models.TrainingHistoryItem
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt

/*
 * «Прогресс» (G1), «Вся история» (G7) и тренировка из истории (G8): расчёты без Compose — их проверяют модульные тесты
 * (ProgressRulesTest). Те же правила, что у веба (apps/web/src/screens/progress/progress.ts), — цифры и подписи на
 * платформах совпадают.
 */
object ProgressRules {
    /** Точность в процентах — то же округление, что на главной; ответов нет — null. */
    fun accuracyPercent(
        correct: Int,
        total: Int,
    ): Int? = if (total > 0) (100.0 * correct / total).roundToInt() else null

    /** Разделы, где есть ответы: остальные на экране не показываются (решение Даши 04.12.2026). */
    fun answeredSections(sections: List<ProgressSection>): List<ProgressSection> = sections.filter { it.total > 0 }

    /**
     * «+N % за 2 недели» — насколько сдвинулось то же число, что на главной: разность округлённых точностей сейчас и
     * на «сейчас − 14 дней». Тогда ответов не было — изменения нет, а не «+68 %».
     */
    fun sectionDelta(section: ProgressSection): Int? {
        val now = accuracyPercent(section.correct, section.total)
        val before = accuracyPercent(section.before.correct, section.before.total)
        return if (now == null || before == null) null else now - before
    }

    /** Точка недели — точность за всё время на её конец; неделя без ответов — разрыв линии, а не ноль. */
    fun weekPoints(weeks: List<ProgressWeek>): List<Int?> = weeks.map { accuracyPercent(it.correct, it.total) }

    /**
     * Деления оси: самый мелкий шаг из 10, 20, 25, 50, при котором делений не больше пяти; минимум три, внутри 0–100.
     * Шкала берётся по данным, а не 0–100: иначе рост с 58 до 68 % был бы почти плоской линией. Сверху вниз.
     */
    fun trendTicks(values: List<Int>): List<Int> {
        val min = values.minOrNull() ?: return listOf(HIGH, HIGH / 2, 0)
        val max = values.max()
        for (step in TICK_STEPS) {
            var low = floor(min.toDouble() / step).toInt() * step
            var high = ceil(max.toDouble() / step).toInt() * step
            if (high - low < step * 2) {
                high = minOf(HIGH, low + step * 2)
                low = high - step * 2
            }
            if ((high - low) / step <= MAX_TICK_STEPS) return (0..(high - low) / step).map { high - it * step }
        }
        return listOf(HIGH, HIGH / 2, 0)
    }

    /** Тренд есть, когда хотя бы у одного раздела ответы есть в двух неделях: одна точка — ещё не линия. */
    fun hasTrend(sections: List<ProgressSection>): Boolean = sections.any { section -> section.weeks.count { it.total > 0 } >= 2 }

    /** Деления по всем линиям графика: у разделов общая шкала. */
    fun sectionTicks(sections: List<ProgressSection>): List<Int> = trendTicks(sections.flatMap { weekPoints(it.weeks).filterNotNull() })

    data class TrendPoint(
        val x: Float,
        val y: Float,
    )

    /** Линия раздела: отрезки между соседними неделями с ответами, одиночные недели — точкой, last — конец линии. */
    data class TrendSeries(
        val section: Section,
        val runs: List<List<TrendPoint>>,
        val markers: List<TrendPoint>,
        val last: TrendPoint?,
    )

    data class TrendLayout(
        val ticks: List<Pair<Int, Float>>,
        val x: List<Float>,
        val series: List<TrendSeries>,
    )

    /**
     * Геометрия графика в пикселях настоящего размера: у линий ровная толщина и пунктир при любой ширине. Отрезок —
     * только между соседними неделями с ответами; одиночная неделя — точка. Размер ещё не измерен или тренда нет — null.
     */
    fun trendLayout(
        sections: List<ProgressSection>,
        width: Float,
        height: Float,
    ): TrendLayout? {
        if (width <= 0f || height <= 0f || !hasTrend(sections)) return null
        val ticks = sectionTicks(sections)
        val high = ticks.first()
        val low = ticks.last()
        val count = sections.maxOf { it.weeks.size }
        val x = List(count) { index -> if (count == 1) width / 2 else index * width / (count - 1) }

        fun y(value: Int) = (high - value).toFloat() / (high - low) * height
        return TrendLayout(
            ticks = ticks.map { it to y(it) },
            x = x,
            series =
                sections.map { section ->
                    val values = weekPoints(section.weeks)
                    val runs = mutableListOf<MutableList<TrendPoint>>()
                    values.forEachIndexed { index, value ->
                        if (value == null) return@forEachIndexed
                        val point = TrendPoint(x[index], y(value))
                        if (index > 0 && values[index - 1] != null) runs.last() += point else runs += mutableListOf(point)
                    }
                    TrendSeries(
                        section = section.section,
                        runs = runs.filter { it.size > 1 },
                        markers = runs.filter { it.size == 1 }.map { it.first() },
                        last = runs.lastOrNull()?.lastOrNull(),
                    )
                },
        )
    }

    /** Назад — до месяца первого ответа (раньше листать нечего), вперёд — до текущего. */
    fun monthBounds(
        month: YearMonth,
        current: YearMonth,
        first: YearMonth?,
    ): Pair<Boolean, Boolean> = (first != null && month > first) to (month < current)

    /** Месяц из договора (ГГГГ-ММ); не по договору — null. */
    fun parseMonth(value: String?): YearMonth? =
        value?.let {
            try {
                YearMonth.parse(it)
            } catch (_: java.time.format.DateTimeParseException) {
                null
            }
        }

    /**
     * Оттенок по минутам дня (решение Даши 06.12.2026, как в макете G1): меньше 15 минут, от 15 до 45 включительно,
     * больше 45. День с ответами, но без учтённых минут (один ответ), — всё равно светлый оттенок, а не пустая клетка.
     */
    fun practiceLevel(minutes: Int): Int =
        when {
            minutes < LEVEL_SHORT -> 1
            minutes <= LEVEL_LONG -> 2
            else -> 3
        }

    /** Клетка месяца: level 0 — занятий не было. */
    data class MonthCell(
        val day: Int,
        val level: Int,
        val today: Boolean,
        val future: Boolean,
    )

    /**
     * Сетка месяца с понедельника: всегда шесть недель, чтобы высота карточки не прыгала при смене месяца. null —
     * клетка вне месяца. Пропуски не отмечаются: у дня без занятий нет своего состояния (PRODUCT.md, «Статистика»).
     */
    fun monthGrid(
        month: YearMonth,
        days: List<CalendarDay>,
        today: LocalDate,
    ): List<List<MonthCell?>> {
        val lead = month.atDay(1).dayOfWeek.value - 1
        val length = month.lengthOfMonth()
        val current = YearMonth.from(today)
        val practiced = days.associate { it.day to practiceLevel(it.minutes) }
        return List(WEEKS) { week ->
            List(DAYS_IN_WEEK) { weekday ->
                val day = week * DAYS_IN_WEEK + weekday - lead + 1
                if (day < 1 || day > length) {
                    null
                } else {
                    MonthCell(
                        day = day,
                        level = practiced[day] ?: 0,
                        today = month == current && day == today.dayOfMonth,
                        future = month > current || (month == current && day > today.dayOfMonth),
                    )
                }
            }
        }
    }

    private fun capitalize(
        text: String,
        locale: Locale,
    ) = text.replaceFirstChar { if (it.isLowerCase()) it.titlecase(locale) else it.toString() }

    /*
     * Даты — java.time с шаблонами двух языков приложения, а не скелеты ICU: в тестах на Robolectric статическая
     * инициализация DateTimePatternGenerator роняла JVM (SIGSEGV в полном прогоне гейта 21.12.2026). Тексты — как Intl у
     * веба, это проверяет ProgressRulesTest. «г.» отделено неразрывным пробелом, как у Intl.
     */
    private fun english(locale: Locale) = locale.language == ENGLISH

    private fun format(
        pattern: String,
        locale: Locale,
        date: LocalDate,
    ): String = DateTimeFormatter.ofPattern(pattern, locale).format(date)

    /** «Декабрь», а за другой год — «Декабрь 2025 г.»: месяц в именительном падеже, как заголовок (как Intl у веба). */
    fun monthTitle(
        month: YearMonth,
        current: YearMonth,
        locale: Locale,
    ): String {
        val pattern =
            when {
                month.year == current.year -> "LLLL"
                english(locale) -> "LLLL y"
                else -> "LLLL y'\u00A0г.'"
            }
        return capitalize(format(pattern, locale, month.atDay(1)), locale)
    }

    /** День недели с понедельника: короткий — в шапку сетки, полный — диктору. */
    data class Weekday(
        val short: String,
        val long: String,
    )

    fun weekdays(locale: Locale): List<Weekday> =
        DayOfWeek.entries.map { day ->
            Weekday(
                capitalize(day.getDisplayName(TextStyle.SHORT_STANDALONE, locale), locale),
                day.getDisplayName(TextStyle.FULL_STANDALONE, locale),
            )
        }

    /** «1, 3 и 4», “1, 3, and 4” — перечисление, как Intl.ListFormat (conjunction) у веба. */
    private fun conjunction(
        items: List<String>,
        locale: Locale,
    ): String {
        val and = if (english(locale)) "and" else "и"
        return when (items.size) {
            0 -> ""
            1 -> items.single()
            2 -> "${items[0]} $and ${items[1]}"
            else -> items.dropLast(1).joinToString(", ") + (if (english(locale)) ", " else " ") + "$and ${items.last()}"
        }
    }

    /** Дни с занятиями одной фразой: «1, 3 и 4 декабря», “December 1, 3, and 4” (месяц — в родительном, как у Intl). */
    fun practiceDates(
        month: YearMonth,
        days: List<Int>,
        locale: Locale,
    ): String {
        val list = conjunction(days.map(Int::toString), locale)
        val name = format("MMMM", locale, month.atDay(1))
        return if (english(locale)) "$name $list" else "$list $name"
    }

    /** Понедельник недели из договора (местная дата) — короткой датой: «31 авг.», “Aug 31”; не по договору — как есть. */
    fun weekDate(
        date: String,
        locale: Locale,
    ): String {
        val day =
            try {
                LocalDate.parse(date)
            } catch (_: java.time.format.DateTimeParseException) {
                return date
            }
        return format(if (english(locale)) "MMM d" else "d MMM", locale, day)
    }

    /** Когда началась тренировка: местный день устройства (историю делят по нему, а не по UTC). */
    fun localDate(
        iso: String,
        zone: ZoneId,
    ): LocalDate? =
        try {
            Instant.parse(iso).atZone(zone).toLocalDate()
        } catch (_: java.time.format.DateTimeParseException) {
            null
        }

    /** Сегодня или вчера по местным датам устройства, а не «меньше 24 часов назад»; иначе null. */
    enum class RelativeDay { Today, Yesterday }

    fun relativeDay(
        date: LocalDate,
        today: LocalDate,
    ): RelativeDay? =
        when (date) {
            today -> RelativeDay.Today
            today.minusDays(1) -> RelativeDay.Yesterday
            else -> null
        }

    /** «17 декабря», за другой год — «17 декабря 2025 г.». */
    fun longDate(
        date: LocalDate,
        today: LocalDate,
        locale: Locale,
    ): String {
        val sameYear = date.year == today.year
        val pattern =
            when {
                english(locale) -> if (sameYear) "MMMM d" else "MMMM d, y"
                else -> if (sameYear) "d MMMM" else "d MMMM y'\u00A0г.'"
            }
        return format(pattern, locale, date)
    }

    /** Время начала по часам устройства: «14:20», “2:20 PM” — 24 или 12 часов по языку, как Intl у веба. */
    fun historyTime(
        iso: String,
        zone: ZoneId,
        locale: Locale,
    ): String {
        val instant =
            try {
                Instant.parse(iso)
            } catch (_: java.time.format.DateTimeParseException) {
                return ""
            }
        return DateTimeFormatter.ofPattern(if (english(locale)) "h:mm a" else "HH:mm", locale).format(instant.atZone(zone))
    }

    /** Строки истории по местным дням; порядок сервера (новые сверху) сохраняется, день, разорванный страницами, — один. */
    data class HistoryDay(
        val date: LocalDate?,
        val items: List<TrainingHistoryItem>,
    )

    fun historyDays(
        items: List<TrainingHistoryItem>,
        zone: ZoneId,
    ): List<HistoryDay> {
        val days = LinkedHashMap<LocalDate?, MutableList<TrainingHistoryItem>>()
        items.forEach { days.getOrPut(localDate(it.startedAt, zone)) { mutableListOf() } += it }
        return days.map { (date, list) -> HistoryDay(date, list) }
    }

    /**
     * Фильтр истории — только разделы, где есть задания (решение Даши 05.12.2026). Выбранный раздел остаётся в списке,
     * даже если заданий в нём больше нет: иначе его нельзя было бы снять.
     */
    fun historyFilters(
        sections: List<Section>,
        current: Section?,
    ): List<Section> {
        val distinct = sections.distinct()
        return if (current != null && current !in distinct) distinct + current else distinct
    }

    private val TICK_STEPS = listOf(10, 20, 25, 50)
    private const val HIGH = 100
    private const val MAX_TICK_STEPS = 4
    private const val LEVEL_SHORT = 15
    private const val LEVEL_LONG = 45
    private const val WEEKS = 6
    private const val DAYS_IN_WEEK = 7
    private const val ENGLISH = "en"
}
