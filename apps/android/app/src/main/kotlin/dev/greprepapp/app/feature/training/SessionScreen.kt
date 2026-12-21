package dev.greprepapp.app.feature.training

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.IconToggleButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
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
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.greprepapp.api.models.NumericEntry
import dev.greprepapp.api.models.Question
import dev.greprepapp.api.models.QuestionType
import dev.greprepapp.api.models.Section
import dev.greprepapp.app.R
import dev.greprepapp.app.feature.math.MathAwareText
import dev.greprepapp.app.feature.theory.TheoryLinks
import dev.greprepapp.app.feature.theory.theoryReview
import dev.greprepapp.app.feature.training.SessionViewModel.Screen
import dev.greprepapp.app.feature.training.SessionViewModel.UiState
import dev.greprepapp.app.feature.training.calculator.CalculatorFields
import dev.greprepapp.app.feature.training.calculator.CalculatorLink
import dev.greprepapp.app.feature.training.calculator.CalculatorPanel
import dev.greprepapp.app.feature.training.calculator.CalculatorUi
import dev.greprepapp.app.feature.training.calculator.CalculatorWindowHost
import dev.greprepapp.app.ui.EmptyState
import dev.greprepapp.app.ui.LoadingState
import dev.greprepapp.app.ui.StatusLine
import dev.greprepapp.app.ui.label
import dev.greprepapp.design.Gp
import dev.greprepapp.design.GpPrimaryButton
import dev.greprepapp.design.GpSecondaryButton
import dev.greprepapp.design.MathFamily
import dev.greprepapp.design.SectionBackground
import dev.greprepapp.design.StudySection
import greprep.design.GpLayout
import greprep.design.GpMotion
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace
import kotlin.math.roundToInt

private const val SECONDS_PER_MINUTE = 60
private const val TIMER_FORMAT = "%d:%02d"
private const val NBSP = '\u00A0'

/** Действия экрана сессии — одним набором, чтобы снимки экранов подставляли пустые. */
@Immutable
class SessionActions(
    val onClose: () -> Unit = {},
    val onSelect: (String) -> Unit = {},
    val onEditResponse: (ResponseEdit) -> Unit = {},
    val onCheck: () -> Unit = {},
    val onDontKnow: () -> Unit = {},
    val onNext: () -> Unit = {},
    val onPrevious: () -> Unit = {},
    val onPastExplanation: () -> Unit = {},
    val onFlag: () -> Unit = {},
    val onOverview: () -> Unit = {},
    val onCloseOverview: () -> Unit = {},
    val onGoTo: (Int) -> Unit = {},
    val onFinish: () -> Unit = {},
    val onLanguage: (Boolean) -> Unit = {},
    val onToggleWhyNot: () -> Unit = {},
    val onReport: (Int) -> Unit = {},
    val onReview: () -> Unit = {},
    val onRepeat: () -> Unit = {},
    val onTopic: (String) -> Unit = {},
    val onCalculator: () -> Unit = {},
    val onCalculatorClose: () -> Unit = {},
    val onCalculatorKey: (String) -> Unit = {},
    val onCalculatorFold: () -> Unit = {},
    val onCalculatorMove: (IntOffset) -> Unit = {},
    val onCalculatorTransfer: (String) -> Unit = {},
    val onCalculatorTransferred: (Int) -> Unit = {},
    /** Повтор после отказа взять тренировку с сервера (её открыли из истории, а на устройстве её нет). */
    val onRetryOpen: () -> Unit = {},
)

/** Сессия тренировки: вопрос за вопросом, а в конце — итог (макеты R3–R6, R9, R14, R15). */
@Composable
fun SessionScreen(
    trainingId: String,
    onClose: () -> Unit,
    onReview: () -> Unit,
    onReport: (ReportTarget) -> Unit,
    onRepeatStarted: (String) -> Unit,
    modifier: Modifier = Modifier,
    onTheory: (String) -> Unit = {},
    viewModel: SessionViewModel =
        hiltViewModel<SessionViewModel, SessionViewModel.Factory>(key = trainingId) { it.create(trainingId) },
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val interfaceEnglish = LocalConfiguration.current.locales[0].language == "en"
    val repeat by viewModel.repeat.collectAsStateWithLifecycle()
    LaunchedEffect(repeat.started) {
        repeat.started?.let {
            viewModel.consumeRepeat()
            onRepeatStarted(it)
        }
    }
    val overview = (state as? UiState.Active)?.screen?.overview == true
    val calculator by viewModel.calculator.collectAsStateWithLifecycle()
    // «Назад» со списка вопросов — к вопросу, а не прочь из тренировки.
    BackHandler(enabled = overview, onBack = viewModel::closeOverview)
    SessionContent(
        state = state,
        repeat = repeat,
        calculator = calculator,
        actions =
            SessionActions(
                onClose = {
                    viewModel.saveVisitTime()
                    onClose()
                },
                onSelect = viewModel::select,
                onEditResponse = viewModel::editResponse,
                onCheck = viewModel::check,
                onDontKnow = viewModel::dontKnow,
                onNext = viewModel::next,
                onPrevious = viewModel::previous,
                onPastExplanation = viewModel::showPastExplanation,
                onFlag = viewModel::toggleFlag,
                onOverview = viewModel::openOverview,
                onCloseOverview = viewModel::closeOverview,
                onGoTo = viewModel::goTo,
                onFinish = viewModel::finish,
                onLanguage = viewModel::setEnglish,
                onToggleWhyNot = viewModel::toggleWhyNot,
                onReport = { position ->
                    (state as? UiState.Active)?.screen?.training?.let {
                        onReport(
                            it.reportTarget(position).copy(
                                translationAllowed =
                                    (state as? UiState.Active)?.screen?.let { screen ->
                                        screen.revealed && screen.english != null &&
                                            screen.english != interfaceEnglish
                                    } ==
                                        true,
                            ),
                        )
                    }
                },
                onReview = onReview,
                onRepeat = viewModel::repeatMistakes,
                onTopic = viewModel::repeatTopic,
                onCalculator = viewModel::toggleCalculator,
                onCalculatorClose = viewModel::closeCalculator,
                onCalculatorKey = viewModel::calculatorKey,
                onCalculatorFold = viewModel::foldCalculator,
                onCalculatorMove = viewModel::moveCalculator,
                onCalculatorTransfer = viewModel::transferCalculator,
                onCalculatorTransferred = viewModel::calculatorTransferred,
                onRetryOpen = viewModel::retryOpen,
            ),
        modifier = modifier,
        theory = TheoryLinks(onOpen = onTheory),
    )
}

@Composable
fun SessionContent(
    state: UiState,
    repeat: SessionViewModel.RepeatState,
    actions: SessionActions,
    modifier: Modifier = Modifier,
    theory: TheoryLinks? = null,
    calculator: CalculatorUi = CalculatorUi(),
) {
    val screen = (state as? UiState.Active)?.screen
    var exitConfirmation by rememberSaveable { mutableStateOf(false) }
    var finishConfirmation by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(screen?.training?.isFinished) {
        if (screen?.training?.isFinished == true) {
            // Время идёт и в подтверждении: окончание сессии убирает все её модальные действия.
            exitConfirmation = false
            finishConfirmation = false
        }
    }

    fun close() {
        if (screen?.training?.isCheck == true && !screen.training.isFinished) exitConfirmation = true else actions.onClose()
    }

    fun finish() {
        if (screen != null && unansweredCount(screen) > 0) finishConfirmation = true else actions.onFinish()
    }
    val guarded =
        SessionActions(
            onClose = ::close,
            onSelect = actions.onSelect,
            onEditResponse = actions.onEditResponse,
            onCheck = actions.onCheck,
            onDontKnow = actions.onDontKnow,
            onNext = actions.onNext,
            onPrevious = actions.onPrevious,
            onPastExplanation = actions.onPastExplanation,
            onFlag = actions.onFlag,
            onOverview = actions.onOverview,
            onCloseOverview = actions.onCloseOverview,
            onGoTo = actions.onGoTo,
            onFinish = ::finish,
            onLanguage = actions.onLanguage,
            onToggleWhyNot = actions.onToggleWhyNot,
            onReport = actions.onReport,
            onReview = actions.onReview,
            onRepeat = actions.onRepeat,
            onTopic = actions.onTopic,
            onCalculator = actions.onCalculator,
            onCalculatorClose = actions.onCalculatorClose,
            onCalculatorKey = actions.onCalculatorKey,
            onCalculatorFold = actions.onCalculatorFold,
            onCalculatorMove = actions.onCalculatorMove,
            onCalculatorTransfer = actions.onCalculatorTransfer,
            onCalculatorTransferred = actions.onCalculatorTransferred,
            onRetryOpen = actions.onRetryOpen,
        )
    BackHandler(enabled = screen != null && !screen.training.isFinished && !screen.overview) { close() }
    // «Назад» с открытым калькулятором закрывает его, а не тренировку (как кнопка «Назад» Telegram у веба): обработчик,
    // добавленный позже, срабатывает первым.
    val confirming = exitConfirmation || finishConfirmation
    BackHandler(enabled = calculator.open && screen?.calculatorAvailable == true && !confirming, onBack = actions.onCalculatorClose)
    TrainingKeyboard(onKey = { key ->
        screen != null && !exitConfirmation && !finishConfirmation && sessionKey(key, screen, repeat, guarded)
    }, modifier = modifier) {
        SessionBody(state, repeat, guarded, theory = theory, calculator = calculator, confirming = confirming)
    }
    if (screen?.overview == true && !screen.training.isFinished) {
        TrainingSheet(onDismiss = actions.onCloseOverview, tag = "overview") {
            screen.remainingSeconds?.let { TimerPill(it, screen.position, screen.training.total) }
            OverviewDetails(
                screen,
                screen.training.session.section
                    .study(),
                guarded,
            )
            GpPrimaryButton(
                stringResource(R.string.overview_finish),
                ::finish,
                modifier = Modifier.fillMaxWidth().testTag("overview.finish"),
            )
        }
    }
    if (exitConfirmation) {
        AlertDialog(
            onDismissRequest = { exitConfirmation = false },
            title = { Text(stringResource(R.string.check_exit_title)) },
            text = { Text(stringResource(R.string.check_exit_message)) },
            confirmButton = {
                TextButton(onClick = {
                    exitConfirmation = false
                    actions.onClose()
                }, modifier = Modifier.testTag("session.exit")) { Text(stringResource(R.string.check_exit)) }
            },
            dismissButton = {
                TextButton(onClick = {
                    exitConfirmation = false
                }, modifier = Modifier.testTag("session.stay")) { Text(stringResource(R.string.check_stay)) }
            },
            modifier = Modifier.testTag("session.exit.confirm"),
        )
    }
    if (finishConfirmation && screen != null && !screen.training.isFinished) {
        AlertDialog(
            onDismissRequest = { finishConfirmation = false },
            title = { Text(stringResource(R.string.check_finish_title, unansweredCount(screen))) },
            confirmButton = {
                TextButton(onClick = {
                    finishConfirmation = false
                    actions.onFinish()
                }, modifier = Modifier.testTag("overview.confirm.finish")) { Text(stringResource(R.string.overview_finish)) }
            },
            dismissButton = {
                TextButton(onClick = {
                    finishConfirmation = false
                }, modifier = Modifier.testTag("overview.cancel")) { Text(stringResource(R.string.check_stay)) }
            },
            modifier = Modifier.testTag("overview.confirm"),
        )
    }
}

private fun sessionKey(
    key: Key,
    s: Screen,
    repeat: SessionViewModel.RepeatState,
    actions: SessionActions,
): Boolean {
    if (key == Key.DirectionLeft && s.result == null && s.position > 0) {
        actions.onPrevious()
        return true
    }
    if (key == Key.Enter) {
        when {
            s.result != null -> {
                if (!repeat.starting) {
                    if (s.result!!.review.isEmpty()) actions.onClose() else actions.onRepeat()
                }
            }

            s.overview -> {
                actions.onFinish()
            }

            s.training.isCheck || s.revealed -> {
                actions.onNext()
            }

            s.canCheck -> {
                actions.onCheck()
            }

            else -> {
                return false
            }
        }
        return true
    }
    if (key == Key.DirectionRight && s.result == null && !s.overview && (s.training.isCheck || s.revealed)) {
        actions.onNext()
        return true
    }
    if (s.result != null || s.overview || s.revealed) return false
    val group = s.keyboardGroup
    val index = AnswerKeys.indexOf(key)
    val option = group?.options?.getOrNull(index) ?: return false
    actions.onSelect(option.id)
    return true
}

@Composable
private fun SessionBody(
    state: UiState,
    repeat: SessionViewModel.RepeatState,
    actions: SessionActions,
    modifier: Modifier = Modifier,
    theory: TheoryLinks? = null,
    calculator: CalculatorUi = CalculatorUi(),
    confirming: Boolean = false,
) {
    when (state) {
        UiState.Loading -> {
            // Чтение файла с устройства — миллисекунды: крутилка только мигнула бы.
            SectionBackground(modifier = modifier.testTag("session.loading")) {}
        }

        // Тренировку из истории тянут с сервера — это заметно дольше: строка загрузки и объявление.
        UiState.Fetching -> {
            SectionBackground(modifier = modifier) {
                LoadingState(
                    stringResource(R.string.progress_more_loading),
                    Modifier.testTag("session.fetching").semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
        }

        UiState.Missing -> {
            SectionBackground(modifier = modifier) {
                EmptyState(
                    title = stringResource(R.string.training_missing_title),
                    message = stringResource(R.string.training_missing_message),
                    action = stringResource(R.string.summary_done),
                    onAction = actions.onClose,
                    modifier = Modifier.testTag("session.missing"),
                )
            }
        }

        // Тренировку из истории не удалось взять с сервера: главное действие — повтор (DESIGN.md, «Правило одной задачи»),
        // тихое второе — «Готово», выход, как у соседнего «Тренировки нет».
        is UiState.Failed -> {
            val offline = state.problem == TrainingProblem.Offline
            SectionBackground(modifier = modifier) {
                EmptyState(
                    title = stringResource(if (offline) R.string.home_offline_title else R.string.home_failed_title),
                    message = stringResource(if (offline) R.string.home_offline_message else R.string.home_failed_message),
                    icon = if (offline) R.drawable.ic_wifi_off else R.drawable.ic_error,
                    action = stringResource(R.string.home_retry),
                    actionBusy = state.retrying,
                    onAction = actions.onRetryOpen,
                    live = true,
                    secondary = stringResource(R.string.summary_done),
                    onSecondary = actions.onClose,
                    modifier = Modifier.testTag("session.failed"),
                )
            }
        }

        is UiState.Active -> {
            val s = state.screen
            val section =
                s.training.session.section
                    .study()
            val result = s.result
            var timeoutSeen by rememberSaveable(s.training.id) { mutableStateOf(false) }
            SectionBackground(modifier = modifier) {
                when {
                    s.training.finish?.timedOut == true && !timeoutSeen -> {
                        TimeoutPane(s, onSummary = { timeoutSeen = true })
                    }

                    result != null -> {
                        SummaryPane(s, result, section, repeat, actions, theory)
                    }

                    else -> {
                        QuestionPane(s, section, actions, repeat, theory, calculator, confirming)
                    }
                }
            }
        }
    }
}

/** Окончание времени — отдельный шаг, с той же закреплённой нижней панелью (R14-timeout). */
@Composable
private fun TimeoutPane(
    screen: Screen,
    onSummary: () -> Unit,
) {
    Scaffold(
        containerColor = Color.Transparent,
        modifier = Modifier.testTag("session.timeout"),
        bottomBar = {
            BottomActions {
                GpPrimaryButton(
                    stringResource(R.string.timeout_summary),
                    onSummary,
                    modifier = Modifier.fillMaxWidth().testTag("timeout.summary"),
                )
            }
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
            Column(
                Modifier.widthIn(max = GpLayout.contentMax).fillMaxWidth().padding(GpLayout.gutter),
                verticalArrangement = Arrangement.spacedBy(GpSpace.s12),
            ) {
                Surface(color = Gp.colors.surface2, shape = RoundedCornerShape(GpRadius.m)) {
                    Icon(
                        painterResource(R.drawable.ic_timer),
                        contentDescription = null,
                        tint = Gp.colors.text2,
                        modifier = Modifier.padding(GpSpace.s8),
                    )
                }
                Text(stringResource(R.string.timeout_title), style = Gp.type.h1, modifier = Modifier.semantics { heading() })
                Text(
                    stringResource(R.string.timeout_message, screen.training.total - unansweredCount(screen), screen.training.total),
                    style = Gp.type.body,
                    color = Gp.colors.text2,
                )
            }
        }
    }
}

/** Язык разбора: выбранный на разборе или язык интерфейса. */
@Composable
private fun Screen.explanationInEnglish(): Boolean = english ?: (LocalConfiguration.current.locales[0].language == "en")

@Composable
private fun QuestionPane(
    s: Screen,
    section: StudySection,
    actions: SessionActions,
    repeat: SessionViewModel.RepeatState,
    theory: TheoryLinks?,
    calculator: CalculatorUi = CalculatorUi(),
    confirming: Boolean = false,
) {
    // Калькулятор (R13): в Quant, пока отвечают. Ушли с ответа (разбор, список вопросов, итог) или спрашивают, выйти ли
    // и завершить ли, — он закрывается, как у веба.
    val available = s.calculatorAvailable && !confirming
    val shown = available && calculator.open
    LaunchedEffect(available) { if (!available && calculator.open) actions.onCalculatorClose() }
    val window = Gp.isWide
    val button = remember { FocusRequester() }
    var wasShown by remember { mutableStateOf(shown) }
    var seenTransfer by remember { mutableStateOf(calculator.transfer?.id) }
    // Закрыли калькулятор — фокус возвращается на его кнопку: с клавиатуры можно открыть снова и листать вопросы. Закрыл
    // его перенос — фокус уже в поле, куда встало число (NumericResponse), как у веба.
    LaunchedEffect(shown) {
        val transferred = calculator.transfer?.id != seenTransfer
        seenTransfer = calculator.transfer?.id
        if (wasShown && !shown && available && !transferred) button.requestFocus()
        wasShown = shown
    }
    val fields = remember(s.question.id) { CalculatorFields() }
    var sheetHeight by remember { mutableIntStateOf(0) }
    val density = LocalDensity.current
    val link =
        CalculatorLink(
            transfer = calculator.transfer?.takeIf { it.questionId == s.question.id },
            fields = fields,
            folded = shown && !window && calculator.collapsed,
            onTransferred = actions.onCalculatorTransferred,
        )
    var areaPadding by remember { mutableStateOf(PaddingValues()) }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        // Над шторкой видна хотя бы шапка вопроса, как у веба (max-height шторки — высота без --space-72).
        val sheetMax = maxHeight - WindowInsets.statusBars.asPaddingValues().calculateTopPadding() - GpSpace.s72
        Scaffold(
            containerColor = Color.Transparent,
            topBar = {
                SessionHeader(
                    s,
                    section,
                    actions,
                    calculatorButton = if (available) CalculatorButton(calculator.open, button) else null,
                    calculatorSlot = s.training.session.section == Section.QUANT,
                )
            },
            bottomBar = {
                Column(Modifier.imePadding()) {
                    repeat.problem?.let { StatusLine(R.drawable.ic_error, startProblemText(it), Modifier.testTag("topic.problem")) }
                    QuestionActions(s, actions)
                }
            },
        ) { scaffold ->
            areaPadding = scaffold
            // Шторка лежит поверх низа экрана: вопрос заканчивается над ней, и любую его строку можно поднять над шторкой.
            val padding: PaddingValues =
                if (shown && !window) {
                    val sheet = with(density) { sheetHeight.toDp() }
                    object : PaddingValues by scaffold {
                        override fun calculateBottomPadding() = maxOf(scaffold.calculateBottomPadding(), sheet)
                    }
                } else {
                    scaffold
                }
            val notice: @Composable () -> Unit = {
                if (s.browsingPast) {
                    StatusLine(
                        R.drawable.ic_resume,
                        stringResource(R.string.question_past_notice, s.position + 1, s.frontier + 1),
                    )
                }
            }
            val scrolls = rememberQuestionScrolls(s.question.id, s.question.figure?.id, s.revealed)
            // Над развилкой раскладки, как и прокрутка: смена ширины окна не теряет недописанное число.
            val numericDraft = rememberNumericDraft(s.question, s.response)
            // Рисунок — часть условия: над вердиктом и вопросом, на планшете — слева от них, как у веба (FigureQuestion).
            val figure: @Composable () -> Unit = {
                s.question.figure?.let { figure -> key(figure.id) { DataFigureCard(figure, scroll = scrolls.figure) } }
            }
            val question: @Composable () -> Unit = {
                if (s.revealed) AnswerVerdict(s.question, s.training.answer(s.position), s.explanationInEnglish())
                QuestionHeading(s.question, section, onReport = { actions.onReport(s.position) })
                QuestionBody(s, actions, link, numericDraft)
            }

            // Под вопросом разбор отступает на s8; во главе своей колонки (обычный вопрос на планшете) — в линию с вердиктом
            // слева, как у сайта: от 900 px у `.explanation` нет отступов (обзор интерфейса 15.12.2026).
            val companion: @Composable (stacked: Boolean) -> Unit = { stacked ->
                if (s.revealed && (!s.browsingPast || s.pastExplanation)) {
                    ExplanationPanel(
                        question = s.question,
                        answer = s.training.answer(s.position),
                        english = s.explanationInEnglish(),
                        whyNotOpen = s.whyNotOpen,
                        onLanguage = actions.onLanguage,
                        onToggleWhyNot = actions.onToggleWhyNot,
                        onTopic = null,
                        topicStarting = repeat.starting,
                        modifier = if (stacked) Modifier.padding(top = GpSpace.s8) else Modifier,
                        theory = theory,
                    )
                } else if (s.browsingPast) {
                    LinkText(
                        stringResource(R.string.question_show_explanation),
                        actions.onPastExplanation,
                        Modifier.testTag("question.showExplanation"),
                    )
                }
            }
            if (s.question.passage != null && s.question.questionType != QuestionType.SELECT_IN_PASSAGE) {
                ReadingQuestionLayout(
                    padding = padding,
                    question = s.question,
                    firstForPassage =
                        s.training.session.items
                            .take(s.position)
                            .none { it.question.passage?.id == s.question.passage?.id },
                    revealed = s.revealed,
                ) {
                    notice()
                    question()
                    if (s.revealed) companion(true)
                }
            } else if (Gp.isWide && s.question.figure != null) {
                QuestionSplit(padding, "question", material = true, left = figure, right = {
                    notice()
                    question()
                    companion(true)
                }, leftScroll = scrolls.material, rightScroll = scrolls.question)
            } else if (Gp.isWide && s.question.questionType != QuestionType.SELECT_IN_PASSAGE) {
                QuestionSplit(padding, "question", material = false, left = {
                    notice()
                    question()
                }, right = { companion(false) }, leftScroll = scrolls.question, rightScroll = scrolls.explanation)
            } else {
                // Та же колонка вопроса, что слева на планшете: смена ширины окна не теряет место, а следующее задание
                // открывается сверху (внешнее ревью).
                SessionColumn(padding = padding, tag = "question", scroll = scrolls.question) {
                    notice()
                    figure()
                    question()
                    if (s.revealed) companion(true)
                }
            }
        }
        val transferTo = if (s.question.numericEntry?.format == NumericEntry.Format.NUMBER) actions.onCalculatorTransfer else null
        if (window) {
            // Окно возникает на месте лёгким увеличением от правого верхнего угла, у кнопки калькулятора, как у веба.
            AnimatedVisibility(
                visible = shown,
                enter =
                    fadeIn(tween(GpMotion.REVEAL, easing = GpMotion.EaseOut)) +
                        scaleIn(tween(GpMotion.REVEAL, easing = GpMotion.EaseOut), GpMotion.PRESS_SCALE, TransformOrigin(1f, 0f)),
                exit =
                    fadeOut(tween(GpMotion.REVEAL, easing = GpMotion.EaseOut)) +
                        scaleOut(tween(GpMotion.REVEAL, easing = GpMotion.EaseOut), GpMotion.PRESS_SCALE, TransformOrigin(1f, 0f)),
            ) {
                CalculatorWindowHost(
                    calculator,
                    s.question.id,
                    areaPadding,
                    fields,
                    actions.onCalculatorMove,
                ) { placement, drag, dragEnd, swap ->
                    CalculatorPanel(
                        calculator,
                        window = true,
                        onKey = actions.onCalculatorKey,
                        onClose = actions.onCalculatorClose,
                        onCollapse = actions.onCalculatorFold,
                        modifier = placement,
                        onTransfer = transferTo,
                        onDrag = drag,
                        onDragEnd = dragEnd,
                        onSwap = swap,
                    )
                }
            }
        } else {
            // Шторка только въезжает снизу, без прозрачности, как у веба.
            AnimatedVisibility(
                visible = shown,
                modifier = Modifier.align(Alignment.BottomCenter),
                enter = slideInVertically(tween(GpMotion.REVEAL, easing = GpMotion.EaseOut)) { it },
                exit = slideOutVertically(tween(GpMotion.REVEAL, easing = GpMotion.EaseOut)) { it },
            ) {
                CalculatorPanel(
                    calculator,
                    window = false,
                    onKey = actions.onCalculatorKey,
                    onClose = actions.onCalculatorClose,
                    onCollapse = actions.onCalculatorFold,
                    maxHeight = sheetMax,
                    onSettledHeight = { sheetHeight = it },
                    onTransfer = transferTo,
                )
            }
        }
    }
}

/** Кнопка калькулятора в шапке сессии: открыт — подсвечена, как у веба (aria-expanded). */
private data class CalculatorButton(
    val open: Boolean,
    val focus: FocusRequester,
)

/** Колонка сессии: на планшете — не шире 720 и по центру (режим фокуса, DESIGN.md «Навигация»). */
@Composable
private fun SessionColumn(
    padding: PaddingValues,
    tag: String,
    scroll: ScrollState = rememberScrollState(),
    content: @Composable () -> Unit,
) {
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Column(
            modifier =
                Modifier
                    .widthIn(max = GpLayout.contentMax + GpLayout.gutter * 2)
                    .fillMaxWidth()
                    .padding(padding)
                    .verticalScroll(scroll)
                    .padding(horizontal = GpLayout.gutter, vertical = GpSpace.s8)
                    .testTag(tag),
            verticalArrangement = Arrangement.spacedBy(GpSpace.s20),
        ) {
            content()
        }
    }
}

@Composable
private fun QuestionHeading(
    question: Question,
    section: StudySection,
    onReport: () -> Unit,
) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            text = question.typeLabel(),
            style = Gp.type.meta,
            color = section.ink(Gp.colors),
            modifier = Modifier.weight(1f),
        )
        TextButton(onClick = onReport, modifier = Modifier.testTag("question.report")) {
            Text(text = stringResource(R.string.question_report), style = Gp.type.caption, color = Gp.colors.text2)
        }
    }
}

@Composable
private fun QuestionBody(
    s: Screen,
    actions: SessionActions,
    calculator: CalculatorLink?,
    numericDraft: NumericDraft,
) {
    QuestionContent(
        s.question,
        if (s.revealed) s.training.answer(s.position)?.response ?: emptyResponse(s.question) else s.response,
        revealed = s.revealed,
        onEditResponse = actions.onEditResponse,
        selectionLimitHit = s.selectionLimitHit,
        includePassage = false,
        calculator = calculator,
        numericDraft = numericDraft,
    )
}

@Composable
internal fun PlainPrompt(question: Question) {
    MathAwareText(
        text = question.prompt,
        style = (if (Gp.isWide) Gp.type.qTextWide else Gp.type.qText).copy(localeList = English),
        color = Gp.colors.text,
        english = true,
        tag = "question.prompt",
        pretty = true,
    )
}

/** Quantitative Comparison (макет R9): условие по центру, две величины рядом. */
@Composable
fun Quantities(
    question: Question,
    modifier: Modifier = Modifier,
) {
    val colors = Gp.colors
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(GpSpace.s16)) {
        question.condition?.let {
            MathAwareText(
                text = it,
                style = (if (Gp.isWide) Gp.type.senseEn else Gp.type.lead).copy(localeList = English, fontFamily = MathFamily),
                color = colors.text,
                english = true,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
                tag = "question.condition",
                pretty = true,
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s12)) {
            Quantity(stringResource(R.string.quantity_a), question.quantityA.orEmpty(), Modifier.weight(1f))
            Quantity(stringResource(R.string.quantity_b), question.quantityB.orEmpty(), Modifier.weight(1f))
        }
    }
}

@Composable
private fun Quantity(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
) {
    Surface(color = Gp.colors.surface, shape = RoundedCornerShape(GpRadius.l), modifier = modifier) {
        Column(
            modifier = Modifier.padding(GpSpace.s16),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(GpSpace.s8),
        ) {
            Text(text = label, style = Gp.type.eyebrow, color = Gp.colors.text3)
            MathAwareText(
                text = value,
                style = (if (Gp.isWide) Gp.type.qTextWide else Gp.type.qText).copy(localeList = English, fontFamily = MathFamily),
                color = Gp.colors.text,
                english = true,
                textAlign = TextAlign.Center,
                pretty = true,
            )
        }
    }
}

/** Варианты до ответа: одна группа — строки с системным выбором; несколько пропусков — группы (i), (ii), (iii). */
@Composable
internal fun ChoosableOptions(
    question: Question,
    selection: List<String>,
    onSelect: (String) -> Unit,
) {
    val many = question.groups.size > 1
    Column(verticalArrangement = Arrangement.spacedBy(if (many) GpSpace.s16 else GpSpace.s8)) {
        question.groups.forEachIndexed { g, group ->
            if (many) {
                Text(
                    text = BLANK_NUMBERS.getOrElse(g) { "" },
                    style = Gp.type.seg,
                    color = Gp.colors.text2,
                )
            }
            if (many) {
                // Каждый пропуск — отдельная группа полного ответа (макет R5).
                Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
                    group.options.forEach { option ->
                        OptionRow(
                            option,
                            if (option.id in
                                selection
                            ) {
                                OptionMark.Selected
                            } else {
                                OptionMark.None
                            },
                            onClick = { onSelect(option.id) },
                        )
                    }
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
                    group.options.forEach { option ->
                        OptionRow(
                            option = option,
                            mark = if (option.id in selection) OptionMark.Selected else OptionMark.None,
                            multiple = question.questionType == QuestionType.MULTIPLE_CHOICE_MULTI || question.selectCount > 1,
                            onClick = { onSelect(option.id) },
                        )
                    }
                }
            }
        }
    }
}

/**
 * Варианты после ответа (макет R4): рядом только верный и ваш, остальные — одной тихой строкой. Условие, ваш и
 * верный ответ видны вместе — держать в памяти нечего (PRODUCT.md, «Accessibility»).
 */
@Composable
fun RevealedOptions(
    question: Question,
    chosen: List<String>,
    modifier: Modifier = Modifier,
) {
    val many = question.groups.size > 1
    var all by rememberSaveable(question.id) { mutableStateOf(false) }
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
        question.groups.forEachIndexed { g, group ->
            if (many) Text(BLANK_NUMBERS.getOrElse(g) { "" }, style = Gp.type.meta, color = Gp.colors.text2)
            val shown = group.options.filter { all || it.id in question.answer || it.id in chosen }

            shown.forEach { option ->
                OptionRow(
                    option = option,
                    mark =
                        when (option.id) {
                            in question.answer -> OptionMark.Correct
                            in chosen -> OptionMark.Wrong
                            else -> OptionMark.None
                        },
                    multiple = question.questionType == QuestionType.MULTIPLE_CHOICE_MULTI || question.selectCount > 1,
                    chosen = option.id in chosen,
                )
            }
        }
        if (!all && question.groups.flatMap { it.options }.any { it.id !in question.answer && it.id !in chosen }) {
            LinkText(stringResource(R.string.question_all_options), { all = true }, Modifier.testTag("question.allOptions"))
        }
    }
}

/** Шапка сессии: счётчик или таймер, инструменты, под ними полоса прогресса (R3, R14). */
@Composable
private fun SessionHeader(
    s: Screen,
    section: StudySection,
    actions: SessionActions,
    calculatorButton: CalculatorButton? = null,
    calculatorSlot: Boolean = false,
) {
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = GpLayout.sessionMax).fillMaxWidth().statusBarsPadding()) {
            Row(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = GpSize.opt)
                        .padding(horizontal = GpSpace.s4),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = actions.onClose, modifier = Modifier.testTag("session.close")) {
                    Icon(
                        painter = painterResource(R.drawable.ic_close),
                        contentDescription = stringResource(R.string.question_close),
                        tint = Gp.colors.text,
                    )
                }
                // «Практика»: место кнопки калькулятора справа уравновешено слева — счётчик Quant стоит там же, где у
                // Verbal, и не прыгает, когда кнопка исчезает после «Проверить» (обзор интерфейса 15.12.2026). В «Проверке»
                // кнопка не исчезает (разбора нет), а справа и так флажок и список: место таймера не отдаётся.
                if (calculatorSlot && !s.training.isCheck) Spacer(Modifier.size(GpSize.tapTarget))
                Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.Center) {
                    val remaining = s.remainingSeconds
                    if (remaining != null) {
                        TimerPill(remaining, s.position, s.training.total)
                    } else {
                        ProgressDots(s, section)
                    }
                }
                if (s.training.isCheck && !s.overview) {
                    IconButton(onClick = actions.onFlag, modifier = Modifier.testTag("question.flag")) {
                        Icon(
                            painter = painterResource(if (s.flagged) R.drawable.ic_flag_filled else R.drawable.ic_flag),
                            contentDescription = stringResource(if (s.flagged) R.string.question_unflag else R.string.question_flag),
                            tint = if (s.flagged) section.ink(Gp.colors) else Gp.colors.text,
                        )
                    }
                    IconButton(onClick = actions.onOverview, modifier = Modifier.testTag("question.overview")) {
                        Icon(
                            painter = painterResource(R.drawable.ic_grid_view),
                            contentDescription = stringResource(R.string.question_overview),
                            tint = Gp.colors.text,
                        )
                    }
                } else if (s.position > 0) {
                    PreviousButton(s, actions)
                } else {
                    Spacer(Modifier.size(GpSize.tapTarget))
                }
                if (calculatorButton != null) {
                    // Переключатель: диктор слышит, открыт ли калькулятор (у веба — aria-expanded); открытый подсвечен.
                    IconToggleButton(
                        checked = calculatorButton.open,
                        onCheckedChange = { actions.onCalculator() },
                        colors =
                            IconButtonDefaults.iconToggleButtonColors(
                                contentColor = Gp.colors.text,
                                checkedContentColor = Gp.colors.text,
                                checkedContainerColor = Gp.colors.surface3,
                            ),
                        modifier = Modifier.focusRequester(calculatorButton.focus).testTag("session.calculator"),
                    ) {
                        Icon(painterResource(R.drawable.ic_calculate), stringResource(R.string.calculator))
                    }
                } else if (calculatorSlot) {
                    Spacer(Modifier.size(GpSize.tapTarget))
                }
            }
            // Счётчик уже озвучивает номер: декоративная полоса не дублирует его для TalkBack.
            Box(
                Modifier
                    .padding(horizontal = GpLayout.gutter)
                    .fillMaxWidth()
                    .height(GpSpace.s2)
                    .background(Gp.colors.line)
                    .clearAndSetSemantics {},
            ) {
                Box(
                    Modifier
                        .fillMaxWidth((s.position + 1).toFloat() / s.training.total)
                        .height(GpSpace.s2)
                        .background(Gp.colors.text),
                )
            }
        }
    }
}

/** Конец сессии виден заранее (DESIGN.md, «Правило одной задачи»): «4 из 10». */

@Composable
private fun ProgressDots(
    s: Screen,
    section: StudySection,
) {
    val colors = Gp.colors
    val total = s.training.total
    val description = stringResource(R.string.question_progress_description, s.position + 1, total)
    Row(
        modifier = Modifier.semantics(mergeDescendants = true) { contentDescription = description }.testTag("session.progress"),
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s8),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text =
                s.training.session.section
                    .label(),
            style = Gp.type.meta,
            color = section.ink(Gp.colors),
        )
        Text(
            text = stringResource(R.string.question_of, s.position + 1, total),
            style = (if (Gp.isWide) Gp.type.sessionCountWide else Gp.type.sessionCount).copy(fontFeatureSettings = "tnum"),
            color = colors.text2,
        )
    }
}

/** Таймер «Проверки» (макет R14): виден всегда, без красного — спокойно, но честно. */
@Composable
private fun TimerPill(
    remaining: Int,
    position: Int,
    total: Int,
) {
    val minutes = remaining / SECONDS_PER_MINUTE
    val seconds = remaining % SECONDS_PER_MINUTE
    val description =
        if (minutes > 0) {
            pluralStringResource(R.plurals.timer_minutes_description, minutes, minutes, position + 1, total)
        } else {
            stringResource(R.string.timer_less_minute_description, position + 1, total)
        }
    Surface(
        color = Gp.colors.surface2,
        shape = CircleShape,
        modifier =
            Modifier.testTag("session.timer").clearAndSetSemantics {
                contentDescription = description
                liveRegion = LiveRegionMode.Polite
            },
    ) {
        // При крупном шрифте переносим целиком подпись прогресса под таймер:
        // цифры и слова остаются целыми, а шапка растёт вместе с пилюлей.
        FlowRow(
            modifier = Modifier.padding(horizontal = GpSpace.s14, vertical = GpSpace.s6),
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s8, Alignment.CenterHorizontally),
            verticalArrangement = Arrangement.spacedBy(GpSpace.s4),
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(GpSpace.s8),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.width(IntrinsicSize.Max).align(Alignment.CenterVertically),
            ) {
                Icon(
                    painter = painterResource(R.drawable.ic_timer),
                    contentDescription = null,
                    tint = Gp.colors.text2,
                    modifier = Modifier.size(GpSpace.s20),
                )
                Text(
                    text = TIMER_FORMAT.format(minutes, seconds),
                    style = Gp.type.scoreNum.copy(fontFeatureSettings = "tnum"),
                    color = if (remaining <= SECONDS_PER_MINUTE) Gp.colors.wrong else Gp.colors.text,
                    softWrap = false,
                )
            }
            Text(
                text = stringResource(R.string.question_of, position + 1, total),
                style = Gp.type.meta.copy(fontFeatureSettings = "tnum"),
                color = Gp.colors.text2,
                softWrap = false,
                modifier = Modifier.align(Alignment.CenterVertically),
            )
        }
    }
}

/**
 * Нижняя панель на bg: одна главная кнопка в одном месте, без затухания (каталог сессии). [end] — панель сессии на
 * планшете, как у сайта (#115, решение Даши 15.12.2026): под тонкой линией, кнопки справа по ширине своих подписей.
 */
@Composable
fun BottomActions(
    modifier: Modifier = Modifier,
    note: (@Composable () -> Unit)? = null,
    end: Boolean = false,
    content: @Composable () -> Unit,
) {
    val bg = Gp.colors.bg
    val line = Gp.colors.line
    Column(modifier = modifier.fillMaxWidth()) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .background(bg)
                    .then(
                        if (end) {
                            Modifier
                                .drawBehind {
                                    drawLine(
                                        line,
                                        Offset.Zero,
                                        Offset(size.width, 0f),
                                        GpSize.hairline.toPx(),
                                    )
                                }.padding(top = GpSpace.s12)
                        } else {
                            Modifier
                        },
                    ).navigationBarsPadding()
                    .then(if (end) Modifier else Modifier.padding(horizontal = GpLayout.gutter))
                    .padding(bottom = GpSpace.s12),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(GpSpace.s12),
        ) {
            // На планшете панель шириной с колонки вопроса (QuestionSplit: sessionMax, поля — внутри и один раз), её
            // подсказка и кнопки — у правого края колонок на любой ширине окна (внешнее ревью).
            val inner =
                Modifier
                    .widthIn(
                        max = GpLayout.sessionMax,
                    ).fillMaxWidth()
                    .then(if (end) Modifier.padding(horizontal = GpLayout.gutter) else Modifier)
            note?.let { Box(inner, contentAlignment = if (end) Alignment.CenterEnd else Alignment.Center) { it() } }
            Box(inner, contentAlignment = if (end) Alignment.CenterEnd else Alignment.TopStart) { content() }
        }
    }
}

/** Кнопка панели сессии: на телефоне — на всю ширину или остаток ряда, на планшете — по ширине подписи (#115). */
internal fun Modifier.actionWidth(wide: Boolean): Modifier = if (wide) this else fillMaxWidth()

@Composable
private fun QuestionActions(
    s: Screen,
    actions: SessionActions,
) {
    val total = s.training.total
    val nextLabel =
        if (s.isLast) {
            stringResource(if (s.training.isCheck) R.string.question_to_list else R.string.question_result)
        } else {
            stringResource(R.string.question_next_plain)
        }
    val wide = Gp.isWide
    when {
        s.browsingPast -> {
            BottomActions(end = wide) {
                GpPrimaryButton(
                    stringResource(R.string.question_return, s.frontier + 1),
                    actions.onNext,
                    modifier = Modifier.actionWidth(wide).testTag("question.return"),
                )
            }
        }

        s.training.isCheck -> {
            BottomActions(end = wide) {
                Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s12), verticalAlignment = Alignment.CenterVertically) {
                    PreviousButton(s, actions)
                    GpPrimaryButton(
                        text =
                            if (s.isLast) {
                                stringResource(R.string.question_to_list)
                            } else if (s.canCheck) {
                                stringResource(R.string.question_next_plain)
                            } else {
                                stringResource(R.string.question_skip)
                            },
                        onClick = actions.onNext,
                        modifier = (if (wide) Modifier else Modifier.weight(1f)).testTag("question.next"),
                    )
                }
            }
        }

        s.revealed -> {
            BottomActions(end = wide) {
                GpPrimaryButton(
                    text = nextLabel,
                    onClick = actions.onNext,
                    modifier = Modifier.actionWidth(wide).testTag("question.next"),
                )
            }
        }

        else -> {
            BottomActions(note = missingNote(s)?.let { text -> { Note(text) } }, end = wide) {
                ActionRow(
                    secondary = stringResource(R.string.question_dont_know) to actions.onDontKnow,
                    primary = stringResource(R.string.question_check),
                    onPrimary = actions.onCheck,
                    primaryEnabled = s.canCheck,
                    primaryTag = "question.check",
                    secondaryTag = "question.dontKnow",
                )
            }
        }
    }
}

/** Что ещё выбрать, чтобы «Проверить» включилась (макет R5); пока не выбрано ничего — молчим. */
@Composable
private fun missingNote(s: Screen): String? {
    val q = s.question
    if (s.selection.isEmpty()) return null
    val missing = s.missing
    if (missing.isEmpty()) return null
    if (q.questionType == QuestionType.MULTIPLE_CHOICE_MULTI && q.selectCount > 0) {
        val remaining = q.selectCount - s.selection.size
        return pluralStringResource(R.plurals.question_missing_choices, remaining, remaining)
    }
    return when {
        q.groups.size > 1 && missing.size == 1 -> stringResource(R.string.question_missing_blank, BLANK_NUMBERS[missing[0]])
        q.groups.size > 1 -> stringResource(R.string.question_missing_blanks, missing.joinToString(", ") { BLANK_NUMBERS[it] })
        q.selectCount > 1 -> stringResource(R.string.question_pick_one_more)
        else -> null
    }
}

@Composable
private fun Note(text: String) {
    Text(
        text = text,
        style = Gp.type.meta,
        color = Gp.colors.text2,
        textAlign = TextAlign.Center,
        modifier = Modifier.testTag("session.note"),
    )
}

@Composable
private fun ActionRow(
    secondary: Pair<String, () -> Unit>,
    primary: String,
    onPrimary: () -> Unit,
    primaryTag: String,
    primaryEnabled: Boolean = true,
    primaryBusy: Boolean = false,
    secondaryTag: String = "session.secondary",
) {
    val wide = Gp.isWide
    Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s12)) {
        // Вторичная — по своей ширине, главная — всё остальное: длинная подпись главной не переносится. На планшете обе —
        // по ширине подписей справа, как у сайта (#115).
        GpSecondaryButton(
            text = secondary.first,
            onClick = secondary.second,
            modifier = Modifier.testTag(secondaryTag),
        )
        GpPrimaryButton(
            text = primary,
            onClick = onPrimary,
            enabled = primaryEnabled,
            busy = primaryBusy,
            modifier = (if (wide) Modifier else Modifier.weight(1f)).testTag(primaryTag),
        )
    }
}

@Composable
private fun OverviewDetails(
    s: Screen,
    section: StudySection,
    actions: SessionActions,
) {
    val colors = Gp.colors
    val answered =
        s.training.session.items
            .count {
                (s.training.answer(it.position)?.response ?: emptyResponse(it.question)).isComplete(it.question)
            }
    val flagged = (0 until s.training.total).count { s.flaggedAt(it) }
    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(GpSpace.s20)) {
        Text(
            text = stringResource(R.string.question_overview),
            style = Gp.type.h2,
            color = colors.text,
            modifier = Modifier.semantics { heading() },
        )
        Text(
            text = stringResource(R.string.overview_summary, answered, s.training.total, flagged),
            style = Gp.type.meta,
            color = colors.text2,
        )
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
            verticalArrangement = Arrangement.spacedBy(GpSpace.s12),
        ) {
            repeat(s.training.total) { i -> OverviewCell(s, i, onClick = { actions.onGoTo(i) }) }
        }
    }
}

@Composable
private fun OverviewCell(
    s: Screen,
    position: Int,
    onClick: () -> Unit,
) {
    val colors = Gp.colors
    val answer = s.training.answer(position)
    val isAnswered = (answer?.response ?: emptyResponse(s.training.question(position))).isComplete(s.training.question(position))
    val isFlagged = s.flaggedAt(position)
    val state =
        listOfNotNull(
            stringResource(if (isAnswered) R.string.overview_answered else R.string.overview_empty),
            if (isFlagged) stringResource(R.string.overview_flagged) else null,
        ).joinToString(", ")
    val description = stringResource(R.string.overview_item, position + 1, state)
    Surface(
        onClick = onClick,
        color = if (isAnswered) colors.surface3 else colors.surface,
        shape = RoundedCornerShape(GpRadius.m),
        border =
            if (position ==
                s.position
            ) {
                BorderStroke(GpSize.hairline, colors.text)
            } else if (isAnswered) {
                BorderStroke(GpSize.hairline, colors.line)
            } else {
                null
            },
        modifier =
            Modifier
                .size(GpSize.button)
                .then(if (!isAnswered && position != s.position) Modifier.dashedOutline(colors.lineStrong, GpRadius.m) else Modifier)
                .semantics { contentDescription = description }
                .testTag("overview.$position"),
    ) {
        Box(contentAlignment = Alignment.Center) {
            Text(
                text = (position + 1).toString(),
                style = Gp.type.action.copy(fontFeatureSettings = "tnum"),
                color = colors.text,
            )
            if (isFlagged) {
                Icon(
                    painter = painterResource(R.drawable.ic_flag_filled),
                    contentDescription = null,
                    tint = colors.text,
                    modifier = Modifier.align(Alignment.TopEnd).size(GpSpace.s14),
                )
            }
        }
    }
}

/** Итог (макет R15): «7 из 10 верно», сколько шла, что повторить; дальше — повтор по ошибкам или «Готово». */
@Composable
private fun SummaryPane(
    s: Screen,
    result: TrainingResult,
    section: StudySection,
    repeat: SessionViewModel.RepeatState,
    actions: SessionActions,
    theory: TheoryLinks?,
) {
    val colors = Gp.colors
    val mistakes = result.review.sumOf { it.mistakes }
    Scaffold(
        containerColor = Color.Transparent,
        topBar = {
            Row(modifier = Modifier.statusBarsPadding().height(GpSize.opt).padding(horizontal = GpSpace.s4)) {
                IconButton(onClick = actions.onClose, modifier = Modifier.testTag("session.close")) {
                    Icon(
                        painter = painterResource(R.drawable.ic_close),
                        contentDescription = stringResource(R.string.summary_done),
                        tint = colors.text,
                    )
                }
            }
        },
        bottomBar = {
            BottomActions(note = repeat.problem?.let { p -> { Note(startProblemText(p)) } }) {
                if (result.review.isEmpty()) {
                    GpPrimaryButton(
                        text = stringResource(R.string.summary_done),
                        onClick = actions.onClose,
                        modifier = Modifier.fillMaxWidth().testTag("summary.done"),
                    )
                } else {
                    val count = TrainingRules.repeatCount(mistakes)
                    Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
                        GpPrimaryButton(
                            text = stringResource(R.string.summary_repeat, pluralStringResource(R.plurals.questions_count, count, count)),
                            onClick = actions.onRepeat,
                            busy = repeat.starting,
                            modifier = Modifier.fillMaxWidth().testTag("summary.repeat"),
                        )
                        TextButton(onClick = actions.onClose, modifier = Modifier.fillMaxWidth().testTag("summary.done")) {
                            Text(stringResource(R.string.summary_done), style = Gp.type.action)
                        }
                    }
                }
            }
        },
    ) { padding ->
        val score: @Composable () -> Unit = {
            Surface(color = colors.surface, shape = RoundedCornerShape(GpRadius.l), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(GpSpace.s24), verticalArrangement = Arrangement.spacedBy(GpSpace.s16)) {
                    Text(text = summaryLine(s, result), style = Gp.type.meta, color = colors.text2)
                    Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(GpSpace.s12)) {
                        Text(
                            text = result.correct.toString(),
                            style = (if (Gp.isWide) Gp.type.numXxlWide else Gp.type.numXxl).copy(fontFeatureSettings = "tnum"),
                            color = section.ink(colors),
                            modifier = Modifier.testTag("summary.correct"),
                        )
                        Text(
                            text = pluralStringResource(R.plurals.summary_correct_of, result.total, result.total),
                            style = if (Gp.isWide) Gp.type.numLabelWide else Gp.type.numLabel,
                            color = colors.text2,
                            modifier = Modifier.padding(bottom = GpSpace.s6),
                        )
                    }
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(GpSpace.s8),
                        verticalArrangement = Arrangement.spacedBy(GpSpace.s8),
                    ) {
                        s.training.session.items.forEach { item ->
                            val correct =
                                s.training
                                    .answer(item.position)
                                    ?.response
                                    ?.let { it.isCorrect(item.question) } == true
                            val summaryAnswerDescription =
                                stringResource(R.string.review_question, item.position + 1) + ", " +
                                    stringResource(if (correct) R.string.review_correct else R.string.review_wrong)
                            MarkDot(
                                correct,
                                if (correct) colors.right else colors.wrong,
                                Modifier.semantics { contentDescription = summaryAnswerDescription }.testTag(
                                    "summary.answer.${item.position}",
                                ),
                            )
                        }
                    }
                }
            }
            LinkText(stringResource(R.string.summary_all_answers), actions.onReview, Modifier.testTag("summary.review"))
            if (s.training.finish?.timedOut == true) {
                StatusLine(icon = R.drawable.ic_timer, text = stringResource(R.string.summary_timed_out))
            }
        }
        val review: @Composable () -> Unit = {
            if (result.review.isEmpty()) {
                // Ошибок темы нет, но вопросы могли остаться «не успел» — «без ошибок» при 1 из 3 звучало бы фальшиво.
                val text =
                    if (result.unanswered > 0) {
                        stringResource(
                            R.string.summary_ran_out,
                            pluralStringResource(R.plurals.questions_count, result.unanswered, result.unanswered),
                        )
                    } else {
                        stringResource(R.string.summary_perfect)
                    }
                Text(text = text, style = Gp.type.body, color = colors.text, modifier = Modifier.testTag("summary.noMistakes"))
            } else {
                Text(
                    text = stringResource(R.string.summary_review),
                    style = Gp.type.h2,
                    color = colors.text,
                    modifier = Modifier.padding(top = GpSpace.s8).semantics { heading() },
                )
                result.review.forEach { topic ->
                    if (theory != null && topic.hasTheory) {
                        ReviewTopic(topic, section, { theory.onOpen(topic.topicId) }, busy = false, theory = theory)
                    } else {
                        ReviewTopic(topic, section, { actions.onTopic(topic.topicId) }, repeat.starting)
                    }
                }
            }
        }
        if (Gp.isWide) {
            TrainingSplit(padding, "summary", score, review)
        } else {
            SessionColumn(padding = padding, tag = "summary") {
                score()
                review()
            }
        }
    }
}

@Composable
private fun ReviewTopic(
    topic: TopicReview,
    section: StudySection,
    onClick: () -> Unit,
    busy: Boolean,
    theory: TheoryLinks? = null,
) {
    val english = LocalConfiguration.current.locales[0].language == "en"
    val and = stringResource(R.string.summary_and)
    val numbers = topic.positions.map { (it + 1).toString() }
    val list = if (numbers.size == 1) numbers[0] else numbers.dropLast(1).joinToString(", ") + " $and " + numbers.last()
    val where =
        if (numbers.size == 1) stringResource(R.string.summary_question, list) else stringResource(R.string.summary_questions, list)
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = GpSize.tapTarget)
                .clickable(enabled = !busy, role = Role.Button, onClick = onClick)
                .testTag("summary.topic.${topic.topicId}"),
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
        // Как у веба: строка-ссылка — шеврон по середине строки, точка — у названия; тема без статьи — как раньше, сверху.
        verticalAlignment = if (theory != null) Alignment.CenterVertically else Alignment.Top,
    ) {
        Box(
            Modifier
                .align(Alignment.Top)
                .padding(top = GpSpace.s8)
                .size(GpSpace.s8)
                .background(section.color(Gp.colors), CircleShape),
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s2)) {
            Text(text = topic.title.pick(english), style = Gp.type.h3, color = Gp.colors.text)
            Text(
                text = pluralStringResource(R.plurals.summary_mistakes, topic.mistakes, topic.mistakes) + " · " + where,
                style = Gp.type.meta,
                color = Gp.colors.text2,
            )
            // R15 (решение Даши 09.12.2026, как у веба и Apple): ссылка на теорию — третьей строкой «книга Теория · 2 мин»,
            // шеврон справа — строка открывает экран (DESIGN.md, «Ссылки»). Название темы не сжимается меткой сбоку.
            if (theory != null) {
                Row(
                    modifier = Modifier.padding(top = GpSpace.s2),
                    horizontalArrangement = Arrangement.spacedBy(GpSpace.s6),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_tab_words),
                        contentDescription = null,
                        tint = Gp.colors.text3,
                        modifier = Modifier.size(GpSize.iconSm),
                    )
                    Text(theoryReview(topic.theoryMinutes), style = Gp.type.meta, color = Gp.colors.text2)
                }
            }
        }
        if (theory != null) {
            Icon(
                painter = painterResource(R.drawable.ic_chevron_right),
                contentDescription = null,
                tint = Gp.colors.text3,
                modifier = Modifier.size(GpSize.iconSm),
            )
        }
    }
}

/** «Verbal · Text Completion · 11 минут», у «Проверки» — «Проверка · Verbal · 17 минут из 18». */
@Composable
private fun summaryLine(
    s: Screen,
    result: TrainingResult,
): String {
    val session = s.training.session
    val (minutes, limit) =
        TrainingRules.summaryMinutes(result.durationSeconds, if (s.training.isCheck) session.timeLimitSeconds else null)
    // «11 минут» не разрывается переносом строки.
    val duration = pluralStringResource(R.plurals.training_minutes, minutes, minutes).replace(' ', NBSP)
    val sectionLabel = session.section.label()
    return if (limit != null) {
        listOf(
            stringResource(R.string.mode_check),
            sectionLabel,
            stringResource(R.string.summary_of_limit, duration, limit),
        ).joinToString(" · ")
    } else {
        (listOf(sectionLabel) + session.questionTypes.map { it.label() } + duration).joinToString(" · ")
    }
}

/** Ссылка-действие — цветом текста; томатный остаётся у главной кнопки (DESIGN.md). */
@Composable
fun LinkText(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    Box(
        modifier =
            modifier
                .heightIn(min = GpSize.tapTarget)
                .clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.CenterStart,
    ) {
        Text(text = text, style = Gp.type.action, color = Gp.colors.text)
    }
}

@Composable
internal fun startProblemText(problem: StartProblem): String =
    stringResource(
        when (problem) {
            StartProblem.NoQuestions -> R.string.builder_no_questions
            StartProblem.Offline -> R.string.builder_start_offline
            StartProblem.Failed -> R.string.builder_start_failed
        },
    )

private fun unansweredCount(s: Screen): Int =
    s.training.session.items.count {
        !(s.training.answer(it.position)?.response ?: emptyResponse(it.question)).isComplete(it.question)
    }

@Composable
private fun PreviousButton(
    s: Screen,
    actions: SessionActions,
) {
    IconButton(onClick = actions.onPrevious, enabled = s.position > 0, modifier = Modifier.testTag("question.previous")) {
        Icon(painterResource(R.drawable.ic_arrow_back), stringResource(R.string.question_previous), tint = Gp.colors.text)
    }
}
