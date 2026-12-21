package dev.greprepapp.app.feature.training

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.greprepapp.api.models.QuestionReport
import dev.greprepapp.api.models.QuestionType
import dev.greprepapp.app.R
import dev.greprepapp.app.feature.theory.TheoryLinks
import dev.greprepapp.app.ui.EmptyState
import dev.greprepapp.app.ui.NestedScreen
import dev.greprepapp.app.ui.StatusLine
import dev.greprepapp.app.ui.label
import dev.greprepapp.design.Gp
import dev.greprepapp.design.GpPrimaryButton
import dev.greprepapp.design.StudySection
import greprep.design.GpLayout
import greprep.design.GpSize
import greprep.design.GpSpace
import kotlinx.coroutines.flow.first

/** Разбор всей тренировки (макет R16): все вопросы или только ошибки; вопрос открывается с разбором. */
@Composable
fun ReviewScreen(
    trainingId: String,
    onBack: () -> Unit,
    onOpen: (Int) -> Unit,
    modifier: Modifier = Modifier,
    onReport: (ReportTarget) -> Unit = {},
    onOpenPositions: ((Int, List<Int>) -> Unit)? = null,
    onTopicStarted: (String) -> Unit = {},
    onTheory: (String) -> Unit = {},
    viewModel: ReviewViewModel =
        hiltViewModel<ReviewViewModel, ReviewViewModel.Factory>(key = trainingId) { it.create(trainingId) },
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val topicStart by viewModel.topicStart.collectAsStateWithLifecycle()
    LaunchedEffect(topicStart.started) {
        topicStart.started?.let {
            viewModel.consumeStarted()
            onTopicStarted(it)
        }
    }
    ReviewContent(
        state = state,
        onBack = onBack,
        onOpen = onOpen,
        onReport = onReport,
        modifier = modifier,
        onOpenPositions = onOpenPositions,
        onTopic = viewModel::startTopic,
        topicStart = topicStart,
        theory = TheoryLinks(onOpen = onTheory),
        onRetry = viewModel::retry,
    )
}

@Composable
fun ReviewContent(
    state: ReviewViewModel.UiState,
    onBack: () -> Unit,
    onOpen: (Int) -> Unit,
    modifier: Modifier = Modifier,
    onReport: (ReportTarget) -> Unit = {},
    onOpenPositions: ((Int, List<Int>) -> Unit)? = null,
    onTopic: (String) -> Unit = {},
    topicStart: SessionViewModel.RepeatState = SessionViewModel.RepeatState(),
    theory: TheoryLinks? = null,
    onRetry: () -> Unit = {},
) {
    val ready = state as? ReviewViewModel.UiState.Ready
    val title =
        stringResource(if (ready?.training?.isCheck == true) R.string.review_title_check else R.string.review_title_practice)
    NestedScreen(
        title = title,
        onBack = onBack,
        modifier = modifier,
    ) { padding ->
        when (state) {
            ReviewViewModel.UiState.Loading -> Box(Modifier.fillMaxSize())
            ReviewViewModel.UiState.Missing -> MissingTraining(padding, onBack)
            is ReviewViewModel.UiState.Failed -> FailedTraining(state, padding, onBack, onRetry)
            is ReviewViewModel.UiState.Ready -> ReviewPanes(state, padding, onOpen, onReport, onOpenPositions, onTopic, topicStart, theory)
        }
    }
}

@Composable
private fun MissingTraining(
    padding: PaddingValues,
    onBack: () -> Unit,
) {
    EmptyState(
        title = stringResource(R.string.training_missing_title),
        message = stringResource(R.string.training_missing_message),
        action = stringResource(R.string.summary_done),
        onAction = onBack,
        modifier = Modifier.padding(padding).testTag("review.missing"),
    )
}

/** Тренировку не удалось взять с сервера (разбор восстановили без копии на устройстве): повтор и выход. */
@Composable
private fun FailedTraining(
    state: ReviewViewModel.UiState.Failed,
    padding: PaddingValues,
    onBack: () -> Unit,
    onRetry: () -> Unit,
) {
    val offline = state.problem == TrainingProblem.Offline
    EmptyState(
        title = stringResource(if (offline) R.string.home_offline_title else R.string.home_failed_title),
        message = stringResource(if (offline) R.string.home_offline_message else R.string.home_failed_message),
        icon = if (offline) R.drawable.ic_wifi_off else R.drawable.ic_error,
        action = stringResource(R.string.home_retry),
        actionBusy = state.retrying,
        onAction = onRetry,
        live = true,
        secondary = stringResource(R.string.summary_done),
        onSecondary = onBack,
        modifier = Modifier.padding(padding).testTag("review.failed"),
    )
}

/** Как ответил человек на вопрос: верно, неверно или без ответа. */
private enum class Outcome { Correct, Wrong, Unanswered }

private fun outcome(
    training: StoredTraining,
    position: Int,
): Outcome {
    val response = training.answer(position)?.response ?: emptyResponse(training.question(position))
    return when {
        response.isEmpty -> Outcome.Unanswered
        response.isCorrect(training.question(position)) -> Outcome.Correct
        else -> Outcome.Wrong
    }
}

@Composable
private fun ReviewPanes(
    state: ReviewViewModel.UiState.Ready,
    padding: PaddingValues,
    onOpen: (Int) -> Unit,
    onReport: (ReportTarget) -> Unit,
    onOpenPositions: ((Int, List<Int>) -> Unit)?,
    onTopic: (String) -> Unit,
    topicStart: SessionViewModel.RepeatState,
    theory: TheoryLinks?,
) {
    var filter by rememberSaveable(state.training.id) { mutableStateOf(0) }
    var selected by rememberSaveable(state.training.id) { mutableStateOf(0) }
    val shown =
        state.training.session.items
            .filter {
                when (filter) {
                    1 -> {
                        outcome(state.training, it.position) != Outcome.Correct
                    }

                    2 -> {
                        state.training.answer(it.position)?.flagged ==
                            true
                    }

                    else -> {
                        true
                    }
                }
            }
    val position = selected.takeIf { chosen -> shown.any { it.position == chosen } } ?: shown.firstOrNull()?.position
    val wide = Gp.isWide
    TrainingKeyboard(onKey = { key ->
        val index = shown.indexOfFirst { it.position == position }
        when {
            wide && position != null && (key == Key.DirectionUp || key == Key.DirectionDown) -> {
                selected = shown[(index + if (key == Key.DirectionDown) 1 else -1).coerceIn(0, shown.lastIndex)].position
                true
            }

            else -> {
                false
            }
        }
    }) {
        val list: @Composable () -> Unit = {
            ReviewList(
                state,
                if (wide) PaddingValues() else padding,
                filter,
                { filter = it },
                position,
                {
                    if (wide) {
                        selected = it
                    } else if (onOpenPositions !=
                        null
                    ) {
                        onOpenPositions(it, shown.map { item -> item.position })
                    } else {
                        onOpen(it)
                    }
                },
                wide,
            )
        }
        if (wide) {
            TrainingSplit(padding, "review", left = list, right = {
                if (position !=
                    null
                ) {
                    ReviewQuestion(
                        state.training,
                        position,
                        { translation -> onReport(state.training.reportTarget(position).copy(translationAllowed = translation)) },
                        onTopic = onTopic,
                        topicStart = topicStart,
                        theory = theory,
                    )
                }
            }, leftScrollable = false)
        } else {
            list()
        }
    }
}

@Composable
private fun ReviewList(
    state: ReviewViewModel.UiState.Ready,
    padding: PaddingValues,
    filter: Int,
    onFilter: (Int) -> Unit,
    selected: Int?,
    onOpen: (Int) -> Unit,
    wide: Boolean,
) {
    val training = state.training
    val result = state.result
    val mistakes = training.session.items.filter { outcome(training, it.position) != Outcome.Correct }
    val flagged = training.session.items.filter { training.answer(it.position)?.flagged == true }
    val shown =
        when (filter) {
            1 -> mistakes
            2 -> flagged
            else -> training.session.items
        }
    val english = LocalConfiguration.current.locales[0].language == "en"
    // Рисунок задания — отдельным элементом над своей строкой (second = true): прокрутка к выбранной строке подводит её
    // саму, а не высокий рисунок над ней, иначе строка уходила бы за нижний край (внешнее ревью).
    val entries = shown.flatMap { item -> listOfNotNull(item.takeIf { it.question.figure != null }?.let { it to true }, item to false) }
    val scroll = rememberLazyListState()
    LaunchedEffect(selected, filter, wide) {
        // На телефоне rememberLazyListState восстанавливает позицию после возврата из вопроса.
        if (wide) {
            val index = entries.indexOfFirst { (item, figure) -> !figure && item.position == selected }
            if (index >= 0) revealReviewRow(scroll, index + 1, entries.size + 1)
        }
    }
    Box(modifier = Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            state = scroll,
            modifier = Modifier.widthIn(max = GpLayout.contentMax + GpLayout.gutter * 2).fillMaxWidth().testTag("review.list"),
            contentPadding = PaddingValues(horizontal = GpLayout.gutter, vertical = GpSpace.s8),
            verticalArrangement = Arrangement.spacedBy(GpSpace.s4),
        ) {
            item(key = "head") {
                Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s16), modifier = Modifier.padding(bottom = GpSpace.s12)) {
                    val numberStyle =
                        (if (wide) Gp.type.numMWide else Gp.type.numL).toSpanStyle().merge(
                            SpanStyle(
                                color =
                                    training.session.section
                                        .study()
                                        .ink(Gp.colors),
                            ),
                        )
                    val scoreLabel = pluralStringResource(R.plurals.summary_correct_of, result.total, result.total)
                    Text(
                        text =
                            buildAnnotatedString {
                                withStyle(numberStyle) {
                                    append(result.correct.toString())
                                }
                                append(" ")
                                append(scoreLabel)
                            },
                        style = Gp.type.numLabel.copy(fontFeatureSettings = "tnum"),
                        color = Gp.colors.text2,
                    )
                    SegmentedChoice(
                        options =
                            listOf(
                                stringResource(R.string.review_all, training.total),
                                stringResource(R.string.review_mistakes, mistakes.size),
                                stringResource(R.string.review_flagged, flagged.size),
                            ),
                        selected = filter,
                        onSelect = onFilter,
                        tags = listOf("review.filter.all", "review.filter.mistakes", "review.filter.flagged"),
                    )
                }
            }
            if (shown.isEmpty()) {
                item(key = "none") {
                    Text(
                        stringResource(
                            if (filter ==
                                2
                            ) {
                                R.string.review_no_flagged
                            } else {
                                R.string.review_no_mistakes
                            },
                        ),
                        style = Gp.type.body,
                        color = Gp.colors.text,
                    )
                }
            }
            items(entries, key = { (item, figure) -> if (figure) "figure.${item.position}" else item.position }) { (item, figure) ->
                // Рисунок задания — над его строкой, как у веба: по списку видно, к какому графику вопрос.
                if (figure) {
                    DataFigureCard(checkNotNull(item.question.figure), Modifier.padding(top = GpSpace.s8, bottom = GpSpace.s4))
                } else {
                    ReviewRow(
                        selected = wide && item.position == selected,
                        number = item.position + 1,
                        type = item.question.questionType,
                        topic = item.question.topicTitle.pick(english),
                        elapsedMs = training.answer(item.position)?.elapsedMs ?: 0,
                        flagged = training.answer(item.position)?.flagged == true,
                        outcome = outcome(training, item.position),
                        onClick = { onOpen(item.position) },
                    )
                }
            }
        }
    }
}

/** Видимая строка остаётся на месте; частично скрытую сдвигаем ровно на недостающую высоту. */
internal suspend fun revealReviewRow(
    scroll: LazyListState,
    index: Int,
    itemCount: Int,
) {
    val layout = snapshotFlow { scroll.layoutInfo }.first { it.totalItemsCount == itemCount && it.visibleItemsInfo.isNotEmpty() }
    val item = layout.visibleItemsInfo.firstOrNull { it.index == index }
    if (item == null) {
        val below = index > layout.visibleItemsInfo.last().index
        val height =
            layout.visibleItemsInfo
                .last()
                .size
                .coerceAtLeast(1)
        val offset = if (below) -(layout.viewportEndOffset - height).coerceAtLeast(0) else 0
        scroll.scrollToItem(index, offset)
        // Высота новой строки может отличаться: после измерения подводим её точно к ближайшему краю.
        val measured = snapshotFlow { scroll.layoutInfo }.first { it.visibleItemsInfo.any { row -> row.index == index } }
        val row = measured.visibleItemsInfo.first { it.index == index }
        val delta = if (below) row.offset + row.size - measured.viewportEndOffset else row.offset - measured.viewportStartOffset
        if (delta != 0) scroll.scrollBy(delta.toFloat())
        return
    }
    val delta =
        when {
            item.offset < layout.viewportStartOffset -> item.offset - layout.viewportStartOffset
            item.offset + item.size > layout.viewportEndOffset -> item.offset + item.size - layout.viewportEndOffset
            else -> 0
        }
    if (delta != 0) scroll.scrollBy(delta.toFloat())
}

@Composable
private fun ReviewRow(
    selected: Boolean,
    number: Int,
    type: QuestionType,
    topic: String,
    elapsedMs: Int,
    flagged: Boolean,
    outcome: Outcome,
    onClick: () -> Unit,
) {
    val colors = Gp.colors
    val state =
        stringResource(
            when (outcome) {
                Outcome.Correct -> R.string.review_correct
                Outcome.Wrong -> R.string.review_wrong
                Outcome.Unanswered -> R.string.review_unanswered
            },
        )
    val typeLabel = type.label()
    val description = "${stringResource(R.string.review_question, number)}, $state, $typeLabel, $topic"
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .background(if (selected) colors.surface2 else androidx.compose.ui.graphics.Color.Transparent)
                .clickable(role = Role.Button, onClick = onClick)
                .heightIn(min = GpSize.opt)
                .padding(vertical = GpSpace.s8)
                .semantics(mergeDescendants = true) { contentDescription = description }
                .testTag("review.item.${number - 1}"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s14),
    ) {
        val (bg, fg) =
            when (outcome) {
                Outcome.Correct -> colors.rightSoft to colors.right
                Outcome.Wrong -> colors.wrongSoft to colors.wrong
                Outcome.Unanswered -> colors.surface to colors.text2
            }
        Box(
            modifier =
                Modifier
                    .size(GpSize.icon)
                    .background(bg, CircleShape)
                    .then(if (outcome == Outcome.Unanswered) Modifier.border(GpSize.hairline, colors.line, CircleShape) else Modifier),
            contentAlignment = Alignment.Center,
        ) {
            Text(text = number.toString(), style = Gp.type.seg, color = fg)
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s2)) {
            Text(text = typeLabel, style = Gp.type.answer.copy(localeList = English), color = colors.text)
            Text(
                text = state + if (flagged) " · " + stringResource(R.string.overview_flagged) else "",
                style = Gp.type.meta,
                color = colors.text2,
            )
        }
        MarkDot(outcome == Outcome.Correct, if (outcome == Outcome.Correct) colors.right else colors.wrong)
        Text("%d:%02d".format(elapsedMs / 60_000, elapsedMs / 1000 % 60), style = Gp.type.meta, color = colors.text2)
        Icon(
            painter = painterResource(R.drawable.ic_chevron_right),
            contentDescription = null,
            tint = colors.text2,
            modifier = Modifier.size(GpSpace.s20),
        )
    }
}

/** Один вопрос с разбором — из итога тренировки; можно сообщить об ошибке. */
@Composable
fun ReviewItemScreen(
    trainingId: String,
    position: Int,
    onBack: () -> Unit,
    onReport: (ReportTarget) -> Unit,
    modifier: Modifier = Modifier,
    positions: List<Int> = emptyList(),
    onSummary: () -> Unit = onBack,
    onTopicStarted: (String) -> Unit = {},
    onTheory: (String) -> Unit = {},
    viewModel: ReviewViewModel =
        hiltViewModel<ReviewViewModel, ReviewViewModel.Factory>(key = trainingId) { it.create(trainingId) },
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val topicStart by viewModel.topicStart.collectAsStateWithLifecycle()
    LaunchedEffect(topicStart.started) {
        topicStart.started?.let {
            viewModel.consumeStarted()
            onTopicStarted(it)
        }
    }
    ReviewItemContent(
        state = state,
        position = position,
        onBack = onBack,
        onReport = {},
        onReportPosition = {
            p,
            translation,
            ->
            (state as? ReviewViewModel.UiState.Ready)?.training?.let { onReport(it.reportTarget(p).copy(translationAllowed = translation)) }
        },
        positions = positions,
        onTopic = viewModel::startTopic,
        topicStart = topicStart,
        onSummary = onSummary,
        modifier = modifier,
        theory = TheoryLinks(onOpen = onTheory),
        onRetry = viewModel::retry,
    )
}

@Composable
fun ReviewItemContent(
    state: ReviewViewModel.UiState,
    position: Int,
    onBack: () -> Unit,
    onReport: () -> Unit,
    modifier: Modifier = Modifier,
    positions: List<Int> = emptyList(),
    onSummary: () -> Unit = onBack,
    onReportPosition: ((Int, Boolean) -> Unit)? = null,
    onTopic: (String) -> Unit = {},
    topicStart: SessionViewModel.RepeatState = SessionViewModel.RepeatState(),
    theory: TheoryLinks? = null,
    onRetry: () -> Unit = {},
) {
    val training = (state as? ReviewViewModel.UiState.Ready)?.training
    val order =
        positions.ifEmpty {
            training
                ?.session
                ?.items
                ?.map { it.position }
                .orEmpty()
        }
    var current by rememberSaveable(position) { mutableStateOf(position) }
    val index = order.indexOf(current)
    val systemEnglish = LocalConfiguration.current.locales[0].language == "en"
    var english by rememberSaveable { mutableStateOf(systemEnglish) }
    var whyNotOpen by rememberSaveable(current) { mutableStateOf(false) }
    val wide = Gp.isWide

    fun next() {
        if (index < order.lastIndex) current = order[index + 1] else onSummary()
    }

    fun previous() {
        if (index > 0) current = order[index - 1]
    }
    val report = { if (onReportPosition != null) onReportPosition(current, english != systemEnglish) else onReport() }
    androidx.compose.material3.Scaffold(
        modifier = modifier,
        containerColor = Gp.colors.bg,
        topBar = {
            // На планшете шапка — в ширину колонок, как у сессии (решение Даши 15.12.2026, после обзора интерфейса); на
            // телефоне sessionMax шире экрана, и шапка как была.
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
                Row(
                    Modifier
                        .widthIn(max = GpLayout.sessionMax)
                        .fillMaxWidth()
                        .statusBarsPadding()
                        .then(if (wide) Modifier.padding(horizontal = GpSpace.s4) else Modifier),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    androidx.compose.material3.IconButton(onClick = onBack, modifier = Modifier.testTag("reviewItem.close")) {
                        Icon(painterResource(R.drawable.ic_close), stringResource(R.string.summary_all_answers))
                    }
                    Text(
                        stringResource(R.string.review_question, current + 1),
                        style = Gp.type.sessionCount,
                        modifier = Modifier.weight(1f),
                    )
                    androidx.compose.material3.IconButton(
                        onClick = ::previous,
                        enabled = index > 0,
                        modifier = Modifier.testTag("reviewItem.previous"),
                    ) {
                        Icon(painterResource(R.drawable.ic_arrow_back), stringResource(R.string.question_previous))
                    }
                    androidx.compose.material3.IconButton(
                        onClick = ::next,
                        enabled = index < order.lastIndex,
                        modifier = Modifier.testTag("reviewItem.next"),
                    ) {
                        Icon(painterResource(R.drawable.ic_chevron_right), stringResource(R.string.review_next))
                    }
                }
            }
        },
        bottomBar = {
            // Кнопки на планшете — как у сессии: справа по ширине подписей, вровень с колонками (там же).
            BottomActions(end = wide) {
                if (index == order.lastIndex) {
                    GpPrimaryButton(
                        stringResource(R.string.timeout_summary),
                        onSummary,
                        modifier = Modifier.actionWidth(wide).testTag("reviewItem.summary"),
                    )
                } else {
                    Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s12), verticalAlignment = Alignment.CenterVertically) {
                        dev.greprepapp.design.GpSecondaryButton(
                            stringResource(R.string.timeout_summary),
                            onSummary,
                            modifier = Modifier.testTag("reviewItem.summary"),
                        )
                        GpPrimaryButton(
                            stringResource(R.string.review_next),
                            ::next,
                            modifier = (if (wide) Modifier else Modifier.weight(1f)).testTag("reviewItem.forward"),
                        )
                    }
                }
            }
        },
    ) { padding ->
        if (training == null) {
            when (state) {
                // Пока тренировку берут с сервера — пусто, а не «тренировки нет».
                ReviewViewModel.UiState.Loading -> Box(Modifier.fillMaxSize().padding(padding))

                is ReviewViewModel.UiState.Failed -> FailedTraining(state, padding, onBack, onRetry)

                else -> MissingTraining(padding, onBack)
            }
            return@Scaffold
        }
        val question = training.question(current)
        val answer = training.answer(current)
        // Рисунок — над вердиктом и вопросом, на планшете — слева от них, как в сессии (#115).
        val scrolls = rememberQuestionScrolls(question.id, question.figure?.id, revealed = true)
        val figure: @Composable () -> Unit = {
            question.figure?.let { figure -> key(figure.id) { DataFigureCard(figure, scroll = scrolls.figure) } }
        }
        val q: @Composable () -> Unit = {
            AnswerVerdict(question, answer, english)
            if (training.isCheck) {
                val elapsed = answer?.elapsedMs ?: 0
                val time = "%d:%02d".format(elapsed / 60_000, elapsed / 1000 % 60)
                val average = training.answers.values.sumOf { it.elapsedMs.toLong() } / training.total
                Text(if (elapsed > average) stringResource(R.string.review_slower, time) else time, style = Gp.type.meta)
            }
            QuestionContent(question, answer?.response ?: emptyResponse(question), revealed = true, includePassage = false)
        }
        val explanation: @Composable () -> Unit = {
            ExplanationPanel(
                question,
                answer,
                english,
                whyNotOpen,
                { english = it },
                { whyNotOpen = !whyNotOpen },
                onTopic = { onTopic(question.topicId) },
                topicStarting = topicStart.starting,
                theory = theory,
            )
            topicStart.problem?.let { StatusLine(R.drawable.ic_error, startProblemText(it), Modifier.testTag("topic.problem")) }
            LinkText(stringResource(R.string.question_report), report, Modifier.testTag("question.report"))
        }
        val swipe = Modifier.reviewSwipe(onNext = ::next, onPrevious = ::previous)
        Box(Modifier.fillMaxSize().then(swipe).testTag("reviewItem")) {
            if (question.passage != null && question.questionType != QuestionType.SELECT_IN_PASSAGE) {
                ReadingQuestionLayout(padding, question, firstForPassage = false, revealed = true, tag = "reviewItem") {
                    q()
                    explanation()
                }
            } else if (wide && question.figure != null) {
                QuestionSplit(padding, "reviewItem", material = true, left = figure, right = {
                    q()
                    explanation()
                }, leftScroll = scrolls.material, rightScroll = scrolls.question)
            } else if (wide && question.questionType != QuestionType.SELECT_IN_PASSAGE) {
                QuestionSplit(
                    padding,
                    "reviewItem",
                    material = false,
                    left = q,
                    right = explanation,
                    leftScroll = scrolls.question,
                    rightScroll = scrolls.explanation,
                )
            } else {
                // Колонка вопроса та же, что на планшете: смена ширины окна не теряет место.
                Column(
                    Modifier
                        .fillMaxSize()
                        .padding(padding)
                        .verticalScroll(scrolls.question)
                        .padding(GpLayout.gutter),
                    verticalArrangement = Arrangement.spacedBy(GpSpace.s20),
                ) {
                    figure()
                    q()
                    explanation()
                }
            }
        }
    }
}

/** Выбранное задание остаётся рядом со списком; язык и раскрытие сбрасываются при смене строки. */
@Composable
private fun ReviewQuestion(
    training: StoredTraining,
    position: Int,
    onReport: (Boolean) -> Unit,
    onTopic: (String) -> Unit,
    topicStart: SessionViewModel.RepeatState,
    theory: TheoryLinks?,
) {
    val systemEnglish = LocalConfiguration.current.locales[0].language == "en"
    var english by rememberSaveable(training.id, position) { mutableStateOf(systemEnglish) }
    var whyNotOpen by rememberSaveable(training.id, position) { mutableStateOf(false) }
    val question = training.question(position)
    val section = training.session.section.study()
    val answer = training.answer(position)
    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(GpSpace.s20)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                stringResource(R.string.review_question, position + 1),
                style = Gp.type.h2,
                color = Gp.colors.text,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = { onReport(english != systemEnglish) }, modifier = Modifier.testTag("question.report")) {
                Text(stringResource(R.string.question_report), style = Gp.type.caption, color = Gp.colors.text2)
            }
        }
        question.figure?.let { figure -> key(figure.id) { DataFigureCard(figure) } }
        AnswerVerdict(question, answer, english)
        Text(question.typeLabel(), style = Gp.type.meta, color = section.ink(Gp.colors))
        QuestionContent(question, answer?.response ?: emptyResponse(question), revealed = true)
        ExplanationPanel(
            question = question,
            answer = answer,
            english = english,
            whyNotOpen = whyNotOpen,
            onLanguage = { english = it },
            onToggleWhyNot = { whyNotOpen = !whyNotOpen },
            onTopic = { onTopic(question.topicId) },
            topicStarting = topicStart.starting,
            modifier = Modifier.padding(bottom = GpSpace.s32),
            theory = theory,
        )
        topicStart.problem?.let { StatusLine(R.drawable.ic_error, startProblemText(it), Modifier.testTag("topic.problem")) }
    }
}

/** «Сообщить об ошибке» (макет R17): где ошибка, что не так, «Отправить»; после — «Спасибо». */
@Composable
fun ReportScreen(
    questionId: String,
    trainingId: String,
    position: Int,
    typeLabel: String,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    translationAllowed: Boolean = false,
    onSent: () -> Unit = {},
    viewModel: ReportViewModel =
        hiltViewModel<ReportViewModel, ReportViewModel.Factory>(key = "$trainingId/$position") { it.create(questionId, trainingId) },
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.sent) {
        if (state.sent) {
            viewModel.prepareNextReport()
            onSent()
        }
    }
    ReportContent(
        state = state,
        position = position,
        typeLabel = typeLabel,
        onKind = viewModel::setKind,
        onText = viewModel::setText,
        onSend = viewModel::send,
        onBack = onBack,
        translationAllowed = translationAllowed,
        modifier = modifier,
    )
}

private val REPORT_KINDS =
    listOf(
        QuestionReport.Kind.QUESTION to R.string.report_kind_question,
        QuestionReport.Kind.ANSWER to R.string.report_kind_answer,
        QuestionReport.Kind.EXPLANATION to R.string.report_kind_explanation,
        QuestionReport.Kind.TRANSLATION to R.string.report_kind_translation,
        QuestionReport.Kind.OTHER to R.string.report_kind_other,
    )

@Composable
fun ReportContent(
    state: ReportViewModel.UiState,
    position: Int,
    typeLabel: String,
    onKind: (QuestionReport.Kind) -> Unit,
    onText: (String) -> Unit,
    onSend: () -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    translationAllowed: Boolean = true,
) {
    val colors = Gp.colors
    TrainingSheet(onDismiss = onBack, tag = "report.sheet") {
        Text(stringResource(R.string.report_title), style = Gp.type.h2)
        val padding = PaddingValues()
        if (state.sent) {
            EmptyState(
                title = stringResource(R.string.report_thanks),
                message = stringResource(R.string.report_note),
                action = stringResource(R.string.report_back),
                onAction = onBack,
                modifier = Modifier.padding(padding).testTag("report.sent"),
            )
            return@TrainingSheet
        }
        Column(modifier = Modifier.fillMaxWidth().padding(padding).imePadding()) {
            Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
                Column(
                    modifier =
                        Modifier
                            .widthIn(max = GpLayout.contentMax + GpLayout.gutter * 2)
                            .fillMaxWidth()
                            .padding(vertical = GpSpace.s8)
                            .testTag("report"),
                    verticalArrangement = Arrangement.spacedBy(GpSpace.s16),
                ) {
                    Text(
                        text = stringResource(R.string.report_context, position + 1, typeLabel),
                        style = Gp.type.meta,
                        color = colors.text2,
                    )
                    Text(
                        text = stringResource(R.string.report_kind),
                        style = Gp.type.opt,
                        color = colors.text,
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(GpSpace.s8),
                        verticalArrangement = Arrangement.spacedBy(GpSpace.s8),
                    ) {
                        REPORT_KINDS.filter { translationAllowed || it.first != QuestionReport.Kind.TRANSLATION }.forEach { (kind, label) ->
                            FilterChip(
                                selected = state.kind == kind,
                                onClick = { onKind(kind) },
                                label = { Text(stringResource(label), style = Gp.type.seg) },
                                shape = CircleShape,
                                border = null,
                                colors =
                                    FilterChipDefaults.filterChipColors(
                                        containerColor = if (Gp.isDark) colors.surface2 else colors.surface,
                                        labelColor = colors.text,
                                        selectedContainerColor = colors.surface2,
                                        selectedLabelColor = colors.text,
                                    ),
                                modifier = Modifier.heightIn(min = GpSize.tapTarget).testTag("report.kind.${kind.value}"),
                            )
                        }
                    }
                    OutlinedTextField(
                        value = state.text,
                        onValueChange = onText,
                        label = { Text(stringResource(R.string.report_text)) },
                        minLines = 3,
                        supportingText = {
                            Text(
                                "${state.text.codePointCount(0, state.text.length)} / ${QuestionReportLimits.TEXT_CODE_POINTS}",
                                style = Gp.type.caption,
                            )
                        },
                        keyboardOptions =
                            androidx.compose.foundation.text.KeyboardOptions(
                                capitalization = androidx.compose.ui.text.input.KeyboardCapitalization.Sentences,
                            ),
                        textStyle = Gp.type.body,
                        colors =
                            OutlinedTextFieldDefaults.colors(
                                focusedContainerColor = colors.surface,
                                unfocusedContainerColor = colors.surface,
                                focusedBorderColor = colors.focus,
                                unfocusedBorderColor = colors.line,
                                focusedTextColor = colors.text,
                                unfocusedTextColor = colors.text,
                                cursorColor = colors.text,
                                focusedLabelColor = colors.text2,
                                unfocusedLabelColor = colors.text2,
                            ),
                        modifier = Modifier.fillMaxWidth().testTag("report.text"),
                    )
                    Text(
                        text = stringResource(R.string.report_note),
                        style = Gp.type.meta,
                        color = colors.text2,
                        textAlign = TextAlign.Start,
                    )
                }
            }
            BottomActions(
                note =
                    if (state.failed) {
                        {
                            dev.greprepapp.app.ui.StatusLine(
                                icon = R.drawable.ic_error,
                                text = stringResource(R.string.report_save_failed),
                                modifier = Modifier.testTag("report.problem").semantics { liveRegion = LiveRegionMode.Polite },
                            )
                        }
                    } else {
                        null
                    },
            ) {
                GpPrimaryButton(
                    text = stringResource(R.string.report_send),
                    onClick = onSend,
                    enabled = state.canSend,
                    busy = state.sending,
                    modifier = Modifier.fillMaxWidth().testTag("report.send"),
                )
            }
        }
    }
}
