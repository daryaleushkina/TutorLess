package dev.greprepapp.app.feature.theory

import dev.greprepapp.app.core.session.SessionState
import dev.greprepapp.app.feature.training.TrainingProblem
import dev.greprepapp.app.testing.MainDispatcherRule
import dev.greprepapp.app.testing.Reply
import dev.greprepapp.app.testing.TestGraph
import dev.greprepapp.app.testing.TheoryFixtures
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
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
class TheoryRepositoryTest {
    @get:Rule val main = MainDispatcherRule()

    @get:Rule val folder = TemporaryFolder()

    private fun TestScope.graph(): TestGraph = TestGraph(this, main.dispatcher, folder.root, token = "token").also { it.settle() }

    private val topic = TheoryFixtures.contrast.topicId

    @Test fun loadedArticleIsKeptForOffline() =
        runTest(main.dispatcher) {
            val g = graph()
            g.theoryApi.articles[topic] = Reply.Ok(TheoryFixtures.contrast)
            assertEquals(TheoryFetch.Loaded(TheoryFixtures.contrast), g.theory.fetch(topic))
            g.theoryApi.articles[topic] = Reply.NetworkDown
            assertEquals(TheoryFetch.Failed(TrainingProblem.Offline), g.theory.fetch(topic))
            assertEquals(TheoryFixtures.contrast, g.theory.cached(topic))
            // Копия переживает перезапуск: новое хранилище читает её с диска.
            val again = TheoryStore(folder.root, g.reporter)
            again.load()
            assertEquals(TheoryFixtures.contrast, again.get(topic))
        }

    @Test fun goneArticleOrLostRightsRemoveTheCopy() =
        runTest(main.dispatcher) {
            val g = graph()
            for ((reply, expected) in listOf(
                Reply.Error(404, "not_found") to TheoryFetch.Missing,
                Reply.Error(403, "forbidden") to TheoryFetch.Closed,
            )) {
                g.theoryApi.articles[topic] = Reply.Ok(TheoryFixtures.contrast)
                g.theory.fetch(topic)
                g.theoryApi.articles[topic] = reply
                assertEquals(expected, g.theory.fetch(topic))
                assertNull(g.theory.cached(topic))
            }
            // 403 — прав нет у всего аккаунта: стираются копии всех тем, а не только запрошенной.
            g.theoryApi.articles[topic] = Reply.Ok(TheoryFixtures.contrast)
            g.theoryApi.articles[TheoryFixtures.geometry.topicId] = Reply.Ok(TheoryFixtures.geometry)
            g.theory.fetch(topic)
            g.theory.fetch(TheoryFixtures.geometry.topicId)
            g.theoryApi.articles[topic] = Reply.Error(403, "forbidden")
            assertEquals(TheoryFetch.Closed, g.theory.fetch(topic))
            assertNull(g.theory.cached(TheoryFixtures.geometry.topicId))
            val again = TheoryStore(folder.root, g.reporter)
            again.load()
            assertNull(again.get(TheoryFixtures.geometry.topicId))
            // 4xx — не наш сбой: в отчёт не попадает.
            advanceUntilIdle()
            assertTrue(g.publicApi.reports.isEmpty())
        }

    @Test fun serverFailureIsReportedAndExpiredSessionSignsOut() =
        runTest(main.dispatcher) {
            val g = graph()
            g.theoryApi.articles[topic] = Reply.Error(500)
            assertEquals(TheoryFetch.Failed(TrainingProblem.Failed), g.theory.fetch(topic))
            advanceUntilIdle()
            assertTrue(g.publicApi.reports.any { it.message.startsWith("theory:") && it.route == "theory" })
            g.theoryApi.articles[topic] = Reply.Error(401, "unauthorized")
            assertEquals(TheoryFetch.Failed(TrainingProblem.Failed), g.theory.fetch(topic))
            advanceUntilIdle()
            assertTrue(g.session.state.value is SessionState.SignedOut)
            // Без входа — запроса нет.
            val calls = g.theoryApi.calls.size
            assertEquals(TheoryFetch.Failed(TrainingProblem.Failed), g.theory.fetch(topic))
            assertEquals(calls, g.theoryApi.calls.size)
        }

    @Test fun signOutWipesTheoryAndALateAnswerDoesNotBringItBack() =
        runTest(main.dispatcher) {
            val g = graph()
            g.theoryApi.articles[topic] = Reply.Ok(TheoryFixtures.contrast)
            g.theory.fetch(topic)
            val gate = CompletableDeferred<Unit>()
            g.theoryApi.gate = gate
            g.theoryApi.articles[TheoryFixtures.geometry.topicId] = Reply.Ok(TheoryFixtures.geometry)
            // Статья открыта до выхода, ответ пришёл после.
            val late = async { g.theory.fetch(TheoryFixtures.geometry.topicId) }
            advanceUntilIdle()
            g.session.signOut()
            advanceUntilIdle()
            gate.complete(Unit)
            advanceUntilIdle()
            assertEquals(TheoryFetch.Loaded(TheoryFixtures.geometry), late.await())
            assertNull(g.theory.cached(topic))
            assertNull(g.theory.cached(TheoryFixtures.geometry.topicId))
            assertTrue(File(folder.root, "theory").listFiles().orEmpty().isEmpty())
        }
}

/** Хранилище: порча, предел числа статей и стирание. */
@RunWith(RobolectricTestRunner::class)
class TheoryStoreTest {
    @get:Rule val main = MainDispatcherRule()

    @get:Rule val folder = TemporaryFolder()

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun brokenFilesAreDroppedAndOldArticlesPruned() =
        runTest(main.dispatcher) {
            val g = TestGraph(this, main.dispatcher, folder.root, token = "token").also { it.settle() }
            val store = TheoryStore(folder.root, g.reporter)
            store.put(TheoryFixtures.contrast, nowMillis = 1)
            val dir = File(folder.root, "theory")
            File(dir, "broken.json").writeText("{")
            File(dir, "stray.json").writeText(dir.listFiles()!!.first { it.name != "broken.json" }.readText())
            File(dir, "empty.json").writeText("")
            val reread = TheoryStore(folder.root, g.reporter)
            assertEquals(TheoryFixtures.contrast, reread.get(TheoryFixtures.contrast.topicId))
            // Битые и чужие под не своим именем — удалены; в отчёт — только класс ошибки, без пути.
            assertEquals(1, dir.listFiles()!!.count { it.name.endsWith(".json") })
            advanceUntilIdle()
            assertTrue(g.publicApi.reports.any { it.message.startsWith("theory cache unreadable") && it.route == "theory" })
            for (i in 1..TheoryStore.MAX_ARTICLES + 2) {
                reread.put(TheoryFixtures.geometry.copy(topicId = "topic-$i"), nowMillis = 10L + i)
            }
            assertEquals(TheoryStore.MAX_ARTICLES, dir.listFiles()!!.count { it.name.endsWith(".json") })
            assertNull(reread.get(TheoryFixtures.contrast.topicId))
            assertNull(reread.get("topic-1"))
            assertEquals(3, reread.get("topic-${TheoryStore.MAX_ARTICLES + 2}")?.minutes)
            reread.remove("topic-3")
            assertNull(reread.get("topic-3"))
            reread.clear()
            assertNull(reread.get("topic-4"))
            assertTrue(dir.listFiles()!!.isEmpty())
        }
}
