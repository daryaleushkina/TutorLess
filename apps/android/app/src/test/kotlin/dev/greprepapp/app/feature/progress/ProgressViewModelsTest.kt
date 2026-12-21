package dev.greprepapp.app.feature.progress

import androidx.lifecycle.SavedStateHandle
import dev.greprepapp.api.models.ActiveExam
import dev.greprepapp.api.models.Exam
import dev.greprepapp.api.models.Section
import dev.greprepapp.api.models.TrainingHistory
import dev.greprepapp.api.models.TrainingMode
import dev.greprepapp.app.feature.shell.ShellRepository
import dev.greprepapp.app.feature.training.SessionViewModel
import dev.greprepapp.app.feature.training.StartProblem
import dev.greprepapp.app.feature.training.TrainingProblem
import dev.greprepapp.app.feature.training.TrainingRepository
import dev.greprepapp.app.testing.FakeAccountApi
import dev.greprepapp.app.testing.Fixtures
import dev.greprepapp.app.testing.MainDispatcherRule
import dev.greprepapp.app.testing.ProgressFixtures
import dev.greprepapp.app.testing.Reply
import dev.greprepapp.app.testing.TestGraph
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** «Прогресс» (G1), «Вся история» (G7) и тренировка из истории (G8): загрузка, отказы, повтор, листание и страницы. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class ProgressViewModelsTest {
    @get:Rule val main = MainDispatcherRule()

    @get:Rule val folder = TemporaryFolder()

    private lateinit var graph: TestGraph
    private lateinit var account: FakeAccountApi
    private lateinit var shell: ShellRepository

    private fun TestScope.setup() {
        graph = TestGraph(this, main.dispatcher, folder.root, token = "token").also { it.settle() }
        account = FakeAccountApi()
        shell =
            ShellRepository(
                account,
                graph.publicApi,
                graph.trainingsApi,
                graph.session,
                graph.holder,
                graph.cache,
                graph.reporter,
                graph.network,
                graph.foreground,
                graph.appScope,
            )
        graph.settle()
    }

    private fun TestScope.done() {
        advanceUntilIdle()
        graph.appScope.cancel()
    }

    private fun repository() = ProgressRepository(graph.trainingsApi, graph.session, graph.reporter)

    private fun progress() = ProgressViewModel(repository(), shell, graph.clock, graph.network, graph.trainings, graph.foreground)

    private fun history(saved: SavedStateHandle = SavedStateHandle()) =
        HistoryViewModel(repository(), shell, graph.clock, saved, graph.network, graph.trainings, graph.foreground)

    @Test
    fun progressLoadsThreeRequestsForTheActiveExam() =
        runTest(main.dispatcher) {
            setup()
            val vm = progress()
            advanceUntilIdle()
            val s = vm.state.value
            assertTrue(s.ready)
            assertFalse(s.empty)
            assertEquals(ProgressFixtures.progress, s.progress)
            // Сколько строк — решает сервер по limit: экран показывает то, что пришло.
            assertEquals(ProgressFixtures.historyPage.items, s.history)
            assertEquals(
                Exam.GRE to TrainingRepository.SUPPORTED,
                graph.trainingsApi.progressCalls
                    .last()
                    .let { it.first to it.third },
            )
            // Текущий месяц — по часам устройства (часы теста — октябрь 2026).
            assertEquals(listOf("2026-10"), graph.trainingsApi.calendarCalls)
            assertEquals(Triple(null, ProgressViewModel.HISTORY_LIMIT, null), graph.trainingsApi.historyCalls.last())
            done()
        }

    @Test
    fun noAnswersYetIsTheEmptyTab() =
        runTest(main.dispatcher) {
            setup()
            graph.trainingsApi.progress = Reply.Ok(ProgressFixtures.empty)
            graph.trainingsApi.calendar = { Reply.NetworkDown }
            val vm = progress()
            advanceUntilIdle()
            // Пустой «Прогресс» не ждёт календарь и историю.
            assertTrue(vm.state.value.ready)
            assertTrue(vm.state.value.empty)
            done()
        }

    @Test
    fun aFailedRefreshKeepsTheDataAndTheNetworkReturnReloads() =
        runTest(main.dispatcher) {
            setup()
            val vm = progress()
            advanceUntilIdle()
            graph.trainingsApi.progress = Reply.NetworkDown
            vm.left()
            vm.shown()
            advanceUntilIdle()
            assertTrue(vm.state.value.ready)
            assertEquals(TrainingProblem.Offline, vm.state.value.problem)
            assertEquals(ProgressFixtures.progress, vm.state.value.progress)
            graph.trainingsApi.progress = Reply.Ok(ProgressFixtures.progress.copy(weakTopic = null))
            graph.network.isOnline.value = false
            advanceUntilIdle()
            graph.network.isOnline.value = true
            advanceUntilIdle()
            assertNull(vm.state.value.problem)
            assertNull(
                vm.state.value.progress
                    ?.weakTopic,
            )
            done()
        }

    @Test
    fun withoutDataAFailureHoldsUntilTheRetryAnswers() =
        runTest(main.dispatcher) {
            setup()
            graph.trainingsApi.progress = Reply.Error(500)
            val vm = progress()
            advanceUntilIdle()
            assertFalse(vm.state.value.ready)
            assertEquals(TrainingProblem.Failed, vm.state.value.problem)
            graph.trainingsApi.progress = Reply.Ok(ProgressFixtures.progress)
            val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
            graph.trainingsApi.progressGate = gate
            vm.retry()
            advanceUntilIdle()
            // Пока ответа нет — отказ на месте, кнопка «Загружаем…» (#110).
            assertEquals(TrainingProblem.Failed, vm.state.value.problem)
            assertTrue(vm.state.value.retrying)
            gate.complete(Unit)
            advanceUntilIdle()
            assertNull(vm.state.value.problem)
            assertFalse(vm.state.value.retrying)
            assertTrue(vm.state.value.ready)
            done()
        }

    @Test
    fun theFirstShowIsNotAReturn() =
        runTest(main.dispatcher) {
            setup()
            val vm = progress()
            advanceUntilIdle()
            vm.shown()
            advanceUntilIdle()
            assertEquals(1, graph.trainingsApi.progressCalls.size)
            vm.left()
            vm.shown()
            advanceUntilIdle()
            assertEquals(2, graph.trainingsApi.progressCalls.size)
            done()
        }

    @Test
    fun monthsGoBackToTheFirstAnswerAndForwardToTheCurrentOne() =
        runTest(main.dispatcher) {
            setup()
            graph.trainingsApi.calendar = { month -> Reply.Ok(ProgressFixtures.calendar.copy(month = month, firstMonth = "2026-09")) }
            val vm = progress()
            advanceUntilIdle()
            vm.showMonth(1)
            assertNull(vm.state.value.month)
            vm.showMonth(-1)
            advanceUntilIdle()
            assertEquals(
                "2026-09",
                vm.state.value.month
                    ?.calendar
                    ?.month,
            )
            assertTrue(vm.state.value.moved)
            vm.showMonth(-1)
            assertEquals(
                java.time.YearMonth.of(2026, 9),
                vm.state.value.month
                    ?.month,
            )
            vm.showMonth(1)
            assertNull(vm.state.value.month)
            // Вернулись в уже взятый месяц — без нового запроса.
            vm.showMonth(-1)
            advanceUntilIdle()
            assertEquals(listOf("2026-10", "2026-09"), graph.trainingsApi.calendarCalls)
            done()
        }

    @Test
    fun aFailedMonthIsRetried() =
        runTest(main.dispatcher) {
            setup()
            var down = false
            graph.trainingsApi.calendar =
                { month -> if (down) Reply.Error(500) else Reply.Ok(ProgressFixtures.calendar.copy(month = month, firstMonth = "2026-08")) }
            val vm = progress()
            advanceUntilIdle()
            down = true
            vm.showMonth(-1)
            advanceUntilIdle()
            assertEquals(
                TrainingProblem.Failed,
                vm.state.value.month
                    ?.problem,
            )
            down = false
            vm.retryMonth()
            advanceUntilIdle()
            assertEquals(
                "2026-09",
                vm.state.value.month
                    ?.calendar
                    ?.month,
            )
            assertNull(
                vm.state.value.month
                    ?.problem,
            )
            done()
        }

    @Test
    fun anotherExamIsAnotherProgress() =
        runTest(main.dispatcher) {
            setup()
            val vm = progress()
            advanceUntilIdle()
            account.user = account.user.copy(activeExam = ActiveExam.TOEFL)
            shell.refresh()
            advanceUntilIdle()
            assertEquals(Exam.TOEFL, vm.state.value.exam)
            assertEquals(
                Exam.TOEFL,
                graph.trainingsApi.progressCalls
                    .last()
                    .first,
            )
            done()
        }

    @Test
    fun historyPagesAppendAndAFailedPageKeepsTheLoaded() =
        runTest(main.dispatcher) {
            setup()
            val second =
                TrainingHistory(
                    items = ProgressFixtures.history.take(1).map { it.copy(id = "33333333-0000-4000-8000-000000000001") },
                    next = null,
                )
            var failing = true
            graph.trainingsApi.history = { _, cursor ->
                when {
                    cursor == null -> Reply.Ok(ProgressFixtures.historyPage)
                    failing -> Reply.NetworkDown
                    else -> Reply.Ok(second)
                }
            }
            val vm = history()
            advanceUntilIdle()
            assertEquals(
                6,
                vm.state.value.items
                    ?.size,
            )
            assertEquals("cursor-2", vm.state.value.next)
            vm.loadMore()
            advanceUntilIdle()
            assertEquals(TrainingProblem.Offline, vm.state.value.moreProblem)
            assertEquals(
                6,
                vm.state.value.items
                    ?.size,
            )
            failing = false
            vm.loadMore()
            advanceUntilIdle()
            assertEquals(
                7,
                vm.state.value.items
                    ?.size,
            )
            assertNull(vm.state.value.next)
            assertEquals(listOf(null, "cursor-2", "cursor-2"), graph.trainingsApi.historyCalls.map { it.third })
            assertEquals(
                HistoryViewModel.PAGE,
                graph.trainingsApi.historyCalls
                    .first()
                    .second,
            )
            done()
        }

    @Test
    fun aFilterKeepsThePreviousListOnlineAndDropsItOffline() =
        runTest(main.dispatcher) {
            setup()
            val saved = SavedStateHandle()
            val vm = history(saved)
            advanceUntilIdle()
            graph.trainingsApi.history =
                { section, _ -> Reply.Ok(TrainingHistory(ProgressFixtures.historyPage.items.filter { it.section == section }, null)) }
            vm.select(Section.QUANT)
            // Пока грузится — прежний список под «занято».
            assertTrue(vm.state.value.placeholder)
            assertEquals(
                6,
                vm.state.value.items
                    ?.size,
            )
            advanceUntilIdle()
            assertFalse(vm.state.value.placeholder)
            assertTrue(
                vm.state.value.items!!
                    .all { it.section == Section.QUANT },
            )
            assertEquals("quant", saved.get<String>("progress.history.section"))
            graph.network.isOnline.value = false
            graph.trainingsApi.history = { _, _ -> Reply.NetworkDown }
            vm.select(null)
            assertNull(vm.state.value.items)
            advanceUntilIdle()
            assertEquals(TrainingProblem.Offline, vm.state.value.problem)
            // Сеть вернулась — список «Все» сам.
            graph.trainingsApi.history = { _, _ -> Reply.Ok(ProgressFixtures.historyPage) }
            graph.network.isOnline.value = true
            advanceUntilIdle()
            assertEquals(
                6,
                vm.state.value.items
                    ?.size,
            )
            done()
        }

    @Test
    fun theFilterIsRestoredAndOffersSectionsWithQuestions() =
        runTest(main.dispatcher) {
            setup()
            val vm = history(SavedStateHandle(mapOf("progress.history.section" to "quant")))
            advanceUntilIdle()
            assertEquals(Section.QUANT, vm.state.value.section)
            assertEquals(
                Section.QUANT,
                graph.trainingsApi.historyCalls
                    .last()
                    .first,
            )
            val withQuestions =
                Fixtures.options().types.filter { type ->
                    type.topics.any {
                        it.available.easy + it.available.medium +
                            it.available.hard >
                            0
                    }
                }
            assertEquals(ProgressRules.historyFilters(withQuestions.map { it.section }, Section.QUANT), vm.state.value.filters)
            done()
        }

    private fun trainingVm(id: String) = HistoryTrainingViewModel(id, graph.trainings, graph.network, graph.clock)

    @Test
    fun aFinishedTrainingFromHistoryIsReadyAndRepeatsMistakes() =
        runTest(main.dispatcher) {
            setup()
            val finished = ProgressFixtures.finished
            graph.trainingsApi.stored[finished.id] =
                Reply.Ok(
                    finished.session.copy(
                        finishedAt = "2026-12-17T11:32:00Z",
                        timedOut = false,
                        items = finished.session.items.map { it.copy(answer = finished.answers[it.position]?.toGivenAnswer()) },
                    ),
                )
            val vm = trainingVm(finished.id)
            advanceUntilIdle()
            val ready = vm.state.value as HistoryTrainingViewModel.UiState.Ready
            assertEquals(setOf(0, 1), ready.training.answers.keys)
            graph.trainingsApi.start = Reply.Ok(Fixtures.session(Fixtures.se, id = "repeat"))
            vm.repeatMistakes()
            advanceUntilIdle()
            assertEquals("repeat", vm.repeat.value.started)
            val request = graph.trainingsApi.starts.last()
            assertEquals(TrainingMode.PRACTICE, request.mode)
            assertEquals(setOf(Fixtures.se.topicId, "cause-effect"), request.topicIds?.toSet())
            vm.consumeStarted()
            assertEquals(SessionViewModel.RepeatState(), vm.repeat.value)
            done()
        }

    @Test
    fun aRepeatWithoutNetworkSaysSo() =
        runTest(main.dispatcher) {
            setup()
            val finished = ProgressFixtures.finished
            graph.trainingsApi.stored[finished.id] =
                Reply.Ok(
                    finished.session.copy(
                        finishedAt = "2026-12-17T11:32:00Z",
                        timedOut = false,
                        items =
                            finished.session.items.map {
                                it.copy(answer = finished.answers[it.position]?.toGivenAnswer())
                            },
                    ),
                )
            val vm = trainingVm(finished.id)
            advanceUntilIdle()
            graph.trainingsApi.start = Reply.NetworkDown
            vm.repeatMistakes()
            advanceUntilIdle()
            assertEquals(StartProblem.Offline, vm.repeat.value.problem)
            done()
        }

    @Test
    fun unfinishedMissingAndOfflineStatesOfAHistoryTraining() =
        runTest(main.dispatcher) {
            setup()
            graph.trainingsApi.stored["half"] = Reply.Ok(Fixtures.session(Fixtures.tc1, id = "half"))
            val half = trainingVm("half")
            advanceUntilIdle()
            assertEquals(HistoryTrainingViewModel.UiState.Unfinished, half.state.value)
            val missing = trainingVm("nowhere")
            advanceUntilIdle()
            assertEquals(HistoryTrainingViewModel.UiState.Missing, missing.state.value)
            graph.trainingsApi.stored["far"] = Reply.NetworkDown
            val far = trainingVm("far")
            advanceUntilIdle()
            assertEquals(HistoryTrainingViewModel.UiState.Failed(TrainingProblem.Offline), far.state.value)
            graph.trainingsApi.stored["far"] =
                Reply.Ok(Fixtures.session(Fixtures.tc1, id = "far").copy(finishedAt = "2026-10-06T08:10:00Z", timedOut = false))
            graph.network.isOnline.value = false
            advanceUntilIdle()
            graph.network.isOnline.value = true
            advanceUntilIdle()
            assertTrue(far.state.value is HistoryTrainingViewModel.UiState.Ready)
            graph.trainingsApi.stored["gone"] = Reply.Error(500)
            val gone = trainingVm("gone")
            advanceUntilIdle()
            graph.trainingsApi.stored["gone"] =
                Reply.Ok(Fixtures.session(Fixtures.tc1, id = "gone").copy(finishedAt = "2026-10-06T08:10:00Z", timedOut = false))
            gone.retry()
            assertEquals(HistoryTrainingViewModel.UiState.Failed(TrainingProblem.Failed, retrying = true), gone.state.value)
            advanceUntilIdle()
            assertTrue(gone.state.value is HistoryTrainingViewModel.UiState.Ready)
            done()
        }

    @Test
    fun answersReachingTheServerAndTheReturnFromBackgroundReloadProgress() =
        runTest(main.dispatcher) {
            setup()
            val vm = progress()
            advanceUntilIdle()
            assertEquals(1, graph.trainingsApi.progressCalls.size)
            graph.trainingsApi.start = Reply.Ok(Fixtures.session(Fixtures.tc1, id = "fresh"))
            graph.trainings.start(Fixtures.timedPreset.request)
            graph.trainings.answer(
                "fresh",
                0,
                dev.greprepapp.app.feature.training.Response
                    .Options(listOf("A")),
            )
            advanceUntilIdle()
            assertEquals(2, graph.trainingsApi.progressCalls.size)
            graph.foreground.events.tryEmit(Unit)
            advanceUntilIdle()
            assertEquals(3, graph.trainingsApi.progressCalls.size)
            assertTrue(vm.state.value.ready)
            done()
        }

    @Test
    fun aRequestInFlightIsRestartedWhenAnswersReachTheServer() =
        runTest(main.dispatcher) {
            setup()
            val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
            graph.trainingsApi.progressGate = gate
            val vm = progress()
            advanceUntilIdle()
            graph.trainingsApi.progressGate = null
            graph.trainingsApi.start = Reply.Ok(Fixtures.session(Fixtures.tc1, id = "fresh"))
            graph.trainings.start(Fixtures.timedPreset.request)
            graph.trainings.answer(
                "fresh",
                0,
                dev.greprepapp.app.feature.training.Response
                    .Options(listOf("A")),
            )
            advanceUntilIdle()
            // Первый запрос ещё висит — его отменили и спросили заново, уже после ответов.
            assertEquals(2, graph.trainingsApi.progressCalls.size)
            assertTrue(vm.state.value.ready)
            gate.complete(Unit)
            done()
        }

    @Test
    fun theCalendarOfThePreviousMonthIsNotShownUnderTheNewOne() =
        runTest(main.dispatcher) {
            setup()
            val vm = progress()
            advanceUntilIdle()
            assertEquals(
                "2026-10",
                vm.state.value.calendar
                    ?.month,
            )
            graph.clock.now = java.time.Instant.parse("2026-11-01T12:00:00Z")
            graph.trainingsApi.calendar = { Reply.NetworkDown }
            graph.foreground.events.tryEmit(Unit)
            advanceUntilIdle()
            assertEquals(java.time.YearMonth.of(2026, 11), vm.state.value.currentMonth)
            assertNull(vm.state.value.calendar)
            // Точность и история уже показаны — экран остаётся, отказ только у календаря.
            assertTrue(vm.state.value.ready)
            assertEquals(TrainingProblem.Offline, vm.state.value.problem)
            done()
        }

    @Test
    fun theReturnToFullHistoryKeepsLoadedPages() =
        runTest(main.dispatcher) {
            setup()
            val second =
                TrainingHistory(
                    items = ProgressFixtures.history.take(1).map { it.copy(id = "33333333-0000-4000-8000-000000000001") },
                    next = null,
                )
            graph.trainingsApi.history = { _, cursor -> if (cursor == null) Reply.Ok(ProgressFixtures.historyPage) else Reply.Ok(second) }
            val vm = history()
            advanceUntilIdle()
            vm.loadMore()
            advanceUntilIdle()
            assertEquals(
                7,
                vm.state.value.items
                    ?.size,
            )
            vm.left()
            vm.shown()
            advanceUntilIdle()
            assertEquals(
                7,
                vm.state.value.items
                    ?.size,
            )
            assertEquals(2, vm.state.value.pages)
            assertEquals(listOf(null, "cursor-2", null, "cursor-2"), graph.trainingsApi.historyCalls.map { it.third })
            done()
        }

    @Test
    fun aFailedPageIsLoadedWhenTheNetworkReturns() =
        runTest(main.dispatcher) {
            setup()
            val second =
                TrainingHistory(
                    items = ProgressFixtures.history.take(1).map { it.copy(id = "33333333-0000-4000-8000-000000000001") },
                    next = null,
                )
            var down = true
            graph.trainingsApi.history = { _, cursor ->
                when {
                    cursor == null -> Reply.Ok(ProgressFixtures.historyPage)
                    down -> Reply.NetworkDown
                    else -> Reply.Ok(second)
                }
            }
            val vm = history()
            advanceUntilIdle()
            vm.loadMore()
            advanceUntilIdle()
            assertEquals(TrainingProblem.Offline, vm.state.value.moreProblem)
            down = false
            graph.network.isOnline.value = false
            advanceUntilIdle()
            graph.network.isOnline.value = true
            advanceUntilIdle()
            assertEquals(
                7,
                vm.state.value.items
                    ?.size,
            )
            assertNull(vm.state.value.moreProblem)
            done()
        }

    @Test
    fun aHiddenScreenIsOnlyMarkedStaleAndRefreshedOnReturn() =
        runTest(main.dispatcher) {
            setup()
            val vm = progress()
            val list = history()
            advanceUntilIdle()
            vm.left()
            list.left()
            graph.trainingsApi.start = Reply.Ok(Fixtures.session(Fixtures.tc1, Fixtures.se, id = "fresh"))
            graph.trainings.start(Fixtures.timedPreset.request)
            graph.trainings.answer(
                "fresh",
                0,
                dev.greprepapp.app.feature.training.Response
                    .Options(listOf("A")),
            )
            graph.trainings.answer(
                "fresh",
                1,
                dev.greprepapp.app.feature.training.Response
                    .Options(listOf("A", "C")),
            )
            advanceUntilIdle()
            // Историю спрашивают оба экрана (короткую G1 и страницу G7) — по разу при входе, пока скрыты — ни разу.
            assertEquals(1, graph.trainingsApi.progressCalls.size)
            assertEquals(2, graph.trainingsApi.historyCalls.size)
            vm.shown()
            list.shown()
            advanceUntilIdle()
            assertEquals(2, graph.trainingsApi.progressCalls.size)
            assertEquals(4, graph.trainingsApi.historyCalls.size)
            done()
        }

    @Test
    fun aShownPastMonthIsReloadedWhenAnswersReachTheServer() =
        runTest(main.dispatcher) {
            setup()
            graph.trainingsApi.calendar = { month -> Reply.Ok(ProgressFixtures.calendar.copy(month = month, firstMonth = "2026-08")) }
            val vm = progress()
            advanceUntilIdle()
            vm.showMonth(-1)
            advanceUntilIdle()
            graph.trainingsApi.start = Reply.Ok(Fixtures.session(Fixtures.tc1, id = "fresh"))
            graph.trainings.start(Fixtures.timedPreset.request)
            graph.trainings.answer(
                "fresh",
                0,
                dev.greprepapp.app.feature.training.Response
                    .Options(listOf("A")),
            )
            advanceUntilIdle()
            // Текущий месяц и пролистанный — заново, оба (порядок двух запросов не задан).
            assertEquals(listOf("2026-09", "2026-09", "2026-10", "2026-10"), graph.trainingsApi.calendarCalls.sorted())
            done()
        }

    @Test
    fun retryIsNotSwallowedWhileShowMoreIsLoading() =
        runTest(main.dispatcher) {
            setup()
            val vm = history()
            advanceUntilIdle()
            val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
            graph.trainingsApi.historyGate = gate
            vm.loadMore()
            advanceUntilIdle()
            assertTrue(vm.state.value.loadingMore)
            vm.retry()
            assertTrue(vm.state.value.retrying)
            gate.complete(Unit)
            advanceUntilIdle()
            assertFalse(vm.state.value.loadingMore)
            assertFalse(vm.state.value.retrying)
            // Повтор ушёл с первой страницы, а не утонул в догрузке.
            assertEquals(listOf(null, "cursor-2", null), graph.trainingsApi.historyCalls.map { it.third })
            done()
        }
}
