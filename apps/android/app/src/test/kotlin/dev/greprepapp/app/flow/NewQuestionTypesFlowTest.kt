package dev.greprepapp.app.flow

import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pressKey
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso
import dagger.hilt.android.testing.HiltAndroidRule
import dagger.hilt.android.testing.HiltAndroidTest
import dagger.hilt.android.testing.HiltTestApplication
import dev.greprepapp.api.models.DataFigure
import dev.greprepapp.api.models.Question
import dev.greprepapp.api.models.QuestionType
import dev.greprepapp.api.models.TrainingMode
import dev.greprepapp.app.MainActivity
import dev.greprepapp.app.feature.training.TrainingRepository
import dev.greprepapp.app.feature.training.TrainingStore
import dev.greprepapp.app.testing.FakeNetwork
import dev.greprepapp.app.testing.Fixtures
import dev.greprepapp.app.testing.NightModeResetRule
import dev.greprepapp.app.testing.assertShownText
import dev.greprepapp.app.testing.hasShownText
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
import dev.greprepapp.app.testing.NewQuestionFixtures as Q

/** Новые формы проходят через настоящий корень, JSON-сервер, сохранение на диск и очередь. */
@OptIn(ExperimentalTestApi::class)
@HiltAndroidTest
@RunWith(RobolectricTestRunner::class)
@Config(application = HiltTestApplication::class, qualifiers = "ru-w411dp-h914dp-420dpi")
class NewQuestionTypesFlowTest {
    @get:Rule(order = -1)
    val nightMode = NightModeResetRule()

    @get:Rule(order = 0)
    val hilt = HiltAndroidRule(this)

    @get:Rule(order = 1)
    val compose = createEmptyComposeRule()

    @Inject @dev.greprepapp.app.core.AppScope
    lateinit var scope: kotlinx.coroutines.CoroutineScope

    @Inject lateinit var server: FakeServer

    @Inject lateinit var network: FakeNetwork

    @Inject lateinit var store: TrainingStore

    @Inject lateinit var clock: dev.greprepapp.app.testing.MutableClock
    private var scenario: ActivityScenario<MainActivity>? = null

    @Before fun setUp() = hilt.inject()

    @After fun tearDown() {
        scope.cancel()
        scenario?.close()
    }

    private fun waitFor(tag: String) = compose.waitUntilAtLeastOneExists(hasTestTag(tag), 10_000)

    private fun click(tag: String) {
        waitFor(tag)
        compose.onNodeWithTag(tag).performClick()
    }

    private fun start(
        vararg questions: Question,
        check: Boolean = false,
    ) {
        server.nextSession = Fixtures.session(*questions, mode = if (check) TrainingMode.CHECK else TrainingMode.PRACTICE)
        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitFor("signin.dev.name")
        compose.onNodeWithTag("signin.dev.name").performTextInput("new-gre-forms")
        click("signin.dev.submit")
        // training.home есть уже при загрузке; прокручивать можно, когда главная пришла и кнопка в дереве.
        waitFor("home.configure")
        compose.onNodeWithTag("shell.scroll").performScrollToNode(hasTestTag("home.configure"))
        click("home.configure")
        if (check) click("builder.mode.check")
        click("builder.start")
        waitFor(if (questions.first().passage != null) "passage" else "question.prompt")
    }

    private fun checkAndNext() {
        click("question.check")
        waitFor("explanation")
        click("question.next")
    }

    @Test fun readingAndSentenceFinishOfflineSurviveRecreationAndDrainTheQueue() {
        start(Q.rc, Q.sentence)
        server.down = true
        network.isOnline.value = false
        click("reading.question")
        click("option.B")
        scenario!!.recreate()
        waitFor("option.B")
        compose.onNodeWithTag("option.B").assertIsSelected()
        checkAndNext()
        compose.onNodeWithTag("sentence.s4").performScrollTo().performClick()
        compose.onNodeWithTag("sentence.s5").performScrollTo().performClick()
        compose.onNodeWithTag("sentence.s4").assertIsNotSelected()
        scenario!!.recreate()
        waitFor("sentence.s5")
        compose.onNodeWithTag("sentence.s5").assertIsSelected()
        checkAndNext()
        waitFor("summary")
        compose.onNodeWithTag("summary.correct").assertTextEquals("2")
        compose.waitUntil(10_000) {
            store.trainings.value.values
                .single()
                .answers.size == 2
        }
        assertTrue(server.answers.isEmpty())
        assertEquals(
            setOf(0, 1),
            store.trainings.value.values
                .single()
                .unsent,
        )
        server.down = false
        network.isOnline.value = true
        compose.waitUntil(10_000) {
            store.trainings.value.values
                .single()
                .unsent
                .isEmpty() && server.finishes.size == 1
        }
        val answers = server.answers.flatMap { it.answers }.associateBy { it.position }
        assertEquals(listOf("B"), answers.getValue(0).optionIds)
        assertEquals("s5", answers.getValue(1).sentenceId)
        assertCapabilities()
        click("summary.review")
        click("review.item.0")
        click("reading.text")
        compose.onNodeWithTag("passage").assertIsDisplayed()
        click("reading.question")
        compose.onNodeWithTag("explanation").performScrollTo().assertIsDisplayed()
    }

    @Test fun partialMultiCommaNumberAndUnreducedFractionFinishOffline() {
        start(Q.multi, Q.number, Q.fraction)
        server.down = true
        network.isOnline.value = false
        click("option.B")
        checkAndNext()
        compose.onNodeWithTag("numeric.number").performTextInput("22,5")
        scenario!!.recreate()
        waitFor("numeric.number")
        compose.onNodeWithTag("numeric.number").assertTextContains("22,5")
        checkAndNext()
        compose.onNodeWithTag("numeric.numerator").performScrollTo().performTextInput("9")
        compose.onNodeWithTag("question.check", useUnmergedTree = true).assertIsNotEnabled()
        compose.onNodeWithTag("numeric.denominator").performScrollTo().performTextInput("0")
        compose.onNodeWithTag("numeric.error").performScrollTo().assertTextContains("нулём", substring = true)
        compose.onNodeWithTag("question.check", useUnmergedTree = true).assertIsNotEnabled()
        compose.onNodeWithTag("numeric.denominator").performScrollTo().performTextReplacement("15")
        scenario!!.recreate()
        waitFor("numeric.numerator")
        compose.onNodeWithTag("numeric.numerator").assertTextContains("9")
        compose.onNodeWithTag("numeric.denominator").assertTextContains("15")
        checkAndNext()
        waitFor("summary")
        compose.onNodeWithTag("summary.correct").assertTextEquals("2")
        assertTrue(server.answers.isEmpty())
        server.down = false
        network.isOnline.value = true
        compose.waitUntil(10_000) {
            store.trainings.value.values
                .single()
                .unsent
                .isEmpty() && server.finishes.size == 1
        }
        val answers = server.answers.flatMap { it.answers }.associateBy { it.position }
        assertEquals(listOf("B"), answers.getValue(0).optionIds)
        assertEquals("22.5", answers.getValue(1).numericAnswer?.number)
        assertEquals("9", answers.getValue(2).numericAnswer?.numerator)
        assertEquals("15", answers.getValue(2).numericAnswer?.denominator)
        assertCapabilities()
    }

    @Test fun pastedBadNumberShowsAnErrorAndCannotBeChecked() {
        start(Q.number)
        compose.onNodeWithTag("numeric.number").performTextInput("22,5,0")
        compose.onNodeWithTag("numeric.error").assertTextContains("Так число не записать", substring = true)
        compose.onNodeWithTag("question.check", useUnmergedTree = true).assertIsNotEnabled()
        scenario!!.recreate()
        waitFor("numeric.error")
        compose.onNodeWithTag("numeric.number").assertTextContains("22,5,0")
        assertTrue(server.answers.isEmpty())
        compose.onNodeWithTag("numeric.number").performTextReplacement("22.50")
        checkAndNext()
        waitFor("summary")
        compose.onNodeWithTag("summary.correct").assertTextEquals("1")
    }

    @Test fun checkModeDoesNotSendMalformedNumericDrafts() {
        start(Q.number, check = true)
        compose.onNodeWithTag("numeric.number").performTextInput("22,5,0")
        compose.onNodeWithTag("numeric.error").assertExists()
        compose.waitUntil(10_000) {
            store.trainings.value.values
                .single()
                .answers
                .isNotEmpty()
        }
        assertTrue(
            store.trainings.value.values
                .single()
                .answers.values
                .all { it.toGivenAnswer().numericAnswer == null },
        )
        compose.onNodeWithTag("numeric.number").performTextReplacement("22,5")
        click("question.next")
        click("overview.finish")
        waitFor("summary")
        compose.onNodeWithTag("summary.correct").assertTextEquals("1")
        compose.waitUntil(10_000) { server.finishes.size == 1 }
        assertTrue(server.answers.flatMap { it.answers }.all { it.numericAnswer?.number == null || it.numericAnswer?.number == "22.5" })
    }

    @Test fun selectedWrongAndOmittedRightAreMarkedAfterChecking() {
        start(Q.multi)
        click("option.B")
        click("option.C")
        click("question.check")
        waitFor("explanation")
        compose.onNodeWithTag("explanation.verdict").assertTextContains("Неверно", substring = true)
        compose
            .onNodeWithTag(
                "option.C",
            ).assertIsOn()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "выбран, неверный"))
        compose
            .onNodeWithTag(
                "option.A",
            ).assertIsOff()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "не выбран, верный"))
        compose
            .onNodeWithTag(
                "option.B",
            ).assertIsOn()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "выбран, верный"))
    }

    @Test fun readingMultiKeepsTextAndOffersCheckboxesAndAnExplanation() {
        start(Q.rcMulti)
        click("reading.question")
        click("option.A")
        click("option.C")
        compose.onNodeWithTag("option.A").assertIsOn()
        compose.onNodeWithTag("option.C").assertIsOn()
        click("reading.text")
        compose.onNodeWithTag("passage").assertIsDisplayed()
        click("reading.question")
        click("question.check")
        waitFor("explanation")
        compose.onNodeWithTag("explanation.verdict").assertTextContains("Верно", substring = true)
        click("reading.text")
        compose.onNodeWithTag("passage").assertIsDisplayed()
        click("reading.question")
        compose.onNodeWithTag("explanation").performScrollTo().assertIsDisplayed()
        click("question.next")
        waitFor("summary")
        compose.onNodeWithTag("summary.correct").assertTextEquals("1")
    }

    /** #46: варианты-предложения — в кавычках и без своей точки, и в вердикте, и в «Почему не …?». */
    @Test fun sentenceOptionsAreQuotedWithoutDoublePunctuation() {
        start(Q.rcMulti)
        click("reading.question")
        click("option.B")
        click("question.check")
        waitFor("explanation")
        compose
            .onNodeWithTag("explanation.verdict")
            .assertShownText(
                "Неверно. Верные ответы — «Loans increased in September» и «Student borrowers were not identified separately».",
            )
        compose
            .onNodeWithTag("explanation.whyNotToggle")
            .performScrollTo()
            .assertTextEquals("Почему не «Longer hours were the sole cause of the increase»?")
    }

    /** #45: единица — у поля и у ключа в вердикте. */
    @Test fun numberUnitsShowAtTheFieldAndInTheVerdict() {
        start(Q.number)
        compose.onNodeWithTag("numeric.unitBefore", useUnmergedTree = true).assertIsDisplayed()
        compose
            .onNodeWithTag(
                "numeric.number",
            ).assert(SemanticsMatcher.expectValue(SemanticsProperties.ContentDescription, listOf("Ответ, $")))
        compose.onNodeWithTag("numeric.number").performTextInput("21")
        click("question.check")
        waitFor("explanation")
        compose.onNodeWithTag("explanation.verdict").assertShownText("Неверно. Верный ответ — $22.50.")
    }

    /** #47: без ключа ответ сохранён, но не назван ни верным, ни неверным, и пустого ключа нет. */
    @Test fun numberWithoutAKeyIsSavedButNotGraded() = checkWithoutUsableKey(null)

    @Test fun numberWithABrokenKeyIsSavedButNotGraded() =
        checkWithoutUsableKey(
            dev.greprepapp.api.models
                .NumericAnswer(number = "broken"),
        )

    private fun checkWithoutUsableKey(key: dev.greprepapp.api.models.NumericAnswer?) {
        start(Q.number.copy(numericAnswer = key))
        compose.onNodeWithTag("numeric.number").performTextInput("22,5")
        click("question.check")
        waitFor("explanation")
        compose.onNodeWithTag("explanation.verdict").assertShownText("Ответ сохранён — проверить не удалось")
        compose
            .onNodeWithTag("numeric.number")
            .assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.StateDescription))
    }

    /** #23: формулы в задании, вариантах и разборе рисуются и слышны словами через весь путь тренировки. */
    @Test fun formulasAreDrawnAndSpokenThroughTheTraining() {
        start(Q.formulaChoice)
        compose
            .onNodeWithTag("question.prompt")
            .assertTextContains("fraction, numerator x plus 1, denominator 2, end fraction, equals square root of", substring = true)
        compose.onNodeWithTag("option.B").assertTextContains("2 square root of 2", substring = true)
        click("option.B")
        click("question.check")
        waitFor("explanation")
        compose
            .onNodeWithTag("explanation.solution")
            .assertTextContains(
                "дробь, числитель (x плюс 1) в квадрате, знаменатель 4, конец дроби, равно x в квадрате минус 4",
                substring = true,
            )
    }

    @Test fun longNumericPasteExplainsTheLengthLimit() {
        start(Q.number)
        compose.onNodeWithTag("numeric.number").performTextInput("2".repeat(129))
        compose.onNodeWithTag("numeric.error").assertTextContains("128", substring = true)
        compose.onNodeWithTag("question.check", useUnmergedTree = true).assertIsNotEnabled()
        compose.onNodeWithTag("numeric.number").performTextReplacement("22,5")
        compose.onNodeWithTag("numeric.error").assertDoesNotExist()
        checkAndNext()
        waitFor("summary")
        compose.onNodeWithTag("summary.correct").assertTextEquals("1")
    }

    @Test fun skippingEmptySentenceAndNumberDeliversFlagsAndVisitTime() {
        start(Q.sentence, Q.number, check = true)
        clock.now = clock.now.plusSeconds(3)
        click("question.flag")
        click("question.next")
        waitFor("numeric.number")
        clock.now = clock.now.plusSeconds(5)
        click("question.flag")
        click("question.next")
        click("overview.finish")
        click("overview.confirm.finish")
        waitFor("summary")
        compose.waitUntil(10_000) { server.finishes.size == 1 }
        val answers = server.answers.flatMap { it.answers }.associateBy { it.position }
        assertEquals(setOf(0, 1), answers.keys)
        listOf(3000, 5000).forEachIndexed { position, elapsed ->
            val answer = answers.getValue(position)
            assertTrue(answer.flagged)
            assertEquals(elapsed, answer.elapsedMs)
            assertEquals(null, answer.numericAnswer)
            assertEquals(null, answer.sentenceId)
        }
        assertTrue(server.clientErrors.isEmpty())
    }

    @Test fun dontKnowAfterBadNumericPasteClearsTheDraftInTheExplanation() {
        start(Q.number)
        compose.onNodeWithTag("numeric.number").performTextInput("22,5,0")
        click("question.dontKnow")
        waitFor("explanation")
        compose.onNodeWithTag("numeric.number").assertTextContains("")
        compose.onNodeWithTag("numeric.error").assertDoesNotExist()
    }

    @Test fun textAndQuestionKeepTheirScrollAndTheNextQuestionOpensTheQuestionTab() {
        val passage = Q.passage.copy(paragraphs = List(6) { Q.passage.paragraphs[it % 2] })
        // Короткий вопрос целиком помещается на экране и не проверяет восстановление прокрутки.
        val first = Q.rc.copy(passage = passage, prompt = List(4) { Q.rc.prompt }.joinToString(" "))
        start(first, first.copy(id = "00000000-0000-4000-8000-000000000036"))
        compose.onNodeWithTag("reading.text").assertIsSelected()
        compose.onNodeWithTag("passage.paragraph.4").performScrollTo()
        val textScroll = scroll("reading.text.scroll")
        assertTrue(textScroll > 0)
        click("reading.question")
        compose.onNodeWithTag("option.E").performScrollTo()
        val questionScroll = scroll("question")
        assertTrue(questionScroll > 0)
        click("reading.text")
        assertEquals(textScroll, scroll("reading.text.scroll"))
        scenario!!.recreate()
        waitFor("reading.text.scroll")
        assertEquals(textScroll, scroll("reading.text.scroll"))
        click("reading.question")
        assertEquals(questionScroll, scroll("question"))
        compose.onNodeWithTag("option.B").performScrollTo().performClick()
        checkAndNext()
        waitFor("question.prompt")
        compose.onNodeWithTag("reading.question").assertIsSelected()
    }

    private fun scroll(tag: String) =
        compose
            .onNodeWithTag(tag)
            .fetchSemanticsNode()
            .config[SemanticsProperties.VerticalScrollAxisRange]
            .value()

    // Рисунок — часть условия (R12): до и после ответа, за окном «Сообщить об ошибке», над строкой в списке ответов и в
    // разборе вопроса, как у веба (e2e/figures.ts). Диктор узнаёт рисунок по описанию задания, таблицу — таблицей.
    @Test fun figuresGoWhereverTheConditionGoes() {
        start(Q.figureBar, Q.figureLine, Q.figureTable)
        assertFigure(Q.figureBar)
        click("question.report")
        waitFor("report.sheet")
        compose.onNodeWithTag("figure").assertExists()
        Espresso.pressBack()
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("report.sheet")).fetchSemanticsNodes().isEmpty() }
        pick("option.A")
        click("question.check")
        waitFor("explanation")
        assertFigure(Q.figureBar)
        click("question.next")
        assertFigure(Q.figureLine)
        pick("option.D")
        checkAndNext()
        assertFigure(Q.figureTable)
        val table = compose.onNodeWithTag("figure.table").fetchSemanticsNode().config[SemanticsProperties.CollectionInfo]
        assertEquals(4 to 3, table.rowCount to table.columnCount)
        pick("option.A")
        checkAndNext()
        waitFor("summary")
        compose.onNodeWithTag("summary.correct").assertTextEquals("3")
        click("summary.review")
        listOf(Q.figureBar, Q.figureLine, Q.figureTable).forEachIndexed { position, question ->
            waitFor("review.list")
            compose.onNodeWithTag("review.list").performScrollToNode(hasTestTag("review.item.$position"))
            assertFigure(question)
        }
        click("review.item.1")
        assertFigure(Q.figureLine)
        assertCapabilities()
    }

    // Планшет (#115) через настоящий экран: вопрос слева с самого начала, после «Проверить» его колонка встаёт наверх, к
    // вердикту, разбор справа; следующее задание открывается сверху, а не с прокрутки прошлого (внешнее ревью).
    @Test
    @Config(qualifiers = "ru-w1280dp-h800dp-land-160dpi")
    fun tabletColumnsCarryThePracticeFromCheckToTheNextQuestion() {
        val long = Fixtures.mc.copy(prompt = List(14) { Fixtures.mc.prompt }.joinToString(" "))
        start(long, long.copy(id = "00000000-0000-4000-8000-000000000095"))

        fun scroll(tag: String) =
            compose
                .onNodeWithTag(tag)
                .fetchSemanticsNode()
                .config[SemanticsProperties.VerticalScrollAxisRange]
                .value()
        waitFor("question.left")
        pick("option.B")
        assertTrue("колонку вопроса прокрутили к вариантам: ${scroll("question.left")}", scroll("question.left") > 0f)
        click("question.check")
        waitFor("explanation")
        assertEquals(0f, scroll("question.left"))
        val explanation = compose.onNodeWithTag("explanation", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val right = compose.onNodeWithTag("question.right").fetchSemanticsNode().boundsInRoot
        assertTrue("разбор справа: $explanation в $right", explanation.left >= right.left - 1f)
        compose.onNodeWithTag("explanation", useUnmergedTree = true).performScrollTo()
        click("question.next")
        compose.waitUntilAtLeastOneExists(
            hasTestTag("session.progress") and hasContentDescription("2 из 2", substring = true),
            10_000,
        )
        assertEquals(0f, scroll("question.left"))
        assertEquals(0f, scroll("question.right"))
    }

    // Широкая таблица на экране сессии (внешнее ревью): стрелка листает её по столбцу, а не переключает вопрос, и подпись
    // строки остаётся у края рамки.
    @Test fun arrowsScrollAWideTableColumnByColumnInTheSession() {
        start(Q.figureWide, Q.figureTable)
        assertFigure(Q.figureWide)

        fun cell(text: String) = compose.onNode(hasShownText(text) and hasTestTag("figure.cell")).fetchSemanticsNode()
        val monday = cell("Monday").positionInRoot.x
        val frame = compose.onNodeWithTag("figure.scroll")
        frame.performSemanticsAction(SemanticsActions.RequestFocus)
        frame.performKeyInput { pressKey(Key.DirectionRight) }
        compose.waitForIdle()
        val pinnedRight = cell("Day").positionInRoot.x + cell("Day").size.width
        assertEquals(pinnedRight, cell("Depot 2 — weekly parcels").positionInRoot.x, 1f)
        assertEquals(monday, cell("Monday").positionInRoot.x, 0.5f)
        compose.waitUntilAtLeastOneExists(
            (hasTestTag("session.progress") or hasTestTag("session.timer")) and hasContentDescription("1 из 2", substring = true),
            10_000,
        )
    }

    // Калькулятор R13 (как у веба, e2e calculator): кнопка в шапке Quant, ETS-счёт, перенос числа в поле ответа —
    // по-русски с запятой, будто набрали; у дроби переноса нет; клавиатура считает, Esc и «Назад» закрывают калькулятор,
    // а не тренировку; после «Проверить» калькулятора нет.
    @Test fun theCalculatorTransfersItsDisplayIntoTheNumberField() {
        start(Q.number, Q.fraction)
        click("session.calculator")
        "18×1.25=".forEach { click("calculator.key.$it") }
        compose.onNodeWithTag("calculator.result", useUnmergedTree = true).assertTextEquals("22,5")
        click("calculator.transfer")
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("calculator")).fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("numeric.number").assertTextContains("22,5")
        click("question.check")
        waitFor("explanation")
        compose.onNodeWithTag("session.calculator").assertDoesNotExist()
        click("question.next")
        waitFor("numeric.numerator")
        click("session.calculator")
        // Память и число живут до итога: на следующем вопросе — то же число.
        compose.onNodeWithTag("calculator.result", useUnmergedTree = true).assertTextEquals("22,5")
        compose.onNodeWithTag("calculator.transfer").assertDoesNotExist()
        compose.onNodeWithTag("calculator").performKeyInput {
            pressKey(Key.C)
            pressKey(Key.Delete)
            pressKey(Key.One)
            pressKey(Key.Plus)
            pressKey(Key.Two)
            pressKey(Key.Enter)
        }
        compose.onNodeWithTag("calculator.result", useUnmergedTree = true).assertTextEquals("3")
        compose.onNodeWithTag("calculator").performKeyInput { pressKey(Key.Escape) }
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("calculator")).fetchSemanticsNodes().isEmpty() }
        click("session.calculator")
        waitFor("calculator")
        Espresso.pressBack()
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("calculator")).fetchSemanticsNodes().isEmpty() }
        waitFor("numeric.numerator")
        compose.waitUntil(10_000) { server.answers.flatMap { it.answers }.any { it.position == 0 } }
        assertEquals(
            "22.5",
            server.answers
                .flatMap { it.answers }
                .first { it.position == 0 }
                .numericAnswer
                ?.number,
        )
    }

    // Касание мимо клавиш остаётся у калькулятора: промах между «±» и «0» не жмёт «Не знаю» под шторкой (обзор кода 3б-2).
    @Test fun theCalculatorKeepsMissedTouches() {
        start(Fixtures.mc)
        click("session.calculator")
        waitFor("calculator")
        val sign = compose.onNodeWithTag("calculator.key.±").fetchSemanticsNode().boundsInRoot
        val zero = compose.onNodeWithTag("calculator.key.0").fetchSemanticsNode().boundsInRoot
        val gap =
            androidx.compose.ui.geometry
                .Offset((sign.right + zero.left) / 2, sign.center.y)
        compose.onRoot().performTouchInput { click(gap) }
        compose.waitForIdle()
        compose.onNodeWithTag("explanation").assertDoesNotExist()
        compose.onNodeWithTag("calculator").assertExists()
        assertTrue(server.answers.isEmpty())
    }

    // Перенос — разовое событие: поправили число после переноса, ушли на другой вопрос и вернулись — в поле правка, а не
    // перенос заново (обзор кода 3б-2). Подтверждение выхода закрывает калькулятор.
    @Test fun aTransferedNumberIsNotReappliedAfterAnEdit() {
        start(Q.number, Q.fraction, check = true)
        click("session.calculator")
        "5=".forEach { click("calculator.key.$it") }
        click("calculator.transfer")
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("calculator")).fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("numeric.number").assertTextContains("5").performTextReplacement("6")
        click("question.next")
        waitFor("numeric.numerator")
        click("question.previous")
        waitFor("numeric.number")
        compose.onNodeWithTag("numeric.number").assertTextContains("6")
        click("session.calculator")
        waitFor("calculator")
        click("session.close")
        waitFor("session.exit")
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("calculator")).fetchSemanticsNodes().isEmpty() }
    }

    // Калькулятор — только в Quant (у веба — по разделу сессии).
    @Test fun verbalHasNoCalculator() {
        start(Q.sentence)
        compose.onNodeWithTag("session.calculator").assertDoesNotExist()
    }

    // Сквозная сессия всех форм GRE (как у веба, e2e/figures.ts, allTypesSession): каждый выбор переживает пересоздание
    // экрана, и каждый ответ уходит на сервер своей формой.
    @Test fun aPracticeSessionWalksThroughEveryGreFormat() = allTypes(check = false)

    @Test fun aCheckSessionWalksThroughEveryGreFormat() = allTypes(check = true)

    private fun allTypes(check: Boolean) {
        val questions =
            listOf(
                Fixtures.tc3,
                Fixtures.se,
                Fixtures.qc,
                Fixtures.mc,
                Q.multi,
                Q.number,
                Q.fraction,
                Q.sentence,
                Q.rc,
                Q.figureBar,
                Q.figureLine,
            )
        start(*questions.toTypedArray(), check = check)
        questions.forEachIndexed { position, question ->
            // Номер вопроса — у точек «Практики» или у таймера «Проверки».
            compose.waitUntilAtLeastOneExists(
                (hasTestTag("session.progress") or hasTestTag("session.timer")) and
                    hasContentDescription("${position + 1} из ${questions.size}", substring = true),
                10_000,
            )
            if (question.figure != null) assertFigure(question)
            if (position == 4) {
                // «Несколько ответов» пропускаем: в «Практике» — «Не знаю», в «Проверке» — без ответа.
                if (check) click("question.next") else click("question.dontKnow")
                if (!check) click("question.next")
                return@forEachIndexed
            }
            if (question.passage != null && question.questionType != QuestionType.SELECT_IN_PASSAGE) click("reading.question")
            answer(question)
            scenario!!.recreate()
            if (question.passage != null && question.questionType != QuestionType.SELECT_IN_PASSAGE) click("reading.question")
            assertAnswered(question)
            if (check) click("question.next") else checkAndNext()
        }
        if (check) {
            // Один вопрос без ответа — «Проверка» спрашивает, завершать ли.
            click("overview.finish")
            click("overview.confirm.finish")
        }
        waitFor("summary")
        compose.onNodeWithTag("summary.correct").assertTextEquals("10")
        // На сервере — каждый ожидаемый ответ: в «Практике» все 11 («Не знаю» — тоже ответ), в «Проверке» — без пропущенного.
        val expected = if (check) questions.indices.toSet() - 4 else questions.indices.toSet()
        compose.waitUntil(10_000) {
            server.finishes.size == 1 &&
                server.answers
                    .flatMap { it.answers }
                    .map { it.position }
                    .containsAll(expected)
        }
        val answers = server.answers.flatMap { it.answers }.associateBy { it.position }
        questions.forEachIndexed { position, question ->
            val given = answers[position]
            if (position !in expected) {
                assertTrue(given == null || (given.optionIds.isEmpty() && given.numericAnswer == null && given.dontKnow != true))
                return@forEachIndexed
            }
            checkNotNull(given) { "no answer at $position" }
            when {
                position == 4 -> {
                    assertTrue(given.dontKnow == true)
                }

                question.questionType == QuestionType.NUMERIC_ENTRY -> {
                    assertTrue(given.numericAnswer != null && given.optionIds.isEmpty() && given.sentenceId == null)
                }

                question.questionType == QuestionType.SELECT_IN_PASSAGE -> {
                    assertTrue(given.sentenceId != null && given.optionIds.isEmpty() && given.numericAnswer == null)
                }

                else -> {
                    assertTrue(given.optionIds.isNotEmpty() && given.sentenceId == null && given.numericAnswer == null)
                }
            }
        }
        assertCapabilities()
    }

    private fun answer(question: Question) {
        when (question.questionType) {
            QuestionType.NUMERIC_ENTRY -> {
                val key = checkNotNull(question.numericAnswer)
                if (key.number != null) {
                    compose.onNodeWithTag("numeric.number").performScrollTo().performTextInput(key.number!!)
                } else {
                    compose.onNodeWithTag("numeric.numerator").performScrollTo().performTextInput(key.numerator!!)
                    compose.onNodeWithTag("numeric.denominator").performScrollTo().performTextInput(key.denominator!!)
                }
            }

            QuestionType.SELECT_IN_PASSAGE -> {
                pick("sentence.${question.answer.single()}")
            }

            else -> {
                question.answer.forEach { pick("option.$it") }
            }
        }
    }

    private fun assertAnswered(question: Question) {
        when (question.questionType) {
            QuestionType.NUMERIC_ENTRY -> {
                val key = checkNotNull(question.numericAnswer)
                waitFor(if (key.number != null) "numeric.number" else "numeric.numerator")
                if (key.number != null) {
                    compose.onNodeWithTag("numeric.number").assertTextContains(key.number!!)
                } else {
                    compose.onNodeWithTag("numeric.denominator").assertTextContains(key.denominator!!)
                }
            }

            QuestionType.SELECT_IN_PASSAGE -> {
                waitFor("sentence.${question.answer.single()}")
                compose.onNodeWithTag("sentence.${question.answer.single()}").assertIsSelected()
            }

            else -> {
                question.answer.forEach {
                    waitFor("option.$it")
                    compose.onNodeWithTag("option.$it").assert(chosen)
                }
            }
        }
    }

    private fun pick(tag: String) {
        waitFor(tag)
        compose.onNodeWithTag(tag).performScrollTo().performClick()
    }

    /** Выбор — у переключателей «Несколько ответов» и пропусков отмечен состоянием On, у обычного выбора — Selected. */
    private val chosen =
        SemanticsMatcher("chosen") {
            it.config.getOrNull(SemanticsProperties.Selected) == true ||
                it.config.getOrNull(SemanticsProperties.ToggleableState) == ToggleableState.On
        }

    /** Рисунок этого задания на экране; график диктор слышит по описанию задания, таблицу — по ячейкам. */
    private fun assertFigure(question: Question) {
        val figure = checkNotNull(question.figure)
        compose.waitUntilAtLeastOneExists(hasTestTag("figure") and hasAnyDescendant(hasText(figure.title)), 10_000)
        if (figure.kind != DataFigure.Kind.TABLE) {
            compose.onAllNodes(hasTestTag("figure.chart") and hasText(figure.description)).onFirst().assertExists()
        }
    }

    private fun assertCapabilities() {
        val expected = TrainingRepository.CAPABILITIES
        assertTrue(expected.endsWith(",multiple_choice_multi,numeric_entry,select_in_passage,passage,figure"))
        assertTrue(
            server.requests.filter { it.target.startsWith("/api/trainings") }.all { it.headers["X-Training-Capabilities"] == expected },
        )
    }
}
