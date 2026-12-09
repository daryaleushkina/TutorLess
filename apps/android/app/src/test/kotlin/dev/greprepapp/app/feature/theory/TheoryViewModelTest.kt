package dev.greprepapp.app.feature.theory

import androidx.lifecycle.SavedStateHandle
import dev.greprepapp.api.models.NumericAnswer
import dev.greprepapp.app.feature.theory.TheoryViewModel.Content
import dev.greprepapp.app.feature.training.ResponseChange
import dev.greprepapp.app.feature.training.TrainingProblem
import dev.greprepapp.app.feature.training.isCorrect
import dev.greprepapp.app.feature.training.toggle
import dev.greprepapp.app.testing.MainDispatcherRule
import dev.greprepapp.app.testing.Reply
import dev.greprepapp.app.testing.TestGraph
import dev.greprepapp.app.testing.TheoryFixtures
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import dev.greprepapp.app.feature.training.Response as Answer

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class TheoryViewModelTest {
    @get:Rule val main = MainDispatcherRule()

    @get:Rule val folder = TemporaryFolder()

    private lateinit var graph: TestGraph

    private fun TestScope.setup() {
        graph = TestGraph(this, main.dispatcher, folder.root, token = "token").also { it.settle() }
    }

    @Test fun articleLoadsAndTheLanguageSwitches() =
        runTest(main.dispatcher) {
            setup()
            val gate = CompletableDeferred<Unit>()
            graph.theoryApi.gate = gate
            graph.theoryApi.articles[TheoryFixtures.geometry.topicId] = Reply.Ok(TheoryFixtures.geometry)
            val vm = TheoryViewModel(TheoryFixtures.geometry.topicId, graph.theory, graph.network, SavedStateHandle())
            advanceUntilIdle()
            assertEquals(Content.Loading, vm.state.value.content)
            gate.complete(Unit)
            advanceUntilIdle()
            assertEquals(Content.Ready(TheoryFixtures.geometry), vm.state.value.content)
            vm.setEnglish(true)
            assertEquals(true, vm.state.value.english)
        }

    @Test fun withoutNetworkTheSavedCopyShowsAndRefreshesWhenItReturns() =
        runTest(main.dispatcher) {
            setup()
            val topic = TheoryFixtures.geometry.topicId
            graph.theoryApi.articles[topic] = Reply.Ok(TheoryFixtures.geometry)
            graph.theory.fetch(topic)
            graph.theoryApi.articles[topic] = Reply.NetworkDown
            graph.network.isOnline.value = false
            val vm = TheoryViewModel(topic, graph.theory, graph.network, SavedStateHandle())
            advanceUntilIdle()
            assertEquals(Content.Ready(TheoryFixtures.geometry, offline = true), vm.state.value.content)
            val fresh = TheoryFixtures.geometry.copy(minutes = 4)
            graph.theoryApi.articles[topic] = Reply.Ok(fresh)
            graph.network.isOnline.value = true
            advanceUntilIdle()
            assertEquals(Content.Ready(fresh), vm.state.value.content)
        }

    // Копия с устройства не показывается вместо ответа сервера: статью могли снять или закрыть (как у Apple, решение
    // по обзору безопасности 07.12.2026). Пока сервер не ответил — загрузка, ответил 404 — «Теории нет» без мелькания.
    @Test fun theSavedCopyWaitsForTheServerAndARetiredArticleNeverShows() =
        runTest(main.dispatcher) {
            setup()
            val topic = TheoryFixtures.geometry.topicId
            graph.theoryApi.articles[topic] = Reply.Ok(TheoryFixtures.geometry)
            graph.theory.fetch(topic)
            val gate = CompletableDeferred<Unit>()
            graph.theoryApi.gate = gate
            graph.theoryApi.articles.remove(topic)
            val vm = TheoryViewModel(topic, graph.theory, graph.network, SavedStateHandle())
            val seen = mutableListOf<Content>()
            val watcher = backgroundScope.launch { vm.state.collect { seen += it.content } }
            advanceUntilIdle()
            assertEquals(Content.Loading, vm.state.value.content)
            gate.complete(Unit)
            advanceUntilIdle()
            assertEquals(Content.Missing, vm.state.value.content)
            assertFalse(seen.any { it is Content.Ready })
            watcher.cancel()
        }

    // 403 — прав на платное больше нет: уже открытая статья убирается, копия на устройстве стирается.
    @Test fun aClosedArticleLeavesTheScreenEvenWhenShown() =
        runTest(main.dispatcher) {
            setup()
            val topic = TheoryFixtures.geometry.topicId
            graph.theoryApi.articles[topic] = Reply.Ok(TheoryFixtures.geometry)
            val vm = TheoryViewModel(topic, graph.theory, graph.network, SavedStateHandle())
            advanceUntilIdle()
            assertEquals(Content.Ready(TheoryFixtures.geometry), vm.state.value.content)
            graph.theoryApi.articles[topic] = Reply.Error(403)
            vm.load()
            advanceUntilIdle()
            assertEquals(Content.Unavailable(TrainingProblem.Failed), vm.state.value.content)
            assertEquals(null, graph.theory.cached(topic))
            // Временный сбой уже открытую статью не убирает — её только не удалось освежить.
            graph.theoryApi.articles[topic] = Reply.Ok(TheoryFixtures.geometry)
            vm.load()
            advanceUntilIdle()
            graph.theoryApi.articles[topic] = Reply.Error(500)
            vm.load()
            advanceUntilIdle()
            assertEquals(Content.Ready(TheoryFixtures.geometry), vm.state.value.content)
        }

    @Test fun noCopyAndNoNetworkSaysSoAndRetriesItself() =
        runTest(main.dispatcher) {
            setup()
            val topic = TheoryFixtures.contrast.topicId
            graph.theoryApi.articles[topic] = Reply.NetworkDown
            graph.network.isOnline.value = false
            val vm = TheoryViewModel(topic, graph.theory, graph.network, SavedStateHandle())
            advanceUntilIdle()
            assertEquals(Content.Unavailable(TrainingProblem.Offline), vm.state.value.content)
            graph.theoryApi.articles[topic] = Reply.Ok(TheoryFixtures.contrast)
            graph.network.isOnline.value = true
            advanceUntilIdle()
            assertEquals(Content.Ready(TheoryFixtures.contrast), vm.state.value.content)
        }

    @Test fun failureOffersARetryAndMissingArticleSaysSo() =
        runTest(main.dispatcher) {
            setup()
            val topic = TheoryFixtures.contrast.topicId
            graph.theoryApi.articles[topic] = Reply.Error(500)
            val vm = TheoryViewModel(topic, graph.theory, graph.network, SavedStateHandle())
            advanceUntilIdle()
            assertEquals(Content.Unavailable(TrainingProblem.Failed), vm.state.value.content)
            // Сеть «вернулась» — но это был не обрыв: сам экран не перезапрашивает.
            graph.network.isOnline.value = false
            advanceUntilIdle()
            graph.network.isOnline.value = true
            advanceUntilIdle()
            assertEquals(1, graph.theoryApi.calls.size)
            graph.theoryApi.articles[topic] = Reply.Ok(TheoryFixtures.contrast)
            // Второе нажатие, пока первый запрос в пути, нового не шлёт.
            vm.load()
            vm.load()
            advanceUntilIdle()
            assertEquals(2, graph.theoryApi.calls.size)
            assertEquals(Content.Ready(TheoryFixtures.contrast), vm.state.value.content)
            graph.theoryApi.articles.remove(topic)
            vm.load()
            advanceUntilIdle()
            assertEquals(Content.Missing, vm.state.value.content)
        }

    @Test fun miniCheckIsJudgedOnTheDeviceAndSentNowhere() =
        runTest(main.dispatcher) {
            setup()
            val topic = TheoryFixtures.geometry.topicId
            graph.theoryApi.articles[topic] = Reply.Ok(TheoryFixtures.geometry)
            val vm = TheoryViewModel(topic, graph.theory, graph.network, SavedStateHandle())
            // До загрузки статьи проверять нечего.
            vm.check(TheoryFixtures.comparisonCheck.id)
            advanceUntilIdle()
            val qc = TheoryFixtures.comparisonCheck
            vm.check(qc.id)
            assertFalse(
                vm.state.value
                    .check(qc)
                    .revealed,
            )
            vm.edit(qc.id) { it.toggle(qc, "B") }
            vm.check(qc.id)
            val wrong = vm.state.value.check(qc)
            assertTrue(wrong.revealed)
            assertFalse(wrong.response.isCorrect(qc))
            // После проверки ответ не меняется; «Почему не …?» открывается и закрывается.
            vm.edit(qc.id) { it.toggle(qc, "A") }
            assertEquals(
                wrong.response,
                vm.state.value
                    .check(qc)
                    .response,
            )
            vm.toggleWhyNot(qc.id)
            assertTrue(
                vm.state.value
                    .check(qc)
                    .whyNotOpen,
            )
            vm.toggleWhyNot(qc.id)
            assertFalse(
                vm.state.value
                    .check(qc)
                    .whyNotOpen,
            )
            // Дробь — по значению: 50/56 = 25/28.
            val fraction = TheoryFixtures.fractionCheck
            vm.edit(fraction.id) { ResponseChange(Answer.Numeric(NumericAnswer(numerator = "50", denominator = "56"))) }
            vm.check(fraction.id)
            val right = vm.state.value.check(fraction)
            assertTrue(right.revealed)
            assertTrue(right.response.isCorrect(fraction))
            vm.edit("unknown") { ResponseChange(Answer.Options(listOf("A"))) }
            assertEquals(setOf(qc.id, fraction.id), vm.state.value.checks.keys)
            advanceUntilIdle()
            assertTrue(graph.trainingsApi.sentAnswers.isEmpty())
            assertEquals(listOf(topic), graph.theoryApi.calls)
        }

    // Страница теории ниже в стеке: пока открыты другие экраны, права на платное могли закрыть (403 на другой теме стёр
    // все копии). Вернулись на неё — статья перезапрашивается; держится она только при сбое сети. Пересоздание Activity
    // (поворот, сплит, другой размер окна) — не возврат: экран снова в композиции, но никуда не уходил.
    @Test fun aPageReturnedToFromBelowInTheStackAsksTheServerAgain() =
        runTest(main.dispatcher) {
            setup()
            val topic = TheoryFixtures.geometry.topicId
            graph.theoryApi.articles[topic] = Reply.Ok(TheoryFixtures.geometry)
            val vm = TheoryViewModel(topic, graph.theory, graph.network, SavedStateHandle())
            vm.shown()
            advanceUntilIdle()
            // Первый показ — та же загрузка, что при создании: второго запроса нет.
            assertEquals(listOf(topic), graph.theoryApi.calls)
            assertEquals(Content.Ready(TheoryFixtures.geometry), vm.state.value.content)
            vm.shown()
            advanceUntilIdle()
            assertEquals(listOf(topic), graph.theoryApi.calls)
            graph.theoryApi.articles[topic] = Reply.NetworkDown
            vm.left()
            vm.shown()
            advanceUntilIdle()
            assertEquals(Content.Ready(TheoryFixtures.geometry, offline = true), vm.state.value.content)
            graph.theoryApi.articles[topic] = Reply.Error(403)
            vm.left()
            vm.shown()
            advanceUntilIdle()
            assertEquals(Content.Unavailable(TrainingProblem.Failed), vm.state.value.content)
            assertEquals(3, graph.theoryApi.calls.size)
        }

    // Смерть процесса, пока статья открыта: язык страницы и ответы мини-проверок возвращаются вместе с ней.
    @Test fun languageAndCheckAnswersSurviveProcessDeath() =
        runTest(main.dispatcher) {
            setup()
            val topic = TheoryFixtures.geometry.topicId
            graph.theoryApi.articles[topic] = Reply.Ok(TheoryFixtures.geometry)
            val saved = SavedStateHandle()
            val vm = TheoryViewModel(topic, graph.theory, graph.network, saved)
            advanceUntilIdle()
            val qc = TheoryFixtures.comparisonCheck
            val fraction = TheoryFixtures.fractionCheck
            vm.setEnglish(true)
            vm.edit(qc.id) { it.toggle(qc, "B") }
            vm.check(qc.id)
            vm.toggleWhyNot(qc.id)
            vm.edit(fraction.id) { ResponseChange(Answer.Numeric(NumericAnswer(numerator = "50"))) }
            val before = vm.state.value
            // Система кладёт в Bundle только то, что SavedStateHandle принял (set проверяет тип), — новая модель получает
            // те же ключи и значения.
            val restored = SavedStateHandle(saved.keys().associateWith { saved.get<Any?>(it) })
            val again = TheoryViewModel(topic, graph.theory, graph.network, restored)
            advanceUntilIdle()
            assertEquals(true, again.state.value.english)
            assertEquals(before.checks, again.state.value.checks)
            assertTrue(
                again.state.value
                    .check(qc)
                    .revealed,
            )
            // Запись другой версии приложения не читается — проверки с чистого листа, а не падение.
            val foreign = SavedStateHandle(saved.keys().filter { saved.get<Any?>(it) is String }.associateWith { "{\"broken\": " })
            val clean = TheoryViewModel(topic, graph.theory, graph.network, foreign)
            advanceUntilIdle()
            assertTrue(
                clean.state.value.checks
                    .isEmpty(),
            )
        }
}
