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
import java.security.MessageDigest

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
            // Сервер принял другой текст или другую отметку — это не он: черновик остаётся неотправленным.
            store.markSent("e1", 1_000, "Second.")
            store.markSent("e1", 2_000, "First.")
            store.markSent("missing", 1_000, "Second.")
            val again = EssayDraftStore(folder.root, graph.reporter)
            assertEquals(EssayDraft("e1", "Second.", 2_000), again.get("e1"))
            assertTrue(again.get("e1")!!.unsent)
            again.remove("e1")
            assertNull(EssayDraftStore(folder.root, graph.reporter).get("e1"))
        }

    // #107 (решение Даши 14.12.2026, как у веба): текст, который сервер принял, на устройстве не хранится — ни в памяти,
    // ни в файле. Следующий набор всё равно ложится хотя бы на секунду позже принятого: сервер хранит целые секунды.
    @Test fun acceptedTextLeavesNothingOnTheDevice() =
        runTest(main.dispatcher) {
            val graph = TestGraph(this, main.dispatcher, folder.root)
            val store = EssayDraftStore(folder.root, graph.reporter)
            store.remember("e1", "Private text.", 1_500)
            store.persist("e1")
            assertEquals(1_500L, store.startSending("e1")?.savedAtMillis)
            store.markSent("e1", 1_500, "Private text.")
            assertNull(store.get("e1"))
            assertNull(EssayDraftStore(folder.root, graph.reporter).get("e1"))
            assertTrue(draftFiles().isEmpty())
            assertEquals(2_000L, store.remember("e1", "Private text. More.", 1_600))
            store.persist("e1")
            assertEquals(EssayDraft("e1", "Private text. More.", 2_000), EssayDraftStore(folder.root, graph.reporter).get("e1"))
        }

    // Набранное, пока ответ на отправку был в пути, сервер не видел: оно остаётся неотправленным и на диске.
    @Test fun textTypedWhileTheSaveWasInFlightStaysUnsent() =
        runTest(main.dispatcher) {
            val graph = TestGraph(this, main.dispatcher, folder.root)
            val store = EssayDraftStore(folder.root, graph.reporter)
            store.remember("e1", "First.", 1_000)
            store.startSending("e1")
            assertEquals(2_000L, store.remember("e1", "First. Second.", 1_200))
            store.persist("e1")
            store.markSent("e1", 1_000, "First.")
            val again = EssayDraftStore(folder.root, graph.reporter)
            assertEquals(EssayDraft("e1", "First. Second.", 2_000), again.get("e1"))
            assertTrue(again.get("e1")!!.unsent)
        }

    // Прежние выпуски хранили принятый текст с отметкой «дошло» (sentAtMillis ≥ savedAtMillis): такой файл стирается
    // при чтении, без отчёта — текст уже на сервере. Неотправленный файл прежнего выпуска читается как раньше.
    @Test fun acceptedCopiesLeftByOlderReleasesAreErased() =
        runTest(main.dispatcher) {
            val graph = TestGraph(this, main.dispatcher, folder.root)
            val dir = File(folder.root, "essays").apply { mkdirs() }
            val sent =
                File(
                    dir,
                    fileName("e1"),
                ).apply { writeText("""{"essayId":"e1","body":"Old.","savedAtMillis":1000,"sentAtMillis":1000}""") }
            File(dir, fileName("e2")).writeText("""{"essayId":"e2","body":"Unsent.","savedAtMillis":1500,"sentAtMillis":1000}""")
            val store = EssayDraftStore(folder.root, graph.reporter)
            assertNull(store.get("e1"))
            assertFalse(sent.exists())
            assertEquals(EssayDraft("e2", "Unsent.", 1_500, sentAtMillis = 1_000), store.get("e2"))
            // Граница следующей отметки — принятая прежним выпуском, а не только отправка этого запуска.
            assertEquals(2_000L, store.remember("e2", "Unsent. More.", 1_600))
            advanceUntilIdle()
            assertTrue(graph.publicApi.reports.isEmpty())
        }

    // Удалить файл не вышло (delete() отказывает без исключения): личный текст затирается, а не остаётся на диске; пустой
    // файл при следующем чтении удаляется без отчёта (внешнее ревью #107).
    @Test fun aCopyThatCannotBeDeletedIsBlanked() =
        runTest(main.dispatcher) {
            val graph = TestGraph(this, main.dispatcher, folder.root)
            val dir = File(folder.root, "essays").apply { mkdirs() }
            val sent =
                File(
                    dir,
                    fileName("e1"),
                ).apply { writeText("""{"essayId":"e1","body":"Old.","savedAtMillis":1000,"sentAtMillis":1000}""") }
            dir.setWritable(false)
            try {
                assertNull(EssayDraftStore(folder.root, graph.reporter).get("e1"))
                assertEquals("", sent.readText())
            } finally {
                dir.setWritable(true)
            }
            assertNull(EssayDraftStore(folder.root, graph.reporter).get("e1"))
            assertFalse(sent.exists())
            advanceUntilIdle()
            assertTrue(graph.publicApi.reports.isEmpty())
        }

    // Временный файл записи с куском текста (запись оборвалась, процесс погиб) не переживает ни чтение, ни принятие
    // текста сервером (внешнее ревью #107).
    @Test fun interruptedWritesLeaveNoTextBehind() =
        runTest(main.dispatcher) {
            val graph = TestGraph(this, main.dispatcher, folder.root)
            val dir = File(folder.root, "essays").apply { mkdirs() }
            val orphan = File(dir, fileName("e1") + ".tmp").apply { writeText("Half of a priv") }
            val store = EssayDraftStore(folder.root, graph.reporter)
            assertNull(store.get("e1"))
            assertFalse(orphan.exists())
            store.remember("e1", "Private.", 1_000)
            store.persist("e1")
            orphan.writeText("Private.")
            store.markSent("e1", 1_000, "Private.")
            assertFalse(orphan.exists())
            assertTrue(dir.listFiles().orEmpty().none { it.name.startsWith(fileName("e1").removeSuffix(".json")) })
        }

    private fun draftFiles(): List<File> = File(folder.root, "essays").listFiles { file -> file.name.endsWith(".json") }.orEmpty().toList()

    private fun fileName(essayId: String): String =
        MessageDigest.getInstance("SHA-256").digest(essayId.toByteArray()).joinToString("") { "%02x".format(it) } + ".json"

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
