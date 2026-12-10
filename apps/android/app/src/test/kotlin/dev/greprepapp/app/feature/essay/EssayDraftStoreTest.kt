package dev.greprepapp.app.feature.essay

import dev.greprepapp.app.testing.MainDispatcherRule
import dev.greprepapp.app.testing.TestGraph
import kotlinx.coroutines.ExperimentalCoroutinesApi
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
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class EssayDraftStoreTest {
    @get:Rule val main = MainDispatcherRule()

    @get:Rule val folder = TemporaryFolder()

    @Test fun laterTextWinsAndSurvivesARestart() =
        runTest(main.dispatcher) {
            val graph = TestGraph(this, main.dispatcher, folder.root)
            val store = EssayDraftStore(folder.root, graph.reporter)
            store.remember("e1", "Second.", 2_000)
            // Запись, обогнанная следующей, не затирает поздний текст.
            store.remember("e1", "First.", 1_000)
            store.persist("e1")
            store.persist("e1")
            store.markSent("e1", 2_000, "Second.")
            store.markSent("e1", 1_000, "Second.")
            store.markSent("missing", 1_000, "Second.")
            val again = EssayDraftStore(folder.root, graph.reporter)
            assertEquals(EssayDraft("e1", "Second.", 2_000, sentAtMillis = 2_000), again.get("e1"))
            assertFalse(again.get("e1")!!.unsent)
            again.remove("e1")
            assertNull(EssayDraftStore(folder.root, graph.reporter).get("e1"))
        }

    @Test fun brokenOrMisplacedFilesAreDroppedWithAReport() =
        runTest(main.dispatcher) {
            val graph = TestGraph(this, main.dispatcher, folder.root)
            val dir = File(folder.root, "essays").apply { mkdirs() }
            File(dir, "broken.json").writeText("{not json")
            // Файл с чужим именем (подложили или переименовали) — не читается как черновик этого эссе.
            File(dir, "misplaced.json").writeText("""{"essayId":"e2","body":"x","savedAtMillis":1}""")
            val store = EssayDraftStore(folder.root, graph.reporter)
            assertNull(store.get("e2"))
            assertFalse(File(dir, "broken.json").exists())
            assertFalse(File(dir, "misplaced.json").exists())
            advanceUntilIdle()
            assertTrue(
                graph.publicApi.reports
                    .single()
                    .message
                    .startsWith("essay draft unreadable"),
            )
        }

    @Test fun failedWriteKeepsTheTextInMemoryAndRetries() =
        runTest(main.dispatcher) {
            val graph = TestGraph(this, main.dispatcher, folder.root)
            // На месте папки — файл: записать черновик нельзя.
            File(folder.root, "essays").writeText("")
            val store = EssayDraftStore(folder.root, graph.reporter)
            store.remember("e1", "Text.", 1_000)
            val failed =
                try {
                    store.persist("e1")
                    false
                } catch (_: IOException) {
                    true
                }
            assertTrue(failed)
            assertEquals("Text.", store.get("e1")?.body)
            File(folder.root, "essays").delete()
            store.persist("e1")
            assertEquals("Text.", EssayDraftStore(folder.root, graph.reporter).get("e1")?.body)
            store.clear()
            assertNull(store.get("e1"))
        }

    // 401 не стирает неотправленный текст: тот же человек войдёт снова и допишет (решение Даши 09.10.2026, #25).
    // Вошёл другой — текст прошлого стирается, в отчёт — только число.
    @Test fun unsentTextOutlivesAnExpiredSessionUntilTheSamePersonReturns() =
        runTest(main.dispatcher) {
            val graph = TestGraph(this, main.dispatcher, folder.root)
            val store = EssayDraftStore(folder.root, graph.reporter)
            assertNull(store.connect("user-1", "token-1"))
            assertTrue(store.isConnected("token-1"))
            store.remember("e1", "Typed in the metro.", 1_000)
            store.persist("e1")
            store.expire()
            // Перезапуск после 401: файл на месте, токен другой — черновики ждут подтверждения /me.
            val restarted = EssayDraftStore(folder.root, graph.reporter)
            assertEquals("Typed in the metro.", restarted.get("e1")?.body)
            assertFalse(restarted.isConnected("token-2"))
            assertNull(restarted.connect("user-1", "token-2"))
            assertTrue(restarted.isConnected("token-2"))
            assertTrue(restarted.get("e1")!!.unsent)
            assertEquals("essay drafts owner changed: lost unsent=1", restarted.connect("user-2", "token-3"))
            assertNull(restarted.get("e1"))
            assertNull(EssayDraftStore(folder.root, graph.reporter).get("e1"))
            // Испорченный файл владельца — владелец неизвестен, с отчётом.
            File(folder.root, "essays/owner.state").writeText("{broken")
            assertFalse(EssayDraftStore(folder.root, graph.reporter).isConnected("token-3"))
            advanceUntilIdle()
            assertTrue(graph.publicApi.reports.any { it.message.startsWith("essay drafts owner unreadable") })
        }
}
