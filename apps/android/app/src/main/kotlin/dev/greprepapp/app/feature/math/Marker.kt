package dev.greprepapp.app.feature.math

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.TextUnit
import greprep.design.GpRadius
import greprep.design.GpSpace
import kotlin.math.max
import kotlin.math.min

/*
 * Маркер выделения *…* — как <mark> у веба (DESIGN.md, «Маркер»; Theory.module.css, `.article mark`): фон highlight по
 * высоте букв, а не всей строки, скругление radius-s / 3 и поля по бокам space-2 / 2 — у начала и конца выделения, а не
 * у каждой строки и не у формулы посередине. Фон пролёта текста и межстрочный интервал не закрашиваются, поэтому
 * выделения соседних строк не слипаются. SpanStyle(background) Compose закрашивает строку на всю высоту, а место
 * формулы (PlaceholderSpan) не закрашивает вовсе: поэтому маркер рисуется сам — под текстом по его раскладке, под
 * формулой — в её же месте (MathText).
 */

/** Аннотация выделенного куска строки. */
internal const val MARK = "dev.greprepapp.mark"

/** Аннотация места формулы: его закрашивает сама формула. */
internal const val MATH = "dev.greprepapp.math"

/** Высота букв строки: от базовой линии вверх на ascent, всего height (px), как область содержимого строки у веба. */
@Immutable
class MarkMetrics(
    val ascent: Float,
    val height: Float,
)

internal fun markMetrics(
    measurer: TextMeasurer,
    style: TextStyle,
): MarkMetrics =
    measurer.measure("x", style.copy(lineHeight = TextUnit.Unspecified)).let {
        MarkMetrics(it.firstBaseline, it.size.height.toFloat())
    }

@Composable
internal fun rememberMarkMetrics(style: TextStyle): MarkMetrics {
    val measurer = rememberTextMeasurer()
    return remember(measurer, style) { markMetrics(measurer, style) }
}

/** Прямоугольник маркера: скругление и поле — только с краёв, где выделение начинается (start) и кончается (end). */
internal fun DrawScope.drawMark(
    left: Float,
    top: Float,
    right: Float,
    bottom: Float,
    start: Boolean,
    end: Boolean,
    color: Color,
) {
    val pad = (GpSpace.s2 / 2).toPx()
    val radius = CornerRadius((GpRadius.s / MARK_RADIUS_PART).toPx())
    val rect = Rect(left - if (start) pad else 0f, top, right + if (end) pad else 0f, bottom)
    val opening = if (start) radius else CornerRadius.Zero
    val closing = if (end) radius else CornerRadius.Zero
    drawPath(Path().apply { addRoundRect(RoundRect(rect, opening, closing, closing, opening)) }, color)
}

/**
 * Маркер под текстом: по куску выделения на каждой строке, высотой букв (metrics) от базовой линии строки. Места формул
 * (MATH) пропускаются — их фон рисует сама формула.
 */
internal fun Modifier.marker(
    text: AnnotatedString,
    layout: MutableState<TextLayoutResult?>,
    metrics: MarkMetrics,
    color: Color,
): Modifier =
    drawBehind {
        val laid = layout.value ?: return@drawBehind
        if (laid.layoutInput.text != text) return@drawBehind
        markRects(text, laid, metrics).forEach { drawMark(it.left, it.top, it.right, it.bottom, it.start, it.end, color) }
    }

/** Прямоугольник маркера под куском строки; start и end — здесь выделение начинается и кончается (поле и скругление). */
internal data class MarkRect(
    val left: Float,
    val top: Float,
    val right: Float,
    val bottom: Float,
    val start: Boolean,
    val end: Boolean,
)

/** Прямоугольники маркера под текстом: по куску выделения на каждой строке, места формул (MATH) пропускаются. */
internal fun markRects(
    text: AnnotatedString,
    layout: TextLayoutResult,
    metrics: MarkMetrics,
): List<MarkRect> {
    val out = mutableListOf<MarkRect>()
    val maths = text.getStringAnnotations(MATH, 0, text.length)
    text.getStringAnnotations(MARK, 0, text.length).forEach { mark ->
        var cursor = mark.start
        val parts = mutableListOf<Pair<Int, Int>>()
        maths.filter { it.start >= mark.start && it.end <= mark.end }.sortedBy { it.start }.forEach { math ->
            if (math.start > cursor) parts += cursor to math.start
            cursor = math.end
        }
        if (cursor < mark.end) parts += cursor to mark.end
        parts.forEach { (from, to) ->
            for (line in layout.getLineForOffset(from)..layout.getLineForOffset(to - 1)) {
                val visibleEnd = layout.getLineEnd(line, visibleEnd = true)
                val a = max(from, layout.getLineStart(line))
                val b = min(to, visibleEnd)
                if (a >= b) continue
                val x0 = layout.getHorizontalPosition(a, usePrimaryDirection = true)
                // Кусок доходит до конца строки: смещение конца строки без хвостового пробела (перенос после дефиса,
                // посреди длинного слова, перед формулой на следующей строке) Compose относит уже к следующей строке, и
                // край уехал бы в её начало. Правый край такого куска — край самой строки.
                val x1 = if (b == visibleEnd) layout.getLineRight(line) else layout.getHorizontalPosition(b, usePrimaryDirection = true)
                val top = layout.getLineBaseline(line) - metrics.ascent
                out += MarkRect(min(x0, x1), top, max(x0, x1), top + metrics.height, a == mark.start, b == mark.end)
            }
        }
    }
    return out
}

/** Скругление маркера — треть radius-s, как у веба. */
private const val MARK_RADIUS_PART = 3
