package dev.greprepapp.app.feature.theory

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.doubleClick
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import dev.greprepapp.app.testing.TheoryFixtures
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import dev.greprepapp.design.StudySection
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

    private companion object {
        const val TIMEOUT = 5_000L
    }
}
