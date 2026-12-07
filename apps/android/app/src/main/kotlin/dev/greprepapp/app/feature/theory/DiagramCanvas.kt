package dev.greprepapp.app.feature.theory

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.aspectRatio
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
 * Цвета схемы по классам договора — из темы приложения, поэтому схема читается в обеих темах. accent — цвет раздела
 * статьи (DESIGN.md: базовый цвет — для линий и заливок, текст — только *-ink); томатный остаётся у главной кнопки.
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
        accent = section.color(colors),
        accentText = section.ink(colors),
        // Полупрозрачные: пересечение двух областей (круги Эйлера) видно, а линии под заливкой не пропадают.
        area = colors.line,
        areaAccent = section.soft(colors),
        label = colors.text,
        labelSmall = colors.text2,
    )
}

/**
 * Размеры классов — в единицах viewBox, как у CSS схемы: схема масштабируется целиком, подписи растут вместе с ней и не
 * наезжают на линии. Это не отступы экрана, а словарь классов договора.
 */
internal object DiagramStyle {
    const val STROKE = 2f
    const val STROKE_THIN = 1.25f
    const val STROKE_BOLD = 3f
    const val DASH = 6f
    const val GAP = 4f
    const val LABEL = 15f
    const val LABEL_SMALL = 13f

    /** Больше полутора точек на единицу схема не растёт: маленький viewBox не раздувается на всю ширину планшета. */
    const val MAX_SCALE = 1.5f
}

/** Что рисовать: путь с заливкой и обводкой или подпись; с преобразованиями всех предков. */
private sealed interface DrawOp {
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
 * Схема из разобранного дерева: Canvas по ширине колонки с пропорциями viewBox. Для экранного диктора — одно
 * изображение с полным словесным описанием (alt), подписи внутри схемы он не читает по одной.
 */
@Composable
fun DiagramCanvas(
    diagram: SvgDiagram,
    description: String,
    palette: DiagramPalette,
    modifier: Modifier = Modifier,
) {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val fontFamily = Gp.type.caption.fontFamily
    val ops =
        remember(diagram, palette, density, fontFamily) {
            buildList {
                collect(
                    diagram.nodes,
                    emptyList(),
                    emptySet(),
                    palette,
                    measurer,
                    density,
                    TextStyle(fontFamily = fontFamily),
                    this,
                )
            }
        }
    BoxWithConstraints(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        val width = minOf(maxWidth, (diagram.width * DiagramStyle.MAX_SCALE).dp)
        Box(
            Modifier
                .width(width)
                .aspectRatio(diagram.width / diagram.height)
                .semantics {
                    contentDescription = description
                    role = Role.Image
                },
        ) {
            Canvas(Modifier.matchParentSize()) {
                val s = size.width / diagram.width
                scale(s, s, pivot = Offset.Zero) { ops.forEach { draw(it) } }
            }
        }
    }
}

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
        // Свой класс заменяет класс группы целиком — как свойства CSS, заданные на самом элементе.
        val classes = node.classes.ifEmpty { inherited }
        val chain = transforms + node.transforms
        when (node) {
            is SvgNode.Group -> {
                collect(node.children, chain, classes, palette, measurer, density, base, out)
            }

            is SvgNode.Text -> {
                out += label(node, chain, palette, measurer, density, base)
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
 * пустая фигура без обводки была бы невидимой.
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
            "bold" in classes -> palette.strong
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
            else -> DiagramStyle.STROKE
        }
    return DrawOp.Shape(transforms, path, fill, if (stroked) ink else null, width, "dashed" in classes)
}

private val STROKE_CLASSES = setOf("line", "thin", "bold", "dashed", "accent", "muted")

private fun label(
    node: SvgNode.Text,
    transforms: List<SvgTransform>,
    palette: DiagramPalette,
    measurer: TextMeasurer,
    density: Density,
    base: TextStyle,
): DrawOp.Label {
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
                style = labelStyle(run.classes, palette, density, base),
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

/**
 * Размер подписи — в единицах схемы: текст меряется в пикселях, равных единицам, а масштаб схемы растягивает его вместе
 * с линиями. Поэтому sp считаются обратно из плотности и масштаба шрифта.
 */
private fun labelStyle(
    classes: Set<String>,
    palette: DiagramPalette,
    density: Density,
    base: TextStyle,
): TextStyle {
    val small = "label-small" in classes
    val units = if (small) DiagramStyle.LABEL_SMALL else DiagramStyle.LABEL
    val color =
        when {
            "label-accent" in classes -> palette.accentText
            "muted" in classes -> palette.muted
            small -> palette.labelSmall
            else -> palette.label
        }
    val weight =
        when {
            "label-accent" in classes -> FontWeight.SemiBold
            small -> FontWeight.Normal
            else -> FontWeight.Medium
        }
    return base.copy(color = color, fontSize = (units / (density.density * density.fontScale)).sp, fontWeight = weight)
}
