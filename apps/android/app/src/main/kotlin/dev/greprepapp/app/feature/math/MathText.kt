package dev.greprepapp.app.feature.math

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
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

/** Куски верхней строки длинной формулы: перенос — только после знака операции или запятой. */
internal fun chunks(tree: MathNode): List<List<MathNode>> {
    val items = (tree as? MathBox)?.takeIf { it.k == "row" }?.c ?: listOf(tree)
    if (plainOf(tree).length <= WHOLE_UP_TO) return listOf(items)
    val out = mutableListOf<MutableList<MathNode>>(mutableListOf())
    items.forEachIndexed { index, item ->
        out.last() += item
        val op = (item as? MathLeaf)?.takeIf { it.k == "op" }?.t
        if (op != null && op in BREAKABLE && index > 0 && index < items.size - 1) out += mutableListOf<MathNode>()
    }
    return out.filter { it.isNotEmpty() }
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
): MathString {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    return remember(text, style, color, english, marks, density) {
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
                                chunks(tree).forEachIndexed { index, items ->
                                    val box = layouter.row(items, 1f)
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
    fallback: (String) -> AnnotatedString = { if (marks) marked(it) else AnnotatedString(it) },
) {
    if (!hasMath(text)) {
        androidx.compose.material3.Text(fallback(text), style = style, color = color, modifier = modifier, textAlign = textAlign)
        return
    }
    val math = rememberMathString(text, style, color, english, marks)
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
        modifier = modifier,
        textAlign = textAlign,
        inlineContent = math.inlineContent,
    )
}
