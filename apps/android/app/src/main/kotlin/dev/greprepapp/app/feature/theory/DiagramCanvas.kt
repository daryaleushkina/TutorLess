package dev.greprepapp.app.feature.theory

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.greprepapp.design.Gp
import dev.greprepapp.design.StudySection

/**
 * Цвета схемы по классам договора — из темы приложения, поэтому схема читается в обеих темах. Свод — DESIGN.md, «Схема
 * теории (R18)», один на веб, Apple и Android (сводка утверждена Дашей 09.12.2026): accent — *-ink раздела и для линий,
 * и для подписей (линия схемы — графика со смыслом, ей нужен тот же контраст, что тексту); томатный остаётся у главной
 * кнопки.
 */
@Immutable
data class DiagramPalette(
    val line: Color,
    val strong: Color,
    val muted: Color,
    val accent: Color,
    val accentText: Color,
    val area: Color,
    val areaAccent: Color,
    val label: Color,
    val labelSmall: Color,
)

@Composable
fun diagramPalette(section: StudySection): DiagramPalette {
    val colors = Gp.colors
    return DiagramPalette(
        line = colors.text2,
        strong = colors.text,
        muted = colors.text3,
        accent = section.ink(colors),
        accentText = section.ink(colors),
        area = colors.surface3,
        areaAccent = section.soft(colors),
        label = colors.text,
        labelSmall = colors.text2,
    )
}

/**
 * Размеры классов — в единицах viewBox, как у CSS схемы веба: схема масштабируется целиком, подписи растут вместе с ней и
 * не наезжают на линии. Это не отступы экрана, а словарь классов договора (DESIGN.md, «Схема теории (R18)»).
 */
internal object DiagramStyle {
    const val STROKE = 2f
    const val STROKE_THIN = 1.25f
    const val STROKE_BOLD = 3f
    const val STROKE_ACCENT = 2.5f
    const val DASH = 6f
    const val GAP = 5f
    const val LABEL = 16f
    const val LABEL_SMALL = 13f

    /**
     * В статье схема не крупнее ×1,15 задуманного (ширины viewBox): крупнее она становится плакатом, крупно её смотрят
     * во весь экран (DiagramViewer, там предела нет).
     */
    const val MAX_SCALE = 1.15f
}

/** Что рисовать: путь с заливкой и обводкой или подпись; с преобразованиями всех предков. */
internal sealed interface DrawOp {
    val transforms: List<SvgTransform>

    class Shape(
        override val transforms: List<SvgTransform>,
        val path: Path,
        val fill: Color?,
        val stroke: Color?,
        val strokeWidth: Float,
        val dashed: Boolean,
    ) : DrawOp

    class Label(
        override val transforms: List<SvgTransform>,
        val pieces: List<Pair<TextLayoutResult, Offset>>,
    ) : DrawOp
}

/**
 * Схема из разобранного дерева: Canvas с пропорциями viewBox. В статье (maxScale) — по ширине колонки и не крупнее
 * maxScale ширины viewBox; во весь экран (maxScale = null) — целиком в отведённом месте, по центру. Для экранного диктора —
 * одно изображение с полным словесным описанием (alt), подписи внутри схемы он не читает по одной.
 */
@Composable
fun DiagramCanvas(
    diagram: SvgDiagram,
    description: String,
    palette: DiagramPalette,
    modifier: Modifier = Modifier,
    maxScale: Float? = DiagramStyle.MAX_SCALE,
) {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val fontFamily = Gp.type.caption.fontFamily
    val ops =
        remember(
            diagram,
            palette,
            density,
            fontFamily,
        ) { diagramOps(diagram, palette, measurer, density, TextStyle(fontFamily = fontFamily)) }
    val art =
        Modifier.semantics {
            contentDescription = description
            role = Role.Image
        }
    val canvas: @Composable () -> Unit = {
        Canvas(Modifier.fillMaxSize()) {
            val s = size.width / diagram.width
            scale(s, s, pivot = Offset.Zero) { ops.forEach { draw(it) } }
        }
    }
    if (maxScale == null) {
        // aspectRatio выбирает наибольший размер с пропорциями viewBox, который помещается и по ширине, и по высоте.
        Box(modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Box(art.aspectRatio(diagram.width / diagram.height)) { canvas() }
        }
    } else {
        BoxWithConstraints(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            val width = minOf(maxWidth, (diagram.width * maxScale).dp)
            Box(art.width(width).aspectRatio(diagram.width / diagram.height)) { canvas() }
        }
    }
}

/** Схема — в список того, что рисовать: классы групп, цвета темы, подписи уже измерены. */
internal fun diagramOps(
    diagram: SvgDiagram,
    palette: DiagramPalette,
    measurer: TextMeasurer,
    density: Density,
    base: TextStyle,
): List<DrawOp> = buildList { collect(diagram.nodes, emptyList(), emptySet(), palette, measurer, density, base, this) }

private fun DrawScope.draw(op: DrawOp) {
    withTransform({
        op.transforms.forEach { t ->
            when (t) {
                is SvgTransform.Translate -> translate(t.x, t.y)
                is SvgTransform.Rotate -> rotate(t.degrees, pivot = Offset(t.cx, t.cy))
            }
        }
    }) {
        when (op) {
            is DrawOp.Shape -> {
                op.fill?.let { drawPath(op.path, it) }
                op.stroke?.let {
                    val effect = if (op.dashed) PathEffect.dashPathEffect(floatArrayOf(DiagramStyle.DASH, DiagramStyle.GAP)) else null
                    drawPath(
                        op.path,
                        it,
                        style = Stroke(op.strokeWidth, cap = StrokeCap.Round, join = StrokeJoin.Round, pathEffect = effect),
                    )
                }
            }

            is DrawOp.Label -> {
                op.pieces.forEach { (layout, at) -> drawText(layout, topLeft = at) }
            }
        }
    }
}

private fun collect(
    nodes: List<SvgNode>,
    transforms: List<SvgTransform>,
    inherited: Set<String>,
    palette: DiagramPalette,
    measurer: TextMeasurer,
    density: Density,
    base: TextStyle,
    out: MutableList<DrawOp>,
) {
    nodes.forEach { node ->
        // Классы группы действуют на всё внутри неё вместе с классами самого элемента (договор, TheoryBlock.svg; так же
        // у Apple): «<g class="muted"><line class="dashed"/></g>» — пунктир цвета muted, а не просто пунктир.
        val classes = inherited + node.classes
        val chain = transforms + node.transforms
        when (node) {
            is SvgNode.Group -> {
                collect(node.children, chain, classes, palette, measurer, density, base, out)
            }

            is SvgNode.Text -> {
                out += label(node, classes, chain, palette, measurer, density, base)
            }

            else -> {
                shapePath(node)?.let {
                    out +=
                        shape(it, node is SvgNode.Line || (node is SvgNode.Poly && !node.closed), classes, chain, palette)
                }
            }
        }
    }
}

private fun shapePath(node: SvgNode): Path? =
    when (node) {
        is SvgNode.Line -> {
            Path().apply {
                moveTo(node.x1, node.y1)
                lineTo(node.x2, node.y2)
            }
        }

        is SvgNode.Poly -> {
            Path().apply {
                moveTo(node.points[0], node.points[1])
                for (i in 2 until node.points.size step 2) lineTo(node.points[i], node.points[i + 1])
                if (node.closed) close()
            }
        }

        is SvgNode.Path -> {
            try {
                PathParser().parsePathString(node.d).toPath()
            } catch (_: IllegalArgumentException) {
                // Сервер проверяет только алфавит пути; битую последовательность команд просто не рисуем.
                null
            } catch (_: IndexOutOfBoundsException) {
                null
            }
        }

        is SvgNode.Ellipse -> {
            Path().apply { addOval(Rect(node.cx - node.rx, node.cy - node.ry, node.cx + node.rx, node.cy + node.ry)) }
        }

        is SvgNode.Rect -> {
            Path().apply {
                addRoundRect(RoundRect(Rect(node.x, node.y, node.x + node.width, node.y + node.height), CornerRadius(node.rx, node.ry)))
            }
        }

        is SvgNode.Group, is SvgNode.Text -> {
            null
        }
    }

/**
 * Заливка — только у area, area-accent и point; обводка — у линейных классов, а у фигуры без классов заливки — всегда:
 * пустая фигура без обводки была бы невидимой. Цвет линии — от accent или muted, толщина — от thin и bold поверх accent,
 * как порядок правил CSS веба: «accent thin» тоньше просто «accent».
 */
private fun shape(
    path: Path,
    open: Boolean,
    classes: Set<String>,
    transforms: List<SvgTransform>,
    palette: DiagramPalette,
): DrawOp.Shape {
    val ink =
        when {
            "accent" in classes -> palette.accent
            "muted" in classes -> palette.muted
            else -> palette.line
        }
    val fill =
        when {
            open -> null
            "point" in classes -> if ("accent" in classes || "muted" in classes) ink else palette.strong
            "area-accent" in classes -> palette.areaAccent
            "area" in classes -> palette.area
            else -> null
        }
    val stroked = classes.any { it in STROKE_CLASSES } || fill == null
    val width =
        when {
            "bold" in classes -> DiagramStyle.STROKE_BOLD
            "thin" in classes -> DiagramStyle.STROKE_THIN
            "accent" in classes -> DiagramStyle.STROKE_ACCENT
            else -> DiagramStyle.STROKE
        }
    return DrawOp.Shape(transforms, path, fill, if (stroked) ink else null, width, "dashed" in classes)
}

private val STROKE_CLASSES = setOf("line", "thin", "bold", "dashed", "accent", "muted")

private fun label(
    node: SvgNode.Text,
    classes: Set<String>,
    transforms: List<SvgTransform>,
    palette: DiagramPalette,
    measurer: TextMeasurer,
    density: Density,
    base: TextStyle,
): DrawOp.Label {
    val look = labelLook(classes, null, palette)
    // Куски строки: tspan с x начинает новый; text-anchor выравнивает каждый кусок целиком.
    val chunks = mutableListOf<MutableList<Pair<TextLayoutResult, Offset>>>()
    var penX = node.x
    var penY = node.y
    node.runs.forEach { run ->
        if (run.x != null || chunks.isEmpty()) chunks.add(mutableListOf())
        run.x?.let { penX = it }
        run.y?.let { penY = it }
        penX += run.dx
        penY += run.dy
        val layout =
            measurer.measure(
                text = run.text,
                style = labelStyle(labelLook(run.classes, look, palette), density, base),
                softWrap = false,
                overflow = TextOverflow.Visible,
                maxLines = 1,
                constraints = Constraints(),
                density = density,
            )
        val top =
            when (node.baseline) {
                Baseline.Alphabetic -> penY - layout.firstBaseline
                Baseline.Middle -> penY - layout.size.height / 2f
                Baseline.Hanging -> penY
            }
        chunks.last().add(layout to Offset(penX, top))
        penX += layout.size.width
    }
    val pieces =
        chunks.flatMap { chunk ->
            val width =
                chunk
                    .sumOf {
                        it.first.size.width
                            .toDouble()
                    }.toFloat()
            val shift =
                when (node.anchor) {
                    Anchor.Start -> 0f
                    Anchor.Middle -> width / 2f
                    Anchor.End -> width
                }
            chunk.map { (layout, at) -> layout to Offset(at.x - shift, at.y) }
        }
    return DrawOp.Label(transforms, pieces)
}

/** Цвет, размер в единицах схемы и насыщенность подписи. */
private data class LabelLook(
    val color: Color,
    val units: Float,
    val weight: FontWeight,
)

/**
 * Подпись по своду (DESIGN.md): шрифт текста, medium; label — 16, text; label-small — 13, text-2; label-accent — *-ink,
 * bold; muted — text-3. Кусок tspan берёт своё из своих классов, остальное — от подписи (parent), как tspan наследует
 * свойства text в CSS веба: индекс «label-small» у акцентной подписи — мелкий и text-2, но такой же жирный. Порядок
 * проверок — порядок правил CSS: muted перекрывает label-accent, тот — label-small.
 */
private fun labelLook(
    classes: Set<String>,
    parent: LabelLook?,
    palette: DiagramPalette,
): LabelLook {
    val color =
        when {
            "muted" in classes -> palette.muted
            "label-accent" in classes -> palette.accentText
            "label-small" in classes -> palette.labelSmall
            "label" in classes -> palette.label
            else -> parent?.color ?: palette.label
        }
    val units =
        when {
            "label-small" in classes -> DiagramStyle.LABEL_SMALL
            "label" in classes -> DiagramStyle.LABEL
            else -> parent?.units ?: DiagramStyle.LABEL
        }
    val weight = if ("label-accent" in classes) FontWeight.Bold else parent?.weight ?: FontWeight.Medium
    return LabelLook(color, units, weight)
}

/**
 * Размер подписи — в единицах схемы: текст меряется в пикселях, равных единицам, а масштаб схемы растягивает его вместе
 * с линиями. Поэтому sp считаются обратно из плотности и масштаба шрифта.
 */
private fun labelStyle(
    look: LabelLook,
    density: Density,
    base: TextStyle,
): TextStyle = base.copy(color = look.color, fontSize = (look.units / (density.density * density.fontScale)).sp, fontWeight = look.weight)
