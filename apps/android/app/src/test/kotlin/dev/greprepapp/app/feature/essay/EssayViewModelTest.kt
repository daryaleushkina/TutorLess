package dev.greprepapp.app.feature.essay

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.viewmodel.CreationExtras
import dev.greprepapp.api.models.EssayKind
import dev.greprepapp.app.feature.essay.EssayViewModel.Content
import dev.greprepapp.app.feature.essay.EssayViewModel.Stage
import dev.greprepapp.app.testing.EssayFixtures
import dev.greprepapp.app.testing.MainDispatcherRule
import dev.greprepapp.app.testing.Reply
import dev.greprepapp.app.testing.TestGraph
import kotlinx.coroutines.CompletableDeferred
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
import java.time.Duration
import java.time.Instant
import kotlin.reflect.KClass

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class EssayViewModelTest {
    @get:Rule val main = MainDispatcherRule()

    @get:Rule val folder = TemporaryFolder()

    private lateinit var graph: TestGraph
    private val id = EssayFixtures.ESSAY_ID
    private val blank = EssayFixtures.writing.copy(body = "", words = 0, savedAt = "2026-12-10T11:20:00Z")

    private fun TestScope.setup(essay: Reply<dev.greprepapp.api.models.Essay> = Reply.Ok(blank)) {
        graph = TestGraph(this, main.dispatcher, folder.root, token = "token").also { it.settle() }
        graph.clock.now = Instant.parse("2026-12-10T11:30:00Z")
        graph.essaysApi.essays[id] = essay
    }

    private fun model(saved: SavedStateHandle = SavedStateHandle()) =
        EssayViewModel(id, graph.essays, graph.clock, graph.ticker, graph.network, saved)

    private fun TestScope.later(seconds: Long) {
        graph.clock.now = graph.clock.now.plusSeconds(seconds)
        graph.ticker.tick()
        advanceUntilIdle()
    }

    @Test fun writingSavesAboutEveryTwoSecondsAndTheTimerKeepsGoingAfterThirtyMinutes() =
        runTest(main.dispatcher) {
            setup()
            val vm = model()
            advanceUntilIdle()
            assertEquals(Content.Writing(blank), vm.state.value.content)
            assertEquals(EssayViewModel.Timer(Duration.ofMinutes(20)), vm.timer.value)
            vm.edit("Cars make noise.")
            assertEquals(3, vm.words)
            later(1)
            assertEquals(
                "Cars make noise.",
                graph.essaysApi.saves
                    .single()
                    .second.body,
            )
            vm.edit("Cars make noise. Buses too.")
            later(1)
            // Меньше двух секунд с прошлой отправки — ждём; через две — уходит последний текст.
            assertEquals(1, graph.essaysApi.saves.size)
            later(1)
            assertEquals(
                "Cars make noise. Buses too.",
                graph.essaysApi.saves
                    .last()
                    .second.body,
            )
            // Текст не менялся — запросов нет.
            later(5)
            assertEquals(2, graph.essaysApi.saves.size)
            graph.clock.now = Instant.parse("2026-12-10T11:51:00Z")
            later(0)
            assertTrue(vm.timer.value!!.expired)
            // Время вышло, а писать можно дальше.
            vm.edit("Cars make noise. Buses too. Still writing.")
            assertEquals(7, vm.words)
        }

    @Test fun aDraftNewerThanTheServerTextIsShownAndSent() =
        runTest(main.dispatcher) {
            setup()
            graph.essayStore.remember(id, "Written offline.", Instant.parse("2026-12-10T11:25:00Z").toEpochMilli())
            val vm = model()
            advanceUntilIdle()
            assertEquals("Written offline.", vm.body)
            later(2)
            assertEquals(
                "Written offline.",
                graph.essaysApi.saves
                    .single()
                    .second.body,
            )
        }

    @Test fun anOlderDraftLosesToTheServerText() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(blank.copy(body = "From the other phone.", savedAt = "2026-12-10T11:29:00Z")))
            graph.essayStore.remember(id, "Old.", Instant.parse("2026-12-10T11:21:00Z").toEpochMilli())
            val vm = model()
            advanceUntilIdle()
            assertEquals("From the other phone.", vm.body)
            assertEquals(4, vm.words)
            later(2)
            assertTrue(graph.essaysApi.saves.isEmpty())
        }

    @Test fun submitSendsTheTextThenScoresAndShowsReadingMeanwhile() =
        runTest(main.dispatcher) {
            setup()
            val gate = CompletableDeferred<Unit>()
            graph.essaysApi.evaluateGate = gate
            val vm = model()
            advanceUntilIdle()
            vm.edit(EssayFixtures.body)
            graph.clock.now = Instant.parse("2026-12-10T11:54:20Z")
            vm.submit()
            vm.submit()
            advanceUntilIdle()
            assertTrue(vm.state.value.evaluating)
            // Текст ушёл на сервер раньше оценки: сервер оценивает то, что у него лежит.
            assertEquals(
                EssayFixtures.body,
                graph.essaysApi.saves
                    .single()
                    .second.body,
            )
            gate.complete(Unit)
            advanceUntilIdle()
            val (essayId, evaluate) = graph.essaysApi.evaluations.single()
            assertEquals(id, essayId)
            // Начатая минута — целая: 34:20 — это 35.
            assertEquals(35, evaluate.minutes)
            val content = vm.state.value.content as Content.Scored
            assertEquals(EssayFixtures.evaluation, content.evaluation)
            assertEquals(EssayFixtures.evaluation.body, content.essay.body)
            assertFalse(vm.state.value.evaluating)
            assertEquals(Stage.Score, vm.state.value.stage)
            assertEquals(
                16,
                vm.state.value.quota
                    ?.remaining,
            )
            assertNull(vm.timer.value)
            // Оценённое эссе не пишется.
            vm.edit("More.")
            vm.submit()
            assertEquals(1, graph.essaysApi.evaluations.size)
        }

    @Test fun untimedEssayDoesNotSendMinutes() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(blank.copy(timed = false)))
            val vm = model()
            advanceUntilIdle()
            assertNull(vm.timer.value)
            vm.edit(EssayFixtures.body)
            vm.submit()
            advanceUntilIdle()
            assertNull(
                graph.essaysApi.evaluations
                    .single()
                    .second.minutes,
            )
        }

    @Test fun refusalKeepsTheTextAndShowsWhy() =
        runTest(main.dispatcher) {
            setup()
            val vm = model()
            advanceUntilIdle()
            vm.edit("Too short.")
            graph.essaysApi.evaluate = Reply.Error(422, "essay_too_short")
            vm.submit()
            advanceUntilIdle()
            assertEquals(EssayProblem.TooShort, vm.state.value.problem)
            assertFalse(vm.state.value.evaluating)
            assertEquals(Content.Writing(blank), vm.state.value.content)
            assertEquals("Too short.", vm.body)
            // Правка убирает отказ.
            vm.edit("Too short, still.")
            assertNull(vm.state.value.problem)
            // Текст не дошёл до сервера — оценки не будет: «текст сохранён» относится к устройству.
            graph.essaysApi.save = Reply.Error(409, "essay_read_only")
            vm.submit()
            advanceUntilIdle()
            assertEquals(EssayProblem.ReadOnly, vm.state.value.problem)
            assertEquals(1, graph.essaysApi.evaluations.size)
        }

    @Test fun lostAnswerIsPickedUpInsteadOfScoringTwice() =
        runTest(main.dispatcher) {
            setup()
            val vm = model()
            advanceUntilIdle()
            vm.edit(EssayFixtures.body)
            graph.essaysApi.evaluate = Reply.NetworkDown
            vm.submit()
            advanceUntilIdle()
            assertEquals(EssayProblem.Offline, vm.state.value.problem)
            // Сервер не довёл оценку — повтор оценивает заново.
            graph.essaysApi.essays[id] = Reply.Ok(blank.copy(body = EssayFixtures.body))
            vm.submit()
            advanceUntilIdle()
            assertEquals(2, graph.essaysApi.evaluations.size)
            // Сервер довёл оценку, а ответ потерялся: повтор показывает её и вторую не тратит.
            graph.essaysApi.essays[id] = Reply.Ok(EssayFixtures.scored)
            vm.submit()
            advanceUntilIdle()
            assertEquals(2, graph.essaysApi.evaluations.size)
            assertEquals(Content.Scored(EssayFixtures.scored, EssayFixtures.evaluation), vm.state.value.content)
            assertFalse(vm.state.value.evaluating)
        }

    @Test fun rewriteStartsAtTheFirstTipAndShowsBeforeAndAfter() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(EssayFixtures.scored))
            val vm = model()
            advanceUntilIdle()
            vm.startRewrite()
            // По умолчанию — абзац первого совета (решение Даши 09.12.2026).
            assertEquals(Stage.Edit(3), vm.state.value.stage)
            assertEquals(EssayFixtures.paragraphs[3], vm.editText)
            assertFalse(vm.canCheck())
            vm.editParagraph("  ")
            assertFalse(vm.canCheck())
            vm.selectParagraph(9)
            assertEquals(Stage.Edit(3), vm.state.value.stage)
            vm.selectParagraph(1)
            assertEquals(Stage.Edit(1), vm.state.value.stage)
            assertEquals(EssayFixtures.paragraphs[1], vm.editText)
            vm.selectParagraph(3)
            vm.editParagraph("Pontevedra closed its center\nin 1999.")
            assertEquals("Pontevedra closed its center in 1999.", vm.editText)
            assertTrue(vm.canCheck())

            graph.essaysApi.rewrite = Reply.Error(502, "essay_scoring_failed")
            vm.check()
            advanceUntilIdle()
            assertEquals(EssayProblem.ScoringFailed, vm.state.value.problem)
            assertFalse(vm.state.value.checking)
            vm.editParagraph("Pontevedra closed its center in 1999. Vans still stop.")
            assertNull(vm.state.value.problem)

            graph.essaysApi.rewrite =
                Reply.Ok(
                    dev.greprepapp.api.models
                        .EssayRewritten(EssayFixtures.rewrite, EssayFixtures.rewritten.body, EssayFixtures.quota),
                )
            vm.check()
            advanceUntilIdle()
            val (essayId, request) = graph.essaysApi.rewrites.last()
            assertEquals(id, essayId)
            assertEquals(3, request.paragraph)
            assertEquals("Pontevedra closed its center in 1999. Vans still stop.", request.text)
            assertEquals(Stage.Result(EssayFixtures.rewrite.id), vm.state.value.stage)
            val scored = vm.state.value.content as Content.Scored
            assertEquals(EssayFixtures.rewritten.body, scored.essay.body)
            assertEquals(EssayFixtures.rewrite, vm.rewrite(EssayFixtures.rewrite.id))
            // Нового балла нет: оценка та же.
            assertEquals(EssayFixtures.evaluation, scored.evaluation)

            assertTrue(vm.back())
            assertEquals(Stage.Score, vm.state.value.stage)
            assertFalse(vm.back())
            vm.showRewrite("unknown")
            assertEquals(Stage.Score, vm.state.value.stage)
            vm.showRewrite(EssayFixtures.rewrite.id)
            assertEquals(Stage.Result(EssayFixtures.rewrite.id), vm.state.value.stage)
            // «Другой абзац» — снова абзац первого совета, уже переписанный.
            vm.startRewrite()
            assertEquals(EssayFixtures.REWRITTEN_PARAGRAPH, vm.editText)
        }

    @Test fun stageAndParagraphEditSurviveProcessDeath() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(EssayFixtures.rewritten))
            val saved = SavedStateHandle(mapOf("essay.stage" to "edit:2", "essay.editText" to "Half-typed."))
            val vm = model(saved)
            advanceUntilIdle()
            assertEquals(Stage.Edit(2), vm.state.value.stage)
            assertEquals("Half-typed.", vm.editText)
            val result = model(SavedStateHandle(mapOf("essay.stage" to "result:${EssayFixtures.rewrite.id}")))
            advanceUntilIdle()
            assertEquals(Stage.Result(EssayFixtures.rewrite.id), result.state.value.stage)
            // Абзаца или проверки в пришедшем эссе нет — оценка.
            for (stage in listOf("edit:9", "edit:x", "result:gone", "score")) {
                val vmAgain = model(SavedStateHandle(mapOf("essay.stage" to stage)))
                advanceUntilIdle()
                assertEquals(stage, Stage.Score, vmAgain.state.value.stage)
            }
        }

    @Test fun mockEssaysAreReadOnly() =
        runTest(main.dispatcher) {
            val mock = EssayFixtures.writing.copy(kind = EssayKind.MOCK)
            setup(Reply.Ok(mock))
            val unscored = model()
            advanceUntilIdle()
            assertEquals(Content.ReadOnly(mock), unscored.state.value.content)
            unscored.edit("No.")
            assertEquals("", unscored.body)
            graph.essaysApi.essays[id] = Reply.Ok(mock.copy(evaluation = EssayFixtures.evaluation))
            val scored = model(SavedStateHandle(mapOf("essay.stage" to "edit:1")))
            advanceUntilIdle()
            assertTrue((scored.state.value.content as Content.Scored).readOnly)
            assertEquals(Stage.Score, scored.state.value.stage)
            scored.startRewrite()
            assertEquals(Stage.Score, scored.state.value.stage)
        }

    @Test fun essayThatDidNotLoadReloadsWhenTheNetworkReturns() =
        runTest(main.dispatcher) {
            setup(Reply.NetworkDown)
            val vm = model()
            advanceUntilIdle()
            assertEquals(Content.Unavailable(EssayProblem.Offline), vm.state.value.content)
            graph.essaysApi.essays[id] = Reply.Ok(blank)
            graph.network.isOnline.value = false
            advanceUntilIdle()
            graph.network.isOnline.value = true
            advanceUntilIdle()
            assertEquals(Content.Writing(blank), vm.state.value.content)
            graph.essaysApi.essays[id] = Reply.Error(404, "not_found")
            val missing = model()
            advanceUntilIdle()
            assertEquals(Content.Unavailable(EssayProblem.Missing), missing.state.value.content)
            graph.essaysApi.essays[id] = Reply.Ok(blank)
            missing.load()
            advanceUntilIdle()
            assertEquals(Content.Writing(blank), missing.state.value.content)
        }

    @Test fun leavingTheScreenOrTheAppSendsWhatWasTyped() =
        runTest(main.dispatcher) {
            setup()
            val store = ViewModelStore()
            val vm =
                ViewModelProvider.create(
                    store,
                    object : ViewModelProvider.Factory {
                        override fun <T : ViewModel> create(
                            modelClass: KClass<T>,
                            extras: CreationExtras,
                        ): T = modelClass.java.cast(model())!!
                    },
                )[EssayViewModel::class]
            advanceUntilIdle()
            vm.edit("Typed just now.")
            vm.flush()
            advanceUntilIdle()
            assertEquals(
                "Typed just now.",
                graph.essaysApi.saves
                    .single()
                    .second.body,
            )
            vm.edit("Typed just now, and more.")
            // Сеть вернулась — набранное без неё уходит.
            graph.network.isOnline.value = false
            advanceUntilIdle()
            graph.network.isOnline.value = true
            advanceUntilIdle()
            assertEquals(2, graph.essaysApi.saves.size)
            vm.edit("Typed just now, and more, and the end.")
            store.clear()
            advanceUntilIdle()
            assertEquals(
                "Typed just now, and more, and the end.",
                graph.essaysApi.saves
                    .last()
                    .second.body,
            )
        }
}
