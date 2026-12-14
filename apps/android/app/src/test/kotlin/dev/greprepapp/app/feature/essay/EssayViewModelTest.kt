package dev.greprepapp.app.feature.essay

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.viewmodel.CreationExtras
import dev.greprepapp.api.models.EssayKind
import dev.greprepapp.api.models.EssaySaved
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
import java.io.File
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
            // Сервер принял последний текст — копии на устройстве нет ни в памяти, ни в файле (#107).
            assertNull(graph.essays.draft(id))
            assertTrue(File(folder.root, "essays").listFiles { file -> file.name.endsWith(".json") }.orEmpty().isEmpty())
            graph.clock.now = Instant.parse("2026-12-10T11:51:00Z")
            later(0)
            assertTrue(vm.timer.value!!.expired)
            // Время вышло, а писать можно дальше.
            vm.edit("Cars make noise. Buses too. Still writing.")
            assertEquals(7, vm.words)
        }

    // Таймер — по часам сервера (#79): часы телефона спешат на 10 минут. Сервер начал эссе 30 секунд назад по своим часам
    // (11:19:30) и ответил в 11:20 по своим, телефон получил ответ в 11:30 по своим: на таймере 29:30, а не 19:30, и минуты
    // письма для оценки — от того же начала.
    @Test fun theTimerFollowsTheServerClockWhenTheDeviceClockIsAhead() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(blank.copy(startedAt = "2026-12-10T11:19:30Z", serverNow = "2026-12-10T11:20:00Z")))
            val vm = model()
            advanceUntilIdle()
            assertEquals(EssayViewModel.Timer(Duration.ofSeconds(29 * 60 + 30)), vm.timer.value)
            assertEquals(
                "2026-12-10T11:29:30Z",
                (vm.state.value.content as Content.Writing)
                    .essay.startedAt,
            )
            later(5 * 60)
            assertEquals(EssayViewModel.Timer(Duration.ofSeconds(24 * 60 + 30)), vm.timer.value)
            vm.edit(EssayFixtures.body)
            vm.submit()
            advanceUntilIdle()
            assertEquals(
                6,
                graph.essaysApi.evaluations
                    .single()
                    .second.minutes,
            )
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

    // Новое эссе сервер начинает с отметкой сохранения на нижней границе (сутки до начала): черновик с телефона,
    // чьи часы отстают на минуты, всё равно новее и побеждает.
    @Test fun aDraftWinsOverAFreshEssayWhoseSaveMarkIsAtTheLowerBound() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(blank.copy(startedAt = "2026-12-10T11:20:00Z", savedAt = "2026-12-09T11:20:00Z")))
            graph.essayStore.remember(id, "Typed with a lagging clock.", Instant.parse("2026-12-10T11:18:00Z").toEpochMilli())
            val vm = model()
            advanceUntilIdle()
            assertEquals("Typed with a lagging clock.", vm.body)
            later(2)
            assertEquals(
                "Typed with a lagging clock.",
                graph.essaysApi.saves
                    .single()
                    .second.body,
            )
        }

    // Сервер хранит отметку целыми секундами — ровно то, что отдаёт savedAt. Отметка правки — целая секунда: не раньше
    // часов (без долей), отметки сервера + 1 с и прошлого сохранения + 1 с. Равную секунду сервер принимает (saved_at <=),
    // и запоздавший запрос с той же отметкой затёр бы свежий текст. Буквы между отправками отметку не двигают: она не
    // убегает вперёд часов.
    @Test fun saveMarksAreWholeSecondsAfterTheServerMarkAndThePreviousSave() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(blank.copy(body = "Server text.", savedAt = "2026-12-10T12:05:00Z")))
            graph.clock.now = Instant.parse("2026-12-10T12:04:59.500Z")
            val vm = model()
            advanceUntilIdle()
            vm.edit("Server text. More.")
            vm.edit("Server text. More and more.")
            later(0)
            assertEquals(listOf("2026-12-10T12:05:01Z"), graph.essaysApi.saves.map { it.second.savedAt })
            vm.edit("Server text. Again.")
            later(2)
            assertEquals(
                "2026-12-10T12:05:02Z",
                graph.essaysApi.saves
                    .last()
                    .second.savedAt,
            )
            graph.clock.now = Instant.parse("2026-12-10T12:10:00.700Z")
            vm.edit("Server text. Later.")
            vm.edit("Server text. Later on.")
            vm.edit("Server text. Later on, again.")
            later(2)
            // Часы ушли вперёд — отметка по ним, без долей секунды.
            assertEquals(
                "Server text. Later on, again.",
                graph.essaysApi.saves
                    .last()
                    .second.body,
            )
            assertEquals(
                "2026-12-10T12:10:00Z",
                graph.essaysApi.saves
                    .last()
                    .second.savedAt,
            )
        }

    // Неотправленный черновик новее текста сервера — на экране он и уходит со своей отметкой: черновик не делается новее,
    // чем был.
    @Test fun aNewerUnsentDraftIsSentWithItsOwnMark() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(blank.copy(body = "Server text.", savedAt = "2026-12-10T12:05:00Z")))
            graph.clock.now = Instant.parse("2026-12-10T12:20:00Z")
            graph.essayStore.remember(id, "Typed offline.", Instant.parse("2026-12-10T12:05:01Z").toEpochMilli())
            val vm = model()
            advanceUntilIdle()
            assertEquals("Typed offline.", vm.body)
            later(0)
            val sent =
                graph.essaysApi.saves
                    .single()
                    .second
            assertEquals("Typed offline.", sent.body)
            assertEquals("2026-12-10T12:05:01Z", sent.savedAt)
        }

    // Черновик той же секунды, что текст сервера, не новее его: на экране текст сервера, черновик не уходит и потом —
    // равную секунду сервер принял бы и затёр свой текст.
    @Test fun aDraftOfTheSameSecondAsTheServerLosesAndIsNeverSent() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(blank.copy(body = "Server text.", savedAt = "2026-12-10T12:05:00Z")))
            graph.essayStore.remember(id, "Typed offline.", Instant.parse("2026-12-10T12:05:00Z").toEpochMilli())
            val vm = model()
            advanceUntilIdle()
            assertEquals("Server text.", vm.body)
            later(2)
            vm.flush()
            advanceUntilIdle()
            assertTrue(graph.essaysApi.saves.isEmpty())
        }

    // Буквы, набранные, пока автосохранение в пути, в ту же секунду, не теряются: после ответа они уходят следующими, а
    // эссе, открытое заново до этого, показывает их, а не сохранённый сервером текст.
    @Test fun textTypedDuringAnInFlightSaveSurvivesTheResponseAndReopening() =
        runTest(main.dispatcher) {
            setup()
            graph.clock.now = Instant.parse("2026-12-10T11:30:00.100Z")
            val vm = model()
            advanceUntilIdle()
            vm.edit("Cars make noise.")
            val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
            graph.essaysApi.saveGate = gate
            later(0)
            assertEquals(1, graph.essaysApi.saves.size)
            vm.edit("Cars make noise. Buses too.")
            gate.complete(Unit)
            advanceUntilIdle()
            val stored =
                graph.essaysApi.saves
                    .single()
                    .second
            // Сервер хранит первый текст; эссе открыли заново до следующего автосохранения.
            graph.essaysApi.saveGate = null
            graph.essaysApi.essays[id] = Reply.Ok(blank.copy(body = stored.body, savedAt = stored.savedAt))
            val reopened = model()
            advanceUntilIdle()
            assertEquals("Cars make noise. Buses too.", reopened.body)
            later(2)
            assertEquals(
                "Cars make noise. Buses too.",
                graph.essaysApi.saves
                    .last()
                    .second.body,
            )
        }

    // Ушли с эссе, пока последняя правка ещё сохраняется, и сразу открыли снова (внешнее ревью #107): открытие ждёт эту
    // отправку и читает эссе после неё. Иначе сервер отдал бы прошлый текст, принятый черновик стёрся бы с устройства, и
    // экран показал бы прошлое — а следующая правка затёрла бы на сервере продолжение.
    @Test fun reopeningWhileTheLastEditIsSavingShowsTheSavedText() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(blank.copy(body = "Server text.")))
            val first = model()
            advanceUntilIdle()
            first.edit("Server text. More.")
            val save = CompletableDeferred<Unit>()
            graph.essaysApi.saveGate = save
            first.flush()
            advanceUntilIdle()
            val saved =
                graph.essaysApi.saves
                    .single()
                    .second
            val read = CompletableDeferred<Unit>()
            graph.essaysApi.getGate = read
            val second = model()
            advanceUntilIdle()
            // Сервер записал правку, когда ответил на сохранение.
            graph.essaysApi.essays[id] = Reply.Ok(blank.copy(body = saved.body, savedAt = saved.savedAt))
            save.complete(Unit)
            advanceUntilIdle()
            read.complete(Unit)
            advanceUntilIdle()
            assertEquals("Server text. More.", second.body)
            assertNull(graph.essays.draft(id))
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
            // Уход с экрана не отправляет старый черновик: он не новее текста сервера.
            vm.flush()
            advanceUntilIdle()
            assertTrue(graph.essaysApi.saves.isEmpty())
        }

    // Текст не записался на устройство, а сервер недоступен: надёжной копии нет — это на экране, а не только в отчёте.
    @Test fun aTextThatIsNeitherOnTheDeviceNorOnTheServerIsShownAsAtRisk() =
        runTest(main.dispatcher) {
            setup()
            val vm = model()
            advanceUntilIdle()
            // Папка черновиков только для чтения: запись черновика на диск падает.
            val drafts = java.io.File(folder.root, "essays").apply { mkdirs() }
            drafts.setWritable(false)
            graph.essaysApi.save = Reply.NetworkDown
            vm.edit("Typed with a full disk.")
            later(2)
            assertTrue(vm.state.value.unsafe)
            graph.essaysApi.save = Reply.Ok(EssaySaved(revision = 2))
            vm.edit("Typed with a full disk, and more.")
            later(2)
            assertFalse(vm.state.value.unsafe)
            drafts.setWritable(true)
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

    // Уже идут две оценки других эссе (#80): оценка этого не начата — окончательный отказ со своим текстом, без ожидания и
    // опроса (как у essay_evaluation_pending), текст на месте; у правки абзаца — так же.
    @Test fun twoOtherScoringsRefuseAtOnceWithoutWaiting() =
        runTest(main.dispatcher) {
            setup()
            val vm = model()
            advanceUntilIdle()
            vm.edit(EssayFixtures.body)
            graph.essaysApi.evaluate = Reply.Error(409, "essay_evaluations_busy")
            val gets = graph.essaysApi.gets
            vm.submit()
            advanceUntilIdle()
            later(3)
            assertEquals(EssayProblem.Busy, vm.state.value.problem)
            assertFalse(vm.state.value.evaluating)
            assertEquals(gets, graph.essaysApi.gets)
            assertEquals(EssayFixtures.body, vm.body)
            // Те две закончились — следующая отправка оценивает сразу, без сверки с сервером.
            graph.essaysApi.evaluate =
                Reply.Ok(
                    dev.greprepapp.api.models
                        .EssayEvaluated(EssayFixtures.evaluation, EssayFixtures.quota),
                )
            vm.submit()
            advanceUntilIdle()
            assertEquals(gets, graph.essaysApi.gets)
            assertTrue(vm.state.value.content is Content.Scored)

            vm.startRewrite()
            vm.editParagraph("A new paragraph.")
            graph.essaysApi.rewrite = Reply.Error(409, "essay_evaluations_busy")
            vm.check()
            advanceUntilIdle()
            assertEquals(EssayProblem.Busy, vm.state.value.problem)
            assertFalse(vm.state.value.checking)
            assertEquals("A new paragraph.", vm.editText)
        }

    // Ответ оценки потерялся, а сервер её доводит: «Читаем эссе…» и опрос getEssay, вторая оценка не уходит (не тратится).
    @Test fun lostScoreResponseWaitsForTheServerInsteadOfScoringTwice() =
        runTest(main.dispatcher) {
            setup()
            val vm = model()
            advanceUntilIdle()
            vm.edit(EssayFixtures.body)
            graph.essaysApi.evaluate = Reply.NetworkDown
            graph.essaysApi.essays[id] = Reply.Ok(blank.copy(body = EssayFixtures.body, evaluating = true))
            vm.submit()
            advanceUntilIdle()
            assertTrue(vm.state.value.evaluating)
            val gets = graph.essaysApi.gets
            // Пока сервер оценивает, повтор ничего не отправляет.
            vm.submit()
            later(1)
            assertEquals(1, graph.essaysApi.evaluations.size)
            assertEquals(gets, graph.essaysApi.gets)
            later(2)
            assertEquals(gets + 1, graph.essaysApi.gets)
            assertTrue(vm.state.value.evaluating)
            graph.essaysApi.essays[id] = Reply.Ok(EssayFixtures.scored)
            later(3)
            assertEquals(Content.Scored(EssayFixtures.scored, EssayFixtures.evaluation), vm.state.value.content)
            assertFalse(vm.state.value.evaluating)
            assertNull(vm.state.value.problem)
            assertEquals(1, graph.essaysApi.evaluations.size)
            // Оценённое эссе не пишется: черновик убран.
            assertNull(graph.essays.draft(id))
        }

    @Test fun pendingScoreWaitsAndAScoreThatFailedAllowsAnotherTry() =
        runTest(main.dispatcher) {
            setup()
            val vm = model()
            advanceUntilIdle()
            vm.edit(EssayFixtures.body)
            graph.essaysApi.evaluate = Reply.Error(409, "essay_evaluation_pending")
            graph.essaysApi.essays[id] = Reply.Ok(blank.copy(body = EssayFixtures.body, evaluating = true))
            vm.submit()
            advanceUntilIdle()
            assertTrue(vm.state.value.evaluating)
            // Сервер закончил, оценки нет: она не удалась и не потрачена — можно отправить снова.
            graph.essaysApi.essays[id] = Reply.Ok(blank.copy(body = EssayFixtures.body))
            later(3)
            assertFalse(vm.state.value.evaluating)
            assertEquals(EssayProblem.ScoringFailed, vm.state.value.problem)
            assertTrue(vm.state.value.content is Content.Writing)
            graph.essaysApi.evaluate =
                Reply.Ok(
                    dev.greprepapp.api.models
                        .EssayEvaluated(EssayFixtures.evaluation, EssayFixtures.quota),
                )
            vm.submit()
            advanceUntilIdle()
            assertEquals(2, graph.essaysApi.evaluations.size)
            assertTrue(vm.state.value.content is Content.Scored)
        }

    @Test fun reopeningWhileTheServerScoresWaitsWithoutSending() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(blank.copy(body = EssayFixtures.body, evaluating = true)))
            val vm = model()
            advanceUntilIdle()
            assertTrue(vm.state.value.content is Content.Writing)
            assertTrue(vm.state.value.evaluating)
            vm.submit()
            advanceUntilIdle()
            assertTrue(graph.essaysApi.evaluations.isEmpty())
            graph.essaysApi.essays[id] = Reply.Ok(EssayFixtures.scored)
            later(3)
            assertEquals(Content.Scored(EssayFixtures.scored, EssayFixtures.evaluation), vm.state.value.content)
            assertTrue(graph.essaysApi.evaluations.isEmpty())
        }

    @Test fun waitingGivesUpAndChecksTheServerBeforeSendingAgain() =
        runTest(main.dispatcher) {
            setup()
            val vm = model()
            advanceUntilIdle()
            vm.edit(EssayFixtures.body)
            graph.essaysApi.evaluate = Reply.NetworkDown
            graph.essaysApi.essays[id] = Reply.NetworkDown
            vm.submit()
            advanceUntilIdle()
            // Сети нет все три с лишним минуты: ожидание кончается «нет сети», текст на месте.
            repeat(70) { later(3) }
            assertFalse(vm.state.value.evaluating)
            assertEquals(EssayProblem.Offline, vm.state.value.problem)
            assertEquals(EssayFixtures.body, vm.body)
            // Повтор: сервер не ответил — не отправлять (вторая отправка могла бы потратить вторую оценку).
            vm.submit()
            advanceUntilIdle()
            assertEquals(EssayProblem.Offline, vm.state.value.problem)
            assertEquals(1, graph.essaysApi.evaluations.size)
            // Сервер ещё оценивает — снова ждать, не отправляя.
            graph.essaysApi.essays[id] = Reply.Ok(blank.copy(body = EssayFixtures.body, evaluating = true))
            vm.submit()
            advanceUntilIdle()
            assertTrue(vm.state.value.evaluating)
            assertEquals(1, graph.essaysApi.evaluations.size)
            // Сервер довёл оценку — она на экране, вторая не ушла.
            graph.essaysApi.essays[id] = Reply.Ok(EssayFixtures.scored)
            later(3)
            assertTrue(vm.state.value.content is Content.Scored)
            assertEquals(1, graph.essaysApi.evaluations.size)
        }

    @Test fun afterAWaitThatEndedWithNothingTheNextSubmitScoresOnce() =
        runTest(main.dispatcher) {
            setup()
            val vm = model()
            advanceUntilIdle()
            vm.edit(EssayFixtures.body)
            graph.essaysApi.evaluate = Reply.Error(500, "internal")
            graph.essaysApi.essays[id] = Reply.Ok(blank.copy(body = EssayFixtures.body, evaluating = true))
            vm.submit()
            advanceUntilIdle()
            repeat(70) { later(3) }
            assertEquals(EssayProblem.ScoringFailed, vm.state.value.problem)
            // Сервер так и не оценил: сверка показывает, что оценки нет и она не идёт, — отправляется одна.
            graph.essaysApi.essays[id] = Reply.Ok(blank.copy(body = EssayFixtures.body))
            graph.essaysApi.evaluate =
                Reply.Ok(
                    dev.greprepapp.api.models
                        .EssayEvaluated(EssayFixtures.evaluation, EssayFixtures.quota),
                )
            vm.submit()
            advanceUntilIdle()
            assertEquals(2, graph.essaysApi.evaluations.size)
            assertTrue(vm.state.value.content is Content.Scored)
        }

    // Ответ проверки абзаца потерялся: ждать сервер и показать проверку из rewrites, второй проверки не отправлять.
    @Test fun lostRewriteResponseShowsTheCheckThatAppeared() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(EssayFixtures.scored))
            val vm = model()
            advanceUntilIdle()
            vm.startRewrite()
            vm.editParagraph(EssayFixtures.REWRITTEN_PARAGRAPH)
            graph.essaysApi.rewrite = Reply.NetworkDown
            graph.essaysApi.essays[id] = Reply.Ok(EssayFixtures.scored.copy(evaluating = true))
            vm.check()
            advanceUntilIdle()
            assertTrue(vm.state.value.checking)
            assertEquals(Stage.Edit(3), vm.state.value.stage)
            vm.check()
            later(3)
            assertEquals(1, graph.essaysApi.rewrites.size)
            graph.essaysApi.essays[id] = Reply.Ok(EssayFixtures.rewritten)
            later(3)
            assertEquals(Stage.Result(EssayFixtures.rewrite.id), vm.state.value.stage)
            assertFalse(vm.state.value.checking)
            assertEquals(EssayFixtures.rewritten.body, (vm.state.value.content as Content.Scored).essay.body)
            assertEquals(1, graph.essaysApi.rewrites.size)
        }

    @Test fun pendingRewriteWaitsAndWithoutANewCheckAllowsAnother() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(EssayFixtures.scored))
            val vm = model()
            advanceUntilIdle()
            vm.startRewrite()
            vm.editParagraph(EssayFixtures.REWRITTEN_PARAGRAPH)
            graph.essaysApi.rewrite = Reply.Error(409, "essay_evaluation_pending")
            graph.essaysApi.essays[id] = Reply.Ok(EssayFixtures.scored.copy(evaluating = true))
            vm.check()
            advanceUntilIdle()
            assertTrue(vm.state.value.checking)
            graph.essaysApi.essays[id] = Reply.Ok(EssayFixtures.scored)
            later(3)
            assertFalse(vm.state.value.checking)
            assertEquals(EssayProblem.ScoringFailed, vm.state.value.problem)
            assertEquals(Stage.Edit(3), vm.state.value.stage)
            graph.essaysApi.rewrite =
                Reply.Ok(
                    dev.greprepapp.api.models
                        .EssayRewritten(EssayFixtures.rewrite, EssayFixtures.rewritten.body, EssayFixtures.quota),
                )
            vm.check()
            advanceUntilIdle()
            assertEquals(2, graph.essaysApi.rewrites.size)
            assertEquals(Stage.Result(EssayFixtures.rewrite.id), vm.state.value.stage)
        }

    @Test fun lostRewriteAfterAFailedWaitIsCheckedBeforeSendingAgain() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(EssayFixtures.scored))
            val vm = model()
            advanceUntilIdle()
            vm.startRewrite()
            vm.editParagraph(EssayFixtures.REWRITTEN_PARAGRAPH)
            graph.essaysApi.rewrite = Reply.NetworkDown
            graph.essaysApi.essays[id] = Reply.NetworkDown
            vm.check()
            advanceUntilIdle()
            repeat(70) { later(3) }
            assertEquals(EssayProblem.Offline, vm.state.value.problem)
            // Проверка дошла до сервера — повтор показывает её, а не отправляет вторую.
            graph.essaysApi.essays[id] = Reply.Ok(EssayFixtures.rewritten)
            vm.check()
            advanceUntilIdle()
            assertEquals(Stage.Result(EssayFixtures.rewrite.id), vm.state.value.stage)
            assertEquals(1, graph.essaysApi.rewrites.size)
        }

    @Test fun reopeningWhileACheckRunsWaitsForIt() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(EssayFixtures.scored.copy(evaluating = true)))
            val vm = model()
            advanceUntilIdle()
            assertTrue(vm.state.value.evaluating)
            assertTrue(vm.state.value.content is Content.Scored)
            graph.essaysApi.essays[id] = Reply.Ok(EssayFixtures.rewritten)
            later(3)
            assertFalse(vm.state.value.evaluating)
            assertEquals(Stage.Result(EssayFixtures.rewrite.id), vm.state.value.stage)
            // Проверка не дала нового — просто оценка.
            graph.essaysApi.essays[id] = Reply.Ok(EssayFixtures.scored.copy(evaluating = true))
            val again = model()
            advanceUntilIdle()
            graph.essaysApi.essays[id] = Reply.Ok(EssayFixtures.scored)
            later(3)
            assertFalse(again.state.value.evaluating)
            assertEquals(Stage.Score, again.state.value.stage)
            assertNull(again.state.value.problem)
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
            // Тот же абзац, только с другими пробелами, — не правка: сервер ответил бы 400.
            vm.editParagraph("  " + EssayFixtures.paragraphs[3].replace(" ", "   ") + " ")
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

    // Ушёл к другому абзацу и вернулся — набранное в каждом на месте, и после смерти процесса тоже (как веб и Apple).
    @Test fun eachParagraphKeepsItsOwnEditAcrossSwitchesAndProcessDeath() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(EssayFixtures.scored))
            val saved = SavedStateHandle()
            val vm = model(saved)
            advanceUntilIdle()
            vm.selectParagraph(3)
            vm.editParagraph("Fourth, rewritten.")
            vm.selectParagraph(1)
            assertEquals(EssayFixtures.paragraphs[1], vm.editText)
            vm.editParagraph("Second, rewritten.")
            vm.selectParagraph(3)
            assertEquals("Fourth, rewritten.", vm.editText)
            vm.selectParagraph(1)
            assertEquals("Second, rewritten.", vm.editText)
            // Абзац, который не трогали, — текст сервера.
            vm.selectParagraph(0)
            assertEquals(EssayFixtures.paragraphs[0], vm.editText)
            vm.selectParagraph(1)
            val restored = model(saved)
            advanceUntilIdle()
            assertEquals(Stage.Edit(1), restored.state.value.stage)
            assertEquals("Second, rewritten.", restored.editText)
            restored.selectParagraph(3)
            assertEquals("Fourth, rewritten.", restored.editText)
            // Проверенный абзац уже в тексте сервера: его правка больше не нужна, остальные остаются.
            graph.essaysApi.rewrite =
                Reply.Ok(
                    dev.greprepapp.api.models.EssayRewritten(
                        EssayFixtures.rewrite,
                        EssayFixtures.rewritten.body,
                        EssayFixtures.quota,
                    ),
                )
            restored.check()
            advanceUntilIdle()
            assertEquals(
                "Fourth, rewritten.",
                graph.essaysApi.rewrites
                    .single()
                    .second.text,
            )
            restored.startRewrite()
            assertEquals(EssayFixtures.REWRITTEN_PARAGRAPH, restored.editText)
            restored.selectParagraph(1)
            assertEquals("Second, rewritten.", restored.editText)
        }

    // Пока абзац проверяется, правка не принимается: иначе набранное потом заменилось бы ответом.
    @Test fun paragraphCannotBeEditedWhileItIsBeingChecked() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(EssayFixtures.scored))
            val vm = model()
            advanceUntilIdle()
            vm.startRewrite()
            vm.editParagraph("Pontevedra closed its center in 1999.")
            val gate = CompletableDeferred<Unit>()
            graph.essaysApi.rewriteGate = gate
            vm.check()
            advanceUntilIdle()
            assertTrue(vm.state.value.checking)
            vm.editParagraph("Typed while checking.")
            assertEquals("Pontevedra closed its center in 1999.", vm.editText)
            gate.complete(Unit)
            advanceUntilIdle()
            assertEquals(Stage.Result(EssayFixtures.rewrite.id), vm.state.value.stage)
        }

    @Test fun stageAndParagraphEditSurviveProcessDeath() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(EssayFixtures.rewritten))
            // Правки хранятся по номеру абзаца (essay.paragraphDrafts): у абзаца 2 — своя.
            val saved = SavedStateHandle(mapOf("essay.stage" to "edit:2", "essay.paragraphDrafts" to """{"2":"Half-typed."}"""))
            val vm = model(saved)
            advanceUntilIdle()
            assertEquals(Stage.Edit(2), vm.state.value.stage)
            assertEquals("Half-typed.", vm.editText)
            // Правки не было или запись не читается (другая версия приложения) — текст сервера.
            for (drafts in listOf("""{"1":"Other paragraph."}""", "{broken")) {
                val fresh = model(SavedStateHandle(mapOf("essay.stage" to "edit:2", "essay.paragraphDrafts" to drafts)))
                advanceUntilIdle()
                assertEquals(EssayFixtures.paragraphs[2], fresh.editText)
            }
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

    // ---------- Удаление эссе тренировки (#78) ----------

    // Черновик с текстом: окно; «Отмена» ничего не удаляет; «Удалить» — на сервере и на устройстве, экран закрывается, а
    // набранное после удаления никуда не уходит.
    @Test fun deletingADraftWithTextAsksFirstAndThenDeletesEverywhere() =
        runTest(main.dispatcher) {
            setup()
            val vm = model()
            advanceUntilIdle()
            vm.edit("Cars make noise.")
            advanceUntilIdle()
            assertTrue(vm.state.value.canDelete)
            vm.requestDelete()
            assertEquals(EssayViewModel.Deletion(asking = true), vm.state.value.deletion)
            vm.dismissDelete()
            assertEquals(EssayViewModel.Deletion(), vm.state.value.deletion)
            assertTrue(graph.essaysApi.deletes.isEmpty())
            vm.requestDelete()
            vm.confirmDelete()
            advanceUntilIdle()
            assertEquals(listOf(id), graph.essaysApi.deletes)
            assertTrue(vm.state.value.deletion.done)
            assertFalse(vm.state.value.canDelete)
            assertNull(graph.essays.draft(id))
            assertEquals(setOf(id), graph.essays.deletedEssays.value)
            val saves = graph.essaysApi.saves.size
            vm.edit("After deletion.")
            vm.flush()
            later(3)
            assertEquals("Cars make noise.", vm.body)
            assertEquals(saves, graph.essaysApi.saves.size)
            assertNull(graph.essays.draft(id))
        }

    // Пустой черновик без оценки (пусто и на сервере, и на устройстве) — сразу, без окна; не удалилось — окно с причиной.
    @Test fun anEmptyDraftIsDeletedAtOnceAndAFailureOpensTheDialog() =
        runTest(main.dispatcher) {
            setup()
            val vm = model()
            advanceUntilIdle()
            graph.essaysApi.delete = Reply.NetworkDown
            vm.requestDelete()
            advanceUntilIdle()
            assertEquals(listOf(id), graph.essaysApi.deletes)
            assertEquals(EssayViewModel.Deletion(asking = true, problem = EssayProblem.Offline), vm.state.value.deletion)
            // Пока удаление в пути — повторного нажатия нет, кнопки окна заняты, «Отмена» окно не закрывает.
            val gate = CompletableDeferred<Unit>()
            graph.essaysApi.deleteGate = gate
            graph.essaysApi.delete = Reply.Ok(Unit)
            vm.confirmDelete()
            advanceUntilIdle()
            assertTrue(vm.state.value.deletion.busy)
            vm.confirmDelete()
            vm.dismissDelete()
            vm.edit("Typed while deleting.")
            assertTrue(vm.state.value.deletion.asking)
            assertEquals("", vm.body)
            gate.complete(Unit)
            advanceUntilIdle()
            assertEquals(listOf(id, id), graph.essaysApi.deletes)
            assertTrue(vm.state.value.deletion.done)
        }

    // Закрыли экран, пока удаление в пути: запрос не обрывается, черновик и «Мои эссе» узнают, что эссе удалено.
    @Test fun leavingTheScreenDuringDeletionStillFinishesIt() =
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
            graph.essayStore.remember(id, "", Instant.parse("2026-12-10T11:25:00Z").toEpochMilli())
            val gate = CompletableDeferred<Unit>()
            graph.essaysApi.deleteGate = gate
            vm.requestDelete()
            advanceUntilIdle()
            assertEquals(listOf(id), graph.essaysApi.deletes)
            store.clear()
            gate.complete(Unit)
            advanceUntilIdle()
            assertEquals(setOf(id), graph.essays.deletedEssays.value)
            assertNull(graph.essays.draft(id))
            assertTrue(graph.essaysApi.saves.isEmpty())
        }

    // Только пробелы — тоже пусто; текст на сервере, а на экране пусто — не пусто: окно.
    @Test fun aDraftIsEmptyOnlyWhenItIsBlankOnTheServerAndOnTheDevice() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(blank.copy(body = " \n ")))
            val spaces = model()
            advanceUntilIdle()
            spaces.requestDelete()
            advanceUntilIdle()
            assertTrue(spaces.state.value.deletion.done)
            graph.essaysApi.essays[id] = Reply.Ok(blank.copy(body = "Server text."))
            val cleared = model()
            advanceUntilIdle()
            cleared.edit("")
            cleared.requestDelete()
            assertEquals(EssayViewModel.Deletion(asking = true), cleared.state.value.deletion)
            assertEquals(1, graph.essaysApi.deletes.size)
        }

    // Оценённое — на экране оценки, не в правке абзаца и не во время проверки. Идёт оценка (409) — причина в окне, повтор
    // «Удалить»; уже удалено с другого устройства (404) — удалено.
    @Test fun aScoredEssayShowsWhyItWasNotDeletedAndANotFoundCountsAsDeleted() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(EssayFixtures.scored))
            val vm = model()
            advanceUntilIdle()
            assertTrue(vm.state.value.canDelete)
            vm.startRewrite()
            assertFalse(vm.state.value.canDelete)
            vm.requestDelete()
            assertEquals(EssayViewModel.Deletion(), vm.state.value.deletion)
            vm.back()
            vm.requestDelete()
            assertEquals(EssayViewModel.Deletion(asking = true), vm.state.value.deletion)
            graph.essaysApi.delete = Reply.Error(409, "essay_evaluation_pending")
            vm.confirmDelete()
            advanceUntilIdle()
            assertEquals(EssayViewModel.Deletion(asking = true, problem = EssayProblem.Pending), vm.state.value.deletion)
            graph.essaysApi.delete = Reply.Error(500, "internal")
            vm.confirmDelete()
            advanceUntilIdle()
            assertEquals(EssayProblem.Failed, vm.state.value.deletion.problem)
            assertTrue(vm.state.value.content is Content.Scored)
            graph.essaysApi.delete = Reply.Error(404, "not_found")
            vm.confirmDelete()
            advanceUntilIdle()
            assertTrue(vm.state.value.deletion.done)
            assertEquals(3, graph.essaysApi.deletes.size)
        }

    // Нет сети — причина в окне, эссе и набранное на месте.
    @Test fun offlineDeletionKeepsTheEssay() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(blank.copy(body = "Server text.")))
            val vm = model()
            advanceUntilIdle()
            graph.essaysApi.delete = Reply.NetworkDown
            vm.requestDelete()
            vm.confirmDelete()
            advanceUntilIdle()
            assertEquals(EssayViewModel.Deletion(asking = true, problem = EssayProblem.Offline), vm.state.value.deletion)
            assertEquals(Content.Writing(blank.copy(body = "Server text.")), vm.state.value.content)
            assertEquals("Server text.", vm.body)
            assertTrue(
                graph.essays.deletedEssays.value
                    .isEmpty(),
            )
        }

    // 404 без кода договора на DELETE (страница прокси, а не наш сервер) — не «уже удалено», как у веба (removeEssay):
    // эссе, набранное и черновик на месте, в окне — «не получилось», «Мои эссе» его не прячут.
    @Test fun aNotFoundPageWithoutTheContractCodeDoesNotCountAsDeleted() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(blank.copy(body = "Server text.")))
            val vm = model()
            advanceUntilIdle()
            vm.edit("Server text. More.")
            advanceUntilIdle()
            graph.essaysApi.delete = Reply.Page(404)
            vm.requestDelete()
            vm.confirmDelete()
            advanceUntilIdle()
            assertEquals(EssayViewModel.Deletion(asking = true, problem = EssayProblem.Failed), vm.state.value.deletion)
            assertTrue(vm.state.value.content is Content.Writing)
            assertEquals("Server text. More.", vm.body)
            assertEquals("Server text. More.", graph.essays.draft(id)?.body)
            assertTrue(
                graph.essays.deletedEssays.value
                    .isEmpty(),
            )
        }

    // Пока удаление в пути, автосохранение молчит, как и остальные отправки: сохранение рядом с DELETE могло бы прийти
    // на сервер после него. Не удалилось — набранное уходит следующим тиком, а не теряется.
    @Test fun autosaveWaitsWhileTheEssayIsBeingDeleted() =
        runTest(main.dispatcher) {
            setup(Reply.Ok(blank.copy(body = "Server text.")))
            val vm = model()
            advanceUntilIdle()
            vm.edit("Server text. More.")
            val gate = CompletableDeferred<Unit>()
            graph.essaysApi.deleteGate = gate
            graph.essaysApi.delete = Reply.NetworkDown
            vm.requestDelete()
            vm.confirmDelete()
            advanceUntilIdle()
            assertTrue(vm.state.value.deletion.busy)
            later(3)
            assertTrue(graph.essaysApi.saves.isEmpty())
            gate.complete(Unit)
            advanceUntilIdle()
            assertEquals(EssayViewModel.Deletion(asking = true, problem = EssayProblem.Offline), vm.state.value.deletion)
            later(3)
            assertEquals(listOf("Server text. More."), graph.essaysApi.saves.map { it.second.body })
        }

    // Эссе удалили с другого устройства: открытие отвечает 404 not_found — «Эссе нет», и неотправленный черновик на
    // устройстве стирается, как у веба (EssayScreen, essayDrafts.remove). 404 без кода договора (страница прокси) — сбой
    // с повтором, черновик на месте.
    @Test fun anEssayDeletedElsewhereTakesItsDraftWithIt() =
        runTest(main.dispatcher) {
            setup(Reply.Page(404))
            graph.essaysApi.save = Reply.NetworkDown
            graph.essays.keepDraft(id, "Typed here.", Instant.parse("2026-12-10T11:25:00Z").toEpochMilli())
            assertEquals(EssayResult.Failed(EssayProblem.Offline), graph.essays.sendDraft(id))
            advanceUntilIdle()
            assertTrue(graph.essays.draft(id)!!.unsent)
            val vm = model()
            advanceUntilIdle()
            assertEquals(Content.Unavailable(EssayProblem.Failed), vm.state.value.content)
            assertEquals("Typed here.", graph.essays.draft(id)?.body)
            graph.essaysApi.essays[id] = Reply.Error(404, "not_found")
            vm.load()
            advanceUntilIdle()
            assertEquals(Content.Unavailable(EssayProblem.Missing), vm.state.value.content)
            assertNull(graph.essays.draft(id))
            assertNull(EssayDraftStore(folder.root, graph.reporter).get(id))
        }

    // Эссе пробника не удаляется (оно принадлежит попытке): ни без оценки, ни с ней; во время оценки — тоже нельзя.
    @Test fun mockEssaysAndEssaysBeingScoredCannotBeDeleted() =
        runTest(main.dispatcher) {
            val mock = EssayFixtures.writing.copy(kind = EssayKind.MOCK)
            setup(Reply.Ok(mock))
            for (essay in listOf(mock, mock.copy(evaluation = EssayFixtures.evaluation), blank.copy(evaluating = true))) {
                graph.essaysApi.essays[id] = Reply.Ok(essay)
                val vm = model()
                advanceUntilIdle()
                assertFalse(essay.toString(), vm.state.value.canDelete)
                vm.requestDelete()
                vm.confirmDelete()
                advanceUntilIdle()
                assertEquals(EssayViewModel.Deletion(), vm.state.value.deletion)
            }
            assertTrue(graph.essaysApi.deletes.isEmpty())
        }
}
