package dev.greprepapp.app.feature.theory

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.doubleClick
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import dev.greprepapp.app.testing.TheoryFixtures
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import dev.greprepapp.design.StudySection
import greprep.design.GpSpace
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Лист схемы во весь экран: двойное нажатие — замена щипку одной рукой (WCAG 2.5.1), оно не должно срываться. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-w411dp-h914dp-420dpi")
class DiagramViewerTest {
    @get:Rule val compose = createAppComposeRule()

    private fun stage() = compose.onNodeWithTag("theory.viewer.stage")

    private fun zoom() = stage().fetchSemanticsNode().config[DiagramZoomKey]

    // Палец всегда чуть дрожит: сдвиг на 1–2 px до порога касания — ещё нажатие, а не перетаскивание увеличенной схемы.
    @Test fun doubleTapWithAJitteringFingerStillReturnsTheWholeDiagram() {
        val diagram = SvgDiagramParser.parse(TheoryFixtures.TRIANGLE)!!
        compose.setContent {
            GpTheme { DiagramViewer(DiagramView(diagram, "Треугольник", null, english = false), diagramPalette(StudySection.Quant), {}) }
        }
        compose.waitUntil(TIMEOUT) { compose.onAllNodes(hasTestTag("theory.viewer.stage")).fetchSemanticsNodes().isNotEmpty() }
        stage().performTouchInput { doubleClick(center) }
        compose.waitUntil(TIMEOUT) { zoom().scale == DiagramZoom.TAP_SCALE }
        stage().performTouchInput {
            down(center)
            moveBy(Offset(2f, 0f))
            up()
            advanceEventTime(50)
            down(center)
            up()
        }
        compose.waitUntil(TIMEOUT) { zoom().scale == DiagramZoom.MIN_SCALE }
        assertEquals(DiagramZoom.FIT, zoom())
    }

    // Поворот или новый размер окна при увеличенной схеме: сдвиг в пикселях прежней сцены ограничивается заново, иначе
    // схема уходила бы за край (как clampZoom по ResizeObserver у веба).
    @Test fun aResizedStageKeepsAZoomedDiagramOnScreen() {
        val diagram = SvgDiagramParser.parse(TheoryFixtures.TRIANGLE)!!
        var height by mutableStateOf(600.dp)
        compose.setContent {
            GpTheme {
                Box(Modifier.width(300.dp).height(height)) {
                    ZoomStage(
                        DiagramView(diagram, "Треугольник", null, english = false),
                        diagramPalette(StudySection.Quant),
                        Modifier.fillMaxSize(),
                    )
                }
            }
        }
        stage().performTouchInput { doubleClick(bottomRight - Offset(4f, 4f)) }
        compose.waitUntil(TIMEOUT) { zoom().scale == DiagramZoom.TAP_SCALE }
        height = 200.dp
        compose.waitForIdle()
        val size = stage().fetchSemanticsNode().size
        val zoom = zoom()
        val pad = with(compose.density) { GpSpace.s16.toPx() }
        val stage =
            DiagramStage(
                size.width.toFloat(),
                size.height.toFloat(),
                fitBox(size.width.toFloat(), size.height.toFloat(), diagram.width, diagram.height, pad),
            )
        assertEquals(zoom.clamp(stage), zoom)
    }

    // Сцена сменила размер посреди плавного шага двойного нажатия: шаг не доигрывает до цели прежней сцены — итог в
    // пределах новой.
    @Test fun aResizeDuringTheDoubleTapStepEndsInsideTheNewStage() {
        val diagram = SvgDiagramParser.parse(TheoryFixtures.TRIANGLE)!!
        var height by mutableStateOf(600.dp)
        compose.setContent {
            GpTheme {
                Box(Modifier.width(300.dp).height(height)) {
                    ZoomStage(
                        DiagramView(diagram, "Треугольник", null, english = false),
                        diagramPalette(StudySection.Quant),
                        Modifier.fillMaxSize(),
                    )
                }
            }
        }
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
        stage().performTouchInput { doubleClick(bottomRight - Offset(4f, 4f)) }
        compose.mainClock.advanceTimeBy(STEP_PART)
        height = 200.dp
        compose.mainClock.advanceTimeBy(STEP_REST)
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        val size = stage().fetchSemanticsNode().size
        val pad = with(compose.density) { GpSpace.s16.toPx() }
        val stage =
            DiagramStage(
                size.width.toFloat(),
                size.height.toFloat(),
                fitBox(size.width.toFloat(), size.height.toFloat(), diagram.width, diagram.height, pad),
            )
        val zoom = zoom()
        assertEquals(DiagramZoom.TAP_SCALE, zoom.scale)
        assertEquals(zoom.clamp(stage), zoom)
    }

    private companion object {
        const val TIMEOUT = 5_000L

        /** Часть шага двойного нажатия (GpMotion.REVEAL — 240 мс) и остаток с запасом. */
        const val STEP_PART = 64L
        const val STEP_REST = 1_000L
    }
}
