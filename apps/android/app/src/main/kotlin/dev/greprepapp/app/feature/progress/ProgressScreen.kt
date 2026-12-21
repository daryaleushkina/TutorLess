package dev.greprepapp.app.feature.progress

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.font.FontWeight
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.greprepapp.api.models.Progress
import dev.greprepapp.api.models.ProgressSection
import dev.greprepapp.api.models.TrainingHistoryItem
import dev.greprepapp.api.models.WeakTopic
import dev.greprepapp.app.R
import dev.greprepapp.app.feature.training.TrainingProblem
import dev.greprepapp.app.feature.training.label
import dev.greprepapp.app.ui.label
import dev.greprepapp.design.Gp
import greprep.design.GpRadius
import greprep.design.GpSpace

/** Куда ведёт «Прогресс»: строки истории, «Вся история» и «Потренировать». */
class ProgressNavigation(
    /** Строка истории: законченная — тренировка из истории (G8), незаконченная — сессия. */
    val onTraining: (TrainingHistoryItem) -> Unit = {},
    val onHistory: () -> Unit = {},
    /** «Потренировать» слабую тему: конструктор с темой (решение Даши 04.12.2026). */
    val onPractice: (WeakTopic) -> Unit = {},
)

/**
 * Вкладка «Прогресс» (G1 в стиле B) внутри оболочки вкладки: заголовок и прокрутку даёт она. Свежие данные — при
 * каждом возвращении на вкладку: после тренировки цифры уже другие.
 */
@Composable
fun ProgressTab(
    navigation: ProgressNavigation,
    viewModel: ProgressViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    DisposableEffect(viewModel) {
        viewModel.shown()
        onDispose { viewModel.left() }
    }
    OnMidnight(state.today, state.zone) { viewModel.load(restart = true) }
    ProgressContent(state, navigation, onRetry = viewModel::retry, onMonth = viewModel::showMonth, onRetryMonth = viewModel::retryMonth)
}

@Composable
fun ProgressContent(
    state: ProgressViewModel.UiState,
    navigation: ProgressNavigation,
    modifier: Modifier = Modifier,
    onRetry: () -> Unit = {},
    onMonth: (Int) -> Unit = {},
    onRetryMonth: () -> Unit = {},
) {
    val offline = state.problem == TrainingProblem.Offline
    Box(modifier) { ProgressState(state, navigation, offline, onRetry, onMonth, onRetryMonth) }
}

@Composable
private fun ProgressState(
    state: ProgressViewModel.UiState,
    navigation: ProgressNavigation,
    offline: Boolean,
    onRetry: () -> Unit,
    onMonth: (Int) -> Unit,
    onRetryMonth: () -> Unit,
) {
    when {
        state.ready && state.empty -> {
            // Пустая вкладка — одна строка, без кнопок (решения Даши 12.10.2026 и 06.12.2026, G6): путь в тренировку —
            // соседняя вкладка.
            Text(
                stringResource(R.string.progress_empty_message),
                style = Gp.type.lead,
                color = Gp.colors.text2,
                modifier = Modifier.widthIn(max = greprep.design.GpLayout.textMax).testTag("progress.empty"),
            )
        }

        state.ready -> {
            Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s14)) {
                if (state.problem != null) StaleLine(offline)
                ProgressColumns(
                    left = { AccuracyCard(checkNotNull(state.progress)) },
                    right = {
                        state.progress?.weakTopic?.let { WeakTopicCard(it, navigation) }
                        val month = state.month
                        // Свой месяц, которого нет (сменились сутки, отказ), — отказ в карточке и повтор всего экрана.
                        val ownMonthProblem = if (month == null && state.calendar == null) state.problem else null
                        MonthCalendar(
                            month = month?.month ?: state.currentMonth,
                            current = state.currentMonth,
                            today = state.today,
                            calendar = if (month != null) month.calendar else state.calendar,
                            firstMonth = ProgressRules.parseMonth(month?.calendar?.firstMonth ?: state.calendar?.firstMonth),
                            moved = state.moved,
                            problem = month?.problem ?: ownMonthProblem,
                            retrying = month?.retrying == true || (ownMonthProblem != null && (state.retrying || state.loading)),
                            onMonth = onMonth,
                            onRetry = if (month != null) onRetryMonth else onRetry,
                        )
                        val history = state.history.orEmpty()
                        if (history.isNotEmpty()) HistoryCard(history, state, navigation)
                    },
                )
            }
        }

        state.problem != null -> {
            ProblemState(
                offline = offline,
                title = stringResource(R.string.progress_failed_title),
                message = stringResource(if (offline) R.string.progress_offline_message else R.string.home_failed_message),
                retrying = state.retrying || state.loading,
                onRetry = onRetry,
                modifier = Modifier.testTag("progress.problem"),
            )
        }

        else -> {
            ProgressSkeleton()
        }
    }
}

/**
 * Телефон — одна колонка, планшет — две, как на сайте (решение Даши 18.12.2026). Один FlowRow на обе ширины: каждая
 * колонка собирается в одном месте, и смена ширины окна не пересоздаёт карточки.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ProgressColumns(
    left: @Composable () -> Unit,
    right: @Composable () -> Unit,
) {
    val wide = Gp.isWide
    FlowRow(
        maxItemsInEachRow = if (wide) 2 else 1,
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s14),
        verticalArrangement = Arrangement.spacedBy(GpSpace.s14),
        modifier = if (wide) Modifier.widthIn(max = wideColumnsMax) else Modifier,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s14)) { left() }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s14)) { right() }
    }
}

@Composable
private fun AccuracyCard(progress: Progress) {
    val colors = Gp.colors
    val sections = ProgressRules.answeredSections(progress.sections)
    ProgressCard(Modifier.testTag("progress.accuracy")) {
        CardTitle(stringResource(R.string.progress_accuracy))
        // Два раздела в ряд, как на макете; разделов TOEFL больше — переносятся парами.
        sections.chunked(2).forEachIndexed { row, pair ->
            Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s12)) {
                pair.forEachIndexed { index, section -> SectionMetric(section, row * 2 + index, Modifier.weight(1f)) }
                if (pair.size == 1) Box(Modifier.weight(1f))
            }
        }
        AccuracyTrend(sections)
        sections.forEach { section ->
            val types = progress.types.filter { it.section == section.section }
            if (types.isEmpty()) return@forEach
            val name = section.section.label()
            Column(
                verticalArrangement = Arrangement.spacedBy(GpSpace.s10),
                modifier = Modifier.padding(top = GpSpace.s4),
            ) {
                Text(
                    stringResource(R.string.progress_section_types, name),
                    style = Gp.type.caption,
                    color = colors.text3,
                    modifier = Modifier.semantics { heading() },
                )
                types.forEach { type ->
                    val value = ProgressRules.accuracyPercent(type.correct, type.total) ?: 0
                    val percent = stringResource(R.string.progress_percent, value)
                    val label = type.questionType.label()
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(GpSpace.s10),
                        modifier =
                            Modifier.testTag("progress.type.${type.questionType.value}").clearAndSetSemantics {
                                contentDescription =
                                    "$label, $percent"
                            },
                    ) {
                        Text(label, style = Gp.type.meta, color = colors.text, modifier = Modifier.weight(1f))
                        Box(Modifier.width(GpSpace.s64 + GpSpace.s16).height(GpSpace.s6).background(colors.surface2, CircleShape)) {
                            Box(
                                Modifier
                                    .fillMaxHeight()
                                    .fillMaxWidth(
                                        value / PERCENT,
                                    ).background(section.section.color(colors), CircleShape),
                            )
                        }
                        Text(
                            percent,
                            style = Gp.type.meta.copy(fontWeight = FontWeight.Bold, fontFeatureSettings = "tnum"),
                            color = colors.text,
                            textAlign = androidx.compose.ui.text.style.TextAlign.End,
                            modifier = Modifier.widthIn(min = GpSpace.s40 + GpSpace.s4),
                        )
                    }
                }
            }
        }
    }
}

private const val PERCENT = 100f

@Composable
private fun SectionMetric(
    section: ProgressSection,
    series: Int,
    modifier: Modifier = Modifier,
) {
    val colors = Gp.colors
    val delta = ProgressRules.sectionDelta(section)
    val name = section.section.label()
    val percent = stringResource(R.string.progress_percent, ProgressRules.accuracyPercent(section.correct, section.total) ?: 0)
    val deltaText =
        delta?.let {
            when {
                it > 0 -> stringResource(R.string.progress_delta_up, it)
                it < 0 -> stringResource(R.string.progress_delta_down, -it)
                else -> stringResource(R.string.progress_delta_none)
            }
        }
    Column(
        modifier
            .testTag("progress.section.${section.section.value}")
            .clearAndSetSemantics { text = spoken(name to section.section.englishName(), percent to false, deltaText to false) },
        verticalArrangement = Arrangement.spacedBy(GpSpace.s2),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
            SeriesSwatch(series, section.section)
            Text(name, style = Gp.type.scoreLabel, color = colors.text2)
        }
        Text(
            percent,
            style = (if (Gp.isWide) Gp.type.numCompactWide else Gp.type.numCompact).copy(fontFeatureSettings = "tnum"),
            color = colors.text,
        )
        if (deltaText != null) {
            Text(
                deltaText,
                style = Gp.type.caption.copy(fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum"),
                color = if (delta > 0) colors.right else colors.text2,
            )
        }
    }
}

@Composable
private fun WeakTopicCard(
    topic: WeakTopic,
    navigation: ProgressNavigation,
) {
    val colors = Gp.colors
    val locale = interfaceLocale()
    val title = if (locale.language == "en") topic.title.en else topic.title.ru
    val heading = stringResource(R.string.progress_weakest, title)
    androidx.compose.material3.Surface(
        color = colors.surface,
        shape = RoundedCornerShape(GpRadius.l),
        border = androidx.compose.foundation.BorderStroke(greprep.design.GpSize.hairline, colors.line),
        modifier = Modifier.fillMaxWidth().testTag("progress.weak"),
    ) {
        FlowRow(
            modifier = Modifier.padding(start = GpSpace.s20, end = GpSpace.s16, top = GpSpace.s16, bottom = GpSpace.s16),
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
            verticalArrangement = Arrangement.spacedBy(GpSpace.s12),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f).widthIn(min = GpSpace.s64 * 2), verticalArrangement = Arrangement.spacedBy(GpSpace.s2)) {
                Text(heading, style = Gp.type.sectionName, color = colors.text, modifier = Modifier.semantics { heading() })
                Text(
                    stringResource(R.string.progress_weak_note, kotlin.math.floor(topic.accuracy).toInt()),
                    style = Gp.type.meta,
                    color = colors.text3,
                )
            }
            // TalkBack — «Потренировать, Причина и следствие»: видимое слово первым, тема — как aria-describedby у веба.
            val practice = stringResource(R.string.progress_practice)
            PillButton(
                practice,
                { navigation.onPractice(topic) },
                modifier = Modifier.testTag("progress.practice"),
                spokenText = "$practice, $title",
            )
        }
    }
}

@Composable
private fun HistoryCard(
    items: List<TrainingHistoryItem>,
    state: ProgressViewModel.UiState,
    navigation: ProgressNavigation,
) {
    ProgressCard(Modifier.testTag("progress.history"), padded = false) {
        CardTitle(
            stringResource(R.string.progress_history),
            Modifier.padding(start = GpSpace.s20, end = GpSpace.s20, top = GpSpace.s20, bottom = GpSpace.s6),
        )
        items.forEachIndexed { index, item ->
            HistoryRow(item, historyMeta(item, state.today, state.zone), { navigation.onTraining(item) }, divider = index > 0)
        }
        // Вход во всю историю G7 — тихая ссылка под строками, как в макете стиля B (решение Даши 05.12.2026).
        QuietLink(
            stringResource(R.string.progress_all_history),
            navigation.onHistory,
            Modifier.padding(start = GpSpace.s8, bottom = GpSpace.s8).testTag("progress.allHistory"),
        )
    }
}

/** Скелет — те же карточки, что у готового экрана: точность, месяц из шести недель и три строки истории. */
@Composable
private fun ProgressSkeleton() {
    val alpha = skeletonAlpha()
    val loading = stringResource(R.string.progress_loading)
    Box(
        Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("progress.loading").clearAndSetSemantics {
            contentDescription =
                loading
        },
    ) {
        ProgressColumns(
            left = {
                ProgressCard {
                    SkeletonBlock(alpha, Modifier.fillMaxWidth(SK_TITLE).height(GpSpace.s20))
                    Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s12)) {
                        repeat(2) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s6)) {
                                SkeletonBlock(alpha, Modifier.fillMaxWidth(SK_LINE).height(GpSpace.s14))
                                SkeletonBlock(alpha, Modifier.fillMaxWidth(SK_NUMBER).height(GpSpace.s32))
                            }
                        }
                    }
                    SkeletonBlock(alpha, Modifier.fillMaxWidth().height(GpSpace.s56 * 2), RoundedCornerShape(GpRadius.s))
                    repeat(3) { SkeletonBlock(alpha, Modifier.fillMaxWidth(SK_LINE).height(GpSpace.s14)) }
                }
            },
            right = {
                ProgressCard {
                    SkeletonBlock(alpha, Modifier.fillMaxWidth(SK_TITLE).height(GpSpace.s20))
                    Column(
                        verticalArrangement = Arrangement.spacedBy(GpSpace.s6),
                        modifier = Modifier.widthIn(max = greprep.design.GpLayout.textMax),
                    ) {
                        repeat(6) {
                            Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s6)) {
                                repeat(7) {
                                    SkeletonBlock(
                                        alpha,
                                        Modifier.weight(1f).height(GpSpace.s32),
                                        RoundedCornerShape(GpRadius.s / 2),
                                    )
                                }
                            }
                        }
                    }
                }
                ProgressCard {
                    SkeletonBlock(alpha, Modifier.fillMaxWidth(SK_TITLE).height(GpSpace.s20))
                    repeat(3) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(GpSpace.s12)) {
                            SkeletonBlock(alpha, Modifier.size(greprep.design.GpSize.sectionMark))
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s6)) {
                                SkeletonBlock(alpha, Modifier.fillMaxWidth(SK_TITLE).height(GpSpace.s16))
                                SkeletonBlock(alpha, Modifier.fillMaxWidth(SK_LINE).height(GpSpace.s12))
                            }
                        }
                    }
                }
            },
        )
    }
}

private const val SK_TITLE = 0.32f
private const val SK_LINE = 0.68f
private const val SK_NUMBER = 0.56f
