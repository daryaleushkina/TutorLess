package dev.greprepapp.app.feature.training.calculator

import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.roundToIntRect
import greprep.design.GpSpace

/**
 * Где встать окну калькулятора на планшете — как moveTo у веба (Calculator.tsx). area — где окну можно быть: по ширине
 * экран, сверху — под шапкой сессии, снизу — над панелью действий («Проверить» и «Не знаю» окно не закрывает);
 * desired — куда его поставили (null — у правого края под шапкой); field — поле ответа (у дроби — оба поля вместе),
 * avoid — обходить его: открытое или переставленное окно поле не прячет, перетаскиваемое — встаёт туда, куда тянут.
 */
internal fun placeCalculatorWindow(
    desired: IntOffset?,
    size: IntSize,
    area: IntRect,
    gutter: Int,
    field: IntRect?,
    avoid: Boolean,
): IntOffset {
    val left = area.left + gutter
    val top = area.top + gutter
    val right = area.right - gutter
    val bottom = area.bottom - gutter
    var x = (desired?.x ?: (right - size.width)).coerceAtMost(right - size.width).coerceAtLeast(left)
    var y = (desired?.y ?: top).coerceAtMost(bottom - size.height).coerceAtLeast(top)
    if (avoid && field != null && x < field.right && x + size.width > field.left && y < field.bottom && y + size.height > field.top) {
        when {
            field.right + gutter + size.width <= right -> x = field.right + gutter
            field.left - gutter - size.width >= left -> x = field.left - gutter - size.width
            field.top - gutter - size.height >= top -> y = field.top - gutter - size.height
            else -> y = minOf(bottom - size.height, field.bottom + gutter)
        }
    }
    return IntOffset(x, y)
}

/** «К другому краю» (замена перетаскиванию одним нажатием, WCAG 2.5.7): к противоположной стороне, на той же высоте. */
internal fun swapCalculatorSide(
    current: IntOffset,
    size: IntSize,
    area: IntRect,
    gutter: Int,
    side: CalculatorSide?,
): Pair<IntOffset, CalculatorSide> {
    // Сторона запоминается: обход поля может сдвинуть «левое» окно в правую половину, и по центру его не узнать. После
    // перетаскивания стороны нет — тогда к противоположной половине экрана.
    val next =
        when (side) {
            CalculatorSide.Right -> CalculatorSide.Left
            CalculatorSide.Left -> CalculatorSide.Right
            null -> if (current.x + size.width / 2 < (area.left + area.right) / 2) CalculatorSide.Right else CalculatorSide.Left
        }
    val x = if (next == CalculatorSide.Right) area.right - gutter - size.width else area.left + gutter
    return IntOffset(x, current.y) to next
}

internal enum class CalculatorSide { Left, Right }

/**
 * Окно калькулятора на планшете поверх экрана сессии: где ему стоять — placeCalculatorWindow. padding — поля шапки и
 * панели действий (Scaffold): окно не заходит ни на шапку, ни на «Проверить». Перетащенное окно встаёт, куда тянули,
 * и поле ответа не обходит до следующего вопроса — как у веба. content получает модификатор места и обработчики шапки.
 */
@Composable
internal fun CalculatorWindowHost(
    ui: CalculatorUi,
    questionId: String,
    padding: PaddingValues,
    field: Rect?,
    onMove: (IntOffset) -> Unit,
    content: @Composable (Modifier, (IntOffset) -> Unit, () -> Unit, () -> Unit) -> Unit,
) {
    var origin by remember { mutableStateOf(Offset.Zero) }
    BoxWithConstraints(Modifier.fillMaxSize().onGloballyPositioned { origin = it.positionInRoot() }) {
        val density = LocalDensity.current
        val gutter = with(density) { GpSpace.s16.roundToPx() }
        val area =
            with(density) {
                IntRect(
                    0,
                    padding.calculateTopPadding().roundToPx(),
                    constraints.maxWidth,
                    constraints.maxHeight - padding.calculateBottomPadding().roundToPx(),
                )
            }
        var size by remember { mutableStateOf(IntSize.Zero) }
        var free by remember(questionId) { mutableStateOf(false) }
        var side by remember { mutableStateOf<CalculatorSide?>(null) }
        val local = field?.translate(-origin)?.roundToIntRect()
        val placed = placeCalculatorWindow(ui.position, size, area, gutter, local, avoid = !free)
        content(
            // До первого замера размер неизвестен: окно не мелькает не на своём месте.
            Modifier.offset { placed }.onSizeChanged { size = it }.alpha(if (size == IntSize.Zero) 0f else 1f),
            { delta ->
                free = true
                side = null
                onMove(placeCalculatorWindow(placed + delta, size, area, gutter, null, avoid = false))
            },
            {},
            {
                val (next, nextSide) = swapCalculatorSide(placed, size, area, gutter, side)
                side = nextSide
                onMove(next)
            },
        )
    }
}
