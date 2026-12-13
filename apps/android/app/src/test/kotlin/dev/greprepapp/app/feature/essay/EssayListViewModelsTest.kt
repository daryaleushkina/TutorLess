package dev.greprepapp.app.feature.essay

import androidx.lifecycle.SavedStateHandle
import dev.greprepapp.api.models.EssayStart
import dev.greprepapp.app.feature.essay.EssayTopicsViewModel.Start
import dev.greprepapp.app.testing.EssayFixtures
import dev.greprepapp.app.testing.MainDispatcherRule
import dev.greprepapp.app.testing.Reply
import dev.greprepapp.app.testing.TestGraph
import kotlinx.coroutines.ExperimentalCoroutinesApi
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

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class EssayListViewModelsTest {
    @get:Rule val main = MainDispatcherRule()

    @get:Rule val folder = TemporaryFolder()

    private lateinit var graph: TestGraph

    private fun TestScope.setup() {
        graph = TestGraph(this, main.dispatcher, folder.root, token = "token").also { it.settle() }
    }

    @Test fun myEssaysReloadOnReturnButNotOnFirstShow() =
        runTest(main.dispatcher) {
            setup()
            val vm = EssayHomeViewModel(graph.essays, graph.network)
            assertTrue(vm.state.value.loading)
            advanceUntilIdle()
            assertEquals(EssayHomeViewModel.UiState(EssayFixtures.list, loading = false), vm.state.value)
            vm.shown()
            advanceUntilIdle()
            graph.essaysApi.list = Reply.Ok(EssayFixtures.list.copy(items = emptyList()))
            vm.left()
            vm.shown()
            advanceUntilIdle()
            assertEquals(
                emptyList<Any>(),
                vm.state.value.list
                    ?.items,
            )
        }

    @Test fun shownListStaysWhenARefreshFailsAndOfflineReloadsWhenTheNetworkReturns() =
        runTest(main.dispatcher) {
            setup()
            graph.essaysApi.list = Reply.NetworkDown
            val vm = EssayHomeViewModel(graph.essays, graph.network)
            advanceUntilIdle()
            assertEquals(EssayProblem.Offline, vm.state.value.problem)
            assertNull(vm.state.value.list)
            graph.essaysApi.list = Reply.Ok(EssayFixtures.list)
            graph.network.isOnline.value = false
            advanceUntilIdle()
            graph.network.isOnline.value = true
            advanceUntilIdle()
            assertEquals(EssayFixtures.list, vm.state.value.list)
            assertNull(vm.state.value.problem)
            graph.essaysApi.list = Reply.Error(500, "internal")
            vm.load()
            advanceUntilIdle()
            assertEquals(EssayFixtures.list, vm.state.value.list)
            assertEquals(EssayProblem.Failed, vm.state.value.problem)
        }

    // Эссе удалили на его экране (#78): из «Моих эссе» оно уходит сразу, и список, запрошенный до удаления, его не вернёт.
    @Test fun aDeletedEssayLeavesMyEssaysAtOnceAndAnOlderListDoesNotBringItBack() =
        runTest(main.dispatcher) {
            setup()
            val vm = EssayHomeViewModel(graph.essays, graph.network)
            advanceUntilIdle()
            assertEquals(
                3,
                vm.state.value.list
                    ?.items
                    ?.size,
            )
            graph.essays.delete(EssayFixtures.ESSAY_ID)
            advanceUntilIdle()
            val left = EssayFixtures.list.items.drop(1)
            assertEquals(
                left,
                vm.state.value.list
                    ?.items,
            )
            vm.load()
            advanceUntilIdle()
            assertEquals(
                left,
                vm.state.value.list
                    ?.items,
            )
            assertEquals(
                EssayFixtures.list.quota,
                vm.state.value.list
                    ?.quota,
            )
        }

    @Test fun topicsStartEachWayWithTheTimerChoice() =
        runTest(main.dispatcher) {
            setup()
            val vm = EssayTopicsViewModel(graph.essays, graph.network, SavedStateHandle())
            advanceUntilIdle()
            assertEquals(EssayFixtures.essayTopics, vm.state.value.topics)
            assertTrue(vm.state.value.timed)
            vm.start(Start.Topic("car-free-centers"))
            advanceUntilIdle()
            assertEquals(EssayFixtures.ESSAY_ID, vm.state.value.started)
            vm.consumeStarted()
            assertNull(vm.state.value.started)
            vm.setTimed(false)
            vm.start(Start.Random)
            advanceUntilIdle()
            // Своя тема: пустая не уходит; инструкция по желанию, пустая не отправляется.
            vm.start(Start.Own)
            vm.setClaim("   ")
            vm.start(Start.Own)
            vm.setClaim("  Cities should ban cars.  ")
            vm.setInstructions(" ")
            vm.start(Start.Own)
            advanceUntilIdle()
            vm.setClaim("Museums should be free.")
            vm.setInstructions("Discuss.")
            vm.start(Start.Own)
            advanceUntilIdle()
            assertEquals(
                listOf(
                    EssayStart(timed = true, topicId = "car-free-centers"),
                    EssayStart(timed = false, random = true),
                    EssayStart(timed = false, claim = "Cities should ban cars."),
                    EssayStart(timed = false, claim = "Museums should be free.", instructions = "Discuss."),
                ),
                graph.essaysApi.starts,
            )
            // Начатая своя тема уходит из поля.
            assertEquals("", vm.state.value.claim)
            assertEquals("", vm.state.value.instructions)
        }

    @Test fun startFailureStaysByItsButtonAndChoicesSurviveProcessDeath() =
        runTest(main.dispatcher) {
            setup()
            graph.essaysApi.start = Reply.Error(409, "no_essay_topics")
            val saved = SavedStateHandle()
            val vm = EssayTopicsViewModel(graph.essays, graph.network, saved)
            advanceUntilIdle()
            vm.start(Start.Random)
            advanceUntilIdle()
            assertEquals(Start.Random to EssayProblem.NoTopics, vm.state.value.startProblem)
            assertNull(vm.state.value.starting)
            vm.setTimed(false)
            vm.setClaim("A".repeat(1200))
            assertEquals(1000, vm.state.value.claim.length)
            assertNull(vm.state.value.startProblem)
            vm.setInstructions("Explain.")
            val restored = EssayTopicsViewModel(graph.essays, graph.network, saved)
            assertFalse(restored.state.value.timed)
            assertEquals(1000, restored.state.value.claim.length)
            assertEquals("Explain.", restored.state.value.instructions)
        }

    @Test fun topicsThatDidNotLoadReloadWhenTheNetworkReturns() =
        runTest(main.dispatcher) {
            setup()
            graph.essaysApi.topics = Reply.NetworkDown
            val vm = EssayTopicsViewModel(graph.essays, graph.network, SavedStateHandle())
            advanceUntilIdle()
            assertEquals(EssayProblem.Offline, vm.state.value.problem)
            graph.essaysApi.topics = Reply.Ok(EssayFixtures.essayTopics)
            graph.network.isOnline.value = false
            advanceUntilIdle()
            graph.network.isOnline.value = true
            advanceUntilIdle()
            assertEquals(EssayFixtures.essayTopics, vm.state.value.topics)
            assertNull(vm.state.value.problem)
        }
}
