package dev.greprepapp.app.feature.theory

import dev.greprepapp.app.feature.theory.DiagramZoom.Companion.FIT
import dev.greprepapp.app.feature.theory.DiagramZoom.Companion.MAX_SCALE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Масштаб схемы во весь экран — те же случаи, что у веба (apps/web/src/theory/diagramZoom.test.ts). */
class DiagramZoomTest {
    // Сцена 400 × 300: при scale = 1 картинка занимает её целиком.
    private val w = 400f
    private val h = 300f

    @Test fun pointUnderTheFingerStaysInPlace() {
        val zoom = FIT.zoomAt(2f, 100f, 50f, w, h)
        assertEquals(DiagramZoom(2f, -100f, -50f), zoom)
        // Точка картинки (100, 50) после масштаба: x + scale · 100 = 100.
        assertEquals(100f, zoom.x + zoom.scale * 100f)
    }

    @Test fun notSmallerThanTheWholeDiagramNorLargerThanFour() {
        assertEquals(FIT, FIT.zoomAt(0.5f, 200f, 150f, w, h))
        assertEquals(MAX_SCALE, FIT.zoomAt(10f, 0f, 0f, w, h).scale)
        assertEquals(FIT, DiagramZoom(1f, 30f, -30f).clamp(w, h))
    }

    @Test fun zoomedDiagramMovesButItsEdgeNeverLeavesTheStageEdge() {
        val zoom = DiagramZoom(2f, -100f, -50f)
        assertEquals(DiagramZoom(2f, -60f, -70f), zoom.panBy(40f, -20f, w, h))
        assertEquals(DiagramZoom(2f, 0f, 0f), zoom.panBy(500f, 500f, w, h))
        assertEquals(DiagramZoom(2f, -400f, -300f), zoom.panBy(-999f, -999f, w, h))
    }

    @Test fun doubleTapZoomsTheWholeDiagramToTwoAndAHalfAndBack() {
        val zoomed = FIT.toggle(200f, 150f, w, h)
        assertEquals(2.5f, zoomed.scale)
        assertEquals(200f, zoomed.x + 2.5f * 200f, 0.001f)
        assertEquals(FIT, zoomed.toggle(10f, 10f, w, h))
        assertEquals(FIT, DiagramZoom(1.1f, -5f, -5f).toggle(10f, 10f, w, h))
        assertTrue(zoomed.zoomed)
    }

    // Как исправленный щипок веба: точка картинки под прежней серединой пальцев переезжает под новую одним преобразованием,
    // ограничивается только итог. Ограничивать сдвиг до масштаба нельзя: у целой схемы картинка уплывала из-под пальцев.
    @Test fun picturePointsStayUnderTheFingers() {
        // Палец 150 → 100, второй стоит на 250: было 100 между пальцами, стало 150 — ×1,5; середина 200 → 175.
        val zoom = FIT.pinch(-25f, 0f, 1.5f, 175f, 150f, w, h)
        assertEquals(1.5f, zoom.scale, 0.0001f)
        assertEquals(250f, zoom.x + 1.5f * 250f, 0.001f)
        assertEquals(175f, zoom.x + 1.5f * 200f, 0.001f)
        // Пальцы сошлись в точку — масштаб не меняется.
        assertEquals(1f, FIT.pinch(4f, 4f, 0f, 1f, 1f, w, h).scale)
        // Упёрлись в край — ограничивается итог: картинка не уходит с экрана.
        assertEquals(0f, DiagramZoom(2f, 0f, 0f).pinch(25f, 0f, 6f, 30f, 10f, w, h).x)
    }

    // Сцена сменила размер (поворот): сдвиг снова в пределах новой сцены.
    @Test fun aResizedStageClampsThePanAgain() {
        assertEquals(DiagramZoom(4f, -1200f, -300f), DiagramZoom(4f, -1200f, -900f).clamp(400f, 100f))
    }
}
