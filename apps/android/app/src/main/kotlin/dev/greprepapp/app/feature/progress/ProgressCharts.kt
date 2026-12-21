package dev.greprepapp.app.feature.progress

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import dev.greprepapp.api.models.ProgressCalendar
import dev.greprepapp.api.models.ProgressSection
import dev.greprepapp.api.models.Section
import dev.greprepapp.app.R
import dev.greprepapp.app.ui.label
import dev.greprepapp.design.Gp
import greprep.design.GpLayout
import greprep.design.GpOpacity
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace
import java.time.LocalDate
import java.time.YearMonth

/**
 * Рисунок линии раздела: у каждой своя линия и маркер, чтобы линии различались не только цветом (как data-series веба):
 * сплошная с кругом, пунктир с квадратом, точки с ромбом, сплошная с полым кругом.
 */
private fun pathEffect(
    series: Int,
    dash: Float,
): PathEffect? =
    when (series) {
        1 -> PathEffect.dashPathEffect(floatArrayOf(dash, dash))
        2 -> PathEffect.dashPathEffect(floatArrayOf(0f, dash))
        else -> null
    }

private fun DrawScope.marker(
    series: Int,
    center: Offset,
    size: Float,
    color: Color,
    halo: Color,
    ring: Float,
) {
    val half = size / 2
    when (series) {
        1 -> {
            drawRect(halo, Offset(center.x - half - ring, center.y - half - ring), Size(size + ring * 2, size + ring * 2))
            drawRect(color, Offset(center.x - half, center.y - half), Size(size, size))
        }

        2 -> {
            rotate(DIAMOND_DEGREES, center) {
                drawRect(halo, Offset(center.x - half - ring, center.y - half - ring), Size(size + ring * 2, size + ring * 2))
                drawRect(color, Offset(center.x - half, center.y - half), Size(size, size))
            }
        }

        3 -> {
            drawCircle(halo, half + ring, center)
            drawCircle(color, half, center)
            drawCircle(halo, half - ring, center)
        }

        else -> {
            drawCircle(halo, half + ring, center)
            drawCircle(color, half, center)
        }
    }
}

private const val DIAMOND_DEGREES = 45f

/** Образец линии у числа раздела — легенда графика (как .progressSwatch веба). */
@Composable
fun SeriesSwatch(
    series: Int,
    section: Section,
    modifier: Modifier = Modifier,
) {
    val colors = Gp.colors
    val density = LocalDensity.current
    Canvas(modifier.width(GpSpace.s20).height(GpSize.sectionMark)) {
        val stroke = with(density) { GpSize.hairline.toPx() } * 2
        val color = section.color(colors)
        drawLine(
            color,
            Offset(0f, size.height / 2),
            Offset(size.width, size.height / 2),
            strokeWidth = stroke,
            pathEffect = pathEffect(series, with(density) { GpSpace.s4.toPx() }),
            cap = if (series == 2) StrokeCap.Round else StrokeCap.Butt,
        )
        marker(series, center, with(density) { GpSize.sectionMark.toPx() }, color, colors.surface, stroke)
    }
}

/**
 * Точность по неделям (нарастающий итог). Рисунок — для глаз; TalkBack читает те же значения одной подписью: неделя и
 * точность каждого раздела (как скрытая таблица у веба).
 */
@Composable
fun AccuracyTrend(
    sections: List<ProgressSection>,
    modifier: Modifier = Modifier,
) {
    if (!ProgressRules.hasTrend(sections)) return
    val colors = Gp.colors
    val type = Gp.type
    val locale = interfaceLocale()
    val ticks = ProgressRules.sectionTicks(sections)
    // Недели — по самому длинному разделу, как trendLayout: подписи и таблица для TalkBack не теряют последних недель.
    val weeks = sections.maxBy { it.weeks.size }.weeks
    val resources = LocalResources.current
    val percent = { value: Int -> resources.getString(R.string.progress_percent, value) }
    val noAnswers = stringResource(R.string.progress_no_answers)
    val sectionNames = sections.associate { it.section to it.section.label() }
    val weekOf = weeks.map { stringResource(R.string.progress_trend_week, ProgressRules.weekDate(it.start, locale)) }
    val caption = stringResource(R.string.progress_trend_caption)
    // Та же таблица, что глаз видит рисунком: неделя и точность каждого раздела; названия разделов — английским голосом.
    val description =
        androidx.compose.ui.text.buildAnnotatedString {
            append(caption)
            weeks.forEachIndexed { index, _ ->
                append(". ${weekOf[index]}: ")
                sections.forEachIndexed { i, section ->
                    if (i > 0) append(", ")
                    append(spoken(sectionNames[section.section] to section.section.englishName()))
                    val value = ProgressRules.weekPoints(section.weeks).getOrNull(index)
                    append(" ${value?.let(percent) ?: noAnswers}")
                }
            }
        }
    val lineHeight = with(LocalDensity.current) { type.caption.lineHeight.toDp() }
    Column(modifier.fillMaxWidth().testTag("progress.trend").clearAndSetSemantics { text = description }) {
        Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
            // Подписи делений по центру линий: колонка выше рисунка на строку и поднята на полстроки.
            Column(
                modifier = Modifier.height(PLOT_HEIGHT + lineHeight).offset(y = -lineHeight / 2),
                verticalArrangement = Arrangement.SpaceBetween,
                horizontalAlignment = Alignment.End,
            ) {
                ticks.forEach { Text(percent(it), style = type.caption, color = colors.text3, textAlign = TextAlign.End) }
            }
            // Рисунок и ось недель — в одной колонке: подписи недель стоят под первой и последней точкой (как у веба).
            Column(Modifier.weight(1f)) {
                Canvas(Modifier.fillMaxWidth().height(PLOT_HEIGHT).padding(horizontal = GpSpace.s6)) {
                    val layout = ProgressRules.trendLayout(sections, size.width, size.height) ?: return@Canvas
                    val hairline = GpSize.hairline.toPx()
                    layout.ticks.forEach { (_, y) -> drawLine(colors.line, Offset(0f, y), Offset(size.width, y), strokeWidth = hairline) }
                    val dash = GpSpace.s6.toPx()
                    layout.series.forEachIndexed { series, line ->
                        val color = line.section.color(colors)
                        line.runs.forEach { run ->
                            val path =
                                Path().apply {
                                    moveTo(run.first().x, run.first().y)
                                    run.drop(1).forEach { lineTo(it.x, it.y) }
                                }
                            drawPath(
                                path,
                                color,
                                style =
                                    Stroke(
                                        width = hairline * STROKE_HAIRLINES,
                                        cap = if (series == 1) StrokeCap.Butt else StrokeCap.Round,
                                        join = StrokeJoin.Round,
                                        pathEffect = pathEffect(series, dash),
                                    ),
                            )
                        }
                        // Последняя точка линии — всегда с маркером: так видно, где «сейчас».
                        (line.markers + listOfNotNull(line.last)).distinct().forEach { point ->
                            marker(series, Offset(point.x, point.y), GpSize.sectionMark.toPx(), color, colors.surface, hairline * 2)
                        }
                    }
                }

                Row(Modifier.fillMaxWidth().padding(top = GpSpace.s8), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(ProgressRules.weekDate(weeks.first().start, locale), style = type.caption, color = colors.text3)
                    Text(ProgressRules.weekDate(weeks.last().start, locale), style = type.caption, color = colors.text3)
                }
            }
        }
    }
}

private val PLOT_HEIGHT = GpSpace.s56 * 2
private const val STROKE_HAIRLINES = 2.5f

/**
 * Календарь месяца (G1): текущий приходит с экраном, прошлые — по стрелке назад до месяца первого ответа. День
 * отмечается по своим минутам квадратом цвета текста: чем дольше, тем темнее и больше (ступени 15 и 45 минут — решения
 * Даши 06.12.2026); размер нужен, чтобы ступень читалась без цвета. Пропуски не отмечаются.
 */
@Composable
fun MonthCalendar(
    month: YearMonth,
    current: YearMonth,
    today: LocalDate,
    calendar: ProgressCalendar?,
    firstMonth: YearMonth?,
    moved: Boolean,
    problem: dev.greprepapp.app.feature.training.TrainingProblem?,
    retrying: Boolean,
    onMonth: (Int) -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Gp.colors
    val type = Gp.type
    val locale = interfaceLocale()
    val title = ProgressRules.monthTitle(month, current, locale)
    val (previous, next) = ProgressRules.monthBounds(month, current, firstMonth)
    val summary =
        calendar
            ?.takeIf { it.days.isNotEmpty() }
            ?.let {
                listOfNotNull(
                    pluralStringResource(R.plurals.home_days, it.days.size, it.days.size),
                    it.minutes.takeIf { minutes -> minutes > 0 }?.let { minutes -> durationText(minutes) },
                ).joinToString(" · ")
            }.orEmpty()
    // TalkBack слышит и дни, и длительность — то же, что глаз видит по размеру и оттенку клетки (как у веба).
    val levels = listOf(R.string.progress_level_1, R.string.progress_level_2, R.string.progress_level_3).map { stringResource(it) }
    val noPractice = stringResource(R.string.progress_no_practice_days)
    // «Сегодня — 17 декабря»: глаз видит кольцо у клетки, TalkBack — эту часть фразы (как aria-current у веба).
    val todayNote =
        if (month ==
            current
        ) {
            "${stringResource(R.string.progress_today)} — ${ProgressRules.practiceDates(month, listOf(today.dayOfMonth), locale)}"
        } else {
            null
        }
    val days =
        when {
            calendar == null -> {
                title
            }

            calendar.days.isEmpty() -> {
                listOfNotNull(noPractice, todayNote).joinToString(". ")
            }

            else -> {
                val byLevel =
                    calendar.days
                        .groupBy { ProgressRules.practiceLevel(it.minutes) }
                        .toSortedMap()
                        .map { (level, entries) ->
                            "${levels[level - 1]} — ${ProgressRules.practiceDates(month, entries.map { it.day }, locale)}"
                        }
                listOfNotNull(stringResource(R.string.progress_practice_days, byLevel.joinToString("; ")), todayNote).joinToString(". ")
            }
        }
    ProgressCard(modifier.testTag("progress.calendar")) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.widthIn(max = GpLayout.textMax)) {
            // Смена месяца объявляется одной фразой — и месяц без занятий тоже («Ноябрь: Занятий в этом месяце не было»);
            // первый показ — нет: заголовок и так прочитан.
            val spoken = if (calendar != null) "$title: ${summary.ifEmpty { noPractice }}" else title
            Column(
                Modifier
                    .weight(1f)
                    .clearAndSetSemantics {
                        heading()
                        contentDescription = spoken
                        if (moved && calendar != null) liveRegion = LiveRegionMode.Polite
                    },
                verticalArrangement = Arrangement.spacedBy(GpSpace.s2),
            ) {
                Text(title, style = type.h3, color = colors.text, modifier = Modifier.testTag("progress.month"))
                Text(summary, style = type.caption, color = colors.text3, minLines = 1)
            }
            MonthButton(
                -1,
                previous,
                stringResource(R.string.progress_previous_month, ProgressRules.monthTitle(month.minusMonths(1), current, locale)),
                onMonth,
            )
            MonthButton(
                1,
                next,
                stringResource(R.string.progress_next_month, ProgressRules.monthTitle(month.plusMonths(1), current, locale)),
                onMonth,
            )
        }
        // Отказ месяца — сразу под шапкой: иначе он терялся под сеткой, а пустая сетка выглядела месяцем без занятий.
        if (problem != null && calendar == null) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
                modifier = Modifier.semantics(mergeDescendants = false) { liveRegion = LiveRegionMode.Polite },
            ) {
                val offline = problem == dev.greprepapp.app.feature.training.TrainingProblem.Offline
                Text(
                    stringResource(if (offline) R.string.progress_month_offline else R.string.progress_month_failed),
                    style = type.meta,
                    color = colors.text2,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (!offline) {
                    PillButton(
                        stringResource(R.string.home_retry),
                        onRetry,
                        busy = retrying,
                        modifier = Modifier.testTag("progress.month.retry"),
                    )
                }
            }
        }
        // Подпись оттенков (решение Даши 06.12.2026) — под итогом месяца; для TalkBack — фраза о днях ниже.
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
            verticalArrangement = Arrangement.spacedBy(GpSpace.s4),
            modifier = Modifier.clearAndSetSemantics { },
        ) {
            listOf(R.string.progress_legend_1, R.string.progress_legend_2, R.string.progress_legend_3).forEachIndexed { index, label ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(GpSpace.s6)) {
                    DayMark(index + 1, corner = GpRadius.s / 6, modifier = Modifier.size(GpSpace.s12))
                    Text(stringResource(label), style = type.caption, color = colors.text3)
                }
            }
        }
        val pulse = if (calendar == null && problem == null) skeletonAlpha() else 1f
        Column(
            Modifier
                .widthIn(max = GpLayout.textMax)
                .testTag("progress.month.grid")
                .clearAndSetSemantics { contentDescription = days },
            verticalArrangement = Arrangement.spacedBy(GpSpace.s6),
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s6)) {
                ProgressRules.weekdays(locale).forEach {
                    Text(
                        it.short,
                        style = type.caption.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.text3,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
            ProgressRules.monthGrid(month, calendar?.days.orEmpty(), today).forEach { week ->
                Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s6)) {
                    week.forEach { cell ->
                        Box(Modifier.weight(1f).aspectRatio(1f)) {
                            // Месяц не загрузился — прошедшие дни контуром, как будущие: «неизвестно», а не «не занимались».
                            if (cell !=
                                null
                            ) {
                                DayCell(
                                    cell,
                                    Modifier.fillMaxSize().alpha(if (cell.future) 1f else pulse),
                                    unknown =
                                        calendar == null && problem != null,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MonthButton(
    step: Int,
    enabled: Boolean,
    label: String,
    onMonth: (Int) -> Unit,
) {
    IconButton(
        onClick = { onMonth(step) },
        modifier =
            Modifier
                .semantics {
                    contentDescription = label
                    if (!enabled) disabled()
                }.testTag(if (step < 0) "progress.month.previous" else "progress.month.next"),
    ) {
        Icon(
            painterResource(R.drawable.ic_chevron_right),
            null,
            tint = Gp.colors.text2,
            modifier = Modifier.size(GpSize.iconSm).alpha(if (enabled) 1f else GpOpacity.DISABLED).rotate(if (step < 0) HALF_TURN else 0f),
        )
    }
}

private const val HALF_TURN = 180f

@Composable
private fun DayCell(
    cell: ProgressRules.MonthCell,
    modifier: Modifier = Modifier,
    unknown: Boolean = false,
) {
    val colors = Gp.colors
    val corner = GpRadius.s / 2
    val shape = RoundedCornerShape(corner)
    val ring = GpSize.hairline * 2
    // Сегодня — кольцо цвета текста с просветом (как aria-current у веба).
    val marked =
        if (cell.today) {
            modifier.border(ring, colors.text, RoundedCornerShape(corner + ring * 2)).padding(ring * 2)
        } else {
            modifier
        }
    when {
        cell.future || unknown -> Box(marked.border(GpSize.hairline, colors.line, shape))
        else -> DayMark(cell.level, corner, marked)
    }
}

/** Клетка дня с оттенком: фон surface2, квадрат внутри — больше и темнее с минутами. */
@Composable
private fun DayMark(
    level: Int,
    corner: androidx.compose.ui.unit.Dp,
    modifier: Modifier = Modifier,
) {
    val colors = Gp.colors
    val shape = RoundedCornerShape(corner)
    Box(modifier.background(colors.surface2, shape), contentAlignment = Alignment.Center) {
        val (fraction, color) =
            when (level) {
                1 -> LEVEL_1_SIZE to colors.text3
                2 -> LEVEL_2_SIZE to colors.text2
                3 -> 1f to colors.text
                else -> return@Box
            }
        Box(Modifier.fillMaxSize(fraction).background(color, shape))
    }
}

private const val LEVEL_1_SIZE = 0.4f
private const val LEVEL_2_SIZE = 0.7f

/** Кнопка-капсула на surface2 (как .progressAction и повтор в строке у веба). */
@Composable
fun PillButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    busy: Boolean = false,
    /** Что услышит TalkBack вместо видимой надписи (надпись первой, затем пояснение); null — надпись. */
    spokenText: String? = null,
) {
    androidx.compose.material3.Surface(
        onClick = onClick,
        enabled = !busy,
        shape = CircleShape,
        color = Gp.colors.surface2,
        contentColor = Gp.colors.text,
        modifier = modifier.semantics { if (busy) disabled() },
    ) {
        Box(
            Modifier
                .padding(horizontal = GpSpace.s16)
                .height(GpSize.tapTarget),
            contentAlignment = Alignment.Center,
        ) {
            val label = if (busy) stringResource(R.string.progress_more_loading) else text
            Text(
                label,
                style = Gp.type.action,
                color = Gp.colors.text,
                modifier = if (spokenText != null && !busy) Modifier.clearAndSetSemantics { contentDescription = spokenText } else Modifier,
            )
        }
    }
}
