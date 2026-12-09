package dev.greprepapp.app.feature.theory

import dev.greprepapp.app.feature.theory.DiagramZoom.Companion.FIT
import dev.greprepapp.app.feature.theory.DiagramZoom.Companion.MAX_SCALE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Масштаб схемы во весь экран — те же случаи, что у веба (apps/web/src/theory/diagramZoom.test.ts). */
class DiagramZoomTest {
    // Сцена 400 × 300, рисунок занимает её целиком (поля и пропорции — в отдельном случае ниже).
    private val w = 400f
    private val h = 300f
    private val stage = DiagramStage(w, h, DiagramBox(0f, 0f, w, h))

    @Test fun pointUnderTheFingerStaysInPlace() {
        val zoom = FIT.zoomAt(2f, 100f, 50f, stage)
        assertEquals(DiagramZoom(2f, -100f, -50f), zoom)
        // Точка картинки (100, 50) после масштаба: x + scale · 100 = 100.
        assertEquals(100f, zoom.x + zoom.scale * 100f)
    }

    @Test fun notSmallerThanTheWholeDiagramNorLargerThanFour() {
        assertEquals(FIT, FIT.zoomAt(0.5f, 200f, 150f, stage))
        assertEquals(MAX_SCALE, FIT.zoomAt(10f, 0f, 0f, stage).scale)
        assertEquals(FIT, DiagramZoom(1f, 30f, -30f).clamp(stage))
    }

    @Test fun zoomedDiagramMovesButItsEdgeNeverLeavesTheStageEdge() {
        val zoom = DiagramZoom(2f, -100f, -50f)
        assertEquals(DiagramZoom(2f, -60f, -70f), zoom.panBy(40f, -20f, stage))
        assertEquals(DiagramZoom(2f, 0f, 0f), zoom.panBy(500f, 500f, stage))
        assertEquals(DiagramZoom(2f, -400f, -300f), zoom.panBy(-999f, -999f, stage))
    }

    @Test fun doubleTapZoomsTheWholeDiagramToTwoAndAHalfAndBack() {
        val zoomed = FIT.toggle(200f, 150f, stage)
        assertEquals(2.5f, zoomed.scale)
        assertEquals(200f, zoomed.x + 2.5f * 200f, 0.001f)
        assertEquals(FIT, zoomed.toggle(10f, 10f, stage))
        assertEquals(FIT, DiagramZoom(1.1f, -5f, -5f).toggle(10f, 10f, stage))
        assertTrue(zoomed.zoomed)
    }

    // Как исправленный щипок веба: точка картинки под прежней серединой пальцев переезжает под новую одним преобразованием,
    // ограничивается только итог. Ограничивать сдвиг до масштаба нельзя: у целой схемы картинка уплывала из-под пальцев.
    @Test fun picturePointsStayUnderTheFingers() {
        // Палец 150 → 100, второй стоит на 250: было 100 между пальцами, стало 150 — ×1,5; середина 200 → 175.
        val zoom = FIT.pinch(-25f, 0f, 1.5f, 175f, 150f, stage)
        assertEquals(1.5f, zoom.scale, 0.0001f)
        assertEquals(250f, zoom.x + 1.5f * 250f, 0.001f)
        assertEquals(175f, zoom.x + 1.5f * 200f, 0.001f)
        // Пальцы сошлись в точку — масштаб не меняется.
        assertEquals(1f, FIT.pinch(4f, 4f, 0f, 1f, 1f, stage).scale)
        // Упёрлись в край — ограничивается итог: картинка не уходит с экрана.
        assertEquals(0f, DiagramZoom(2f, 0f, 0f).pinch(25f, 0f, 6f, 30f, 10f, stage).x)
    }

    // Сцена сменила размер (поворот): сдвиг снова в пределах новой сцены.
    @Test fun aResizedStageClampsThePanAgain() {
        assertEquals(
            DiagramZoom(4f, -1200f, -300f),
            DiagramZoom(4f, -1200f, -900f).clamp(DiagramStage(400f, 100f, DiagramBox(0f, 0f, 400f, 100f))),
        )
    }

    // Как у веба: рисунок вписан в сцену с полями и сохранением пропорций, и пределы сдвига — по нему, а не по сцене.
    // Иначе широкую схему на высоком телефоне можно было увести так, что на экране оставались одни поля.
    @Test fun panLimitsFollowTheFittedDrawingNotTheStage() {
        // viewBox 200 × 120 на высоком телефоне 390 × 700 с полями 16: рисунок 358 × 214,8 посередине по высоте.
        val content = fitBox(390f, 700f, 200f, 120f, 16f)
        assertEquals(16f, content.x, 0.01f)
        assertEquals(358f, content.width, 0.01f)
        assertEquals(214.8f, content.height, 0.01f)
        assertEquals(242.6f, content.y, 0.01f)
        val phone = DiagramStage(390f, 700f, content)
        // ×4: рисунок 859 высотой — выше сцены; его верх не уходит ниже верха сцены, низ — выше низа.
        val top = DiagramZoom(4f, 0f, 0f).clamp(phone)
        assertEquals(0f, content.y * 4f + top.y, 0.01f)
        val bottom = DiagramZoom(4f, 0f, -5000f).clamp(phone)
        assertEquals(700f, (content.y + content.height) * 4f + bottom.y, 0.01f)
        // ×1,5: по высоте рисунок (322) ниже сцены — стоит по середине, сдвиг по вертикали ни к чему не ведёт.
        val middle = DiagramZoom(1.5f, -100f, -400f).panBy(0f, 300f, phone)
        assertEquals(350f, (content.y + content.height / 2f) * 1.5f + middle.y, 0.01f)
        assertEquals(middle.y, middle.panBy(0f, -300f, phone).y, 0.01f)
    }
}
