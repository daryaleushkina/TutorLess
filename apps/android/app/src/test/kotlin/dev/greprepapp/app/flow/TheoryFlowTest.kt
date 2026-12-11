package dev.greprepapp.app.flow

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.doubleClick
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pinch
import androidx.compose.ui.test.swipe
import androidx.compose.ui.test.swipeDown
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso
import dagger.hilt.android.testing.HiltAndroidRule
import dagger.hilt.android.testing.HiltAndroidTest
import dagger.hilt.android.testing.HiltTestApplication
import dev.greprepapp.api.models.QuestionType
import dev.greprepapp.api.models.TrainingMode
import dev.greprepapp.app.MainActivity
import dev.greprepapp.app.feature.theory.DiagramZoom
import dev.greprepapp.app.feature.theory.DiagramZoomKey
import dev.greprepapp.app.feature.training.TrainingRepository
import dev.greprepapp.app.testing.Fixtures
import dev.greprepapp.app.testing.NightModeResetRule
import dev.greprepapp.app.testing.TheoryFixtures
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import javax.inject.Inject

/** Теория (R18) через интерфейс: из разбора и из «Что повторить», мини-проверка, «Потренировать», копия без сети. */
@OptIn(ExperimentalTestApi::class)
@HiltAndroidTest
@RunWith(RobolectricTestRunner::class)
@Config(application = HiltTestApplication::class, qualifiers = "ru-w411dp-h914dp-420dpi")
class TheoryFlowTest {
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

    /** Узел внутри мини-проверки: варианты с теми же тегами могут быть и на экране под теорией. */
    private fun inCheck(
        id: String,
        tag: String,
    ): SemanticsNodeInteraction {
        val matcher = hasTestTag(tag) and hasAnyAncestor(hasTestTag("theory.check.$id"))
        compose.waitUntilAtLeastOneExists(matcher, TIMEOUT)
        return compose.onNode(matcher)
    }

    /** Вход и «Начать» в конструкторе; ready — что видно, когда открылось первое задание (у QC нет условия-абзаца). */
    private fun startTraining(ready: String = "question.prompt") {
        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitFor("signin.dev.name")
        compose.onNodeWithTag("signin.dev.name").performTextInput("theory")
        click("signin.dev.submit")
        // training.home есть уже при загрузке; прокручивать можно, когда главная пришла и кнопка в дереве.
        waitFor("home.configure")
        compose.onNodeWithTag("shell.scroll").performScrollToNode(hasTestTag("home.configure"))
        click("home.configure")
        click("builder.start")
        waitFor(ready)
    }

    private fun back() = compose.onNodeWithContentDescription("Назад").performClick()

    @Test fun explanationOpensTheoryWhereTheCheckIsJudgedAndPracticeStartsTheTopic() {
        server.theory[TheoryFixtures.contrast.topicId] = TheoryFixtures.contrast
        server.nextSession = Fixtures.session(Fixtures.tc1.copy(hasTheory = true, theoryMinutes = 2), Fixtures.se)
        startTraining()
        click("option.A")
        click("question.check")
        // Время чтения приходит с заданием (theoryMinutes): статью ради него не грузят.
        compose.waitUntilAtLeastOneExists(hasTestTag("question.theory") and hasText("теория 2\u00A0мин", substring = true), TIMEOUT)
        assertTrue(server.requests.none { it.target.startsWith("/api/theory/") })
        compose.onNodeWithTag("question.theory").performScrollTo().performClick()
        waitFor("theory.title")
        compose.onNodeWithTag("theory.title").assertTextContains("Слова-сигналы контраста")
        compose.onNodeWithTag("theory.meta").assertTextContains("Теория · Verbal · 2\u00A0мин чтения")
        val request = server.requests.first { it.target.startsWith("/api/theory/") }
        assertEquals("/api/theory/contrast-signals", request.target)
        assertEquals(TrainingRepository.CAPABILITIES, request.headers["X-Training-Capabilities"])

        val check = TheoryFixtures.contrastCheck.id
        compose.onNodeWithTag("theory").performScrollToNode(hasTestTag("theory.check.$check"))
        inCheck(check, "option.B").performScrollTo().performClick()
        inCheck(check, "theory.check.submit").performScrollTo().performClick()
        inCheck(check, "explanation.verdict").assertTextContains("Верно", substring = true)
        inCheck(check, "theory.check.note").assertTextContains("Ответ не\u00A0идёт в\u00A0статистику")
        compose.onNodeWithTag("theory").performScrollToNode(hasTestTag("theory.title"))
        compose.onNode(hasText("EN") and hasAnyAncestor(hasTestTag("explanation.language"))).performClick()
        compose.onNodeWithTag("theory.title").assertTextContains("Contrast signal words")
        // Подписи статьи и вся обвязка мини-проверки переключаются вместе с текстом (как на вебе), «Потренировать»
        // остаётся на языке интерфейса.
        compose.onNodeWithTag("theory.meta").assertTextContains("Theory · Verbal · 2\u00A0min read")
        inCheck(check, "explanation.verdict").assertTextContains("Correct", substring = true)
        inCheck(check, "theory.check.note").assertTextContains("Doesn’t count toward your stats")
        compose.onNode(hasText("Explanation") and hasAnyAncestor(hasTestTag("theory.check.$check"))).assertExists()
        compose.onNodeWithTag("theory.practice").assertTextContains("Потренировать")

        click("theory.practice")
        server.nextSession = Fixtures.session(Fixtures.tc1, id = "topic-from-theory")
        // Каталог конструктора приходит с сервера: «Начать» нажимается, когда он загружен.
        compose.waitUntilAtLeastOneExists(hasTestTag("builder.start") and isEnabled(), TIMEOUT)
        // Нажатие во время перехода NavDisplay теряется: сначала переход доигрывает.
        compose.waitForIdle()
        compose.onNodeWithTag("builder.start").performClick()
        waitFor("question.prompt")
        compose.waitUntil(TIMEOUT) { server.starts.size == 2 }
        val start = server.starts.last()
        assertEquals(listOf("contrast-signals"), start.topicIds)
        assertEquals(TrainingMode.PRACTICE, start.mode)
        assertEquals(setOf(QuestionType.TEXT_COMPLETION), start.questionTypes)
        // Ответ мини-проверки (B) остаётся на устройстве: на сервер ушёл только ответ тренировки (A).
        assertTrue(server.answers.none { batch -> batch.answers.any { it.optionIds == listOf("B") } })
    }

    @Test fun summaryTopicsOpenTheoryAndASavedCopyReadsWithoutNetwork() {
        server.theory[TheoryFixtures.contrast.topicId] = TheoryFixtures.contrast
        server.nextSession =
            Fixtures.session(Fixtures.tc1.copy(hasTheory = true, theoryMinutes = 2), Fixtures.tc3.copy(hasTheory = true, theoryMinutes = 3))
        startTraining()
        click("question.dontKnow")
        click("question.next")
        click("question.dontKnow")
        click("question.next")
        waitFor("summary.topic.contrast-signals")
        // R15 (решение Даши 09.12.2026): третьей строкой «Теория · 2 мин» под заметкой об ошибках.
        compose.waitUntilAtLeastOneExists(
            hasTestTag("summary.topic.contrast-signals") and hasText("Теория · 2\u00A0мин"),
            TIMEOUT,
        )
        click("summary.topic.contrast-signals")
        waitFor("theory.title")
        back()
        // Статьи нет (сняли) — честное «статьи сейчас нет», а не пустой экран.
        click("summary.topic.cause-effect")
        waitFor("theory.missing")
        back()
        assertEquals(1, server.starts.size)

        server.down = true
        click("summary.topic.contrast-signals")
        waitFor("theory.offlineCopy")
        compose.onNodeWithTag("theory.title").assertTextContains("Слова-сигналы контраста")
        waitFor("theory.practice")
    }

    /** Разбор задания темы geometry → её теория: статья со схемой треугольника. */
    private fun openGeometry() {
        server.theory[TheoryFixtures.geometry.topicId] = TheoryFixtures.geometry
        server.nextSession =
            Fixtures.session(TheoryFixtures.comparisonCheck.copy(id = "00000000-0000-4000-8000-0000000000c1", theoryMinutes = 3))
        startTraining(ready = "option.A")
        click("option.A")
        click("question.check")
        compose.onNodeWithTag("question.theory").performScrollTo().performClick()
        waitFor("theory.title")
        compose.onNodeWithTag("theory").performScrollToNode(hasTestTag("theory.diagram"))
    }

    private fun stage() = compose.onNodeWithTag("theory.viewer.stage")

    private fun zoom(): DiagramZoom = stage().fetchSemanticsNode().config[DiagramZoomKey]

    private fun closed() = compose.waitUntilDoesNotExist(hasTestTag("theory.viewer.stage"), TIMEOUT)

    // Схема во весь экран (DESIGN.md, «Схема теории (R18)», решение Даши 07.12.2026): открывает нажатие на всю карточку,
    // масштаб — двойным нажатием и щипком, увеличенную двигает палец; закрыть — кнопкой, «Назад» и смахиванием вниз.
    @Test fun aDiagramOpensFullScreenZoomsAndClosesByButtonBackAndSwipe() {
        openGeometry()
        compose.onNodeWithTag("theory.diagram").performClick()
        waitFor("theory.viewer.stage")
        // Для диктора — то же описание, что у схемы в статье.
        compose
            .onNode(hasContentDescription("Треугольник с углами 50 и 60 градусов.") and hasAnyAncestor(hasTestTag("theory.viewer")))
            .assertExists()
        assertEquals(1f, zoom().scale)
        stage().performTouchInput { doubleClick(center) }
        compose.waitUntil(TIMEOUT) { zoom().scale == 2.5f }
        val zoomed = zoom()
        // Увеличенную схему палец двигает, и лист при этом не уходит.
        stage().performTouchInput { swipe(center, center + Offset(-80f, 120f), durationMillis = 300) }
        compose.waitForIdle()
        assertEquals(2.5f, zoom().scale)
        assertTrue(zoom().x < zoomed.x)
        // Пределы сдвига — по рисунку (как у веба): при ×2,5 треугольник 200 × 120 по высоте ещё ниже листа и стоит по
        // его середине, поэтому палец вниз его не сдвигает.
        assertEquals(zoomed.y, zoom().y, 0.5f)
        stage().performTouchInput { doubleClick(center) }
        compose.waitUntil(TIMEOUT) { zoom().scale == 1f }
        stage().performTouchInput {
            pinch(center - Offset(20f, 0f), center - Offset(160f, 0f), center + Offset(20f, 0f), center + Offset(160f, 0f))
        }
        compose.waitForIdle()
        assertTrue(zoom().scale > 1f)
        compose.onNodeWithContentDescription("Закрыть").performClick()
        closed()
        // «Назад» системы закрывает лист, а не страницу; открыть можно и значком в углу.
        click("theory.diagram.open")
        waitFor("theory.viewer.stage")
        Espresso.pressBack()
        closed()
        compose.onNodeWithTag("theory.title").assertExists()
        // Смахнуть вниз целую схему — лист закрывается.
        compose.onNodeWithTag("theory.diagram").performClick()
        waitFor("theory.viewer.stage")
        stage().performTouchInput { swipeDown(durationMillis = 300) }
        closed()
        compose.onNodeWithTag("theory.title").assertExists()
    }

    // Страница теории ниже в стеке: пока сверху конструктор, права на платное закрыли. Вернулись — статья перезапрошена
    // и ушла с экрана, а не осталась показанной из памяти.
    @Test fun aTheoryPageBelowInTheStackLeavesWhenAccessClosedMeanwhile() {
        server.theory[TheoryFixtures.contrast.topicId] = TheoryFixtures.contrast
        server.nextSession = Fixtures.session(Fixtures.tc1.copy(hasTheory = true, theoryMinutes = 2), Fixtures.se)
        startTraining()
        click("option.A")
        click("question.check")
        compose.onNodeWithTag("question.theory").performScrollTo().performClick()
        waitFor("theory.title")
        click("theory.practice")
        compose.waitUntilAtLeastOneExists(hasTestTag("builder.start") and isEnabled(), TIMEOUT)
        compose.waitForIdle()
        server.theoryClosed = true
        back()
        waitFor("theory.failed")
        compose.waitUntilDoesNotExist(hasTestTag("theory.title"), TIMEOUT)
    }

    // Пересоздание Activity (поворот, сплит, растянутое окно) — не возврат на страницу: статью заново не спрашиваем.
    @Test fun recreatingTheActivityDoesNotAskForTheArticleAgain() {
        server.theory[TheoryFixtures.contrast.topicId] = TheoryFixtures.contrast
        server.nextSession = Fixtures.session(Fixtures.tc1.copy(hasTheory = true, theoryMinutes = 2), Fixtures.se)
        startTraining()
        click("option.A")
        click("question.check")
        compose.onNodeWithTag("question.theory").performScrollTo().performClick()
        waitFor("theory.title")
        compose.waitForIdle()
        val asked = server.requests.count { it.target.startsWith("/api/theory/") }
        assertEquals(1, asked)
        scenario!!.recreate()
        waitFor("theory.title")
        compose.waitForIdle()
        assertEquals(asked, server.requests.count { it.target.startsWith("/api/theory/") })
    }

    private companion object {
        const val TIMEOUT = 10_000L
    }
}
