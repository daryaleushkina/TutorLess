package dev.greprepapp.app.feature.essay

import dev.greprepapp.api.models.EssayEvaluated
import dev.greprepapp.api.models.EssaySaved
import dev.greprepapp.api.models.EssayStart
import dev.greprepapp.app.core.session.SessionState
import dev.greprepapp.app.testing.EssayFixtures
import dev.greprepapp.app.testing.MainDispatcherRule
import dev.greprepapp.app.testing.Reply
import dev.greprepapp.app.testing.TestGraph
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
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

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class EssayRepositoryTest {
    @get:Rule val main = MainDispatcherRule()

    @get:Rule val folder = TemporaryFolder()

    private fun TestScope.graph(): TestGraph = TestGraph(this, main.dispatcher, folder.root, token = "token").also { it.settle() }

    private val id = EssayFixtures.ESSAY_ID

    @Test fun everyCodeOfTheContractHasItsOwnProblem() =
        runTest(main.dispatcher) {
            val g = graph()
            val cases =
                listOf(
                    Reply.Error(422, "essay_too_short") to EssayProblem.TooShort,
                    Reply.Error(422, "essay_meta_text") to EssayProblem.MetaText,
                    Reply.Error(403, "essay_limit_reached") to EssayProblem.LimitReached,
                    Reply.Error(503, "essay_scoring_unavailable") to EssayProblem.ScoringUnavailable,
                    Reply.Error(502, "essay_scoring_failed") to EssayProblem.ScoringFailed,
                    Reply.Error(409, "no_essay_topics") to EssayProblem.NoTopics,
                    Reply.Error(409, "essay_read_only") to EssayProblem.ReadOnly,
                    Reply.Error(409, "essay_not_scored") to EssayProblem.NotScored,
                    Reply.Error(409, "essay_evaluation_pending") to EssayProblem.Pending,
                    // Две оценки других эссе (#80) — свой отказ, не «оценка идёт» и не сбой для отчёта.
                    Reply.Error(409, "essay_evaluations_busy") to EssayProblem.Busy,
                    Reply.Error(404, "not_found") to EssayProblem.Missing,
                    // 404 без кода договора (страница прокси, не наш сервер) — не «эссе нет», а сбой с повтором, как у веба.
                    Reply.Page(404) to EssayProblem.Failed,
                    // Прокси без сервера (502–504 без нашего кода) и обрыв — «нет сети».
                    Reply.Error(503, "internal") to EssayProblem.Offline,
                    Reply.NetworkDown to EssayProblem.Offline,
                    Reply.Error(500, "internal") to EssayProblem.Failed,
                )
            for ((reply, problem) in cases) {
                g.essaysApi.evaluate = reply
                assertEquals(reply.toString(), EssayResult.Failed(problem), g.essays.evaluate(id, null))
            }
            advanceUntilIdle()
            // В отчёт — только наш сбой без своего текста (500), а не отказы договора.
            assertEquals(1, g.publicApi.reports.size)
            assertTrue(
                g.publicApi.reports
                    .single()
                    .message
                    .contains("essay evaluate"),
            )
        }

    @Test fun quotaComesWithEveryAnswerAndOnlyForTheCurrentSignIn() =
        runTest(main.dispatcher) {
            val g = graph()
            assertNull(g.essays.quota.first())
            g.essays.topics()
            assertEquals(EssayFixtures.quota, g.essays.quota.first())
            val evaluated = (g.essays.evaluate(id, 34) as EssayResult.Ok).value
            assertEquals(evaluated.quota, g.essays.quota.first())
            assertEquals(
                34,
                g.essaysApi.evaluations
                    .single()
                    .second.minutes,
            )
            g.essays.rewrite(id, 3, EssayFixtures.REWRITTEN_PARAGRAPH)
            assertEquals(
                15,
                g.essays.quota
                    .first()
                    ?.remaining,
            )
            g.session.signOut()
            advanceUntilIdle()
            assertNull(g.essays.quota.first())
        }

    @Test fun limitReachedFetchesTheResetDate() =
        runTest(main.dispatcher) {
            val g = graph()
            g.essaysApi.evaluate = Reply.Error(403, "essay_limit_reached")
            g.essaysApi.list = Reply.Ok(EssayFixtures.list.copy(quota = EssayFixtures.quota.copy(used = 20, remaining = 0)))
            assertEquals(EssayResult.Failed(EssayProblem.LimitReached), g.essays.evaluate(id, null))
            assertEquals(
                0,
                g.essays.quota
                    .first()
                    ?.remaining,
            )
            g.essaysApi.rewrite = Reply.Error(403, "essay_limit_reached")
            g.essaysApi.list = Reply.NetworkDown
            assertEquals(EssayResult.Failed(EssayProblem.LimitReached), g.essays.rewrite(id, 0, "New."))
        }

    @Test fun expiredSessionSignsOut() =
        runTest(main.dispatcher) {
            val g = graph()
            g.essaysApi.list = Reply.Error(401, "unauthorized")
            assertEquals(EssayResult.Failed(EssayProblem.Failed), g.essays.list())
            advanceUntilIdle()
            assertTrue(g.session.state.value is SessionState.SignedOut)
            // Без входа запросы не уходят.
            assertEquals(EssayResult.Failed(EssayProblem.Failed), g.essays.start(EssayStart(timed = true, random = true)))
            assertTrue(g.essaysApi.starts.isEmpty())
            assertEquals(EssayResult.Failed(EssayProblem.Failed), g.essays.sendDraft(id))
        }

    @Test fun draftGoesToTheDeviceAtOnceAndToTheServerOnce() =
        runTest(main.dispatcher) {
            val g = graph()
            g.essays.keepDraft(id, "First words.", 1_000)
            g.essays.keepDraft(id, "First words and more.", 2_000)
            // В памяти — сразу, ещё до записи на диск.
            assertEquals("First words and more.", g.essays.draft(id)?.body)
            advanceUntilIdle()
            val disk = EssayDraftStore(folder.root, g.reporter)
            assertEquals(EssayDraft(id, "First words and more.", 2_000), disk.get(id))

            assertEquals(EssayResult.Ok(Unit), g.essays.sendDraft(id))
            val (sentId, sent) = g.essaysApi.saves.single()
            assertEquals(id, sentId)
            assertEquals("First words and more.", sent.body)
            assertEquals("1970-01-01T00:00:02Z", sent.savedAt)
            // Сервер принял текст — копии на устройстве больше нет (#107).
            assertNull(g.essays.draft(id))
            assertNull(EssayDraftStore(folder.root, g.reporter).get(id))
            // Уже отправленное не уходит второй раз; нового нет — нет и запроса.
            g.essays.flush(id)
            advanceUntilIdle()
            assertEquals(1, g.essaysApi.saves.size)
            assertEquals(EssayResult.Ok(Unit), g.essays.sendDraft("other"))
        }

    // Черновик не записался на диск, а сервер недоступен — текста нет нигде, кроме памяти: это видно, пока он не
    // сохранится хоть где-то.
    @Test fun draftThatIsNeitherOnTheDeviceNorOnTheServerIsFlagged() =
        runTest(main.dispatcher) {
            val g = graph()
            // Эссе открыто: владелец черновиков подтверждён, как при загрузке экрана.
            assertNull(g.essays.draft(id))
            // Папка черновиков только для чтения: запись черновика на диск падает.
            val drafts = java.io.File(folder.root, "essays").apply { mkdirs() }
            drafts.setWritable(false)
            g.essaysApi.save = Reply.NetworkDown
            g.essays.keepDraft(id, "Typed offline.", 1_000)
            advanceUntilIdle()
            // Сервер ещё не спрашивали: отправка через пару секунд может и пройти.
            assertEquals(emptySet<String>(), g.essays.unsafeDrafts.value)
            assertEquals(EssayResult.Failed(EssayProblem.Offline), g.essays.sendDraft(id))
            assertEquals(setOf(id), g.essays.unsafeDrafts.value)
            // Диск снова пишет — копия есть.
            drafts.setWritable(true)
            g.essays.keepDraft(id, "Typed offline, and more.", 2_000)
            advanceUntilIdle()
            assertEquals(emptySet<String>(), g.essays.unsafeDrafts.value)
            // Диск опять не пишет при недоступном сервере — снова видно; сервер принял — копия на сервере.
            drafts.setWritable(false)
            g.essays.keepDraft(id, "Typed offline, and even more.", 3_000)
            advanceUntilIdle()
            assertEquals(setOf(id), g.essays.unsafeDrafts.value)
            g.essaysApi.save = Reply.Ok(EssaySaved(revision = 2))
            assertEquals(EssayResult.Ok(Unit), g.essays.sendDraft(id))
            assertEquals(emptySet<String>(), g.essays.unsafeDrafts.value)
            drafts.setWritable(true)
        }

    // Текст набран, пока сохранение в пути, в ту же секунду: ответ не стирает его как принятый — он уходит следующим,
    // с отметкой позже отправленной, и до этого на диске лежит он.
    @Test fun textTypedWhileASaveIsInFlightIsSentNext() =
        runTest(main.dispatcher) {
            val g = graph()
            g.essays.keepDraft(id, "First.", 1_000)
            val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
            g.essaysApi.saveGate = gate
            val first = async { g.essays.sendDraft(id) }
            advanceUntilIdle()
            assertEquals(1, g.essaysApi.saves.size)
            val mark = g.essays.keepDraft(id, "First. Second.", 1_500)!!
            assertTrue("отметка $mark", mark >= 2_000)
            gate.complete(Unit)
            assertEquals(EssayResult.Ok(Unit), first.await())
            advanceUntilIdle()
            val draft = g.essays.draft(id)!!
            assertEquals("First. Second.", draft.body)
            assertTrue(draft.unsent)
            g.essaysApi.saveGate = null
            assertEquals(EssayResult.Ok(Unit), g.essays.sendDraft(id))
            assertEquals(listOf("First.", "First. Second."), g.essaysApi.saves.map { it.second.body })
            assertEquals(listOf("1970-01-01T00:00:01Z", "1970-01-01T00:00:02Z"), g.essaysApi.saves.map { it.second.savedAt })
            // Принят и второй текст — на устройстве не осталось ничего (#107).
            assertNull(EssayDraftStore(folder.root, g.reporter).get(id))
        }

    // Часы телефона спешат на 10 минут (#79): сервер начал эссе в 11:19:30 по своим и ответил в 11:20, телефон получил
    // ответ в 11:30 по своим — начало по часам телефона 11:29:30. Так — каждый ответ с эссе: начало и открытие.
    @Test fun everyEssayFromTheServerIsMovedToTheDeviceClock() =
        runTest(main.dispatcher) {
            val g = graph()
            g.clock.now = java.time.Instant.parse("2026-12-10T11:30:00Z")
            val server = EssayFixtures.writing.copy(startedAt = "2026-12-10T11:19:30Z", serverNow = "2026-12-10T11:20:00Z")
            g.essaysApi.start = Reply.Ok(server)
            g.essaysApi.essays[id] = Reply.Ok(server)
            val device = server.copy(startedAt = "2026-12-10T11:29:30Z", serverNow = null)
            assertEquals(EssayResult.Ok(device), g.essays.start(EssayStart(timed = true, random = true)))
            assertEquals(EssayResult.Ok(device), g.essays.essay(id))
            // Без serverNow (сервер до #79) — начало как есть.
            g.essaysApi.essays[id] = Reply.Ok(EssayFixtures.writing)
            assertEquals(EssayResult.Ok(EssayFixtures.writing), g.essays.essay(id))
        }

    // Удаление (#78): на сервере, потом черновик на устройстве и «Мои эссе»; 404 not_found — уже удалено с другого
    // устройства, тоже удалено; отказ (нет сети, идёт оценка, сбой, 404 без кода договора) — черновик на месте.
    @Test fun deleteRemovesTheDraftAndANotFoundCountsAsDeleted() =
        runTest(main.dispatcher) {
            val g = graph()
            g.essays.keepDraft(id, "Text.", 1_000)
            advanceUntilIdle()
            val refusals =
                listOf(
                    Reply.NetworkDown to EssayProblem.Offline,
                    Reply.Error(409, "essay_evaluation_pending") to EssayProblem.Pending,
                    Reply.Error(500, "internal") to EssayProblem.Failed,
                    // Страница прокси с 404 — не ответ сервера: эссе могло остаться, текст не стирается.
                    Reply.Page(404) to EssayProblem.Failed,
                )
            for ((reply, problem) in refusals) {
                g.essaysApi.delete = reply
                assertEquals(reply.toString(), EssayResult.Failed(problem), g.essays.delete(id))
                assertEquals("Text.", g.essays.draft(id)?.body)
            }
            assertEquals(emptySet<String>(), g.essays.deletedEssays.value)
            g.essaysApi.delete = Reply.Ok(Unit)
            assertEquals(EssayResult.Ok(Unit), g.essays.delete(id))
            assertNull(g.essays.draft(id))
            assertNull(EssayDraftStore(folder.root, g.reporter).get(id))
            assertEquals(setOf(id), g.essays.deletedEssays.value)
            g.essaysApi.delete = Reply.Error(404, "not_found")
            assertEquals(EssayResult.Ok(Unit), g.essays.delete("other"))
            assertEquals(setOf(id, "other"), g.essays.deletedEssays.value)
            assertEquals(listOf(id, id, id, id, id, "other"), g.essaysApi.deletes)
            advanceUntilIdle()
            // В отчёт — только сбой без своего текста (500); 404 и 409 — ответы договора.
            assertEquals(1, g.publicApi.reports.size)
            assertTrue(
                g.publicApi.reports
                    .single()
                    .message
                    .contains("essay delete"),
            )
        }

    @Test fun draftThatCannotBeSavedAnyMoreIsDropped() =
        runTest(main.dispatcher) {
            val g = graph()
            g.essays.keepDraft(id, "Text.", 1_000)
            g.essaysApi.save = Reply.NetworkDown
            assertEquals(EssayResult.Failed(EssayProblem.Offline), g.essays.sendDraft(id))
            // Без сети черновик ждёт следующей отправки.
            assertTrue(g.essays.draft(id)!!.unsent)
            // 404 без кода договора (страница прокси) — эссе могло остаться: черновик ждёт, как без сети.
            g.essaysApi.save = Reply.Page(404)
            assertEquals(EssayResult.Failed(EssayProblem.Failed), g.essays.sendDraft(id))
            assertTrue(g.essays.draft(id)!!.unsent)
            g.essaysApi.save = Reply.Error(409, "essay_read_only")
            assertEquals(EssayResult.Failed(EssayProblem.ReadOnly), g.essays.sendDraft(id))
            assertNull(g.essays.draft(id))
            g.essays.keepDraft(id, "Text again.", 2_000)
            g.essaysApi.save = Reply.Error(404, "not_found")
            assertEquals(EssayResult.Failed(EssayProblem.Missing), g.essays.sendDraft(id))
            assertNull(g.essays.draft(id))
        }

    // Эссе удалили с другого устройства (getEssay — 404 not_found): черновик на устройстве больше никуда не уйдёт и
    // стирается вместе с файлом, как у веба (EssayScreen, essayDrafts.remove). 404 без кода договора — не довод: черновик
    // на месте.
    @Test fun anEssayThatIsGoneTakesItsDraftWithIt() =
        runTest(main.dispatcher) {
            val g = graph()
            g.essays.keepDraft(id, "Typed offline.", 1_000)
            advanceUntilIdle()
            g.essaysApi.essays[id] = Reply.Page(404)
            assertEquals(EssayResult.Failed(EssayProblem.Failed), g.essays.essay(id))
            assertEquals("Typed offline.", g.essays.draft(id)?.body)
            g.essaysApi.essays[id] = Reply.Error(404, "not_found")
            assertEquals(EssayResult.Failed(EssayProblem.Missing), g.essays.essay(id))
            assertNull(g.essays.draft(id))
            assertNull(EssayDraftStore(folder.root, g.reporter).get(id))
        }

    @Test fun scoringDropsTheDraftAndSignOutWipesDrafts() =
        runTest(main.dispatcher) {
            val g = graph()
            g.essays.keepDraft(id, "Text.", 1_000)
            g.essays.keepDraft("other", "Other.", 1_000)
            advanceUntilIdle()
            g.essaysApi.evaluate = Reply.Ok(EssayEvaluated(EssayFixtures.evaluation, EssayFixtures.quota))
            g.essays.evaluate(id, null)
            assertNull(g.essays.draft(id))
            assertEquals("Other.", g.essays.draft("other")?.body)
            g.session.signOut()
            advanceUntilIdle()
            assertNull(g.essays.draft("other"))
            assertTrue(File(folder.root, "essays").listFiles().orEmpty().isEmpty())
        }

    @Test fun lateAnswerAfterSignOutIsDropped() =
        runTest(main.dispatcher) {
            val g = graph()
            val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
            g.essaysApi.evaluateGate = gate
            val pending = backgroundScope.async { g.essays.evaluate(id, null) }
            advanceUntilIdle()
            g.session.signOut()
            advanceUntilIdle()
            gate.complete(Unit)
            assertEquals(EssayResult.Failed(EssayProblem.Failed), pending.await())
            assertNull(g.essays.quota.first())
        }

    @Test fun unsentDraftWaitsThroughA401ForTheSamePerson() =
        runTest(main.dispatcher) {
            val g = graph()
            g.essays.keepDraft(id, "Typed offline.", 1_000)
            advanceUntilIdle()
            g.essaysApi.save = Reply.Error(401, "unauthorized")
            assertEquals(EssayResult.Failed(EssayProblem.Failed), g.essays.sendDraft(id))
            advanceUntilIdle()
            assertTrue(g.session.state.value is SessionState.SignedOut)
            // Тот же человек вошёл снова — текст на месте и уходит на сервер.
            g.session.didSignIn(
                "token-2",
                dev.greprepapp.app.testing
                    .session()
                    .user.id,
            )
            advanceUntilIdle()
            g.essaysApi.save = Reply.Ok(EssaySaved(revision = 2))
            assertEquals("Typed offline.", g.essays.draft(id)?.body)
            assertEquals(EssayResult.Ok(Unit), g.essays.sendDraft(id))
            assertEquals(
                "Typed offline.",
                g.essaysApi.saves
                    .last()
                    .second.body,
            )
            // Вошёл другой — чужого текста нет.
            g.essays.keepDraft(id, "Mine, unsent.", 2_000)
            advanceUntilIdle()
            g.session.didSignIn("token-3", "someone-else")
            advanceUntilIdle()
            assertNull(g.essays.draft(id))
        }

    @Test fun draftsOfAnUnconfirmedOwnerAreNeitherShownNorSent() =
        runTest(main.dispatcher) {
            val g = graph()
            g.essays.keepDraft(id, "Text.", 1_000)
            advanceUntilIdle()
            // Токен на устройстве не совпал с владельцем черновиков, а /me не отвечает: не показывать и не отправлять.
            g.essayStore.connect("user-1", "another-token")
            g.ownerReply =
                dev.greprepapp.api.ApiResult
                    .Failed(dev.greprepapp.api.ApiFailure.Offline)
            assertNull(g.essays.draft(id))
            assertEquals(EssayResult.Failed(EssayProblem.Offline), g.essays.sendDraft(id))
            g.ownerReply =
                dev.greprepapp.api.ApiResult
                    .Failed(
                        dev.greprepapp.api.ApiFailure
                            .Unexpected("x"),
                    )
            assertEquals(EssayResult.Failed(EssayProblem.Failed), g.essays.sendDraft(id))
            assertTrue(g.essaysApi.saves.isEmpty())
        }
}
