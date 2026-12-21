package dev.greprepapp.app.snapshots

import androidx.compose.runtime.Composable
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollToNode
import com.github.takahirom.roborazzi.RobolectricDeviceQualifiers
import dev.greprepapp.app.feature.progress.HistoryContent
import dev.greprepapp.app.feature.progress.HistoryTrainingContent
import dev.greprepapp.app.feature.progress.HistoryTrainingViewModel
import dev.greprepapp.app.feature.progress.HistoryViewModel
import dev.greprepapp.app.feature.progress.ProgressContent
import dev.greprepapp.app.feature.progress.ProgressNavigation
import dev.greprepapp.app.feature.progress.ProgressViewModel
import dev.greprepapp.app.feature.shell.AppTab
import dev.greprepapp.app.feature.shell.MainScaffold
import dev.greprepapp.app.feature.shell.ProgressScreens
import dev.greprepapp.app.feature.training.SessionViewModel
import dev.greprepapp.app.feature.training.TrainingProblem
import dev.greprepapp.app.testing.ProgressFixtures
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Готовые состояния «Прогресса» (G1, G6–G8) для снимков телефона и планшета. */
object ProgressScreensFixtures {
    private val base = ProgressViewModel.UiState(today = ProgressFixtures.today, zone = ProgressFixtures.zone)
    val ready =
        base.copy(
            exam = dev.greprepapp.api.models.Exam.GRE,
            progress = ProgressFixtures.progress,
            calendar = ProgressFixtures.calendar,
            history = ProgressFixtures.history,
            loading = false,
        )
    val empty = base.copy(progress = ProgressFixtures.empty, loading = false)
    val loading = base
    val offline = base.copy(loading = false, problem = TrainingProblem.Offline)
    val stale = ready.copy(problem = TrainingProblem.Failed)
    val monthFailed = ready.copy(month = ProgressViewModel.Month(java.time.YearMonth.of(2026, 11), problem = TrainingProblem.Failed))

    val history =
        HistoryViewModel.UiState(
            exam = dev.greprepapp.api.models.Exam.GRE,
            filters = listOf(dev.greprepapp.api.models.Section.VERBAL, dev.greprepapp.api.models.Section.QUANT),
            items = ProgressFixtures.historyPage.items,
            next = ProgressFixtures.historyPage.next,
            loading = false,
            today = ProgressFixtures.today,
            zone = ProgressFixtures.zone,
        )
    val historyMoreFailed = history.copy(moreProblem = TrainingProblem.Offline)
    val historyEmptySection = history.copy(section = dev.greprepapp.api.models.Section.QUANT, items = emptyList(), next = null)

    val training = HistoryTrainingViewModel.UiState.Ready(ProgressFixtures.finished, ProgressFixtures.today, ProgressFixtures.zone)

    /** Вкладка «Прогресс» в оболочке: заголовок, панель вкладок, прокрутка — как в приложении. */
    @Composable
    fun Tab(state: ProgressViewModel.UiState) =
        MainScaffold(
            appVersion = "0.1.0 (1)",
            onSignOut = {},
            initialTab = AppTab.Progress,
            profile = ShellFixtures.history,
            progress =
                ProgressScreens(
                    tab = { navigation: ProgressNavigation -> ProgressContent(state, navigation) },
                    history = { _, _ -> },
                    training = { _, _ -> },
                    openSession = {},
                    openBuilder = {},
                ),
        ) {}

    @Composable
    fun History(state: HistoryViewModel.UiState) = HistoryContent(state, {}, {})

    @Composable
    fun Training(state: HistoryTrainingViewModel.UiState = training) = HistoryTrainingContent(state, SessionViewModel.RepeatState(), {}, {})
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "ru-" + RobolectricDeviceQualifiers.MediumPhone)
class ProgressSnapshotTest(
    theme: String,
    private val large: Boolean,
) : SnapshotBase(theme) {
    private val suffix get() = if (large) "-large" else ""

    @Test fun progress() = snap("progress-g1$suffix", large = large) { ProgressScreensFixtures.Tab(ProgressScreensFixtures.ready) }

    @Test fun progressCalendar() =
        snap("progress-g1-calendar$suffix", large = large, beforeCapture = {
            compose.onNodeWithTag("shell.scroll").performScrollToNode(hasTestTag("progress.allHistory"))
        }) { ProgressScreensFixtures.Tab(ProgressScreensFixtures.ready) }

    @Test fun empty() = snap("progress-g6$suffix", large = large) { ProgressScreensFixtures.Tab(ProgressScreensFixtures.empty) }

    @Test fun loading() = snap("progress-g1-loading$suffix", large = large) { ProgressScreensFixtures.Tab(ProgressScreensFixtures.loading) }

    @Test fun offline() = snap("progress-g1-offline$suffix", large = large) { ProgressScreensFixtures.Tab(ProgressScreensFixtures.offline) }

    @Test fun stale() = snap("progress-g1-stale$suffix", large = large) { ProgressScreensFixtures.Tab(ProgressScreensFixtures.stale) }

    @Test fun monthFailed() =
        snap("progress-g1-month-failed$suffix", large = large, beforeCapture = {
            compose.onNodeWithTag("shell.scroll").performScrollToNode(hasTestTag("progress.month.grid"))
        }) { ProgressScreensFixtures.Tab(ProgressScreensFixtures.monthFailed) }

    @Test fun history() = snap("progress-g7$suffix", large = large) { ProgressScreensFixtures.History(ProgressScreensFixtures.history) }

    @Test fun historyMore() =
        snap("progress-g7-more$suffix", large = large, beforeCapture = {
            compose.onNodeWithTag("history.list").performScrollToNode(hasTestTag("history.more"))
        }) { ProgressScreensFixtures.History(ProgressScreensFixtures.historyMoreFailed) }

    @Test fun historyEmptySection() =
        snap("progress-g7-empty$suffix", large = large) {
            ProgressScreensFixtures.History(ProgressScreensFixtures.historyEmptySection)
        }

    @Test fun training() = snap("progress-g8$suffix", large = large) { ProgressScreensFixtures.Training() }

    @Test fun trainingQuestions() =
        snap("progress-g8-questions$suffix", large = large, beforeCapture = {
            compose.onNodeWithTag("historyTraining.ready").performScrollToNode(hasTestTag("historyTraining.question.2"))
        }) { ProgressScreensFixtures.Training() }

    @Test fun trainingOffline() =
        snap("progress-g8-offline$suffix", large = large) {
            ProgressScreensFixtures.Training(HistoryTrainingViewModel.UiState.Failed(TrainingProblem.Offline))
        }

    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}-large={1}")
        fun themes() =
            listOf(arrayOf<Any>("light", false), arrayOf<Any>("dark", false), arrayOf<Any>("light", true), arrayOf<Any>("dark", true))
    }
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "ru-" + RobolectricDeviceQualifiers.MediumTablet)
class ProgressTabletSnapshotTest(
    theme: String,
) : SnapshotBase(theme) {
    @Test fun progress() = snap("tablet-progress-g1") { ProgressScreensFixtures.Tab(ProgressScreensFixtures.ready) }

    @Test fun progressLarge() =
        snap(
            "tablet-progress-g1-large",
            large = true,
        ) { ProgressScreensFixtures.Tab(ProgressScreensFixtures.ready) }

    @Test fun history() = snap("tablet-progress-g7") { ProgressScreensFixtures.History(ProgressScreensFixtures.history) }

    @Test fun historyLarge() =
        snap("tablet-progress-g7-large", large = true) {
            ProgressScreensFixtures.History(ProgressScreensFixtures.history)
        }

    @Test fun training() = snap("tablet-progress-g8") { ProgressScreensFixtures.Training() }

    @Test fun trainingLarge() = snap("tablet-progress-g8-large", large = true) { ProgressScreensFixtures.Training() }

    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun themes() = listOf(arrayOf<Any>("light"), arrayOf<Any>("dark"))
    }
}
