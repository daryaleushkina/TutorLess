package dev.greprepapp.app.feature.progress

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.greprepapp.api.models.Section
import dev.greprepapp.api.models.TrainingHistoryItem
import dev.greprepapp.api.models.TrainingMode
import dev.greprepapp.app.R
import dev.greprepapp.app.feature.training.SegmentedChoice
import dev.greprepapp.app.feature.training.SessionViewModel
import dev.greprepapp.app.feature.training.StoredTraining
import dev.greprepapp.app.feature.training.TrainingProblem
import dev.greprepapp.app.feature.training.TrainingRules
import dev.greprepapp.app.feature.training.startProblemText
import dev.greprepapp.app.ui.EmptyState
import dev.greprepapp.app.ui.LoadingState
import dev.greprepapp.app.ui.NestedScreen
import dev.greprepapp.app.ui.label
import dev.greprepapp.design.Gp
import dev.greprepapp.design.GpPrimaryButton
import greprep.design.GpLayout
import greprep.design.GpOpacity
import greprep.design.GpSize
import greprep.design.GpSpace
import java.time.LocalDate

/**
 * «Вся история» (G7): тренировки по дням, фильтр по разделу, «Показать ещё». Строка ведёт туда же, куда на «Прогрессе».
 */
@Composable
fun HistoryScreen(
    onBack: () -> Unit,
    onTraining: (TrainingHistoryItem) -> Unit,
    modifier: Modifier = Modifier,
    viewModel: HistoryViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    DisposableEffect(viewModel) {
        viewModel.shown()
        onDispose { viewModel.left() }
    }
    OnMidnight(state.today, state.zone, viewModel::dayChanged)
    HistoryContent(
        state,
        onBack,
        onTraining,
        modifier,
        onSelect = viewModel::select,
        onMore = viewModel::loadMore,
        onRetry = viewModel::retry,
    )
}

@Composable
fun HistoryContent(
    state: HistoryViewModel.UiState,
    onBack: () -> Unit,
    onTraining: (TrainingHistoryItem) -> Unit,
    modifier: Modifier = Modifier,
    onSelect: (Section?) -> Unit = {},
    onMore: () -> Unit = {},
    onRetry: () -> Unit = {},
) {
    NestedScreen(stringResource(R.string.progress_history), onBack, modifier.testTag("history.screen")) { padding ->
        val items = state.items
        val offline = state.problem == TrainingProblem.Offline
        LazyColumn(
            contentPadding =
                PaddingValues(
                    start = if (Gp.isWide) GpLayout.gutterWide else GpLayout.gutter,
                    end = if (Gp.isWide) GpLayout.gutterWide else GpLayout.gutter,
                    top = padding.calculateTopPadding() + GpSpace.s10,
                    bottom = padding.calculateBottomPadding() + GpSpace.s24,
                ),
            verticalArrangement = Arrangement.spacedBy(GpSpace.s20),
            modifier =
                Modifier
                    .fillMaxSize()
                    .testTag("history.list"),
        ) {
            // Применённый фильтр видно всегда — даже без сети и после отказа: иначе его нельзя было бы снять.
            if (state.section != null || state.filters.size > 1) {
                item(key = "filter") {
                    val options = listOf<Section?>(null) + state.filters
                    val filterLabel = stringResource(R.string.progress_filter)
                    SegmentedChoice(
                        options = options.map { it?.label() ?: stringResource(R.string.progress_filter_all) },
                        selected = options.indexOf(state.section).coerceAtLeast(0),
                        onSelect = { onSelect(options[it]) },
                        // Группа с названием, как aria-label="Раздел" у веба: TalkBack называет, что выбирают.
                        modifier = Modifier.widthIn(max = GpLayout.contentMax).semantics { contentDescription = filterLabel },
                        tags = options.map { "history.filter.${it?.value ?: "all"}" },
                    )
                }
            }
            when {
                items != null && state.problem != null && !state.placeholder -> {
                    item(key = "stale") { StaleLine(offline) }
                }

                items == null && state.problem != null -> {
                    item(key = "problem") {
                        ProblemState(
                            offline = offline,
                            title = stringResource(R.string.progress_history_failed_title),
                            message =
                                stringResource(
                                    if (offline) R.string.progress_history_offline_message else R.string.home_failed_message,
                                ),
                            retrying = state.retrying || state.loading,
                            onRetry = onRetry,
                            modifier = Modifier.testTag("history.problem"),
                        )
                    }
                }

                items == null -> {
                    item(key = "loading") { HistorySkeleton() }
                }
            }
            // Новый фильтр грузится: прежние строки остаются приглушёнными и не открываются, диктор слышит загрузку.
            if (state.placeholder) {
                item(key = "placeholder") {
                    Text(
                        stringResource(R.string.progress_history_loading),
                        style = Gp.type.meta,
                        color = Gp.colors.text2,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("history.updating"),
                    )
                }
            }
            if (items != null && items.isEmpty() && !state.placeholder) {
                item(key = "empty") {
                    Text(
                        if (state.section != null) {
                            stringResource(R.string.progress_history_empty_section, state.section.label())
                        } else {
                            stringResource(R.string.progress_history_empty)
                        },
                        style = Gp.type.lead,
                        color = Gp.colors.text2,
                        modifier = Modifier.widthIn(max = GpLayout.textMax).testTag("history.empty"),
                    )
                }
            }
            if (!items.isNullOrEmpty()) {
                ProgressRules.historyDays(items, state.zone).forEach { day ->
                    item(key = "day.${day.date}") {
                        HistoryDay(
                            day,
                            state.today,
                            state.zone,
                            onTraining,
                            enabled = !state.placeholder,
                            modifier = if (state.placeholder) Modifier.alpha(GpOpacity.DISABLED) else Modifier,
                        )
                    }
                }
                if (state.next != null) item(key = "more") { MoreButton(state, onMore) }
            }
        }
    }
}

@Composable
private fun HistoryDay(
    day: ProgressRules.HistoryDay,
    today: LocalDate,
    zone: java.time.ZoneId,
    onTraining: (TrainingHistoryItem) -> Unit,
    enabled: Boolean,
    modifier: Modifier = Modifier,
) {
    val locale = interfaceLocale()
    val title =
        day.date
            ?.let {
                when (ProgressRules.relativeDay(it, today)) {
                    ProgressRules.RelativeDay.Today -> stringResource(R.string.progress_today)
                    ProgressRules.RelativeDay.Yesterday -> stringResource(R.string.progress_yesterday)
                    null -> ProgressRules.longDate(it, today, locale)
                }
            }.orEmpty()
    Column(modifier.widthIn(max = GpLayout.contentMax), verticalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
        Text(
            title,
            style = Gp.type.meta.copy(fontWeight = FontWeight.SemiBold),
            color = Gp.colors.text3,
            modifier = Modifier.semantics { heading() },
        )
        ProgressCard(padded = false) {
            day.items.forEachIndexed { index, item ->
                HistoryRow(item, historyRowMeta(item, zone), { onTraining(item) }, divider = index > 0, enabled = enabled)
            }
        }
    }
}

/** «Показать ещё»: загруженное остаётся; отказ — строка над кнопкой, кнопка повторяет. */
@Composable
private fun MoreButton(
    state: HistoryViewModel.UiState,
    onMore: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s8), horizontalAlignment = Alignment.Start) {
        state.moreProblem?.let {
            Text(
                stringResource(if (it == TrainingProblem.Offline) R.string.progress_more_offline else R.string.progress_more_failed),
                style = Gp.type.meta,
                color = Gp.colors.text2,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
        PillButton(
            text = stringResource(if (state.moreProblem != null) R.string.home_retry else R.string.progress_more),
            onClick = onMore,
            busy = state.loadingMore || state.placeholder,
            modifier = Modifier.testTag("history.more"),
        )
    }
}

@Composable
private fun HistorySkeleton() {
    val alpha = skeletonAlpha()
    val loading = stringResource(R.string.progress_history_loading)
    Column(
        Modifier.widthIn(max = GpLayout.contentMax).testTag("history.loading").clearAndSetSemantics {
            contentDescription = loading
            liveRegion = LiveRegionMode.Polite
        },
        verticalArrangement = Arrangement.spacedBy(GpSpace.s20),
    ) {
        listOf(2, 3).forEach { rows ->
            Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
                SkeletonBlock(alpha, Modifier.fillMaxWidth(SK_DAY).heightIn(min = GpSpace.s14))
                ProgressCard {
                    repeat(rows) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(GpSpace.s12)) {
                            SkeletonBlock(alpha, Modifier.size(GpSize.sectionMark))
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s6)) {
                                SkeletonBlock(alpha, Modifier.fillMaxWidth(SK_TITLE).heightIn(min = GpSpace.s16))
                                SkeletonBlock(alpha, Modifier.fillMaxWidth(SK_LINE).heightIn(min = GpSpace.s12))
                            }
                        }
                    }
                }
            }
        }
    }
}

private const val SK_DAY = 0.3f
private const val SK_TITLE = 0.4f
private const val SK_LINE = 0.68f

/** Откуда открыли G8: «Назад» и разбор вопроса возвращают туда же. */
@Composable
fun HistoryTrainingScreen(
    trainingId: String,
    onBack: () -> Unit,
    onSession: (String) -> Unit,
    onQuestion: (Int) -> Unit,
    onRepeatStarted: (String) -> Unit,
    modifier: Modifier = Modifier,
    viewModel: HistoryTrainingViewModel =
        hiltViewModel<HistoryTrainingViewModel, HistoryTrainingViewModel.Factory>(key = trainingId) { it.create(trainingId) },
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val repeat by viewModel.repeat.collectAsStateWithLifecycle()
    LaunchedEffect(state) {
        // Незаконченную открывает сессия (решение Даши 17.11.2026): продолжение или закрытие по лимиту.
        if (state == HistoryTrainingViewModel.UiState.Unfinished) onSession(trainingId)
    }
    LaunchedEffect(repeat.started) {
        repeat.started?.let {
            viewModel.consumeStarted()
            onRepeatStarted(it)
        }
    }
    HistoryTrainingContent(state, repeat, onBack, onQuestion, modifier, onRepeat = viewModel::repeatMistakes, onRetry = viewModel::retry)
}

@Composable
fun HistoryTrainingContent(
    state: HistoryTrainingViewModel.UiState,
    repeat: SessionViewModel.RepeatState,
    onBack: () -> Unit,
    onQuestion: (Int) -> Unit,
    modifier: Modifier = Modifier,
    onRepeat: () -> Unit = {},
    onRetry: () -> Unit = {},
) {
    val ready = state as? HistoryTrainingViewModel.UiState.Ready
    NestedScreen(
        title = ready?.let { historyTitle(it.training.session.section, it.training.session.questionTypes) }.orEmpty(),
        onBack = onBack,
        modifier = modifier.testTag("historyTraining.screen"),
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding)) {
            when (state) {
                // Тренировку могут тянуть с сервера: строка и объявление, как t.home.loading у веба.
                HistoryTrainingViewModel.UiState.Loading, HistoryTrainingViewModel.UiState.Unfinished -> {
                    LoadingState(
                        stringResource(R.string.progress_more_loading),
                        Modifier.testTag("historyTraining.loading").semantics {
                            liveRegion =
                                LiveRegionMode.Polite
                        },
                    )
                }

                HistoryTrainingViewModel.UiState.Missing -> {
                    EmptyState(
                        title = stringResource(R.string.training_missing_title),
                        message = stringResource(R.string.training_missing_message),
                        modifier = Modifier.testTag("historyTraining.missing"),
                    )
                }

                is HistoryTrainingViewModel.UiState.Failed -> {
                    val offline = state.problem == TrainingProblem.Offline
                    EmptyState(
                        title = stringResource(if (offline) R.string.home_offline_title else R.string.home_failed_title),
                        message = stringResource(if (offline) R.string.home_offline_message else R.string.home_failed_message),
                        icon = if (offline) R.drawable.ic_wifi_off else R.drawable.ic_error,
                        action = stringResource(R.string.home_retry),
                        actionBusy = state.retrying,
                        onAction = onRetry,
                        live = true,
                        modifier = Modifier.testTag("historyTraining.failed"),
                    )
                }

                is HistoryTrainingViewModel.UiState.Ready -> {
                    HistoryTraining(state, repeat, onQuestion, onRepeat)
                }
            }
        }
    }
}

private enum class Outcome { Correct, Wrong, Unanswered }

private fun outcome(
    training: StoredTraining,
    position: Int,
): Outcome {
    if (TrainingRules.isCorrect(training, position)) return Outcome.Correct
    val response = training.answer(position)?.response
    return if (response == null || response.isEmpty) Outcome.Unanswered else Outcome.Wrong
}

@Composable
private fun HistoryTraining(
    state: HistoryTrainingViewModel.UiState.Ready,
    repeat: SessionViewModel.RepeatState,
    onQuestion: (Int) -> Unit,
    onRepeat: () -> Unit,
) {
    val training = state.training
    val head: @Composable () -> Unit = { HistoryHead(state, repeat, onRepeat) }
    val questions: @Composable () -> Unit = { HistoryQuestions(training, onQuestion) }
    val gutter = if (Gp.isWide) GpLayout.gutterWide else GpLayout.gutter
    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = gutter, vertical = GpSpace.s10)
            .testTag("historyTraining.ready"),
    ) {
        if (Gp.isWide) {
            Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s28), modifier = Modifier.widthIn(max = wideColumnsMax)) {
                Column(Modifier.weight(1f)) { head() }
                Column(Modifier.weight(1f)) { questions() }
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s28), modifier = Modifier.widthIn(max = GpLayout.contentMax)) {
                head()
                questions()
            }
        }
        androidx.compose.foundation.layout
            .Spacer(Modifier.heightIn(min = GpSpace.s24))
    }
}

@Composable
private fun HistoryHead(
    state: HistoryTrainingViewModel.UiState.Ready,
    repeat: SessionViewModel.RepeatState,
    onRepeat: () -> Unit,
) {
    val colors = Gp.colors
    val training = state.training
    val session = training.session
    val result = TrainingRules.result(training)
    val minutes = TrainingRules.summaryMinutes(result.durationSeconds, null).first
    val meta =
        listOf(
            session.section.label(),
            historyWhen(session.startedAt, state.today, state.zone),
            stringResource(if (session.mode == TrainingMode.CHECK) R.string.mode_check else R.string.mode_practice),
            durationText(minutes),
        ).filter { it.isNotEmpty() }.joinToString(" · ")
    val request = TrainingRules.repeatRequest(training)
    Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s12)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
            Box(Modifier.size(GpSize.sectionMark).background(session.section.color(colors), CircleShape))
            Text(meta, style = Gp.type.meta, color = colors.text2, modifier = Modifier.testTag("historyTraining.meta"))
        }
        val score = pluralStringResource(R.plurals.progress_result, result.total, result.correct, result.total)
        // Счёт и подпись — по одной базовой линии, как у веба (align-items: baseline).
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s10),
            modifier =
                Modifier
                    .padding(
                        top = GpSpace.s4,
                    ).testTag("historyTraining.score")
                    .clearAndSetSemantics { contentDescription = score },
        ) {
            Text(
                result.correct.toString(),
                style = Gp.type.numXl.copy(fontFeatureSettings = "tnum"),
                color = session.section.ink(colors),
                modifier = Modifier.alignByBaseline(),
            )
            Text(
                pluralStringResource(R.plurals.summary_correct_of, result.total, result.total),
                style = Gp.type.lead,
                color = colors.text2,
                modifier = Modifier.alignByBaseline(),
            )
        }
        // Отметки по вопросам, как в итоге R15: галочка и крестик, а не только цвет («Правило двух цветов ответа»,
        // DESIGN.md); без ответа — пустой контур. Для глаза: TalkBack то же скажет список «Вопросы».
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s8),
            verticalArrangement = Arrangement.spacedBy(GpSpace.s8),
            modifier = Modifier.clearAndSetSemantics { },
        ) {
            session.items.forEach { item -> OutcomeMark(outcome(training, item.position), GpSpace.s28, GpSpace.s16, ring = true) }
        }
        ProgressCard(Modifier.padding(top = GpSpace.s8)) {
            CardTitle(stringResource(R.string.progress_topics))
            Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
                val locale = interfaceLocale()
                TrainingRules.topicScores(training).forEach { topic ->
                    val title = if (locale.language == "en") topic.title.en else topic.title.ru
                    val scoreText = stringResource(R.string.progress_topic_score, topic.correct, topic.total)
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
                        verticalAlignment = Alignment.Top,
                        modifier = Modifier.clearAndSetSemantics { contentDescription = "$title, $scoreText" },
                    ) {
                        Text(title, style = Gp.type.body, color = colors.text, modifier = Modifier.weight(1f))
                        Text(
                            scoreText,
                            style = Gp.type.body.copy(fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum"),
                            color = colors.text,
                        )
                    }
                }
            }
        }
        if (training.finish?.timedOut == true) Note(stringResource(R.string.summary_timed_out))
        when {
            // Ошибок нет — как в итоге R15: одна строка вместо кнопки.
            request == null && result.unanswered == 0 -> {
                Note(stringResource(R.string.summary_perfect))
            }

            request != null -> {
                Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s10), modifier = Modifier.padding(top = GpSpace.s4)) {
                    GpPrimaryButton(
                        text =
                            stringResource(
                                R.string.progress_repeat_mistakes,
                                pluralStringResource(R.plurals.questions_count, request.count, request.count),
                            ),
                        onClick = onRepeat,
                        busy = repeat.starting,
                        modifier = Modifier.fillMaxWidth().testTag("historyTraining.repeat"),
                    )
                    repeat.problem?.let { Note(startProblemText(it), live = true) }
                }
            }
        }
    }
}

@Composable
private fun Note(
    text: String,
    live: Boolean = false,
) {
    Text(
        text,
        style = Gp.type.meta,
        color = Gp.colors.text2,
        modifier = Modifier.semantics { if (live) liveRegion = LiveRegionMode.Polite },
    )
}

/**
 * Кружок исхода: галочка или крестик на мягком фоне. Без ответа — пустой контур в отметках (ring) и прочерк в списке
 * вопросов, как у веба.
 */
@Composable
private fun OutcomeMark(
    outcome: Outcome,
    size: androidx.compose.ui.unit.Dp,
    icon: androidx.compose.ui.unit.Dp,
    ring: Boolean = false,
) {
    val colors = Gp.colors
    val modifier =
        when (outcome) {
            Outcome.Correct -> {
                Modifier.background(colors.rightSoft, CircleShape)
            }

            Outcome.Wrong -> {
                Modifier.background(colors.wrongSoft, CircleShape)
            }

            Outcome.Unanswered -> {
                if (ring) {
                    Modifier.border(GpSize.hairline * 2, colors.text3, CircleShape)
                } else {
                    Modifier.background(colors.surface2, CircleShape)
                }
            }
        }
    Box(modifier.size(size), contentAlignment = Alignment.Center) {
        when (outcome) {
            Outcome.Correct -> {
                Icon(painterResource(R.drawable.ic_check), null, tint = colors.right, modifier = Modifier.size(icon))
            }

            Outcome.Wrong -> {
                Icon(painterResource(R.drawable.ic_close), null, tint = colors.wrong, modifier = Modifier.size(icon))
            }

            Outcome.Unanswered -> {
                if (!ring) {
                    Box(
                        Modifier.size(width = icon * DASH_WIDTH, height = GpSize.hairline * 2).background(colors.text3, CircleShape),
                    )
                }
            }
        }
    }
}

private const val DASH_WIDTH = 0.7f

@Composable
private fun HistoryQuestions(
    training: StoredTraining,
    onQuestion: (Int) -> Unit,
) {
    val colors = Gp.colors
    val locale = interfaceLocale()
    Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s10)) {
        CardTitle(stringResource(R.string.progress_questions))
        ProgressCard(padded = false) {
            training.session.items.forEachIndexed { index, item ->
                val state = outcome(training, item.position)
                val topic = if (locale.language == "en") item.question.topicTitle.en else item.question.topicTitle.ru
                // TalkBack — «Вопрос 3, неверно, Контраст»: номер и отметка видны глазу без слов.
                val description =
                    listOf(
                        stringResource(R.string.review_question, item.position + 1),
                        stringResource(
                            when (state) {
                                Outcome.Correct -> R.string.review_correct
                                Outcome.Wrong -> R.string.review_wrong
                                Outcome.Unanswered -> R.string.review_unanswered
                            },
                        ),
                        topic,
                    ).joinToString(", ")
                if (index >
                    0
                ) {
                    HorizontalDivider(
                        thickness = GpSize.hairline,
                        color = colors.line,
                        modifier = Modifier.padding(start = GpSpace.s20),
                    )
                }
                Row(
                    modifier =
                        Modifier
                            .testTag("historyTraining.question.${item.position}")
                            .fillMaxWidth()
                            .heightIn(min = GpSpace.s48 + GpSpace.s4)
                            .clickable(role = Role.Button) { onQuestion(item.position) }
                            .clearAndSetSemantics { contentDescription = description }
                            .padding(start = GpSpace.s20, end = GpSpace.s16, top = GpSpace.s8, bottom = GpSpace.s8),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
                ) {
                    Text(
                        (item.position + 1).toString(),
                        style = Gp.type.meta.copy(fontFeatureSettings = "tnum"),
                        color = colors.text3,
                        modifier = Modifier.widthIn(min = GpSpace.s24),
                    )
                    OutcomeMark(state, GpSpace.s24 + GpSpace.s2, GpSpace.s14)
                    Text(topic, style = Gp.type.body, color = colors.text, modifier = Modifier.weight(1f))
                    Icon(painterResource(R.drawable.ic_chevron_right), null, tint = colors.text3, modifier = Modifier.size(GpSize.iconSm))
                }
            }
        }
    }
}
