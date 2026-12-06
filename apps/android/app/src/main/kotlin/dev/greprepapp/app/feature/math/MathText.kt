package dev.greprepapp.app.feature.math

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.isSpecified
import dev.greprepapp.design.MathFamily
import kotlin.math.max

/** Текст поля с формулами: строка для Text и места под формулы. */
class MathString(
    val text: AnnotatedString,
    val inlineContent: Map<String, InlineTextContent>,
    /** Высота самого высокого места под формулу, px: выше межстрочного интервала — строке нужно расти. */
    val tallestPx: Float = 0f,
)

private val BREAKABLE = setOf("+", "−", "×", "÷", "·", "±", "=", "≠", "<", ">", "≤", "≥", "≈", "≅", "∼", "∥", "⊥", ",")

// Короткая формула («AB = 1») — одно место: переезжает на строку целиком. Длинная делится после знаков, как на вебе.
private const val WHOLE_UP_TO = 16

// Кегль формулы — как на вебе: на 8 % крупнее окружающего текста.
private const val MATH_SIZE = 1.08f

/** Части верхней строки формулы для переноса: граница — после знака операции или запятой, но не после знака числа. */
internal fun pieces(tree: MathNode): List<List<MathNode>> {
    val items = (tree as? MathBox)?.takeIf { it.k == "row" }?.c ?: listOf(tree)
    val out = mutableListOf<MutableList<MathNode>>(mutableListOf())
    items.forEachIndexed { index, item ->
        out.last() += item
        val op = (item as? MathLeaf)?.takeIf { it.k == "op" }?.t
        if (op != null && op in BREAKABLE && !isUnarySign(items, index) && index > 0 && index < items.size - 1) {
            out += mutableListOf<MathNode>()
        }
    }
    return out.filter { it.isNotEmpty() }
}

/** Кусок формулы для одного места в тексте и его масштаб (меньше 1 — только если не помещается в колонку). */
internal class Chunk(
    val items: List<MathNode>,
    val box: MathBoxLayout,
    val scale: Float,
)

/**
 * Раскладка по ширине колонки: части собираются обратно, пока помещаются, — короткая формула («AB = 1») остаётся
 * целой и переезжает на строку целиком, длинная переносится после знаков. Часть шире колонки (длинная дробь в
 * узкой ячейке QC при «Крупнее») уменьшается до её ширины: иначе её обрезал бы край карточки.
 */
internal fun planChunks(
    tree: MathNode,
    layouter: MathLayouter,
    maxWidthPx: Float,
): List<Chunk> {
    val whole = (tree as? MathBox)?.takeIf { it.k == "row" }?.c ?: listOf(tree)
    val wholeBox = layouter.row(whole, 1f)
    if (plainOf(tree).length <= WHOLE_UP_TO && wholeBox.width <= maxWidthPx) return listOf(Chunk(whole, wholeBox, 1f))
    val out = mutableListOf<Chunk>()
    var current = mutableListOf<MathNode>()
    for (piece in pieces(tree)) {
        val joined = current + piece
        if (current.isNotEmpty() && layouter.row(joined, 1f).width > maxWidthPx) {
            out += fit(current, layouter, maxWidthPx)
            current = piece.toMutableList()
        } else {
            current = joined.toMutableList()
        }
    }
    if (current.isNotEmpty()) out += fit(current, layouter, maxWidthPx)
    return out
}

private fun fit(
    items: List<MathNode>,
    layouter: MathLayouter,
    maxWidthPx: Float,
): Chunk {
    val box = layouter.row(items, 1f)
    if (box.width <= maxWidthPx) return Chunk(items, box, 1f)
    val scale = maxWidthPx / box.width
    return Chunk(items, box.scaledBy(scale), scale)
}

/**
 * Текст с формулами \( … \) для Text: каждая формула — место нужного размера на базовой линии строки, TalkBack читает её
 * озвучку (alternateText). marks — разметка разборов: *слово* курсивом. Битая разметка показывается как есть.
 */
@Composable
fun rememberMathString(
    text: String,
    style: TextStyle,
    color: Color,
    english: Boolean,
    marks: Boolean = false,
    maxWidthPx: Float = Float.MAX_VALUE,
): MathString {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    return remember(text, style, color, english, marks, density, maxWidthPx) {
        // Выделение *…* разбирается раньше формул: оно может обнимать формулу, как на вебе.
        val pieces = if (marks) markedPieces(text) else listOf(text to false)
        val segmented =
            try {
                pieces.map { (piece, italic) -> mathSegments(piece) to italic }
            } catch (_: MathError) {
                return@remember MathString(if (marks) marked(text) else AnnotatedString(text), emptyMap())
            }
        val emPx = with(density) { style.fontSize.toPx() } * MATH_SIZE
        val content = mutableMapOf<String, InlineTextContent>()
        var tallest = 0f
        // Середина строки окружающего текста над базовой линией: место формулы центрируется по ней.
        val probe = measurer.measure("x", style)
        val center = probe.firstBaseline - probe.size.height / 2f
        val string =
            buildAnnotatedString {
                segmented.forEach { (segments, italic) ->
                    segments.forEach { segment ->
                        when (segment) {
                            is Segment.Text -> {
                                if (italic) {
                                    withStyle(
                                        SpanStyle(fontStyle = FontStyle.Italic),
                                    ) { append(segment.text) }
                                } else {
                                    append(segment.text)
                                }
                            }

                            is Segment.Math -> {
                                val layouter =
                                    MathLayouter(measurer, style.copy(fontSize = style.fontSize * MATH_SIZE), MathFamily, emPx, color, 1f)
                                val tree = parseMath(segment.source)
                                val speech = treeSpeech(tree, english)
                                planChunks(tree, layouter, maxWidthPx).forEachIndexed { index, chunk ->
                                    val box = chunk.box
                                    val half = max(box.ascent - center, box.descent + center)
                                    tallest = max(tallest, 2 * half)
                                    val id = "math${content.size}"
                                    content[id] =
                                        with(density) {
                                            InlineTextContent(
                                                Placeholder(box.width.toSp(), (2 * half).toSp(), PlaceholderVerticalAlign.TextCenter),
                                            ) {
                                                Canvas(Modifier.fillMaxSize()) { box.draw(this, 0f, half + center) }
                                            }
                                        }
                                    // Озвучка всей формулы — на первом куске; остальные куски чтение экрана пропускает.
                                    appendInlineContent(id, if (index == 0) speech else " ")
                                }
                            }
                        }
                    }
                }
            }
        MathString(string, content, tallest)
    }
}

/** Куски текста разбора: (текст, выделен ли). Непарная звёздочка остаётся текстом. */
internal fun markedPieces(text: String): List<Pair<String, Boolean>> {
    val out = mutableListOf<Pair<String, Boolean>>()
    var rest = text
    while (true) {
        val start = rest.indexOf('*')
        val end = if (start >= 0) rest.indexOf('*', start + 1) else -1
        if (start < 0 || end < 0) {
            if (rest.isNotEmpty()) out += rest to false
            return out
        }
        if (start > 0) out += rest.substring(0, start) to false
        out += rest.substring(start + 1, end) to true
        rest = rest.substring(end + 1)
    }
}

/** Разметка разборов: *слово* — курсивом (договор Explanation). */
fun marked(text: String): AnnotatedString =
    buildAnnotatedString {
        var rest = text
        while (true) {
            val start = rest.indexOf('*')
            val end = if (start >= 0) rest.indexOf('*', start + 1) else -1
            if (start < 0 || end < 0) {
                append(rest)
                break
            }
            append(rest.substring(0, start))
            withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(rest.substring(start + 1, end)) }
            rest = rest.substring(end + 1)
        }
    }

/**
 * Text, который рисует формулы \( … \) (#23); без формул — как обычный Text с fallback (курсив одиночных букв в
 * старых заданиях Quant или разметка разбора).
 */
@Composable
fun MathAwareText(
    text: String,
    style: TextStyle,
    color: Color,
    english: Boolean,
    modifier: Modifier = Modifier,
    textAlign: androidx.compose.ui.text.style.TextAlign? = null,
    marks: Boolean = false,
    /** Тег — на самом Text: размеры и вес строки остаются на modifier, а текст виден тестам и TalkBack. */
    tag: String? = null,
    fallback: (String) -> AnnotatedString = { if (marks) marked(it) else AnnotatedString(it) },
) {
    val tagged = if (tag != null) Modifier.testTag(tag) else Modifier
    if (!hasMath(text)) {
        androidx.compose.material3.Text(
            fallback(text),
            style = style,
            color = color,
            modifier = modifier.then(tagged),
            textAlign = textAlign,
        )
        return
    }
    // Ширина колонки нужна раскладке: формула шире неё делится или уменьшается, а не обрезается краем.
    // Коробка без своей семантики: текст формулы склеивается в строку варианта и в узлы TalkBack как обычный Text.
    androidx.compose.foundation.layout.BoxWithConstraints(modifier) {
        MathAwareTextIn(
            text,
            style,
            color,
            english,
            textAlign,
            marks,
            if (constraints.hasBoundedWidth) constraints.maxWidth.toFloat() else Float.MAX_VALUE,
            tagged,
        )
    }
}

@Composable
private fun MathAwareTextIn(
    text: String,
    style: TextStyle,
    color: Color,
    english: Boolean,
    textAlign: androidx.compose.ui.text.style.TextAlign?,
    marks: Boolean,
    maxWidthPx: Float,
    modifier: Modifier = Modifier,
) {
    val math = rememberMathString(text, style, color, english, marks, maxWidthPx)
    // Строка с дробью выше межстрочного интервала: при заданном интервале дробь налезала бы на соседние строки,
    // поэтому такой текст отпускает интервал, и строки растут по высоте формул.
    val lineHeightPx =
        with(LocalDensity.current) {
            when {
                !style.lineHeight.isSpecified -> Float.MAX_VALUE
                style.lineHeight.isSp -> style.lineHeight.toPx()
                else -> style.lineHeight.value * style.fontSize.toPx()
            }
        }
    androidx.compose.material3.Text(
        math.text,
        style = if (math.tallestPx > lineHeightPx) style.copy(lineHeight = androidx.compose.ui.unit.TextUnit.Unspecified) else style,
        color = color,
        modifier = (if (textAlign != null) modifier.fillMaxWidth() else modifier),
        textAlign = textAlign,
        inlineContent = math.inlineContent,
    )
}
