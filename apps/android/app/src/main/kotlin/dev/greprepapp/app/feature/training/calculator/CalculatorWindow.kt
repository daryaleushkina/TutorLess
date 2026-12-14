package dev.greprepapp.app.feature.training.calculator

import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.round
import androidx.compose.ui.unit.roundToIntRect
import greprep.design.GpLayout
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
    // Высокое окно у низкого экрана: обход не выводит его заголовок с крестиком за верх области (обзор кода 3б-2).
    return IntOffset(x.coerceAtMost(right - size.width).coerceAtLeast(left), y.coerceAtMost(bottom - size.height).coerceAtLeast(top))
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
 * Окно калькулятора на планшете поверх экрана сессии: где ему стоять — placeCalculatorWindow. Область — колонка сессии
 * (как у шапки, не шире sessionMax) без боковых отступов окна, сверху — под шапкой, снизу — над панелью действий (padding
 * Scaffold): окно не заходит ни на шапку, ни на «Проверить» и не выше этого места — дальше листается внутри себя.
 * Перетащенное окно встаёт, куда тянули, и поле ответа не обходит до следующего вопроса — как у веба. content получает
 * модификатор места и обработчики шапки.
 */
@Composable
internal fun CalculatorWindowHost(
    ui: CalculatorUi,
    questionId: String,
    padding: PaddingValues,
    fields: CalculatorFields,
    onMove: (IntOffset) -> Unit,
    content: @Composable (Modifier, (Offset) -> Unit, () -> Unit, () -> Unit) -> Unit,
) {
    var origin by remember { mutableStateOf(Offset.Zero) }
    BoxWithConstraints(Modifier.fillMaxSize().onGloballyPositioned { origin = it.positionInRoot() }) {
        val density = LocalDensity.current
        val gutter = with(density) { GpSpace.s16.roundToPx() }
        val area =
            with(density) {
                val column = minOf(constraints.maxWidth, GpLayout.sessionMax.roundToPx())
                val start = (constraints.maxWidth - column) / 2
                IntRect(
                    maxOf(start, padding.calculateLeftPadding(LayoutDirection.Ltr).roundToPx()),
                    padding.calculateTopPadding().roundToPx(),
                    minOf(start + column, constraints.maxWidth - padding.calculateRightPadding(LayoutDirection.Ltr).roundToPx()),
                    constraints.maxHeight - padding.calculateBottomPadding().roundToPx(),
                )
            }
        val maxHeight = with(density) { (area.height - 2 * gutter).coerceAtLeast(0).toDp() }
        var size by remember { mutableStateOf(IntSize.Zero) }
        var free by remember(questionId) { mutableStateOf(false) }
        var side by remember { mutableStateOf<CalculatorSide?>(null) }
        var field by remember(questionId) { mutableStateOf<IntRect?>(null) }
        // Поле — на открытии (появился размер), новом вопросе и смене размера окна, а не на каждом кадре прокрутки.
        LaunchedEffect(questionId, size, origin) { field = fields.union?.translate(-origin)?.roundToIntRect() }
        val placed = placeCalculatorWindow(ui.position, size, area, gutter, field, avoid = !free)
        var dragStart by remember { mutableStateOf<Offset?>(null) }
        var dragged by remember { mutableStateOf(Offset.Zero) }
        content(
            // До первого замера размер неизвестен: окно не мелькает не на своём месте.
            Modifier
                .offset { placed }
                .heightIn(max = maxHeight)
                .onSizeChanged { size = it }
                .alpha(if (size == IntSize.Zero) 0f else 1f),
            { delta ->
                // Сдвиг копится от места, где жест начался, в долях пикселя: медленное движение не теряется.
                val start = dragStart ?: Offset(placed.x.toFloat(), placed.y.toFloat()).also { dragStart = it }
                dragged += delta
                free = true
                side = null
                onMove(placeCalculatorWindow((start + dragged).round(), size, area, gutter, null, avoid = false))
            },
            {
                dragStart = null
                dragged = Offset.Zero
            },
            {
                val (next, nextSide) = swapCalculatorSide(placed, size, area, gutter, side)
                side = nextSide
                onMove(next)
            },
        )
    }
}
