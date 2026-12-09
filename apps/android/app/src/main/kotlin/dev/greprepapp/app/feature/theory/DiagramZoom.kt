package dev.greprepapp.app.feature.theory

import androidx.compose.runtime.Immutable
import androidx.compose.ui.semantics.SemanticsPropertyKey
import androidx.compose.ui.semantics.SemanticsPropertyReceiver

/**
 * Масштаб схемы во весь экран (DESIGN.md, «Схема теории (R18)», решение Даши 07.12.2026): от «вся схема на экране» до
 * ×4, увеличенная схема двигается, но не уходит с экрана. Та же математика, что у веба (apps/web/src/theory/diagramZoom.ts):
 * координаты — в пикселях сцены от её левого верхнего угла; при scale = 1 слой с картинкой занимает сцену целиком и
 * сдвигается преобразованием translate(x, y) scale(scale) с началом в левом верхнем углу. Сам рисунок вписан в слой с
 * полями и сохранением пропорций (DiagramStage.content), поэтому пределы сдвига считаются по рисунку, а не по слою:
 * иначе широкую схему на высоком телефоне можно было увести так, что на экране оставались одни поля.
 */
@Immutable
data class DiagramZoom(
    val scale: Float = MIN_SCALE,
    val x: Float = 0f,
    val y: Float = 0f,
) {
    val zoomed: Boolean get() = scale > MIN_SCALE

    /** Масштаб в пределах и сдвиг, при котором рисунок не уходит с экрана. */
    fun clamp(stage: DiagramStage): DiagramZoom {
        val s = scale.coerceIn(MIN_SCALE, MAX_SCALE)
        val content = stage.content
        return DiagramZoom(s, axis(x, s, content.x, content.width, stage.width), axis(y, s, content.y, content.height, stage.height))
    }

    /** Масштаб в factor раз вокруг точки сцены: точка под пальцем остаётся на месте. */
    fun zoomAt(
        factor: Float,
        px: Float,
        py: Float,
        stage: DiagramStage,
    ): DiagramZoom {
        val next = (scale * factor).coerceIn(MIN_SCALE, MAX_SCALE)
        val k = next / scale
        return DiagramZoom(next, px - (px - x) * k, py - (py - y) * k).clamp(stage)
    }

    /** Сдвиг увеличенной схемы пальцем. */
    fun panBy(
        dx: Float,
        dy: Float,
        stage: DiagramStage,
    ): DiagramZoom = copy(x = x + dx, y = y + dy).clamp(stage)

    /** Двойное нажатие: увеличенную — обратно целиком, целую — до TAP_SCALE вокруг точки нажатия. */
    fun toggle(
        px: Float,
        py: Float,
        stage: DiagramStage,
    ): DiagramZoom = if (zoomed) FIT else zoomAt(TAP_SCALE / scale, px, py, stage)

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
        stage: DiagramStage,
    ): DiagramZoom {
        val next = (scale * if (factor > 0f) factor else 1f).coerceIn(MIN_SCALE, MAX_SCALE)
        val k = next / scale
        return DiagramZoom(next, cx - (cx - dx - x) * k, cy - (cy - dy - y) * k).clamp(stage)
    }

    companion object {
        const val MIN_SCALE = 1f
        const val MAX_SCALE = 4f

        /** Двойное нажатие: «вся схема» ↔ этот масштаб — замена щипку одним пальцем (WCAG 2.5.1). */
        const val TAP_SCALE = 2.5f

        val FIT = DiagramZoom()

        /**
         * Сдвиг по одной оси: рисунок в масштабе уже сцены — стоит по её середине; шире — его края не отходят от краёв
         * сцены. start и size — положение и размер рисунка при scale = 1, view — размер сцены. «+ 0f» — без минус нуля:
         * −0 у края сцены ничем не отличается, но ломает сравнение состояний.
         */
        private fun axis(
            offset: Float,
            scale: Float,
            start: Float,
            size: Float,
            view: Float,
        ): Float =
            if (size * scale <= view) {
                view / 2f - (start + size / 2f) * scale + 0f
            } else {
                offset.coerceIn(view - (start + size) * scale, -start * scale) + 0f
            }
    }
}

/** Прямоугольник в пикселях сцены. */
@Immutable
data class DiagramBox(
    val x: Float,
    val y: Float,
    val width: Float,
    val height: Float,
)

/** Сцена: её размер и прямоугольник рисунка в ней при «вся схема». */
@Immutable
data class DiagramStage(
    val width: Float,
    val height: Float,
    val content: DiagramBox,
)

/** Прямоугольник рисунка viewBox, вписанного в сцену с полями pad с сохранением пропорций (как preserveAspectRatio meet). */
fun fitBox(
    width: Float,
    height: Float,
    viewWidth: Float,
    viewHeight: Float,
    pad: Float,
): DiagramBox {
    val k = maxOf(0f, minOf((width - 2 * pad) / viewWidth, (height - 2 * pad) / viewHeight))
    val w = viewWidth * k
    val h = viewHeight * k
    return DiagramBox((width - w) / 2f, (height - h) / 2f, w, h)
}

/** Масштаб схемы в листе — для проверок через интерфейс; диктору он не объявляется. */
val DiagramZoomKey = SemanticsPropertyKey<DiagramZoom>("DiagramZoom")

var SemanticsPropertyReceiver.diagramZoom by DiagramZoomKey
