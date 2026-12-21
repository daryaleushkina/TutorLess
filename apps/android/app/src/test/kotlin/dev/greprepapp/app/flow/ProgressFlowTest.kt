package dev.greprepapp.app.flow

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import dagger.hilt.android.testing.HiltAndroidRule
import dagger.hilt.android.testing.HiltAndroidTest
import dagger.hilt.android.testing.HiltTestApplication
import dev.greprepapp.api.models.GivenAnswer
import dev.greprepapp.api.models.TrainingMode
import dev.greprepapp.app.MainActivity
import dev.greprepapp.app.testing.Fixtures
import dev.greprepapp.app.testing.NightModeResetRule
import dev.greprepapp.app.testing.ProgressFixtures
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import javax.inject.Inject

/**
 * «Прогресс» через интерфейс (G1, G7, G8): вкладка с сервера, итог тренировки с другого устройства, разбор вопроса из
 * него, «Вся история» с фильтром и продолжение незаконченной, которой нет на устройстве (решение Даши 18.12.2026).
 */
@OptIn(ExperimentalTestApi::class)
@HiltAndroidTest
@RunWith(RobolectricTestRunner::class)
@Config(application = HiltTestApplication::class, qualifiers = "ru-w411dp-h914dp-420dpi")
class ProgressFlowTest {
    @get:Rule(order = -1)
    val nightMode = NightModeResetRule()

    @get:Rule(order = 0)
    val hilt = HiltAndroidRule(this)

    @get:Rule(order = 1)
    val compose = createEmptyComposeRule()

    @Inject @dev.greprepapp.app.core.AppScope
    lateinit var scope: kotlinx.coroutines.CoroutineScope

    @Inject lateinit var server: FakeServer

    private var scenario: ActivityScenario<MainActivity>? = null

    @Before fun setUp() = hilt.inject()

    @After fun tearDown() {
        scope.cancel()
        scenario?.close()
    }

    private fun waitFor(tag: String) = compose.waitUntilAtLeastOneExists(hasTestTag(tag), TIMEOUT)

    private fun click(tag: String) {
        waitFor(tag)
        compose.onNodeWithTag(tag).performClick()
    }

    private fun back() =
        androidx.test.espresso.Espresso
            .pressBack()

    private val finishedId = ProgressFixtures.history[0].id
    private val unfinishedId = ProgressFixtures.history[1].id

    /** Законченная на сайте: первый ответ верный, второй — нет. Незаконченная «Проверка» Quant: ответ на первый вопрос. */
    private fun serverTrainings() {
        val given = { position: Int, ids: List<String> -> GivenAnswer(position, ids, false, false, "2026-10-06T08:05:00Z", 2_000) }
        val finished = Fixtures.session(Fixtures.tc1, Fixtures.se, id = finishedId)
        server.putTraining(
            finished.copy(
                startedAt = "2026-10-06T08:00:00Z",
                finishedAt = "2026-10-06T08:12:00Z",
                timedOut = false,
                items =
                    finished.items.map {
                        it.copy(
                            answer =
                                given(
                                    it.position,
                                    if (it.position ==
                                        0
                                    ) {
                                        listOf("A")
                                    } else {
                                        listOf("B", "C")
                                    },
                                ),
                        )
                    },
            ),
        )
        // «Проверка» на 20 минут, начата на другом устройстве в 08:55 по часам сервера; у сервера и устройства сейчас 09:00.
        val unfinished =
            Fixtures.session(
                Fixtures.qc,
                Fixtures.qc.copy(id = "00000000-0000-4000-8000-000000000096"),
                id = unfinishedId,
                mode = TrainingMode.CHECK,
                timeLimitSeconds = 1_200,
            )
        server.putTraining(
            unfinished.copy(
                startedAt = "2026-10-06T08:55:00Z",
                serverNow = "2026-10-06T09:00:00Z",
                items = unfinished.items.map { it.copy(answer = if (it.position == 0) given(0, listOf("A")) else null) },
            ),
        )
    }

    private fun openProgress() {
        serverTrainings()
        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitFor("signin.dev.name")
        compose.onNodeWithTag("signin.dev.name").performTextInput("progress")
        click("signin.dev.submit")
        click("tab.progress")
        waitFor("progress.accuracy")
    }

    @Test fun aFinishedTrainingFromAnotherDeviceOpensItsSummaryAndAQuestion() {
        openProgress()
        compose.onNodeWithTag("shell.scroll").performScrollToNode(hasTestTag("progress.allHistory"))
        click("history.row.$finishedId")
        waitFor("historyTraining.ready")
        assertTrue(server.requests.any { it.method == "GET" && it.target == "/api/trainings/$finishedId" })
        compose.onNodeWithTag("historyTraining.ready").performScrollToNode(hasTestTag("historyTraining.question.1"))
        click("historyTraining.question.1")
        waitFor("reviewItem")
        back()
        waitFor("historyTraining.ready")
        back()
        waitFor("progress.accuracy")
    }

    @Test fun fullHistoryFiltersBySection() {
        openProgress()
        compose.onNodeWithTag("shell.scroll").performScrollToNode(hasTestTag("progress.allHistory"))
        click("progress.allHistory")
        waitFor("history.row.${ProgressFixtures.historyPage.items.last().id}")
        click("history.filter.quant")
        compose.waitUntilDoesNotExist(hasTestTag("history.row.$finishedId"), TIMEOUT)
        waitFor("history.row.$unfinishedId")
        assertTrue(server.requests.any { it.target.startsWith("/api/history") && it.target.contains("section=quant") })
    }

    @Test fun anUnfinishedTrainingNotOnThisDeviceContinuesFromTheServer() {
        openProgress()
        // До ссылки под строками: иначе строка остаётся у нижней панели вкладок, и нажатие попадает в панель.
        compose.onNodeWithTag("shell.scroll").performScrollToNode(hasTestTag("progress.allHistory"))
        click("history.row.$unfinishedId")
        // Ждём экран, а не запрос: переход между экранами идёт по кадрам Compose, их двигает ожидание узла.
        // Продолжение — со второго вопроса (на первый ответили на другом устройстве), и таймер идёт от начала там:
        // прошло 5 минут из 20.
        compose.waitUntilAtLeastOneExists(hasTestTag("session.timer") and hasContentDescription("Осталось 15 мин, вопрос 2 из 2"), TIMEOUT)
        assertTrue(server.requests.any { it.method == "GET" && it.target == "/api/trainings/$unfinishedId" })
    }

    @Test fun weakTopicOpensTheBuilderWithTheTopic() {
        openProgress()
        click("progress.practice")
        waitFor("builder.start")
    }

    private companion object {
        const val TIMEOUT = 10_000L
    }
}
