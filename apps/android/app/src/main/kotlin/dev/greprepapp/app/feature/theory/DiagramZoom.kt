package dev.greprepapp.app.feature.theory

import androidx.compose.runtime.Immutable
import androidx.compose.ui.semantics.SemanticsPropertyKey
import androidx.compose.ui.semantics.SemanticsPropertyReceiver
import kotlin.math.min

/**
 * Масштаб схемы во весь экран (DESIGN.md, «Схема теории (R18)», решение Даши 07.12.2026): от «вся схема на экране» до
 * ×4, увеличенная схема двигается, но не уходит с экрана. Та же математика, что у веба (apps/web/src/theory/diagramZoom.ts):
 * координаты — в пикселях сцены от её левого верхнего угла; при scale = 1 картинка занимает сцену целиком и
 * сдвигается преобразованием translate(x, y) scale(scale) с началом в левом верхнем углу.
 */
@Immutable
data class DiagramZoom(
    val scale: Float = MIN_SCALE,
    val x: Float = 0f,
    val y: Float = 0f,
) {
    val zoomed: Boolean get() = scale > MIN_SCALE

    /** Масштаб в пределах и сдвиг, при котором край картинки не отходит от края сцены. */
    fun clamp(
        width: Float,
        height: Float,
    ): DiagramZoom {
        val s = scale.coerceIn(MIN_SCALE, MAX_SCALE)
        return DiagramZoom(s, x.coerceIn(min(0f, width - width * s), 0f), y.coerceIn(min(0f, height - height * s), 0f))
    }

    /** Масштаб в factor раз вокруг точки сцены: точка под пальцем остаётся на месте. */
    fun zoomAt(
        factor: Float,
        px: Float,
        py: Float,
        width: Float,
        height: Float,
    ): DiagramZoom {
        val next = (scale * factor).coerceIn(MIN_SCALE, MAX_SCALE)
        val k = next / scale
        return DiagramZoom(next, px - (px - x) * k, py - (py - y) * k).clamp(width, height)
    }

    /** Сдвиг увеличенной схемы пальцем. */
    fun panBy(
        dx: Float,
        dy: Float,
        width: Float,
        height: Float,
    ): DiagramZoom = copy(x = x + dx, y = y + dy).clamp(width, height)

    /** Двойное нажатие: увеличенную — обратно целиком, целую — до TAP_SCALE вокруг точки нажатия. */
    fun toggle(
        px: Float,
        py: Float,
        width: Float,
        height: Float,
    ): DiagramZoom = if (zoomed) FIT else zoomAt(TAP_SCALE / scale, px, py, width, height)

    /**
     * Шаг щипка (как pinch у веба): середина между пальцами переехала на (dx, dy) — в (cx, cy), расстояние между ними
     * изменилось в factor раз. Масштаб меняется в factor раз, а точка картинки под прежней серединой переезжает под новую
     * одним преобразованием; ограничивается только итог. Если ограничить сдвиг до масштаба, у целой схемы картинка
     * уплывала бы из-под пальцев.
     */
    fun pinch(
        dx: Float,
        dy: Float,
        factor: Float,
        cx: Float,
        cy: Float,
        width: Float,
        height: Float,
    ): DiagramZoom {
        val next = (scale * if (factor > 0f) factor else 1f).coerceIn(MIN_SCALE, MAX_SCALE)
        val k = next / scale
        return DiagramZoom(next, cx - (cx - dx - x) * k, cy - (cy - dy - y) * k).clamp(width, height)
    }

    companion object {
        const val MIN_SCALE = 1f
        const val MAX_SCALE = 4f

        /** Двойное нажатие: «вся схема» ↔ этот масштаб — замена щипку одним пальцем (WCAG 2.5.1). */
        const val TAP_SCALE = 2.5f

        val FIT = DiagramZoom()
    }
}

/** Масштаб схемы в листе — для проверок через интерфейс; диктору он не объявляется. */
val DiagramZoomKey = SemanticsPropertyKey<DiagramZoom>("DiagramZoom")

var SemanticsPropertyReceiver.diagramZoom by DiagramZoomKey
