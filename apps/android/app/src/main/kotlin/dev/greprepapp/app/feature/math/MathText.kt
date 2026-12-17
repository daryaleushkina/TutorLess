package dev.greprepapp.app.feature.math

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFontFamilyResolver
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.isSpecified
import dev.greprepapp.design.Gp
import dev.greprepapp.design.MathFamily
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** Текст поля с формулами: строка для Text и места под формулы. */
class MathString(
    val text: AnnotatedString,
    val inlineContent: Map<String, InlineTextContent>,
    /** Высота самого высокого места под формулу, px: выше межстрочного интервала — абзацу нужен свой интервал. */
    val tallestPx: Float = 0f,
    /** Ширины мест под формулы по порядку, px: по ним тесты сверяют раскладку Text. */
    val placesPx: List<Float> = emptyList(),
    /** Высота букв текста — для маркера выделения (Marker.kt). */
    val marks: MarkMetrics? = null,
)

// Короткая формула («AB = 1») — одно место: переезжает на строку целиком. Длинная делится после знаков, как на вебе.
private const val WHOLE_UP_TO = 16

// Кегль формулы — как на вебе: на 8 % крупнее окружающего текста.
private const val MATH_SIZE = 1.08f

// Между кусками длинной формулы — место переноса (U+200B). Текст для TalkBack у кусков после первого — невидимый
// «не пробел» (U+2060): пробел в конце строки Android не считает в её ширину, и строка по центру уезжала за край.
private const val BREAK = "\u200B"
private const val JOINER = "\u2060"

/** Межстрочный интервал стиля в px; не задан — бесконечность (строка и так растёт по содержимому). */
private fun TextStyle.lineHeightPx(density: androidx.compose.ui.unit.Density): Float =
    with(density) {
        when {
            !lineHeight.isSpecified -> Float.MAX_VALUE
            lineHeight.isSp -> lineHeight.toPx()
            else -> lineHeight.value * fontSize.toPx()
        }
    }

/**
 * Части верхней строки формулы для переноса: граница — после знака операции или запятой, но не после знака числа. Группа
 * в скобках, растянутых на высоту дроби, — одно место: длинная переносится внутри своих скобок (#62).
 */
internal fun pieces(tree: MathNode): List<List<MathNode>> = breakPieces((tree as? MathBox)?.takeIf { it.k == "row" }?.c ?: listOf(tree))

/**
 * Кусок формулы для одного места в тексте и его масштаб (меньше 1 — только если не помещается в колонку). wrapped — в
 * куске группа, перенесённая внутри растянутых скобок: в несколько строк.
 */
internal class Chunk(
    val items: List<MathNode>,
    val box: MathBoxLayout,
    val scale: Float,
    val wrapped: Boolean = false,
)

/**
 * Раскладка по ширине колонки: части собираются обратно, пока помещаются, — короткая формула («AB = 1») остаётся
 * целой и переезжает на строку целиком, длинная переносится после знаков. Часть шире колонки переносится внутри
 * растянутых скобок, если они в ней есть (#62), а что не поместилось и так (длинная дробь в узкой ячейке QC при
 * «Крупнее»), уменьшается до ширины колонки: иначе её обрезал бы край карточки. align — где строки перенесённой группы
 * короче самой длинной: 0 — слева, 0,5 — по центру (величины QC), 1 — справа.
 */
internal fun planChunks(
    tree: MathNode,
    layouter: MathLayouter,
    maxWidthPx: Float,
    align: Float = 0f,
): List<Chunk> {
    val whole = (tree as? MathBox)?.takeIf { it.k == "row" }?.c ?: listOf(tree)
    val wholeBox = layouter.row(whole, 1f)
    if (plainOf(tree).length <= WHOLE_UP_TO && wholeBox.width <= maxWidthPx) return listOf(Chunk(whole, wholeBox, 1f))
    val out = mutableListOf<Chunk>()
    var current = mutableListOf<MathNode>()
    for (piece in pieces(tree)) {
        val joined = current + piece
        if (current.isNotEmpty() && layouter.row(joined, 1f).width > maxWidthPx) {
            out += fit(current, layouter, maxWidthPx, align)
            current = piece.toMutableList()
        } else {
            current = joined.toMutableList()
        }
    }
    if (current.isNotEmpty()) out += fit(current, layouter, maxWidthPx, align)
    return out
}

private fun fit(
    items: List<MathNode>,
    layouter: MathLayouter,
    maxWidthPx: Float,
    align: Float,
): Chunk {
    val box = layouter.row(items, 1f)
    if (box.width <= maxWidthPx) return Chunk(items, box, 1f)
    // Как на вебе (.fenced переносит строки): группа в растянутых скобках шире колонки переносится внутри них и сохраняет
    // кегль (#62, решение Даши 07.12.2026). Уменьшается то, что шире колонки и после переноса, — уже перенесённое: оно
    // уже, и кегль выходит крупнее; группа уже колонки не переносится, и кусок с ней уменьшается целиком (#64).
    val wrapped = layouter.wrapped(items, 1f, maxWidthPx, align)
    val laid = wrapped ?: box
    if (laid.width <= maxWidthPx) return Chunk(items, laid, 1f, wrapped != null)
    val scale = maxWidthPx / laid.width
    return Chunk(items, laid.scaledBy(scale), scale, wrapped != null)
}

/**
 * Сдвиг рисунка шириной drawn на доле align места шириной room — до пикселя там, куда Text поставил бы строку той же
 * ширины (Layout.getLineStartPos): ширина строки — целые пиксели, у строки по центру — чётные, и отступ целый. Дробный
 * сдвиг сместил бы рисунок на доли пикселя и сгладил бы его иначе.
 */
internal fun alignedShift(
    room: Float,
    drawn: Float,
    align: Float,
): Float {
    val line = drawn.toInt()
    return when (align) {
        0f -> 0f
        0.5f -> ((room.toInt() - (line and 1.inv())) / 2).toFloat()
        else -> floor((room.toInt() - line) * align)
    }
}

/** Текст без формул или с битой записью — как набран; в разборе — с выделением *…* (маркер рисует Marker.kt). */
private fun plainOrMarked(
    text: String,
    marks: Boolean,
): AnnotatedString = if (marks) marked(text) else AnnotatedString(text)

/**
 * Текст с формулами \( … \) для Text: каждая формула — место нужного размера на базовой линии строки, TalkBack читает её
 * озвучку (alternateText). marks — разметка разборов: *слово* маркером (marked). Битая разметка показывается как есть.
 * align — где строки длинной группы в растянутых скобках короче самой длинной (#62): 0 — слева, 0,5 — по центру
 * (величины QC), 1 — справа, как выравнивание текста.
 */
@Composable
fun rememberMathString(
    text: String,
    style: TextStyle,
    color: Color,
    english: Boolean,
    marks: Boolean = false,
    maxWidthPx: Float = Float.MAX_VALUE,
    align: Float = 0f,
): MathString {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val fonts = LocalFontFamilyResolver.current
    val highlight = Gp.colors.highlight
    return remember(text, style, color, english, marks, density, maxWidthPx, align, fonts, highlight) {
        // Выделение *…* разбирается раньше формул: оно может обнимать формулу, как на вебе.
        val pieces = if (marks) markedPieces(text) else listOf(text to false)
        val segmented =
            try {
                pieces.map { (piece, marked) -> mathSegments(piece) to marked }
            } catch (_: MathError) {
                return@remember MathString(plainOrMarked(text, marks), emptyMap(), marks = markMetrics(measurer, style))
            }
        val emPx = with(density) { style.fontSize.toPx() } * MATH_SIZE
        val content = mutableMapOf<String, InlineTextContent>()
        val places = mutableListOf<Float>()
        var tallest = 0f
        val lineHeightPx = style.lineHeightPx(density)
        // Середина букв окружающего текста над базовой линией (без интервала): место формулы центрируется по ней.
        val probe = measurer.measure("x", style.copy(lineHeight = androidx.compose.ui.unit.TextUnit.Unspecified))
        val center = probe.firstBaseline - probe.size.height / 2f
        val letters = MarkMetrics(probe.firstBaseline, probe.size.height.toFloat())
        val string =
            buildAnnotatedString {
                segmented.forEach { (segments, marked) ->
                    // Маркер — на весь выделенный кусок вместе с формулами в нём, как <mark> вокруг них на вебе: текст
                    // закрашивает Marker.kt по раскладке строки, формулу — её собственное место (у PlaceholderSpan фона нет).
                    if (marked) pushStringAnnotation(MARK, "")
                    segments.forEachIndexed { position, segment ->
                        when (segment) {
                            is Segment.Text -> {
                                append(segment.text)
                            }

                            is Segment.Math -> {
                                val mathStyle = style.copy(fontSize = style.fontSize * MATH_SIZE)
                                val layouter = MathLayouter(measurer, mathStyle, MathFamily, emPx, color, 1f, fonts)
                                val tree = parseMath(segment.source)
                                val speech = treeSpeech(tree, english)
                                val chunks = planChunks(tree, layouter, maxWidthPx, align)
                                pushStringAnnotation(MATH, "")
                                chunks.forEachIndexed { index, chunk ->
                                    val box = chunk.box
                                    // Место — по середине строки текста; базовая линия формулы — на базовой линии текста,
                                    // поэтому место симметрично и берёт большую из половин.
                                    val (height, baseline) =
                                        if (chunk.wrapped) {
                                            // Группа в несколько строк (#62) стоит в строке текста одна: место ровно её
                                            // высоты, середина группы — на середине строки. С базовой линией по первой
                                            // строке место вышло бы выше группы на всю её глубину — пустая полоса над
                                            // формулой; на вебе строка растёт только вниз.
                                            box.ascent + box.descent to box.ascent
                                        } else {
                                            val needed = max(box.ascent - center, box.descent + center)
                                            // Простая формула — буквы почти того же кегля, что текст: место не выше строки,
                                            // и интервал абзаца не меняется. Дробь, корень, степень занимают свою высоту.
                                            val half = if (chunk.items.all { it is MathLeaf }) min(needed, lineHeightPx / 2) else needed
                                            2 * half to half + center
                                        }
                                    // Перенесённая группа — место во всю колонку: следующий кусок формулы или текст не
                                    // встанет сбоку на середину группы, а начнётся с новой строки. Рисунок — на доле align
                                    // свободного места, ровно там, где Text поставил бы место по ширине группы: по центру
                                    // в величинах QC, иначе от начала.
                                    val width = if (chunk.wrapped) max(box.width, maxWidthPx) else box.width
                                    val shift = alignedShift(width, box.width, align)
                                    tallest = max(tallest, height)
                                    places += width
                                    val id = "math${content.size}"
                                    // Маркер под формулой — во всю её высоту и не ниже букв строки; поле и скругление — только
                                    // если выделение ею начинается или кончается.
                                    val opens = marked && position == 0 && index == 0
                                    val closes = marked && position == segments.lastIndex && index == chunks.lastIndex
                                    content[id] =
                                        with(density) {
                                            InlineTextContent(
                                                Placeholder(width.toSp(), height.toSp(), PlaceholderVerticalAlign.TextCenter),
                                            ) {
                                                Canvas(Modifier.fillMaxSize()) {
                                                    if (marked) {
                                                        drawMark(
                                                            shift,
                                                            min(baseline - letters.ascent, baseline - box.ascent),
                                                            shift + box.width,
                                                            max(baseline - letters.ascent + letters.height, baseline + box.descent),
                                                            opens,
                                                            closes,
                                                            highlight,
                                                        )
                                                    }
                                                    box.draw(this, shift, baseline)
                                                }
                                            }
                                        }
                                    // Озвучка всей формулы — на первом куске; остальные куски чтение экрана пропускает.
                                    if (index > 0) append(BREAK)
                                    appendInlineContent(id, if (index == 0) speech else JOINER)
                                }
                                pop()
                            }
                        }
                    }
                    if (marked) pop()
                }
            }
        MathString(string, content, tallest, places, letters)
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

/**
 * Разметка разборов: *слово* — маркером, как <mark> на вебе (договор Explanation; DESIGN.md, «Маркер»; решение Даши
 * 07.12.2026): фон highlight, цвет текста прежний. Выделенный кусок помечается аннотацией MARK, сам маркер рисует
 * Marker.kt. Курсивом выделение было только у Android — у Onest курсива нет.
 */
internal fun marked(text: String): AnnotatedString =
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
            pushStringAnnotation(MARK, "")
            append(rest.substring(start + 1, end))
            pop()
            rest = rest.substring(end + 1)
        }
    }

/**
 * Text, который рисует формулы \( … \) (#23); без формул — как обычный Text (с разметкой разбора, если marks).
 * Переменные вне \( … \) прямые: курсив одиночных букв для старых заданий убран, когда примеры перевели на запись.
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
    pretty: Boolean = false,
) {
    val tagged = if (tag != null) Modifier.testTag(tag) else Modifier
    // Тире в тренировке не уходит в начало строки (обзор интерфейса #142): пробел перед ним неразрывный.
    val source = if (pretty) remember(text) { noBreakBeforeDash(text) } else text
    if (!hasMath(source)) {
        val string = remember(source, marks) { plainOrMarked(source, marks) }
        if (!pretty) {
            PlainText(string, style, color, textAlign, modifier.then(tagged))
            return
        }
        // Висячее слово видно только по ширине строки — её даёт коробка, как у текста с формулами.
        androidx.compose.foundation.layout.BoxWithConstraints(modifier) {
            val measurer = rememberTextMeasurer()
            val width = constraints.maxWidth
            val bounded = constraints.hasBoundedWidth
            val shown =
                remember(string, style, width, measurer) {
                    if (bounded) {
                        string.withoutOrphan {
                            measurer.measure(
                                it,
                                style,
                                constraints = Constraints(maxWidth = width),
                            )
                        }
                    } else {
                        string
                    }
                }
            PlainText(shown, style, color, textAlign, (if (textAlign != null) Modifier.fillMaxWidth() else Modifier).then(tagged))
        }
        return
    }
    // Ширина колонки нужна раскладке: формула шире неё делится или уменьшается, а не обрезается краем.
    // Коробка без своей семантики: текст формулы склеивается в строку варианта и в узлы TalkBack как обычный Text.
    androidx.compose.foundation.layout.BoxWithConstraints(modifier) {
        MathAwareTextIn(
            source,
            style,
            color,
            english,
            textAlign,
            marks,
            if (constraints.hasBoundedWidth) constraints.maxWidth.toFloat() else Float.MAX_VALUE,
            tagged,
            pretty,
        )
    }
}

/**
 * Текст с разметкой (TC с пропусками, вердикт) с «красивым» переносом (#142): последняя строка — не одно слово. Коробка
 * даёт ширину строки; [textModifier] — на самом Text (тег, описание для диктора), [modifier] — на коробке (размер).
 */
@Composable
internal fun PrettyText(
    text: AnnotatedString,
    style: TextStyle,
    color: Color,
    modifier: Modifier = Modifier,
    textModifier: Modifier = Modifier,
) {
    androidx.compose.foundation.layout.BoxWithConstraints(modifier) {
        val measurer = rememberTextMeasurer()
        val width = constraints.maxWidth
        val bounded = constraints.hasBoundedWidth
        val shown =
            remember(text, style, width, measurer) {
                val source = text.noBreakBeforeDash()
                if (bounded) source.withoutOrphan { measurer.measure(it, style, constraints = Constraints(maxWidth = width)) } else source
            }
        androidx.compose.material3.Text(shown, style = style, color = color, modifier = textModifier)
    }
}

@Composable
private fun PlainText(
    string: AnnotatedString,
    style: TextStyle,
    color: Color,
    textAlign: TextAlign?,
    modifier: Modifier = Modifier,
) {
    val layout = remember { mutableStateOf<TextLayoutResult?>(null) }
    // Маркер — последним в цепочке: рисует в той же системе координат, что и раскладка текста, после полей строки.
    val marker =
        if (string.hasStringAnnotations(MARK, 0, string.length)) {
            Modifier.marker(string, layout, rememberMarkMetrics(style), Gp.colors.highlight)
        } else {
            Modifier
        }
    androidx.compose.material3.Text(
        string,
        style = style,
        color = color,
        modifier = modifier.then(marker),
        textAlign = textAlign,
        onTextLayout = { layout.value = it },
    )
}

/**
 * «Красивый» перенос (#142, решение Даши 16.12.2026): последняя строка абзаца в тренировке — не одно слово, как
 * text-wrap: pretty у веба. LineBreak.Paragraph у Compose висячее слово не убирает (PrettyWrapTest), поэтому пробел перед
 * ним становится неразрывным, и слово уходит вниз вместе с соседним. Длина строки та же — выделения и места формул не
 * сдвигаются. Связка остаётся, только если строк не стало больше и ничего не вышло за край; иначе — исходный текст.
 */
internal fun AnnotatedString.withoutOrphan(measure: (AnnotatedString) -> TextLayoutResult): AnnotatedString {
    val layout = measure(this)
    if (layout.lineCount < 2) return this
    val last = layout.lineCount - 1
    val start = layout.getLineStart(last)
    val tail = text.substring(start, layout.getLineEnd(last)).trim()
    if (tail.isEmpty() || tail.any { it == ' ' || it == NO_BREAK }) return this
    // Пробел внутри места формулы (её озвучки) не годится: место разрезалось бы надвое (внешнее ревью).
    val places = getStringAnnotations(INLINE_CONTENT_TAG, 0, length)
    val previous = layout.getLineStart(last - 1)
    var space = start - 1
    while (space >= previous && (text[space] != ' ' || places.any { space >= it.start && space < it.end })) space--
    if (space < previous) return this
    val whole = this
    val bound =
        buildAnnotatedString {
            append(whole.subSequence(0, space))
            append(NO_BREAK)
            append(whole.subSequence(space + 1, whole.length))
        }
    val check = measure(bound)
    return if (check.lineCount == layout.lineCount && !check.didOverflowWidth) bound else this
}

/**
 * Неразрывный пробел перед тире, отделённым пробелами (обзор интерфейса #142, норма типографики): тире не уходит в начало
 * строки ни при обычном, ни при «красивом» переносе. Каждый пробел заменяется неразрывным той же длины (выделения и места
 * не сдвигаются); формулы \( … \) не трогаются — там исходник TeX; дефис и тире в диапазоне («2–3») — тоже.
 */
internal fun noBreakBeforeDash(text: String): String {
    val out = StringBuilder(text.length)
    var from = 0
    for (formula in MATH_SOURCE.findAll(text)) {
        out.append(spacedDash(text.substring(from, formula.range.first)))
        out.append(formula.value)
        from = formula.range.last + 1
    }
    out.append(spacedDash(text.substring(from)))
    return out.toString()
}

/** То же для текста с разметкой: замена той же длины, выделения и места формул не сдвигаются. */
internal fun AnnotatedString.noBreakBeforeDash(): AnnotatedString {
    val fixed = noBreakBeforeDash(text)
    if (fixed == text) return this
    val whole = this
    return buildAnnotatedString {
        var from = 0
        for (index in fixed.indices) {
            if (fixed[index] == whole.text[index]) continue
            append(whole.subSequence(from, index))
            append(NO_BREAK)
            from = index + 1
        }
        append(whole.subSequence(from, whole.length))
    }
}

private fun spacedDash(text: String) = SPACES_BEFORE_DASH.replace(text) { NO_BREAK.toString().repeat(it.value.length) }

// Формула — от буквального «\(» до «\)»: скобки экранированы, иначе это группа и граница — любые две «\» (внешнее ревью).
private val MATH_SOURCE = Regex("""\\\(.*?\\\)""", RegexOption.DOT_MATCHES_ALL)
private val SPACES_BEFORE_DASH = Regex("""[ \t]+(?=[—–]\s)""")

private const val NO_BREAK = '\u00a0'

// Метка мест встроенного содержимого у BasicText (InlineTextContent.kt, internal): по ней места формул передаются в
// TextMeasurer, и проверка переноса видит ту же раскладку, что и Text с inlineContent (PrettyWrapTest, формулы).
private const val INLINE_CONTENT_TAG = "androidx.compose.foundation.text.inlineContent"

/**
 * Строки длинной группы в растянутых скобках (#62) — по выравниванию текста, как text-align у ячейки на вебе и align на
 * Apple: доля разницы с самой широкой строкой слева от строки. Text берёт параметр выравнивания, а без него — стиль;
 * начало и конец — по направлению текста.
 */
@Composable
internal fun lineAlign(align: TextAlign): Float {
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    return when (align) {
        TextAlign.Center -> 0.5f
        TextAlign.Left -> 0f
        TextAlign.Right -> 1f
        TextAlign.End -> if (rtl) 0f else 1f
        else -> if (rtl) 1f else 0f
    }
}

@Composable
private fun MathAwareTextIn(
    text: String,
    style: TextStyle,
    color: Color,
    english: Boolean,
    textAlign: TextAlign?,
    marks: Boolean,
    maxWidthPx: Float,
    modifier: Modifier = Modifier,
    pretty: Boolean = false,
) {
    val math = rememberMathString(text, style, color, english, marks, maxWidthPx, lineAlign(textAlign ?: style.textAlign))
    // Дробь или корень выше межстрочного интервала: при заданном интервале они налезли бы на соседние строки, поэтому
    // такой абзац переходит на естественный интервал, и строка с формулой растёт по её высоте. Вырастить одну строку
    // при заданном интервале Compose не умеет: LineHeightStyleSpan считает высоту раз на абзац, и Mode.Minimum тоже
    // (#55). Простые формулы место по строке не превышают и интервал не трогают.
    val shown =
        if (math.tallestPx > style.lineHeightPx(LocalDensity.current) + 0.5f) {
            style.copy(lineHeight = androidx.compose.ui.unit.TextUnit.Unspecified)
        } else {
            style
        }
    val measurer = rememberTextMeasurer()
    val string =
        remember(math, shown, maxWidthPx, measurer, pretty) {
            if (!pretty || maxWidthPx == Float.MAX_VALUE) {
                math.text
            } else {
                val places =
                    math.text.getStringAnnotations(INLINE_CONTENT_TAG, 0, math.text.length).mapNotNull { place ->
                        math.inlineContent[place.item]?.let { AnnotatedString.Range(it.placeholder, place.start, place.end) }
                    }
                math.text.withoutOrphan {
                    measurer.measure(it, shown, constraints = Constraints(maxWidth = maxWidthPx.toInt()), placeholders = places)
                }
            }
        }
    val layout = remember { mutableStateOf<TextLayoutResult?>(null) }
    val metrics = math.marks
    val marker =
        if (metrics != null && string.hasStringAnnotations(MARK, 0, string.length)) {
            Modifier.marker(string, layout, metrics, Gp.colors.highlight)
        } else {
            Modifier
        }
    androidx.compose.material3.Text(
        string,
        style = shown,
        color = color,
        modifier = (if (textAlign != null) modifier.fillMaxWidth() else modifier).then(marker),
        textAlign = textAlign,
        inlineContent = math.inlineContent,
        onTextLayout = { layout.value = it },
    )
}
