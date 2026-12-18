package dev.greprepapp.app.feature.shell

import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.navigation3.rememberViewModelStoreNavEntryDecorator
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.ui.NavDisplay
import dev.greprepapp.app.feature.essay.EssayHomeSection
import dev.greprepapp.app.feature.essay.EssayScreen
import dev.greprepapp.app.feature.essay.EssayTopicsScreen
import dev.greprepapp.app.feature.theory.TheoryScreen
import dev.greprepapp.app.feature.training.ActiveTrainingViewModel
import dev.greprepapp.app.feature.training.BuilderScreen
import dev.greprepapp.app.feature.training.ReportScreen
import dev.greprepapp.app.feature.training.ReportTarget
import dev.greprepapp.app.feature.training.ReportTargetSaver
import dev.greprepapp.app.feature.training.ReviewItemScreen
import dev.greprepapp.app.feature.training.ReviewScreen
import dev.greprepapp.app.feature.training.SessionScreen
import dev.greprepapp.app.feature.training.label

/** Тренировки открываются поверх оболочки: внутри сессии вкладок нет. */
@Composable
fun MainScreen(
    appVersion: String,
    onSignOut: () -> Unit,
    modifier: Modifier = Modifier,
    shell: ShellViewModel = hiltViewModel(),
    trainings: ActiveTrainingViewModel = hiltViewModel(),
) {
    val profile by shell.shell.state.collectAsStateWithLifecycle()
    val theme by shell.themes.state.collectAsStateWithLifecycle()
    val action by shell.action.collectAsStateWithLifecycle()
    val settingFailed by shell.settingFailed.collectAsStateWithLifecycle()
    val signingOut by shell.signingOut.collectAsStateWithLifecycle()
    val signOutProblem by shell.signOutProblem.collectAsStateWithLifecycle()
    var picker by androidx.compose.runtime.saveable
        .rememberSaveable { androidx.compose.runtime.mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(profile.exam) { picker = false }
    val active by trainings.active.collectAsStateWithLifecycle()
    val stack = rememberNavBackStack(MainRoute.Tabs)
    var report by rememberSaveable(stateSaver = ReportTargetSaver) { androidx.compose.runtime.mutableStateOf<ReportTarget?>(null) }
    var thanks by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }
    val snackbar = remember { SnackbarHostState() }
    val reportThanks = stringResource(dev.greprepapp.app.R.string.report_thanks_short)
    androidx.compose.runtime.LaunchedEffect(thanks) {
        if (thanks) {
            // Material учитывает системную настройку времени для чтения уведомлений.
            snackbar.showSnackbar(reportThanks)
            thanks = false
        }
    }

    fun back() {
        stack.popUnlessRoot()
    }

    fun replaceTop(route: MainRoute) {
        stack.removeLastOrNull()
        stack.add(route)
    }

    // Двойное нажатие на ссылку не кладёт тот же экран в стопку дважды.
    fun open(route: MainRoute) {
        if (stack.lastOrNull() != route) stack.add(route)
    }

    fun toTabs() {
        shell.shell.refresh()
        while (stack.size > 1) stack.removeLastOrNull()
    }
    androidx.compose.runtime.LaunchedEffect(action.started) {
        action.started?.let {
            stack.add(MainRoute.Session(it))
            shell.consumeStarted()
        }
    }
    if (profile.exam == null) {
        ExamPicker(profile, shell.shell::choose, shell.shell::refresh)
        return
    }
    // Эссе с оценкой — тренировка GRE «Analyze an Issue»; у TOEFL вкладка «Экзамен» пока заглушка.
    val essays =
        if (profile.exam == dev.greprepapp.api.models.Exam.GRE) {
            remember(stack) {
                ExamEssays(
                    home = { onTopics -> EssayHomeSection(onTopics = onTopics, onOpen = { open(MainRoute.Essay(it)) }) },
                    topics = { onBack, onStarted -> EssayTopicsScreen(onBack = onBack, onStarted = onStarted) },
                    open = { open(MainRoute.Essay(it)) },
                )
            }
        } else {
            null
        }
    // «Прогресс» (G1, G7, G8): строки истории открывают сессию и разбор поверх вкладок, «Назад» оттуда — в историю.
    val progress =
        remember(stack) {
            ProgressScreens(
                tab = { navigation ->
                    dev.greprepapp.app.feature.progress
                        .ProgressTab(navigation)
                },
                history = {
                    onBack,
                    onTraining,
                    ->
                    dev.greprepapp.app.feature.progress
                        .HistoryScreen(onBack = onBack, onTraining = onTraining)
                },
                training = { trainingId, onBack ->
                    dev.greprepapp.app.feature.progress.HistoryTrainingScreen(
                        trainingId = trainingId,
                        onBack = onBack,
                        // Не закончена и на сервере — её открывает сессия, а G8 уходит из стопки вкладки.
                        onSession = {
                            onBack()
                            open(MainRoute.Session(it))
                        },
                        onQuestion = { position -> open(MainRoute.ReviewItem(trainingId, position)) },
                        onRepeatStarted = { open(MainRoute.Session(it)) },
                    )
                },
                openSession = { open(MainRoute.Session(it)) },
                openBuilder = { open(MainRoute.Builder(it)) },
            )
        }
    if (picker) {
        ExamSheet(
            state = profile,
            onChoose = { exam -> if (exam == profile.exam) picker = false else shell.shell.choose(exam) },
            onDismiss = { picker = false },
        )
    }
    androidx.compose.foundation.layout.Box(modifier = modifier) {
        NavDisplay(
            backStack = stack,
            onBack = ::back,
            modifier = Modifier,
            entryDecorators = listOf(rememberSaveableStateHolderNavEntryDecorator(), rememberViewModelStoreNavEntryDecorator()),
            entryProvider =
                entryProvider {
                    entry<MainRoute.Tabs> {
                        MainScaffold(
                            appVersion = appVersion,
                            onSignOut = { shell.signOut(onSignOut) },
                            signingOut = signingOut,
                            signOutProblem = signOutProblem,
                            profile = profile,
                            theme = theme,
                            settingFailed = settingFailed,
                            onLocale = shell.shell::locale,
                            onTheme = shell::theme,
                            onLargeText = shell::largeText,
                            onExam = { picker = true },
                            essays = essays,
                            progress = progress,
                            training = {
                                TrainingHome(
                                    state = profile,
                                    action = action,
                                    active = active?.takeIf { it.exam == profile.exam },
                                    onRefresh = shell.shell::refresh,
                                    onStart = shell::start,
                                    onContinue = { stack.add(MainRoute.Session(it)) },
                                    onBuilder = { stack.add(MainRoute.Builder(it)) },
                                )
                            },
                        )
                    }
                    entry<MainRoute.Builder> { route ->
                        BuilderScreen(
                            prefill = route.prefill,
                            onBack = ::back,
                            onStarted = { replaceTop(MainRoute.Session(it)) },
                        )
                    }
                    entry<MainRoute.Session> { route ->
                        SessionScreen(
                            trainingId = route.trainingId,
                            onClose = ::toTabs,
                            onReview = { stack.add(MainRoute.Review(route.trainingId)) },
                            onReport = { report = it },
                            onRepeatStarted = { replaceTop(MainRoute.Session(it)) },
                            onTheory = { open(MainRoute.Theory(it)) },
                        )
                    }
                    entry<MainRoute.Review> { route ->
                        ReviewScreen(
                            trainingId = route.trainingId,
                            onBack = ::back,
                            onOpen = { stack.add(MainRoute.ReviewItem(route.trainingId, it)) },
                            onOpenPositions = { p, order -> stack.add(MainRoute.ReviewItem(route.trainingId, p, order)) },
                            onTopicStarted = { stack.add(MainRoute.Session(it)) },
                            onReport = { report = it },
                            onTheory = { open(MainRoute.Theory(it)) },
                        )
                    }
                    entry<MainRoute.ReviewItem> { route ->
                        ReviewItemScreen(
                            trainingId = route.trainingId,
                            position = route.position,
                            positions = route.positions,
                            onTopicStarted = { stack.add(MainRoute.Session(it)) },
                            onSummary = { while (stack.size > 1 && stack.last() !is MainRoute.Session) stack.removeLastOrNull() },
                            onBack = ::back,
                            onReport = { report = it },
                            onTheory = { open(MainRoute.Theory(it)) },
                        )
                    }
                    entry<MainRoute.Essay> { route ->
                        EssayScreen(essayId = route.essayId, onClose = ::back)
                    }
                    entry<MainRoute.Theory> { route ->
                        TheoryScreen(
                            topicId = route.topicId,
                            onBack = ::back,
                            onPractice = { open(MainRoute.Builder(it)) },
                        )
                    }
                },
        )
        SnackbarHost(
            hostState = snackbar,
            modifier =
                Modifier
                    .align(androidx.compose.ui.Alignment.BottomCenter)
                    .padding(
                        horizontal = greprep.design.GpLayout.gutter,
                        vertical =
                            greprep.design.GpSize.button * 2 + greprep.design.GpSpace.s24,
                    ),
        ) { data -> Snackbar(data, modifier = Modifier.testTag("report.sent")) }
        report?.let { target ->
            androidx.compose.runtime.key(target.trainingId, target.position) {
                ReportScreen(
                    target.questionId,
                    target.trainingId,
                    target.position,
                    target.questionType.label(),
                    onBack = { report = null },
                    translationAllowed = target.translationAllowed,
                    onSent = {
                        report = null
                        thanks = true
                    },
                )
            }
        }
    }
}
