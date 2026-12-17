package dev.greprepapp.app.feature.training

import androidx.compose.animation.core.DecayAnimationSpec
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.calculateTargetValue
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.rememberSplineBasedDecay
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.FlingBehavior
import androidx.compose.foundation.gestures.ScrollScope
import androidx.compose.foundation.gestures.ScrollableDefaults
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.CollectionItemInfo
import androidx.compose.ui.semantics.collectionInfo
import androidx.compose.ui.semantics.collectionItemInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.scrollBy
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import dev.greprepapp.api.models.DataFigure
import dev.greprepapp.app.R
import dev.greprepapp.app.feature.math.noBreakBeforeDash
import dev.greprepapp.design.Gp
import greprep.design.GpColors
import greprep.design.GpMotion
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/*
 * Рисунок Data Interpretation (R12): столбцы, линии, таблица — как у веба (`apps/web/src/training/DataFigure.tsx`), без
 * библиотеки графиков. Геометрия и подписи — общие для трёх клиентов (FigureGeometry, api/conformance/figure-geometry.json).
 * Ряды различаются не только цветом, но и формой маркера и пунктиром: цвет не единственный признак. Данные задания — на
 * английском (язык задания), подписи интерфейса — на языке приложения. Описание задания — доступное имя рисунка: сам
 * график диктору не виден. Шире экрана — листается в своей рамке.
 */

// Цвета графики имеют ≥ 3:1 к поверхности в обеих темах; Quant остаётся первым по R12.
private val SERIES_COLORS: List<(GpColors) -> Color> = listOf({ it.quant }, { it.verbal }, { it.exam }, { it.words }, { it.essayInk })

// Пунктир — в единицах рисунка (dp), как у веба в px: сплошной, затем четыре вида для рядов 5–20.
private val SERIES_DASHES: List<FloatArray?> =
    listOf(null, floatArrayOf(6f, 3f), floatArrayOf(2f, 3f), floatArrayOf(8f, 3f, 2f, 3f), floatArrayOf(1f, 2f))
private const val MARKER_SHAPES = 4

// Координаты символов рисунка, а не отступы интерфейса; треугольник и ромб на четверть крупнее круга той же площади.
private val MARKER_RADIUS = 4.dp
private const val MARKER_POINT_SCALE = 1.25f

// Множители геометрии — в размере шрифта подписи (токен caption, с «Крупнее»), как у веба: это геометрия рисунка, не
// новые размеры интерфейса.
private const val GLYPH_EM = 0.62f

// Подписи значений — полужирные моноширинные цифры Onest: 0,673 em на знак (замер, как у веба), шире обычной буквы.
private const val VALUE_GLYPH_EM = 0.68f
private const val CELL_PADDING_EM = 1.25f
private const val MIN_CELL_EM = 3.1f
private const val RIGHT_PADDING_EM = 1.25f
private const val PLOT_HEIGHT_EM = 14f
private const val SERIES_HEIGHT_EM = 1.7f
private const val TOP_PADDING_EM = 2.15f
private const val CATEGORY_OFFSET_EM = 3.2f
private const val LABEL_LINE_EM = 1.45f
private const val VALUE_ABOVE_EM = 0.8f
private const val VALUE_BELOW_EM = 1.4f
private const val TEXT_BASELINE_EM = 0.3f
private const val TICK_GAP_EM = 0.62f
private const val LABEL_TOP_EM = 1.1f

// Подпись значения от базовой линии: цифры Onest 600 поднимаются на 0,716 em и опускаются на 0,01 em (замер, как у веба);
// ореол учитывается отдельно.
private const val VALUE_ASCENT_EM = 0.72f
private const val VALUE_DESCENT_EM = 0.02f

// Подпись под точкой линии — зеркально подписи над ней: от маркера до цифр тот же просвет.
private const val LINE_BELOW_EM = VALUE_ABOVE_EM + VALUE_ASCENT_EM

// Ореол цвета фона под подписью значения: шесть толщин линии, по три с каждой стороны глифа, как у веба.
private const val VALUE_HALO_HAIRLINES = 6

// Своя линия видна за краем маркера хотя бы на столько, прежде чем может уйти под уголок подписи (как у веба).
private val OWN_LINE_VISIBLE = 4.dp

// Ячейка таблицы: не уже двух --space-48 и не шире трёх --space-72, как у веба.
private val CELL_MIN = GpSpace.s48 * 2
private val CELL_MAX = GpSpace.s72 * 3

// Заголовок числа переносится не больше чем в три строки (#133, решение Даши 16.12.2026: «в 2–3 строки»).
private const val HEADER_LINES = 3

private fun seriesColor(
    colors: GpColors,
    index: Int,
): Color = SERIES_COLORS[index % SERIES_COLORS.size](colors)

private fun seriesDash(
    index: Int,
    density: Float,
): PathEffect? =
    SERIES_DASHES.getOrNull(index / MARKER_SHAPES)?.let { dash -> PathEffect.dashPathEffect(FloatArray(dash.size) { dash[it] * density }) }

/** Карточка рисунка: заголовок, подпись оси, легенда, сам рисунок и подпись оси X. Кривые данные — описание вместо рисунка. */
@Composable
internal fun DataFigureCard(
    figure: DataFigure,
    modifier: Modifier = Modifier,
    scroll: ScrollState = rememberScrollState(),
) {
    val colors = Gp.colors
    val valid = remember(figure) { FigureGeometry.valid(figure) }
    val shape = RoundedCornerShape(GpRadius.m)
    Column(
        modifier
            .fillMaxWidth()
            .clip(shape)
            .background(colors.surface)
            .border(GpSize.hairline, colors.line, shape)
            .padding(start = GpSpace.s14, end = GpSpace.s14, top = GpSpace.s16, bottom = GpSpace.s10)
            .testTag("figure"),
        verticalArrangement = Arrangement.spacedBy(GpSpace.s8),
    ) {
        Text(
            english(figure.title),
            style = Gp.type.meta.copy(fontWeight = FontWeight.W600, localeList = English),
            color = colors.text2,
            modifier = Modifier.semantics { heading() },
        )
        if (!valid) {
            Text(
                stringResource(R.string.figure_unavailable),
                style = Gp.type.body,
                color = colors.text,
                modifier = Modifier.testTag("figure.unavailable"),
            )
            Text(english(figure.description), style = Gp.type.body.copy(localeList = English), color = colors.text)
            return@Column
        }
        val xLabel = figure.xLabel.trim()
        val axisLabel =
            listOf(figure.yLabel.trim(), figure.unit.trim())
                .filter { it.isNotEmpty() }
                .distinctBy { it.lowercase() }
                .joinToString(" · ")
        if (axisLabel.isNotEmpty()) Text(english(axisLabel), style = Gp.type.caption.copy(localeList = English), color = colors.text3)
        if (figure.kind != DataFigure.Kind.TABLE) FigureLegend(figure)
        FigureFrame(figure, scroll)
        if (figure.kind != DataFigure.Kind.TABLE && xLabel.isNotEmpty()) {
            Text(
                english(xLabel),
                style = Gp.type.caption.copy(localeList = English, textAlign = TextAlign.Center),
                color = colors.text3,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
private fun FigureLegend(figure: DataFigure) {
    val colors = Gp.colors
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s16),
        verticalArrangement = Arrangement.spacedBy(GpSpace.s8),
        modifier = Modifier.testTag("figure.legend"),
    ) {
        figure.series.forEachIndexed { index, series ->
            Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s6), verticalAlignment = Alignment.CenterVertically) {
                Canvas(Modifier.size(GpSpace.s32, GpSpace.s16)) {
                    val color = seriesColor(colors, index)
                    drawLine(
                        color,
                        Offset(0f, size.height / 2),
                        Offset(size.width, size.height / 2),
                        strokeWidth = (GpSize.hairline * 2).toPx(),
                        pathEffect = seriesDash(index, density),
                    )
                    drawMarker(index, Offset(size.width / 2, size.height / 2), color, colors.surface)
                }
                Text(
                    english(series.label),
                    style = Gp.type.caption.copy(localeList = English),
                    color = colors.text2,
                    modifier = Modifier.weight(1f, fill = false),
                )
            }
        }
    }
}

/**
 * Рамка рисунка: шире экрана — листается сама, как у веба (role=region, tabindex): получает фокус с клавиатуры и листается
 * стрелками ← и →, с подписью для диктора и видимой рамкой фокуса (обзор интерфейса 15.12.2026). Стрелки рамка забирает
 * себе и на нажатии, и на отпускании: иначе TrainingKeyboard экрана перелистнул бы вопрос.
 *
 * У края, за которым ещё есть данные, — знак: полосы прокрутки в Compose нет, и столбец за краем легко не заметить (#116).
 * У графика — затухание к фону карточки (решение Даши 15.12.2026, без подписи «листается»), у таблицы — тень у края (её
 * решение после обзора интерфейса: край часто приходится на пустое поле ячейки, где затухание не видно, а числа под ним
 * бледнеют и читаются неверно). Знак рисуется поверх окна рамки (модификатор до horizontalScroll), а не поверх
 * листаемого содержимого; у таблицы левая тень — у закреплённого столбца (FigureTable), край рамки занят им самим. До
 * первого замера ScrollState считает, что листать есть куда (maxValue = Int.MAX_VALUE), — знак ждёт замера окна.
 * Прокрутка таблицы прилипает к началам столбцов (решение Даши 15.12.2026): столбец не остаётся наполовину под
 * закреплённым без заголовка и знака; стрелки листают по столбцу.
 */
@Composable
private fun FigureFrame(
    figure: DataFigure,
    scroll: ScrollState,
) {
    // Данные рисунка — английские и читаются слева направо при любом направлении интерфейса. В RTL horizontalScroll
    // считает прокрутку от правого края, и закреплённый столбец с затуханиями ушли бы не туда (внешнее ревью).
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        BoxWithConstraints(Modifier.fillMaxWidth().testTag("figure.frame")) {
            val frame = constraints.maxWidth
            val cue = tween<Float>(GpMotion.PRESS, easing = GpMotion.EaseOut)
            val measured = scroll.viewportSize > 0
            val startCue = animateFloatAsState(if (measured && scroll.canScrollBackward) 1f else 0f, cue, label = "figure.cue.start")
            val endCue = animateFloatAsState(if (measured && scroll.canScrollForward) 1f else 0f, cue, label = "figure.cue.end")
            val table = figure.kind == DataFigure.Kind.TABLE
            val edge = if (table) Gp.colors.lineStrong else Gp.colors.surface
            val snaps = remember { ColumnSnaps() }
            val decay = rememberSplineBasedDecay<Float>()
            val fling = remember(scroll, decay) { SnapToColumns(scroll, snaps, decay) }
            if (table) {
                // Досадка: прокрутка, остановившаяся мимо начала столбца (TalkBack листает без броска), встаёт на ближайшее;
                // после новой раскладки (ширина окна, «Крупнее») — на тот же столбец по номеру, а не на прежние пиксели
                // (внешнее ревью).
                LaunchedEffect(scroll, snaps) {
                    var seen = snaps.positions
                    snapshotFlow { scroll.isScrollInProgress to snaps.positions }.collect { (moving, positions) ->
                        if (moving || positions.isEmpty()) return@collect
                        val index = if (positions !== seen) snaps.settled.coerceAtMost(positions.lastIndex) else snaps.nearest(scroll.value)
                        seen = positions
                        snaps.settled = index
                        val target = positions[index].coerceAtMost(scroll.maxValue)
                        // Отдельной корутиной: новый жест отменяет доводку, но не наблюдение (внешнее ревью).
                        if (target != scroll.value) launch { scroll.animateScrollTo(target) }
                    }
                }
            }
            val overflow = scroll.maxValue > 0
            val scrollLabel = stringResource(R.string.figure_scroll, figure.title)
            val scope = rememberCoroutineScope()
            val step = with(LocalDensity.current) { GpSpace.s40.toPx() }
            val interaction = remember { MutableInteractionSource() }
            val focused by interaction.collectIsFocusedAsState()
            val shape = RoundedCornerShape(GpRadius.s / 2)
            val density = LocalDensity.current
            // Окно таблицы — закреплённый столбец и целые столбцы (#133): уже рамки, тень у края встаёт на край окна.
            val window = with(density) { snaps.window.toDp() }
            Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
                Box(
                    Modifier
                        .then(if (table && snaps.window > 0) Modifier.width(window) else Modifier.fillMaxWidth())
                        .then(
                            if (overflow) {
                                Modifier
                                    .semantics { contentDescription = scrollLabel }
                                    .onKeyEvent { event ->
                                        val direction =
                                            when (event.key) {
                                                Key.DirectionLeft -> -1
                                                Key.DirectionRight -> 1
                                                else -> return@onKeyEvent false
                                            }
                                        if (event.type == KeyEventType.KeyDown) {
                                            scope.launch {
                                                val next = if (table) snaps.next(scroll.value, direction) else null
                                                if (next != null) scroll.animateScrollTo(next) else scroll.animateScrollBy(direction * step)
                                            }
                                        }
                                        true
                                    }.focusable(interactionSource = interaction)
                                    .border(GpSize.hairline * 2, if (focused) Gp.colors.focus else Color.Transparent, shape)
                            } else {
                                Modifier
                            },
                        ).clip(shape)
                        // Своё листание службы доступности — снаружи horizontalScroll: в узле побеждает внешний модификатор.
                        .then(
                            if (table) {
                                Modifier.semantics {
                                    scrollBy {
                                        x,
                                        _,
                                        ->
                                        scope.pageColumns(scroll, snaps, frame, x)
                                    }
                                }
                            } else {
                                Modifier
                            },
                        ).drawWithContent {
                            drawContent()
                            val width = (if (table) GpSpace.s12 else GpSpace.s24).toPx()
                            // Значения читаются в фазе рисования: прокрутка и знак у края не перестраивают рамку.
                            if (!table) drawEdgeCue(edge, startCue.value, 0f, width)
                            drawEdgeCue(edge, endCue.value, size.width, size.width - width)
                        }.horizontalScroll(scroll, flingBehavior = if (table) fling else ScrollableDefaults.flingBehavior())
                        .testTag("figure.scroll"),
                ) {
                    if (table) {
                        FigureTable(
                            figure,
                            frame,
                            scroll,
                            snaps,
                        ) { startCue.value }
                    } else {
                        FigureChart(figure, frame, overflow, scrollLabel)
                    }
                }
                if (table && snaps.hidden > 0) TableEdges(snaps, scroll, window)
            }
        }
    }
}

/**
 * Сколько целых столбцов за краями окна таблицы (#133): числа у края не обрезаются, а скрытое названо словами. Диктор и
 * так слышит таблицу целиком (строка и столбец каждой ячейки) — подпись для глаз, как aria-hidden у веба.
 */
@Composable
private fun TableEdges(
    snaps: ColumnSnaps,
    scroll: ScrollState,
    width: Dp,
) {
    // Прокрутка меняется на каждый пиксель, а подпись — только когда за левым краем стало другое число столбцов.
    val left by remember(snaps, scroll) {
        derivedStateOf { if (snaps.column > 0) ((scroll.value + snaps.column / 2) / snaps.column).coerceIn(0, snaps.hidden) else 0 }
    }
    val right = snaps.hidden - left
    val style = Gp.type.caption
    Row(
        Modifier
            .width(width)
            .semantics(mergeDescendants = true) { hideFromAccessibility() }
            .testTag("figure.more"),
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s8),
    ) {
        Text(
            if (left > 0) pluralStringResource(R.plurals.figure_columns_left, left, left) else "",
            style = style,
            color = Gp.colors.text3,
            modifier = Modifier.weight(1f),
        )
        if (right > 0) Text(pluralStringResource(R.plurals.figure_columns_more, right, right), style = style, color = Gp.colors.text3)
    }
}

/** Знак у края от [from] к [to]: у края — [color] (фон карточки для затухания, lineStrong для тени), к содержимому — прозрачно. */
private fun DrawScope.drawEdgeCue(
    color: Color,
    alpha: Float,
    from: Float,
    to: Float,
) {
    if (alpha <= 0f) return
    drawRect(
        Brush.horizontalGradient(listOf(color, color.copy(alpha = 0f)), startX = from, endX = to),
        topLeft = Offset(min(from, to), 0f),
        size = Size(abs(to - from), size.height),
        alpha = alpha,
    )
}

/** Положения прокрутки таблицы, где следующий столбец встаёт ровно за закреплённым; FigureTable пишет их при замере. */
private class ColumnSnaps {
    /** Состояние Compose: его читает досадка в FigureFrame, чтобы после новой раскладки встать на тот же столбец. */
    var positions by mutableStateOf(IntArray(0))
        private set

    /** Номер начала столбца, на котором прокрутка остановилась в последний раз. */
    var settled = 0

    /** Ширина закреплённого столбца (0 — не закреплён): лист прокрутки службы доступности — рамка без него. */
    var pinned = 0

    /**
     * Окно таблицы (#133): закреплённый столбец и целые столбцы одной ширины [column], 0 — окно во всю рамку (таблица
     * помещается или не закреплена). Состояние Compose: по нему FigureFrame сужает окно прокрутки и пишет подпись.
     */
    var window by mutableIntStateOf(0)
    var column by mutableIntStateOf(0)

    /** Столбцов за краями окна (сколько не помещается). */
    var hidden by mutableIntStateOf(0)

    /** Новая раскладка таблицы; одинаковые положения состояние не трогают — иначе каждый замер вызывал бы перерисовку. */
    fun update(next: IntArray) {
        if (!positions.contentEquals(next)) positions = next
    }

    fun nearest(value: Int): Int = positions.indices.minBy { abs(positions[it] - value) }

    /** Следующее положение в сторону [direction] (−1 — влево, 1 — вправо) от [from]; null — таблица ещё не замерена. */
    fun next(
        from: Int,
        direction: Int,
    ): Int? =
        when {
            positions.isEmpty() -> null
            direction > 0 -> positions.firstOrNull { it > from } ?: positions.last()
            else -> positions.lastOrNull { it < from } ?: positions.first()
        }
}

/**
 * Прокрутка таблицы службой доступности: TalkBack листает на ширину рамки, а рядом с закреплённым столбцом видна только
 * её часть — лист и есть эта часть. Цель — последнее начало столбца в пределах листа, но не меньше одного столбца: иначе
 * округление к ближайшему началу перескакивало бы столбец (внешнее ревью). Прокрутка на край (Float.MAX_VALUE) — до края.
 */
private fun CoroutineScope.pageColumns(
    scroll: ScrollState,
    snaps: ColumnSnaps,
    frame: Int,
    x: Float,
): Boolean {
    val positions = snaps.positions
    // Лист — окно прокрутки: у таблицы с целыми столбцами (#133) оно уже рамки.
    val viewport = if (snaps.window > 0) snaps.window else frame
    if (positions.isEmpty() || x == 0f || viewport <= 0) return false
    val reach = scroll.value + x * (viewport - snaps.pinned) / viewport
    val target =
        if (x > 0) {
            positions.lastOrNull { it > scroll.value && it <= reach } ?: snaps.next(scroll.value, 1)
        } else {
            positions.firstOrNull { it < scroll.value && it >= reach } ?: snaps.next(scroll.value, -1)
        }?.coerceIn(0, scroll.maxValue) ?: return false
    if (target == scroll.value) return false
    launch { scroll.animateScrollTo(target) }
    return true
}

/** Бросок таблицы кончается на ближайшем к месту остановки начале столбца, пружиной с той же скоростью. */
private class SnapToColumns(
    private val scroll: ScrollState,
    private val snaps: ColumnSnaps,
    private val decay: DecayAnimationSpec<Float>,
) : FlingBehavior {
    override suspend fun ScrollScope.performFling(initialVelocity: Float): Float {
        val positions = snaps.positions
        if (positions.isEmpty()) return initialVelocity
        val current = scroll.value
        val landing = current + decay.calculateTargetValue(0f, initialVelocity)
        val target = positions.minBy { abs(it - landing) }.coerceIn(0, scroll.maxValue)
        var travelled = 0f
        animate(0f, (target - current).toFloat(), initialVelocity, spring()) { value, _ -> travelled += scrollBy(value - travelled) }
        return 0f
    }
}

/** Геометрия графика в пикселях: та же, что у веба (DataFigure.tsx, Chart), с размером шрифта подписи. */
private class ChartGeometry(
    figure: DataFigure,
    frameWidth: Int,
    val fontSize: Float,
    /** Маркер с половиной контура, ореол подписи за глифом и половина толщины линии ряда — в пикселях. */
    markerExtent: Float,
    halo: Float,
    lineHalf: Float,
    ownLineVisible: Float,
) {
    val scale = FigureGeometry.scale(figure.series)
    val labels = figure.categories.map { FigureGeometry.label(it) }

    private fun textWidth(text: String) = FigureGeometry.labelUnits(text).toFloat() * fontSize * GLYPH_EM

    private fun valueText(text: String) = FigureGeometry.labelUnits(text).toFloat() * fontSize * VALUE_GLYPH_EM

    private val padding = fontSize * CELL_PADDING_EM
    val valueWidth =
        max(
            fontSize * MIN_CELL_EM,
            figure.series
                .flatMap { s ->
                    s.propertyValues.map { valueText(FigureGeometry.value(it)) + padding }
                }.max(),
        )
    private val labelWidth = labels.flatMap { lines -> lines.map { textWidth(it) + padding } }.maxOrNull() ?: 0f
    private val values = if (figure.kind == DataFigure.Kind.BAR) valueWidth * figure.series.size else valueWidth
    private val step = max(labelWidth, values)
    val left = max(fontSize * MIN_CELL_EM, scale.ticks.maxOfOrNull { textWidth(FigureGeometry.value(it.value)) + padding } ?: 0f)
    private val content = left + figure.categories.size * step

    // Рисунок листается, только когда за краем данные: если хватает ужать правое поле и половину воздуха вокруг подписей
    // категорий (их ширина и так с запасом), он встаёт в рамку — иначе листался бы ради пустоты, с затуханием поверх
    // последнего столбца (обзор интерфейса). Место под числа не ужимается: длинные числа с ореолом сошлись бы (внешнее ревью).
    private val fits = left + figure.categories.size * max(labelWidth - padding / 2, values) <= frameWidth
    val right = if (fits) (frameWidth - content).coerceIn(0f, fontSize * RIGHT_PADDING_EM) else fontSize * RIGHT_PADDING_EM
    val width = if (fits) frameWidth.toFloat() else content + right
    private val stride = (width - left - right) / figure.categories.size
    val plotHeight = fontSize * max(PLOT_HEIGHT_EM, figure.series.size * SERIES_HEIGHT_EM)
    val top = fontSize * TOP_PADDING_EM
    val categoryY = top + plotHeight + fontSize * CATEGORY_OFFSET_EM
    val labelGap = fontSize * LABEL_LINE_EM
    val height = categoryY + (labels.maxOfOrNull { it.size } ?: 0) * labelGap

    fun x(category: Int) = left + stride * (category + 0.5f)

    fun y(value: Double) = top + scale.ratio(value).toFloat() * plotHeight

    /*
     * Всё, что зависит от данных, — один раз здесь: десятичная шкала и кратчайшая запись чисел идут через BigDecimal, а
     * перерисовка (прокрутка рамки) их не повторяет — до 2000 значений по договору (внешнее ревью).
     */
    val tickTexts = scale.ticks.map { FigureGeometry.value(it.value) }
    val valueTexts = figure.series.map { series -> series.propertyValues.map(FigureGeometry::value) }
    val zero = y(0.0)

    /** Точка значения: у линии — центр категории, у столбцов — свой столбец в группе категории. */
    val points: List<List<Offset>> =
        figure.series.mapIndexed { index, series ->
            series.propertyValues.mapIndexed { category, value ->
                val x =
                    if (figure.kind ==
                        DataFigure.Kind.LINE
                    ) {
                        x(category)
                    } else {
                        x(category) + (index - (figure.series.size - 1) / 2f) * valueWidth
                    }
                Offset(x, y(value))
            }
        }

    /**
     * Базовая линия подписи значения: у линии — у своей точки, сверху или снизу, не задевая чужих маркеров и подписей
     * (FigureGeometry.lineLabels, #116), у столбца — над ним или под ним.
     */
    val labelYs: List<List<Float>> =
        if (figure.kind == DataFigure.Kind.LINE) {
            val metrics =
                FigureGeometry.LineLabelMetrics(
                    above = (fontSize * VALUE_ABOVE_EM).toDouble(),
                    below = (fontSize * LINE_BELOW_EM).toDouble(),
                    ascent = (fontSize * VALUE_ASCENT_EM + halo).toDouble(),
                    descent = (fontSize * VALUE_DESCENT_EM + halo).toDouble(),
                    marker = markerExtent.toDouble(),
                    top = (fontSize * LABEL_TOP_EM).toDouble(),
                    bottom = (top + plotHeight - fontSize * TICK_GAP_EM).toDouble(),
                    gap = labelGap.toDouble(),
                )

            // Своя линия у маркера: по вертикали — куда отрезки к соседним категориям доходят у точки (маркер и ещё
            // OWN_LINE_VISIBLE видимой линии, не дальше полуширины подписи с ореолом), чтобы ореол не оторвал линию от
            // маркера (решение Даши 15.12.2026). Шире — подписи у линий средней крутизны уходили бы в стопку без нужды.
            fun ownLine(
                index: Int,
                category: Int,
            ): List<FigureSpan> {
                val reach = minOf(stride, markerExtent + ownLineVisible, valueText(valueTexts[index][category]) / 2 + halo) / stride
                val from = points[index][category].y
                return listOf(category - 1, category + 1).filter { it in figure.categories.indices }.map { neighbour ->
                    val to = from + (points[index][neighbour].y - from) * reach
                    (min(from, to) - lineHalf).toDouble() to (max(from, to) + lineHalf).toDouble()
                }
            }
            val placed =
                figure.categories.indices.map { category ->
                    FigureGeometry.lineLabels(
                        points.map { it[category].y.toDouble() },
                        metrics,
                        figure.series.indices.map { ownLine(it, category) },
                    )
                }
            figure.series.indices.map { index -> figure.categories.indices.map { category -> placed[category][index].toFloat() } }
        } else {
            figure.series.mapIndexed { index, series ->
                series.propertyValues.mapIndexed { category, value ->
                    points[index][category].y + fontSize * (if (value < 0) VALUE_BELOW_EM else -VALUE_ABOVE_EM)
                }
            }
        }

    /**
     * Выносная линия кончается у края подписи: над точкой — под текстом, под точкой — над ним, на том же расстоянии от
     * точки, что у подписи сверху.
     */
    fun connectorEnd(
        point: Offset,
        label: Float,
    ) = if (label <
        point.y
    ) {
        label + fontSize * TEXT_BASELINE_EM
    } else {
        label - fontSize * (VALUE_ASCENT_EM + TEXT_BASELINE_EM)
    }
}

/**
 * График диктору не виден — его имя описание задания, как aria-label у веба. Узел графика — лист с этим текстом (у
 * контейнера с детьми Compose не делает остановку диктора); листается — ещё и подпись об этом.
 */
@Composable
private fun FigureChart(
    figure: DataFigure,
    frameWidth: Int,
    overflow: Boolean,
    scrollLabel: String,
) {
    val colors = Gp.colors
    val density = LocalDensity.current
    val caption = Gp.type.caption.copy(localeList = English)
    val fontSize = with(density) { caption.fontSize.toPx() }
    // Контур маркера — две толщины линии: половина его выходит за фигуру.
    val markerExtent = with(density) { (MARKER_RADIUS * MARKER_POINT_SCALE + GpSize.hairline).toPx() }
    val halo = with(density) { (GpSize.hairline * VALUE_HALO_HAIRLINES / 2).toPx() }
    val lineHalf = with(density) { GpSize.hairline.toPx() }
    val ownLineVisible = with(density) { OWN_LINE_VISIBLE.toPx() }
    val geometry =
        remember(figure, frameWidth, fontSize, markerExtent, halo, lineHalf, ownLineVisible) {
            ChartGeometry(figure, frameWidth, fontSize, markerExtent, halo, lineHalf, ownLineVisible)
        }
    val measurer = rememberTextMeasurer()
    val tickStyle = caption.copy(color = colors.text3)
    val valueStyle = caption.copy(color = colors.text2, fontWeight = FontWeight.W600, fontFeatureSettings = "tnum")
    // Подписи меряются один раз на рисунок и стиль: прокрутка рамки перерисовывает график, а подписей бывает до тысяч.
    val labels = remember(geometry, tickStyle, valueStyle) { Labels(measurer, tickStyle, valueStyle) }
    val width = geometry.width.roundToInt()
    val height = geometry.height.roundToInt()
    Spacer(
        Modifier
            .testTag("figure.chart")
            .semantics {
                text = english(figure.description)
                if (overflow) stateDescription = scrollLabel
            }.drawBehind { drawChart(figure, geometry, colors, labels) }
            // Размер — самой раскладкой, без Constraints.fixed: график по договору (100 категорий × 20 рядов, «Крупнее»)
            // бывает шире, чем умеют Constraints (около 262 тыс. px), а layout() держит до 16,7 млн (внешнее ревью).
            .layout { measurable, _ ->
                val placeable = measurable.measure(Constraints())
                layout(width, height) { placeable.place(0, 0) }
            },
    )
}

/** Замеренные подписи графика: деления и категории — tick, значения — value. */
private class Labels(
    private val measurer: TextMeasurer,
    private val tick: TextStyle,
    private val value: TextStyle,
) {
    private val measured = HashMap<Pair<String, Boolean>, TextLayoutResult>()

    fun tick(text: String): TextLayoutResult = measured.getOrPut(text to false) { measurer.measure(text, tick) }

    fun value(text: String): TextLayoutResult = measured.getOrPut(text to true) { measurer.measure(text, value) }
}

private enum class Anchor { Start, Middle, End }

/** Текст по базовой линии y, как text у SVG: Start — от x, Middle — по центру, End — до x. */
private fun DrawScope.drawLabel(
    layout: TextLayoutResult,
    x: Float,
    baseline: Float,
    anchor: Anchor,
    halo: Color? = null,
) {
    val left =
        when (anchor) {
            Anchor.Start -> x
            Anchor.Middle -> x - layout.size.width / 2f
            Anchor.End -> x - layout.size.width
        }
    val topLeft = Offset(left, baseline - layout.firstBaseline)
    // Ореол — обводка глифов цветом фона под самим текстом, как paint-order: stroke у веба. Цвет и стиль заливки
    // задаются явно и у текста: замер общий для всех кадров, а кисть абзаца помнит обводку прошлого вызова.
    if (halo != null) {
        drawText(layout, halo, topLeft, drawStyle = Stroke((GpSize.hairline * VALUE_HALO_HAIRLINES).toPx(), join = StrokeJoin.Round))
    }
    drawText(layout, layout.layoutInput.style.color, topLeft, drawStyle = Fill)
}

private fun DrawScope.drawChart(
    figure: DataFigure,
    g: ChartGeometry,
    colors: GpColors,
    labels: Labels,
) {
    val hairline = GpSize.hairline.toPx()
    val em = g.fontSize
    g.scale.ticks.forEachIndexed { index, tick ->
        val lineY = g.top + tick.ratio.toFloat() * g.plotHeight
        drawLine(colors.line, Offset(g.left, lineY), Offset(g.width - g.right, lineY), strokeWidth = hairline)
        drawLabel(labels.tick(g.tickTexts[index]), g.left - em * TICK_GAP_EM, lineY + em * TEXT_BASELINE_EM, Anchor.End)
    }
    drawLine(colors.lineStrong, Offset(g.left, g.zero), Offset(g.width - g.right, g.zero), strokeWidth = hairline)
    figure.series.indices.forEach { index ->
        val color = seriesColor(colors, index)
        val points = g.points[index]
        if (figure.kind == DataFigure.Kind.LINE) {
            val path = Path()
            points.forEachIndexed { category, point ->
                if (category == 0) path.moveTo(point.x, point.y) else path.lineTo(point.x, point.y)
            }
            drawPath(
                path,
                color,
                style = Stroke(width = (GpSize.hairline * 2).toPx(), join = StrokeJoin.Round, pathEffect = seriesDash(index, density)),
            )
        }
        points.forEachIndexed { category, point ->
            if (figure.kind == DataFigure.Kind.BAR) {
                val radius = (GpRadius.s / 3).toPx()
                drawRoundRect(
                    color,
                    topLeft = Offset(point.x - g.valueWidth / 3, min(g.zero, point.y)),
                    size = Size(g.valueWidth * 2 / 3, abs(g.zero - point.y)),
                    cornerRadius = CornerRadius(radius, radius),
                )
            } else {
                drawLine(
                    colors.lineStrong,
                    point,
                    Offset(point.x, g.connectorEnd(point, g.labelYs[index][category])),
                    strokeWidth = hairline,
                )
            }
            drawMarker(index, point, color, colors.surface)
        }
    }
    // Подписи значений — поверх всех рядов и с ореолом цвета фона: чужая линия, проходящая под числом, его не режет.
    figure.series.indices.forEach { index ->
        g.points[index].forEachIndexed { category, point ->
            drawLabel(labels.value(g.valueTexts[index][category]), point.x, g.labelYs[index][category], Anchor.Middle, colors.surface)
        }
    }
    g.labels.forEachIndexed { category, lines ->
        lines.forEachIndexed { line, text ->
            drawLabel(labels.tick(text), g.x(category), g.categoryY + line * g.labelGap, Anchor.Middle)
        }
    }
}

/** Маркер ряда: круг, квадрат, треугольник, ромб по кругу; контур сплошной, даже у пунктирного ряда. */
private fun DrawScope.drawMarker(
    index: Int,
    center: Offset,
    color: Color,
    fill: Color,
) {
    val r = MARKER_RADIUS.toPx()
    val p = r * MARKER_POINT_SCALE
    val stroke = Stroke(width = (GpSize.hairline * 2).toPx())
    when (index % MARKER_SHAPES) {
        0 -> {
            drawCircle(fill, r, center)
            drawCircle(color, r, center, style = stroke)
        }

        1 -> {
            val topLeft = Offset(center.x - r, center.y - r)
            drawRect(fill, topLeft, Size(r * 2, r * 2))
            drawRect(color, topLeft, Size(r * 2, r * 2), style = stroke)
        }

        else -> {
            val path =
                Path().apply {
                    if (index % MARKER_SHAPES == 2) {
                        moveTo(center.x, center.y - p)
                        lineTo(center.x + p, center.y + r)
                        lineTo(center.x - p, center.y + r)
                    } else {
                        moveTo(center.x, center.y - p)
                        lineTo(center.x + p, center.y)
                        lineTo(center.x, center.y + p)
                        lineTo(center.x - p, center.y)
                    }
                    close()
                }
            drawPath(path, fill)
            drawPath(path, color, style = stroke)
        }
    }
}

/**
 * Таблица: первая колонка — категории, дальше по колонке на ряд; числа справа, моноширинными цифрами. Диктор слышит её
 * таблицей (строка и столбец), заголовки — заголовками. Не уже рамки: лишнее место делится между колонками по ширине.
 *
 * Первый столбец закреплён (#116): его ячейки ставятся на текущую прокрутку рамки поверх остальных, с фоном карточки, и
 * подписи строк не уезжают от чисел. Он не шире половины рамки, иначе на узком экране закрыл бы числа; справа от него —
 * тень [shadow], когда слева под ним есть прокрученные столбцы.
 */
@Composable
private fun FigureTable(
    figure: DataFigure,
    frameWidth: Int,
    scroll: ScrollState,
    snaps: ColumnSnaps,
    shadow: () -> Float,
) {
    val colors = Gp.colors
    val pinning = frameWidth >= with(LocalDensity.current) { (CELL_MIN * 2).roundToPx() }
    val appLocale = LocaleList(LocalConfiguration.current.locales[0].toLanguageTag())
    val style = Gp.type.meta.copy(color = colors.text2, localeList = English)
    val header = style.copy(fontWeight = FontWeight.W600)
    val numbers = style.copy(fontFeatureSettings = "tnum", textAlign = TextAlign.End)
    val xLabel = figure.xLabel.trim()
    val rows = figure.categories.size + 1
    val columns = figure.series.size + 1
    Layout(
        modifier = Modifier.semantics { collectionInfo = CollectionInfo(rows, columns) }.testTag("figure.table"),
        content = {
            TableCell(0, 0, rows, header = true, shadow = shadow.takeIf { pinning }) {
                if (xLabel.isEmpty()) {
                    Text(stringResource(R.string.figure_category), style = header.copy(localeList = appLocale))
                } else {
                    Text(english(xLabel), style = header)
                }
            }
            figure.series.forEachIndexed { column, series ->
                TableCell(
                    0,
                    column + 1,
                    rows,
                    header = true,
                    end = true,
                ) {
                    // Тире в заголовке не уходит в начало строки (обзор интерфейса #142).
                    Text(
                        english(noBreakBeforeDash(series.label)),
                        style = header.copy(textAlign = TextAlign.End, lineBreak = LineBreak.Heading),
                    )
                }
            }
            figure.categories.forEachIndexed { row, category ->
                TableCell(row + 1, 0, rows, header = true, shadow = shadow.takeIf { pinning }) { Text(english(category), style = header) }
                figure.series.forEachIndexed { column, series ->
                    TableCell(row + 1, column + 1, rows, end = true) {
                        Text(english(FigureGeometry.value(series.propertyValues[row])), style = numbers)
                    }
                }
            }
        },
    ) { measurables, _ ->
        val min = CELL_MIN.roundToPx()
        val max = CELL_MAX.roundToPx()

        fun cell(
            row: Int,
            column: Int,
        ) = measurables[row * columns + column]

        fun natural(column: Int) = (0 until rows).maxOf { row -> cell(row, column).maxIntrinsicWidth(Constraints.Infinity) }

        // Заголовок числа — не больше трёх строк (#133, решение Даши; обзор интерфейса): наименьшая ширина, при которой он
        // столько и занимает, но не уже самого длинного слова. Высоты — внутренние, без нового замера.
        val padding = (GpSpace.s10 * 2).roundToPx()

        // Шаг строки — из стиля: у одной строки поля сверху и снизу обрезаны (LineHeightStyle), и «высота / одна строка»
        // завышала бы число строк.
        val step = header.lineHeight.toPx()

        fun headerWidth(column: Int): Int {
            val head = cell(0, column)
            val single = head.maxIntrinsicWidth(Constraints.Infinity)
            val first = head.maxIntrinsicHeight(single) - padding

            fun fits(width: Int) = ((head.maxIntrinsicHeight(width) - padding - first) / step).roundToInt() + 1 <= HEADER_LINES
            var low = head.minIntrinsicWidth(Constraints.Infinity)
            if (fits(low)) return low
            var high = single
            while (high - low > 1) {
                val middle = (low + high) / 2
                if (fits(middle)) high = middle else low = middle
            }
            return high
        }

        // Наименьшая допустимая ширина столбца данных (#133): заголовок — не больше трёх строк, число — одной строкой.
        fun narrowest(column: Int) =
            (1 until rows).fold(
                headerWidth(column),
            ) { widest, row -> maxOf(widest, cell(row, column).maxIntrinsicWidth(Constraints.Infinity)) }
        // Закреплённый столбец не шире половины рамки, остальные — не шире того, что видно рядом с ним: любое число можно
        // увидеть целиком (внешнее ревью). В рамке уже двух наименьших столбцов закрепления нет: рядом с закреплённым не
        // поместилось бы ни одно число.
        val first = natural(0).coerceIn(min, maxOf(min, minOf(max, if (pinning) frameWidth / 2 else frameWidth)))
        val pinned = if (pinning) first else 0
        val beside = frameWidth - pinned
        val widths =
            IntArray(columns) { column ->
                if (column == 0) first else natural(column).coerceIn(min, maxOf(min, minOf(max, beside)))
            }
        val natural = widths.sum()
        var window = 0
        var uniform = 0
        var hidden = 0
        if (natural <= frameWidth) {
            // Помещается (и впритык — внешнее ревью) — как авто-раскладка таблицы в браузере: лишнее — пропорционально
            // ширине колонок, остаток пикселей — последней.
            val extra = frameWidth - natural
            var given = 0
            for (column in widths.indices) {
                val share = if (column == widths.lastIndex) extra - given else (extra.toLong() * widths[column] / natural).toInt()
                widths[column] += share
                given += share
            }
        } else if (pinning) {
            // #133 (решение Даши 16.12.2026, вариант C): столбцы данных одной ширины, окно — закреплённый и целые столбцы.
            // При прилипании к началам столбцов у края никогда нет обрезанного числа, и крайнее положение встаёт ровно.
            // Ширина — наименьшая допустимая, растянутая поровну на всё место рядом с закреплённым: сколько таких столбцов
            // входит, столько и видно, без пустой полосы у края; длинный заголовок переносится.
            val least = (1 until columns).maxOf { narrowest(it) }.coerceIn(min, maxOf(min, beside))
            val visible = (beside / least).coerceIn(1, columns - 1)
            uniform = beside / visible
            for (column in 1 until columns) widths[column] = uniform
            hidden = columns - 1 - visible
            window = if (hidden > 0) pinned + visible * uniform else 0
        } else {
            // Без закрепления листается вся таблица: последний столбец получает запас — разницу между рамкой и целыми
            // последними столбцами, и крайнее положение встаёт по началу столбца (как раньше alignTableEnd у веба).
            var fitted = 0
            var count = 0
            for (column in widths.lastIndex downTo 0) {
                if (fitted + widths[column] > beside) break
                fitted += widths[column]
                count++
            }
            if (count > 0) widths[widths.lastIndex] += beside - fitted
        }
        snaps.window = window
        snaps.column = uniform
        snaps.hidden = hidden
        // Начала столбцов за закреплённым (без закрепления — всех) — положения, к которым прилипает прокрутка.
        snaps.pinned = pinned
        snaps.update(
            if (pinning) {
                IntArray(columns - 1) { column -> widths.take(column + 1).sum() - pinned }
            } else {
                IntArray(columns) { column -> widths.take(column).sum() }
            },
        )
        val heights =
            IntArray(rows) { row ->
                (0 until columns).maxOf { column -> measurables[row * columns + column].maxIntrinsicHeight(widths[column]) }
            }
        val placeables =
            measurables.mapIndexed { index, measurable ->
                measurable.measure(Constraints.fixed(widths[index % columns], heights[index / columns]))
            }
        layout(widths.sum(), heights.sum()) {
            var y = 0
            for (row in 0 until rows) {
                var x = 0
                for (column in 0 until columns) {
                    // Прокрутка читается при размещении: на каждый её шаг двигается только закреплённый столбец, без
                    // нового замера таблицы.
                    if (column == 0 && pinning) {
                        placeables[row * columns].place(scroll.value, y, zIndex = 1f)
                    } else {
                        placeables[row * columns + column].place(x, y)
                    }
                    x += widths[column]
                }
                y += heights[row]
            }
        }
    }
}

@Composable
private fun TableCell(
    row: Int,
    column: Int,
    rows: Int,
    header: Boolean = false,
    end: Boolean = false,
    shadow: (() -> Float)? = null,
    content: @Composable () -> Unit,
) {
    val line = Gp.colors.line
    val lineStrong = Gp.colors.lineStrong
    val surface = Gp.colors.surface
    Box(
        Modifier
            .then(
                // Закреплённая ячейка непрозрачна (под ней проходят числа) и отбрасывает тень вправо, за свой край.
                if (shadow != null) {
                    Modifier
                        .drawWithContent {
                            drawContent()
                            drawEdgeCue(lineStrong, shadow(), size.width, size.width + GpSpace.s12.toPx())
                        }.background(surface)
                } else {
                    Modifier
                },
            ).then(
                if (row < rows - 1) {
                    Modifier.drawBehind {
                        val y = size.height - GpSize.hairline.toPx() / 2
                        drawLine(line, Offset(0f, y), Offset(size.width, y), strokeWidth = GpSize.hairline.toPx())
                    }
                } else {
                    Modifier
                },
            ).semantics(mergeDescendants = true) {
                // Ячейка — один узел с текстом: иначе диктор встаёт на текст без координат ячейки (внешнее ревью).
                collectionItemInfo = CollectionItemInfo(row, 1, column, 1)
                if (header) heading()
            }.testTag("figure.cell")
            .padding(horizontal = GpSpace.s14, vertical = GpSpace.s10),
        // Шапка — по низу ячейки (#133): переносы заголовков в 2–3 строки не отрывают их от столбцов, и «Day» стоит вровень
        // с их последней строкой (обзор интерфейса).
        contentAlignment =
            when {
                row == 0 && end -> Alignment.BottomEnd
                row == 0 -> Alignment.BottomStart
                end -> Alignment.CenterEnd
                else -> Alignment.CenterStart
            },
    ) {
        content()
    }
}
