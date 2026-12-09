package dev.greprepapp.app.feature.theory

import androidx.compose.foundation.interaction.Interaction
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.greprepapp.app.feature.theory.TheoryViewModel.Content
import dev.greprepapp.app.feature.theory.TheoryViewModel.UiState
import dev.greprepapp.app.feature.training.TrainingProblem
import dev.greprepapp.app.testing.TheoryFixtures
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import dev.greprepapp.design.StudySection
import greprep.design.GpSpace
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Вёрстка страницы теории, которую не видно в одном кадре: отступы пустых живых областей, мини-проверка, нажатие схемы. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-w411dp-h914dp-420dpi")
class TheoryLayoutTest {
    @get:Rule val compose = createAppComposeRule()

    private val check = TheoryFixtures.contrastCheck

    private fun inCheck(tag: String) = hasTestTag(tag) and hasAnyAncestor(hasTestTag("theory.check.${check.id}"))

    private fun bounds(tag: String) = compose.onNodeWithTag(tag, useUnmergedTree = true).getUnclippedBoundsInRoot()

    private fun checkBounds(tag: String) = compose.onNode(inCheck(tag), useUnmergedTree = true).getUnclippedBoundsInRoot()

    private fun assertDp(
        expected: Dp,
        actual: Dp,
    ) = assertEquals(expected.value, actual.value, 0.5f)

    // Пустая живая область не даёт шага отступа, как visually-hidden у веба: под заголовком нет лишних 12 dp, а между
    // «Проверьте себя» и подсказкой — 16, а не 32.
    @Test fun emptyLiveRegionsTakeNoRoom() {
        var offline by mutableStateOf(false)
        compose.setContent {
            GpTheme {
                TheoryContent(
                    UiState(Content.Ready(TheoryFixtures.contrast, offline = offline)),
                    TheoryActions(),
                )
            }
        }
        assertDp(bounds("theory.titleRow").bottom, bounds("theory.header").bottom)
        offline = true
        compose.waitForIdle()
        assertDp(GpSpace.s12, bounds("theory.offlineCopy").top - bounds("theory.titleRow").bottom)
        assertDp(bounds("theory.offlineCopy").bottom, bounds("theory.header").bottom)
        compose.onNodeWithTag("theory").performScrollToNode(hasTestTag("theory.check.${check.id}"))
        assertDp(GpSpace.s16, checkBounds("question.instruction").top - checkBounds("theory.check.head").bottom)
    }

    // Как .check и .checkHead у веба: над проверкой линия и 24, заметка — справа на одной строке с заголовком.
    @Test fun checkHasARuleAboveAndTheNoteOnTheRight() {
        compose.setContent { GpTheme { TheoryContent(UiState(Content.Ready(TheoryFixtures.contrast)), TheoryActions()) } }
        compose.onNodeWithTag("theory").performScrollToNode(hasTestTag("theory.check.${check.id}"))
        val whole = bounds("theory.check.${check.id}")
        val rule = checkBounds("theory.check.rule")
        val head = checkBounds("theory.check.head")
        val note = checkBounds("theory.check.note")
        assertDp(whole.top, rule.top)
        assertDp(24.dp, head.top - rule.bottom)
        assertDp(whole.right, note.right)
        assertTrue(note.top < head.bottom && note.bottom > head.top)
    }

    // Прокрутку начали пальцем на карточке схемы — карточка не нажимается и не мигает рябью; нажатие открывает схему.
    // Для TalkBack открывает только кнопка в углу: слой нажатия ничего не объявляет.
    @Test fun scrollingThatStartsOnTheDiagramCardDoesNotPressIt() {
        val interaction = MutableInteractionSource()
        val seen = mutableListOf<Interaction>()
        var opened = 0
        compose.setContent {
            LaunchedEffect(Unit) { interaction.interactions.collect { seen += it } }
            GpTheme {
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                    DiagramCard(
                        TheoryFixtures.TRIANGLE,
                        "Треугольник",
                        "Подпись",
                        diagramPalette(StudySection.Quant),
                        english = false,
                        onOpen = { opened++ },
                        interaction = interaction,
                    )
                    Spacer(Modifier.height(2000.dp))
                }
            }
        }
        compose.onNodeWithTag("theory.diagram").performTouchInput {
            down(center)
            moveBy(Offset(0f, -300f))
            up()
        }
        compose.waitForIdle()
        assertTrue(seen.toString(), seen.none { it is PressInteraction.Press })
        assertEquals(0, opened)
        compose.onNodeWithTag("theory.diagram").performClick()
        compose.waitForIdle()
        assertEquals(1, opened)
        compose
            .onAllNodes(hasClickAction() and hasAnyAncestor(hasTestTag("theory.diagram.card")))
            .assertCountEquals(1)
    }

    // Статья ушла (403, 404, без сети и без копии) или вернулась без этой схемы — открытая схема закрывается и сама потом
    // не открывается, когда статья снова на экране (как у веба).
    @Test fun anOpenDiagramDoesNotReopenAfterTheArticleWentAway() {
        val geometry = TheoryFixtures.geometry
        val withoutDiagram =
            geometry.copy(
                sections =
                    geometry.sections.map { part ->
                        part.copy(blocks = part.blocks.filter { it.kind != TheoryKind.DIAGRAM })
                    },
            )
        var state by mutableStateOf(UiState(Content.Ready(geometry)))
        compose.setContent { GpTheme { TheoryContent(state, TheoryActions()) } }
        val viewer = hasTestTag("theory.viewer.stage")

        fun open() {
            compose.onNodeWithTag("theory").performScrollToNode(hasTestTag("theory.diagram.open"))
            compose.onNodeWithTag("theory.diagram.open").performClick()
            compose.waitUntil(SHEET_TIMEOUT) { compose.onAllNodes(viewer).fetchSemanticsNodes().isNotEmpty() }
        }

        fun closed() = compose.waitUntil(SHEET_TIMEOUT) { compose.onAllNodes(viewer).fetchSemanticsNodes().isEmpty() }
        open()
        state = UiState(Content.Unavailable(TrainingProblem.Failed))
        closed()
        state = UiState(Content.Ready(geometry))
        compose.waitForIdle()
        compose.onAllNodes(viewer).assertCountEquals(0)
        open()
        state = UiState(Content.Ready(withoutDiagram))
        closed()
        state = UiState(Content.Ready(geometry))
        compose.waitForIdle()
        compose.onAllNodes(viewer).assertCountEquals(0)
    }

    // Смерть процесса с открытой схемой: ключ листа возвращается, а новая модель начинает с загрузки. Загрузка — не уход
    // статьи: ключ не сбрасывается, и, когда статья пришла, лист открывается снова.
    @Test fun anOpenDiagramComesBackAfterProcessDeathOnceTheArticleLoads() {
        val geometry = TheoryFixtures.geometry
        var state by mutableStateOf(UiState(Content.Ready(geometry)))
        val restorer = StateRestorationTester(compose)
        restorer.setContent { GpTheme { TheoryContent(state, TheoryActions()) } }
        val viewer = hasTestTag("theory.viewer.stage")
        compose.onNodeWithTag("theory").performScrollToNode(hasTestTag("theory.diagram.open"))
        compose.onNodeWithTag("theory.diagram.open").performClick()
        compose.waitUntil(SHEET_TIMEOUT) { compose.onAllNodes(viewer).fetchSemanticsNodes().isNotEmpty() }
        state = UiState(Content.Loading)
        restorer.emulateSavedInstanceStateRestore()
        compose.waitForIdle()
        state = UiState(Content.Ready(geometry))
        compose.waitUntil(SHEET_TIMEOUT) { compose.onAllNodes(viewer).fetchSemanticsNodes().isNotEmpty() }
    }

    private companion object {
        const val SHEET_TIMEOUT = 5_000L
    }
}
