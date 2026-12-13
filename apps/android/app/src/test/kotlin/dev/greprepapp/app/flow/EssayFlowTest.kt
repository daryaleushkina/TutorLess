package dev.greprepapp.app.flow

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso
import dagger.hilt.android.testing.HiltAndroidRule
import dagger.hilt.android.testing.HiltAndroidTest
import dagger.hilt.android.testing.HiltTestApplication
import dev.greprepapp.api.models.EssayKind
import dev.greprepapp.api.models.EssayStart
import dev.greprepapp.app.MainActivity
import dev.greprepapp.app.feature.essay.countWords
import dev.greprepapp.app.testing.EssayFixtures
import dev.greprepapp.app.testing.ManualTicker
import dev.greprepapp.app.testing.MutableClock
import dev.greprepapp.app.testing.NightModeResetRule
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch
import javax.inject.Inject

/**
 * Эссе через интерфейс (X8–X10): вкладка «Экзамен» → тема → письмо с таймером и автосохранением → «Читаем эссе…» →
 * оценка → правка абзаца → «было — стало»; своя тема и пул ETS; отказы по кодам договора; «Мои эссе».
 */
@OptIn(ExperimentalTestApi::class)
@HiltAndroidTest
@RunWith(RobolectricTestRunner::class)
@Config(application = HiltTestApplication::class, qualifiers = "ru-w411dp-h914dp-420dpi")
class EssayFlowTest {
    @get:Rule(order = -1)
    val nightMode = NightModeResetRule()

    @get:Rule(order = 0)
    val hilt = HiltAndroidRule(this)

    @get:Rule(order = 1)
    val compose = createEmptyComposeRule()

    @Inject @dev.greprepapp.app.core.AppScope
    lateinit var scope: kotlinx.coroutines.CoroutineScope

    @Inject lateinit var server: FakeServer

    @Inject lateinit var clock: MutableClock

    @Inject lateinit var ticker: ManualTicker

    private var scenario: ActivityScenario<MainActivity>? = null

    @Before fun setUp() = hilt.inject()

    @After fun tearDown() {
        scope.cancel()
        // Клавиатуру — закрыть: открытой после набора в поле она переживала тест в общем состоянии Robolectric, и у
        // снимков со шторкой в том же процессе экран под шторкой выходил пустым.
        scenario?.onActivity { activity ->
            activity.currentFocus?.clearFocus()
            WindowCompat.getInsetsController(activity.window, activity.window.decorView).hide(WindowInsetsCompat.Type.ime())
        }
        scenario?.close()
        // Подменный сервер — закрыть: его потоки и соединения иначе жили до конца процесса тестов и копились от сценария
        // к сценарию, и снимки со шторкой в том же процессе ловили недорисованный кадр.
        server.close()
    }

    private fun waitFor(tag: String) = compose.waitUntilAtLeastOneExists(hasTestTag(tag), TIMEOUT)

    private fun click(tag: String) {
        waitFor(tag)
        compose.onNodeWithTag(tag).performScrollTo().performClick()
    }

    private fun clickInPlace(tag: String) {
        waitFor(tag)
        compose.onNodeWithTag(tag).performClick()
    }

    private fun waitForText(
        tag: String,
        text: String,
    ) = compose.waitUntilAtLeastOneExists(hasTestTag(tag) and hasText(text, substring = true), TIMEOUT)

    /** Вход и вкладка «Экзамен» с разделом «Эссе»; beforeTab — что сделать после входа, до вкладки. */
    private fun openExam(beforeTab: () -> Unit = {}) {
        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitFor("signin.dev.name")
        compose.onNodeWithTag("signin.dev.name").performTextInput("essay")
        clickInPlace("signin.dev.submit")
        waitFor("training.home")
        beforeTab()
        clickInPlace("tab.exam")
        waitFor("essay.home")
    }

    private fun later(seconds: Long) {
        clock.now = clock.now.plusSeconds(seconds)
        ticker.tick()
        compose.waitForIdle()
    }

    private fun type(text: String) {
        waitFor("essay.body")
        compose.onNodeWithTag("essay.body").performTextClearance()
        compose.onNodeWithTag("essay.body").performTextInput(text)
    }

    @Test fun topicToScoreToRewriteAndBack() {
        openExam()
        compose.onNodeWithTag("essay.card").assertTextContains("17 из\u00A020", substring = true)
        click("essay.card")
        waitFor("essay.topic.car-free-centers")
        compose.onNodeWithTag("essay.topics.quota").assertTextEquals("Осталось 17 из\u00A020 оценок до\u00A014\u00A0января")
        click("essay.topic.car-free-centers")

        // Письмо (X9): тема сверху, таймер по умолчанию включён (решение Даши 09.12.2026).
        waitFor("essay.claim")
        compose.onNodeWithTag("essay.claim").assertTextEquals("“${EssayFixtures.topics[2].claim}”")
        assertEquals(EssayStart(timed = true, topicId = "car-free-centers"), server.essayStarts.single())
        compose.onNodeWithTag("essay.timer.left").assertTextContains("Осталось 30:00")
        compose.onNodeWithTag("essay.note").assertTextEquals("Останется 16 из\u00A020 оценок")
        type(EssayFixtures.body)
        val words = countWords(EssayFixtures.body)
        compose.onNodeWithTag("essay.words").assertTextEquals("$words слов")

        // Автосохранение: на сервер — примерно раз в две секунды.
        later(2)
        compose.waitUntil(TIMEOUT) { server.essaySaves.isNotEmpty() }
        assertEquals(EssayFixtures.body, server.essaySaves.last().body)
        // 30 минут кончились — писать можно дальше, таймер показывает «время вышло».
        later(34 * 60L)
        waitForText("essay.timer.left", "Время вышло")
        compose.onNodeWithTag("essay.body").performTextInput(" Done.")

        // «Читаем эссе…» на том же экране, пока сервер оценивает.
        val gate = CountDownLatch(1)
        server.essayGate = gate
        clickInPlace("essay.submit")
        waitFor("essay.waiting")
        compose.onNodeWithText("Читаем эссе…").assertExists()
        gate.countDown()
        server.essayGate = null

        // Оценка (X10, вариант Б): советы, полоса, текст с номерами, пометка о времени, остаток.
        waitFor("essay.result")
        assertEquals(EssayFixtures.body + " Done.", server.essaySaves.last().body)
        assertEquals(35, server.essayEvaluations.single().minutes)
        compose.onNodeWithTag("essay.title").assertTextEquals("Эссе · ${words + 1} слов")
        compose.onNodeWithText("Три совета").assertExists()
        compose.onNodeWithTag("essay.tip.1").assertTextContains("Аргумент · абзац\u00A05", substring = true)
        compose.onNodeWithTag("essay.tip.3").assertTextContains("Ещё 2 места\u00A0— найдите сами", substring = true)
        compose.onNodeWithText("3,5–4,5").assertExists()
        compose.onNodeWithText("ближе к\u00A04").assertExists()
        compose.onNodeWithTag("essay.score.note").assertTextEquals("Тренировочная оценка, не\u00A0балл ETS")
        compose.onNodeWithTag("essay.overtime").assertTextContains("Писали 35 минут\u00A0— дольше 30", substring = true)
        compose.onNodeWithTag("essay.quota").assertTextEquals("Осталось 16 из\u00A020 оценок до\u00A014\u00A0января")
        compose.onNodeWithTag("essay.marked.0").assertExists()

        // Правка: по умолчанию абзац первого совета, проверка тратит одну оценку.
        clickInPlace("essay.rewrite")
        waitFor("essay.edit.field")
        compose.onNodeWithText("выбран абзац 5").assertExists()
        compose.onNodeWithTag("essay.note").assertTextEquals("Проверка займёт 1 из\u00A020 оценок\u00A0— останется 15")
        compose.onNodeWithTag("essay.check").assertIsNotEnabled()
        compose.onNodeWithTag("essay.edit.field").performTextClearance()
        compose.onNodeWithTag("essay.edit.field").performTextInput("Pontevedra shows how a center can close and still serve everyone.")
        compose.onNodeWithTag("essay.check").assertIsEnabled()
        clickInPlace("essay.check")

        // «Было — стало»: признак, комментарий, нового балла нет.
        waitFor("essay.verdict")
        compose.onNodeWithTag("essay.verdict.applied").assertTextEquals("Совет учтён")
        compose.onNodeWithTag("essay.verdict.comment").assertTextEquals("Теперь пример конкретный. Проверьте ещё раз артикли.")
        compose.onNodeWithText("Балл не\u00A0пересчитываем: это проверка совета, а\u00A0не\u00A0новая оценка.").assertExists()
        compose.onNodeWithTag("essay.quota").assertTextEquals("Осталось 15 из\u00A020 оценок до\u00A014\u00A0января")
        compose
            .onNodeWithTag("essay.diff")
            .assert(
                androidx.compose.ui.test.SemanticsMatcher.expectValue(
                    SemanticsProperties.ContentDescription,
                    listOf(
                        "Было: ${EssayFixtures.paragraphs[4]} Done. Стало: Pontevedra shows how a center can close and still serve everyone.",
                    ),
                ),
            )
        val rewrite = server.essayRewrites.single()
        assertEquals(4, rewrite.paragraph)
        assertEquals("Pontevedra shows how a center can close and still serve everyone.", rewrite.text)

        // «Другой абзац» — правка снова; «Назад» системой — к оценке; «Готово» — к «Моим эссе».
        clickInPlace("essay.other")
        waitFor("essay.edit.field")
        Espresso.pressBack()
        waitFor("essay.result")
        clickInPlace("essay.done")
        val id = server.essays.keys.single()
        waitFor("essay.mine.$id")
        compose.onNodeWithTag("essay.mine.$id").assertTextContains("3,5–4,5", substring = true)
        compose.onNodeWithTag("essay.card").assertTextContains("15 из\u00A020", substring = true)
    }

    // Часы телефона спешат на 10 минут относительно сервера (#79): таймер нового эссе всё равно начинается с 30:00, а
    // открытое снова — идёт от того же начала.
    @Test fun theTimerFollowsTheServerClock() {
        server.essayClockSkew = java.time.Duration.ofMinutes(10)
        openExam()
        click("essay.card")
        click("essay.topic.car-free-centers")
        waitFor("essay.timer.left")
        compose.onNodeWithTag("essay.timer.left").assertTextContains("Осталось 30:00")
        later(90)
        waitForText("essay.timer.left", "Осталось 28:30")
        clickInPlace("essay.navigate")
        val id = server.essays.keys.single()
        click("essay.mine.$id")
        waitFor("essay.timer.left")
        compose.onNodeWithTag("essay.timer.left").assertTextContains("Осталось 28:30")
    }

    @Test fun ownTopicStartsWithoutTimer() {
        openExam()
        click("essay.card")
        waitFor("essay.pool")
        click("essay.timer")
        // Сама ссылка на пул — в EssayStatesTest через подменный UriHandler: настоящий ACTION_VIEW здесь переживал тест в
        // Robolectric, и у снимков со шторкой в том же процессе экран под шторкой выходил пустым.
        compose.onNodeWithTag("essay.own.start").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithTag("essay.own.claim").performScrollTo().performTextInput("Museums should be free for everyone.")
        compose.onNodeWithTag("essay.own.instructions").performScrollTo().performTextInput("Discuss the claim.")
        click("essay.own.start")
        waitFor("essay.claim")
        compose.onNodeWithTag("essay.claim").assertTextEquals("“Museums should be free for everyone.”")
        compose.onNodeWithText("Discuss the claim.").assertExists()
        assertEquals(
            EssayStart(timed = false, claim = "Museums should be free for everyone.", instructions = "Discuss the claim."),
            server.essayStarts.single(),
        )
        // Без таймера — ни отсчёта, ни минут в оценке.
        assertTrue(compose.onAllNodes(hasTestTag("essay.timer.left")).fetchSemanticsNodes().isEmpty())
        type(EssayFixtures.body)
        clickInPlace("essay.submit")
        waitFor("essay.result")
        assertNull(server.essayEvaluations.single().minutes)
        assertTrue(compose.onAllNodes(hasTestTag("essay.overtime")).fetchSemanticsNodes().isEmpty())
    }

    @Test fun refusalsShowTheirOwnTextsAndKeepTheEssay() {
        openExam()
        click("essay.card")
        click("essay.random")
        waitFor("essay.body")
        type("Too short to score.")
        clickInPlace("essay.submit")
        waitForText("essay.error", "Для оценки нужно хотя\u00A0бы 50\u00A0слов")

        type(EssayFixtures.body)
        val refusals =
            listOf(
                (503 to "essay_scoring_unavailable") to "Оценка сейчас недоступна\u00A0— текст сохранён, попробуйте позже",
                (502 to "essay_scoring_failed") to "Не\u00A0удалось оценить\u00A0— оценка не\u00A0потрачена, попробуйте ещё раз",
                (422 to "essay_meta_text") to "Уберите из\u00A0текста пометки об\u00A0оценке\u00A0— при проверке их\u00A0не\u00A0учитываем",
                // Идут две оценки других эссе (#80): окончательный отказ со своим текстом, а не «Читаем эссе…».
                (409 to "essay_evaluations_busy") to "Уже оцениваются два эссе\u00A0— дождитесь их, оценка не\u00A0потрачена",
            )
        for ((failure, text) in refusals) {
            server.essayFailure = failure
            clickInPlace("essay.submit")
            waitForText("essay.error", text)
        }
        // Нет сети до отправки (свежий текст не ушёл) — своё объяснение, оценка не отправлена; текст на экране.
        compose.onNodeWithTag("essay.body").performTextInput(" More.")
        server.down = true
        clickInPlace("essay.submit")
        waitForText("essay.error", "Нет сети\u00A0— попробуйте, когда она появится")
        server.down = false
        // Оценки кончились — с датой, когда придут новые; строка под кнопкой не повторяет отказ.
        val spent = server.essayQuota.used
        server.essayQuota = server.essayQuota.copy(used = 20, remaining = 0)
        clickInPlace("essay.submit")
        waitForText("essay.error", "Оценки на\u00A0этот месяц закончились\u00A0— новые будут 14\u00A0января")
        assertTrue(compose.onAllNodes(hasTestTag("essay.note")).fetchSemanticsNodes().isEmpty())
        compose.onNodeWithTag("essay.body").assertTextContains(EssayFixtures.paragraphs[0], substring = true)
        // Ни один отказ не потратил оценку: до лимита счётчик тот же, оценок нет, отправок — ровно по одной на отказ
        // (короткий текст, четыре отказа сервера, лимит; без сети оценка не отправлялась).
        assertEquals(3, spent)
        assertEquals(6, server.essayEvaluations.size)
        assertTrue(
            server.essays.values
                .single()
                .evaluation == null,
        )
    }

    // Ответ оценки и проверки абзаца потерялся (обрыв), а сервер их довёл: «Читаем эссе…» и опрос эссе, вторая отправка
    // не уходит и вторую оценку не тратит.
    @Test fun lostAnswersWaitForTheServerAndNeverSpendTwice() {
        openExam()
        click("essay.card")
        click("essay.topic.car-free-centers")
        type(EssayFixtures.body)
        server.essayLoseResponse = true
        clickInPlace("essay.submit")
        waitFor("essay.result")
        assertEquals(1, server.essayEvaluations.size)
        assertEquals(4, server.essayQuota.used)
        compose.onNodeWithTag("essay.quota").assertTextEquals("Осталось 16 из\u00A020 оценок до\u00A014\u00A0января")

        clickInPlace("essay.rewrite")
        waitFor("essay.edit.field")
        compose.onNodeWithTag("essay.edit.field").performTextClearance()
        compose.onNodeWithTag("essay.edit.field").performTextInput("Pontevedra shows how a center can close and still serve everyone.")
        server.essayLoseResponse = true
        clickInPlace("essay.check")
        waitFor("essay.verdict")
        compose.onNodeWithTag("essay.verdict.applied").assertTextEquals("Совет учтён")
        assertEquals(1, server.essayRewrites.size)
        assertEquals(5, server.essayQuota.used)
    }

    // Ушли с «Читаем эссе…», а сервер ещё оценивает: в «Моих эссе» — «оценивается», эссе открывается в ожидании и
    // ждёт сервер, ничего не отправляя.
    @Test fun anEssayBeingScoredWaitsInsteadOfScoringAgain() {
        val running = EssayFixtures.writing.copy(evaluating = true)
        server.essays[running.id] = running
        openExam()
        waitFor("essay.mine.${running.id}")
        compose.onNodeWithTag("essay.mine.${running.id}").assertTextContains("оценивается", substring = true)
        click("essay.mine.${running.id}")
        waitFor("essay.waiting")
        later(3)
        compose.onNodeWithTag("essay.waiting").assertExists()
        // Отправить заново, пока идёт оценка, сервер не даёт (409) — и приложение не пытается.
        assertTrue(server.essayEvaluations.isEmpty())
        server.essays[running.id] = EssayFixtures.scored
        later(3)
        waitFor("essay.result")
        assertTrue(server.essayEvaluations.isEmpty())
        assertEquals(3, server.essayQuota.used)
    }

    @Test fun myEssaysOpenTheScoreTheCheckedParagraphAndTheDraft() {
        val scored = EssayFixtures.rewritten
        val mock =
            EssayFixtures.scored.copy(
                id = "00000000-0000-0000-0000-0000000000e3",
                kind = EssayKind.MOCK,
                startedAt = "2026-12-02T11:20:00Z",
            )
        val draft =
            EssayFixtures.writing.copy(
                id = "00000000-0000-0000-0000-0000000000e2",
                body = "A draft I left.",
                timed = false,
                startedAt = "2026-12-08T11:20:00Z",
            )
        listOf(scored, mock, draft).forEach { server.essays[it.id] = it }
        openExam { server.down = true }
        // Нет сети — тихая строка и повтор.
        waitFor("essay.mine.problem")
        server.down = false
        click("essay.mine.retry")
        waitFor("essay.mine.${scored.id}")
        compose.onNodeWithTag("essay.mine.${mock.id}").assertTextContains("Пробник", substring = true)
        compose.onNodeWithTag("essay.mine.${draft.id}").assertTextContains("Не\u00A0оценено", substring = true)

        click("essay.mine.${scored.id}")
        waitFor("essay.result")
        compose.onNodeWithTag("essay.tip.1").assertTextContains("Ответ на возражение", substring = true)
        click("essay.rewrite.${EssayFixtures.rewrite.id}")
        waitFor("essay.verdict")
        compose.onNodeWithTag("essay.verdict.applied").assertTextEquals("Совет учтён")
        clickInPlace("essay.navigate")
        waitFor("essay.result")
        clickInPlace("essay.navigate")

        // Пробник — только чтение: без «Переписать абзац».
        click("essay.mine.${mock.id}")
        waitFor("essay.result")
        compose.onNodeWithText("Эссе пробника\u00A0— только для чтения.").assertExists()
        assertTrue(compose.onAllNodes(hasTestTag("essay.rewrite")).fetchSemanticsNodes().isEmpty())
        clickInPlace("essay.done")

        // Неоценённое — письмо с сохранённым текстом.
        click("essay.mine.${draft.id}")
        waitFor("essay.body")
        compose.onNodeWithTag("essay.body").assertTextContains("A draft I left.", substring = true)
    }

    // Удалить эссе тренировки (#78): оценённое — после окна «Удалить эссе?» («Отмена» ничего не трогает), пустой черновик —
    // сразу; удалённое уходит из «Моих эссе», экран возвращается к ним. У эссе пробника корзины нет.
    @Test fun deletingTrainingEssaysFromTheirScreens() {
        val scored = EssayFixtures.rewritten
        val mock =
            EssayFixtures.scored.copy(
                id = "00000000-0000-0000-0000-0000000000e3",
                kind = EssayKind.MOCK,
                startedAt = "2026-12-02T11:20:00Z",
            )
        val empty =
            EssayFixtures.writing.copy(
                id = "00000000-0000-0000-0000-0000000000e2",
                body = "",
                words = 0,
                startedAt = "2026-12-08T11:20:00Z",
            )
        listOf(scored, mock, empty).forEach { server.essays[it.id] = it }
        openExam()

        click("essay.mine.${scored.id}")
        waitFor("essay.result")
        clickInPlace("essay.delete")
        waitFor("essay.delete.dialog")
        compose.onNodeWithText("Удалить эссе?").assertExists()
        compose
            .onNodeWithTag("essay.delete.text")
            .assertTextEquals("Эссе, его оценка и\u00A0советы удалятся насовсем. Потраченная оценка не\u00A0вернётся.")
        clickInPlace("essay.delete.cancel")
        compose.waitUntilDoesNotExist(hasTestTag("essay.delete.dialog"), TIMEOUT)
        assertTrue(server.essayDeletes.isEmpty())
        clickInPlace("essay.delete")
        clickInPlace("essay.delete.confirm")
        waitFor("essay.home")
        compose.waitUntilDoesNotExist(hasTestTag("essay.mine.${scored.id}"), TIMEOUT)
        assertEquals(listOf(scored.id), server.essayDeletes.toList())
        assertNull(server.essays[scored.id])

        // Пробник — только чтение и без корзины.
        click("essay.mine.${mock.id}")
        waitFor("essay.result")
        assertTrue(compose.onAllNodes(hasTestTag("essay.delete")).fetchSemanticsNodes().isEmpty())
        clickInPlace("essay.done")

        // Пустой черновик — без окна.
        click("essay.mine.${empty.id}")
        waitFor("essay.body")
        clickInPlace("essay.delete")
        waitFor("essay.home")
        compose.waitUntilDoesNotExist(hasTestTag("essay.mine.${empty.id}"), TIMEOUT)
        assertEquals(listOf(scored.id, empty.id), server.essayDeletes.toList())
        assertEquals(setOf(mock.id), server.essays.keys)
    }

    private companion object {
        const val TIMEOUT = 10_000L
    }
}
