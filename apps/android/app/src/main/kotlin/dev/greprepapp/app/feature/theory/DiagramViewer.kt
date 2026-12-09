package dev.greprepapp.app.feature.theory

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntSize
import dev.greprepapp.app.R
import dev.greprepapp.app.feature.math.MathAwareText
import dev.greprepapp.design.Gp
import greprep.design.GpLayout
import greprep.design.GpMotion
import greprep.design.GpSpace
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** Схема, открытая во весь экран: разобранное дерево, описание для диктора, подпись и язык статьи. */
@Immutable
class DiagramView(
    val diagram: SvgDiagram,
    val alt: String,
    val caption: String?,
    val english: Boolean,
)

/**
 * Схема во весь экран (DESIGN.md, «Схема теории (R18)», решение Даши 07.12.2026): лист Material на весь экран — на
 * планшете он по центру, не шире листа Material. Масштаб — щипком и двойным нажатием («вся схема» ↔ ×2,5, замена щипку
 * для одной руки, WCAG 2.5.1), увеличенную двигает палец. Закрыть — смахнуть лист вниз, «Назад» системы и кнопкой
 * «Закрыть» вверху справа. Целую схему палец не держит, и лист смахивается; увеличенную палец двигает, и лист стоит:
 * жесты не спорят. Схему рисует тот же DiagramCanvas, что в статье, без предела ×1,15; для диктора — то же описание.
 * Подписи листа — на языке статьи, как у веба.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DiagramViewer(
    view: DiagramView,
    palette: DiagramPalette,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    ModalBottomSheet(
        onDismissRequest = onClose,
        modifier = modifier,
        sheetState = sheet,
        containerColor = Gp.colors.bg,
        contentColor = Gp.colors.text,
    ) {
        InLanguage(view.english) {
            val title = stringResource(R.string.theory_diagram)
            Column(Modifier.fillMaxSize().semantics { paneTitle = title }.testTag("theory.viewer")) {
                Row(Modifier.fillMaxWidth().padding(horizontal = GpSpace.s8), horizontalArrangement = Arrangement.End) {
                    IconButton(
                        // Лист уезжает вниз той же анимацией, что при смахивании, и только потом уходит из дерева.
                        onClick = { scope.launch { sheet.hide() }.invokeOnCompletion { onClose() } },
                        modifier = Modifier.testTag("theory.viewer.close"),
                    ) {
                        Icon(painterResource(R.drawable.ic_close), stringResource(R.string.theory_diagram_close), tint = Gp.colors.text)
                    }
                }
                ZoomStage(view, palette, Modifier.weight(1f))
                view.caption?.let {
                    MathAwareText(
                        text = it,
                        style = Gp.type.meta,
                        color = Gp.colors.text2,
                        english = view.english,
                        textAlign = TextAlign.Center,
                        marks = true,
                        modifier =
                            Modifier.fillMaxWidth().padding(
                                start = GpLayout.gutter,
                                end = GpLayout.gutter,
                                top = GpSpace.s12,
                                bottom = GpSpace.s20,
                            ),
                        tag = "theory.viewer.caption",
                    )
                }
            }
        }
    }
}

/**
 * Сцена: схема на всю сцену с полями 16, масштаб и сдвиг — преобразованием слоя от левого верхнего угла (та же
 * математика, что у веба, DiagramZoom). Щипок и перетаскивание идут за рукой без задержки, двойное нажатие — плавным шагом.
 */
@Composable
internal fun ZoomStage(
    view: DiagramView,
    palette: DiagramPalette,
    modifier: Modifier = Modifier,
) {
    var size by remember { mutableStateOf(IntSize.Zero) }
    var zoom by remember { mutableStateOf(DiagramZoom.FIT) }

    // Пределы сдвига — по рисунку, вписанному в сцену с тем же полем, что у слоя ниже (padding), а не по самой сцене.
    val pad = with(LocalDensity.current) { ART_PADDING.toPx() }

    fun stageOf(size: IntSize): DiagramStage {
        val width = size.width.toFloat()
        val height = size.height.toFloat()
        return DiagramStage(width, height, fitBox(width, height, view.diagram.width, view.diagram.height, pad))
    }
    val scope = rememberCoroutineScope()
    var step by remember { mutableStateOf<Job?>(null) }

    /** Куда идёт плавный шаг двойного нажатия; null — шага нет. */
    var target by remember { mutableStateOf<DiagramZoom?>(null) }
    Box(
        modifier
            .fillMaxWidth()
            .clipToBounds()
            .onSizeChanged {
                size = it
                // Сцена сменила размер (поворот, сплит, другое окно): сдвиг в пикселях прежней сцены мог увести
                // увеличенную схему за край — ограничиваем его заново, как clampZoom по ResizeObserver у веба. Идёт шаг
                // двойного нажатия — он не доигрывает до цели прежней сцены: схема сразу встаёт в его цель, ограниченную
                // новой сценой.
                val going = target
                step?.cancel()
                target = null
                zoom = (going ?: zoom).clamp(stageOf(it))
            }.semantics { diagramZoom = zoom }
            .testTag("theory.viewer.stage")
            .pointerInput(view.diagram, pad) {
                detectTapGestures(onDoubleTap = { at ->
                    val from = zoom
                    val to = from.toggle(at.x, at.y, stageOf(size))
                    step?.cancel()
                    target = to
                    step =
                        scope.launch {
                            animate(0f, 1f, animationSpec = tween(GpMotion.REVEAL, easing = GpMotion.EaseOut)) { t, _ ->
                                zoom = DiagramZoom(lerp(from.scale, to.scale, t), lerp(from.x, to.x, t), lerp(from.y, to.y, t))
                            }
                            target = null
                        }
                })
            }.pointerInput(view.diagram, pad) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false)
                    // Один палец двигает увеличенную схему только после порога касания, как detectTransformGestures: палец
                    // всегда чуть дрожит, а забранное движение отменило бы двойное нажатие (detectTapGestures выше) — и
                    // вернуть схему целиком одной рукой стало бы нельзя (WCAG 2.5.1).
                    var travel = Offset.Zero
                    var dragging = false
                    do {
                        val event = awaitPointerEvent()
                        val fingers = event.changes.count { it.pressed }
                        val stage = stageOf(size)
                        val pan = event.calculatePan()
                        if (fingers == 1 && zoom.zoomed && !dragging) {
                            travel += pan
                            dragging = travel.getDistance() > viewConfiguration.touchSlop
                        }
                        // Целую схему один палец не держит: его движение достаётся листу, и лист смахивается вниз.
                        if (fingers >= 2 || (fingers == 1 && zoom.zoomed && dragging)) {
                            step?.cancel()
                            target = null
                            zoom =
                                if (fingers >= 2) {
                                    val center = event.calculateCentroid()
                                    zoom.pinch(pan.x, pan.y, event.calculateZoom(), center.x, center.y, stage)
                                } else {
                                    zoom.panBy(pan.x, pan.y, stage)
                                }
                            event.changes.forEach { if (it.positionChanged()) it.consume() }
                        }
                    } while (event.changes.any { it.pressed })
                }
            },
    ) {
        Box(
            Modifier
                .fillMaxSize()
                .graphicsLayer {
                    transformOrigin = TransformOrigin(0f, 0f)
                    translationX = zoom.x
                    translationY = zoom.y
                    scaleX = zoom.scale
                    scaleY = zoom.scale
                }.padding(ART_PADDING),
        ) {
            DiagramCanvas(view.diagram, view.alt, palette, maxScale = null)
        }
    }
}

/** Поле вокруг схемы в листе — им же считаются пределы сдвига (fitBox). */
private val ART_PADDING = GpSpace.s16

private fun lerp(
    from: Float,
    to: Float,
    t: Float,
): Float = from + (to - from) * t
