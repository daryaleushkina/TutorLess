package dev.greprepapp.app.feature.math

import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Typeface
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import kotlin.math.max

/*
 * Вёрстка формул (#23, вид как на вебе — решение Даши 06.12.2026): дробь в два этажа на оси, корень со знаком на
 * высоту выражения, степень и индекс от бокса основания, модуль и черта на всю высоту. Размеры — доли кегля (em),
 * как на вебе (apps/web/src/math/Math.module.css): формула растёт вместе с текстом и режимом «Крупнее».
 */

/**
 * Бокс формулы: ширина, высота над и под базовой линией и рисование от левого края на базовой линии.
 *
 * ascent и descent — по строке шрифта: столько места бокс занимает в строке. tallAscent и tallDescent — высота и глубина
 * только высоких частей (дробь, корень, черта, модуль, вложенная степень), от них считается показатель степени. Буквы,
 * цифры, знаки и скобки высоты не дают: поля строки шрифта над «x» и «)» подняли бы показатель выше, чем на вебе, где
 * подъём над ними один и тот же (#59).
 *
 * inkAscent и inkDescent — докуда бокс рисует, как на Apple: буква, цифра и знак — по контуру глифа, рамка (дробь,
 * корень, модуль, черта, растянутые скобки) — по своему боксу целиком, показатель и индекс — своей краской от своего
 * подъёма. От этой меры считаются черта корня (#61) и интервал между строками в растянутых скобках (#62); пустые поля
 * шрифта над буквой там держит строка шрифта. Поле шрифта показателя для этого не годится: над цифрой оно поднимало
 * черту на 0,11 кегля выше, чем у корня без показателя, а над показателем у рамки ((3/2)², |x|², x₁²) — ещё на 0,26
 * выше, чем на Apple и вебе (у .tall > .sup там margin-top −0.19em, строку он не поднимает). В tallAscent показатель
 * буквы входит строкой шрифта целиком — внешний показатель (x²)³ встаёт над внутренним.
 */
internal class MathBoxLayout(
    val width: Float,
    val ascent: Float,
    val descent: Float,
    val tallAscent: Float,
    val tallDescent: Float,
    val inkAscent: Float,
    val inkDescent: Float,
    val draw: DrawScope.(x: Float, baseline: Float) -> Unit,
)

private val BINARY = setOf("+", "−", "×", "÷", "·", "±", "=", "≠", "<", ">", "≤", "≥", "≈", "≅", "∼", "∥", "⊥")
private val BREAKABLE = BINARY + ","
private val POSTFIX = setOf(")", "]", "}", "!", "%", "°", "′")
private const val GREEK = "πθαβ"

/**
 * «+» и «−» в начале строки или сразу после другого знака — знак числа, а не операция: без отступов, как на вебе, и
 * без переноса после него — минус не должен остаться на одной строке, а число на другой.
 */
internal fun isUnarySign(
    items: List<MathNode>,
    index: Int,
): Boolean {
    val item = items[index] as? MathLeaf ?: return false
    if (item.k != "op" || (item.t != "+" && item.t != "−")) return false
    val prev = items.getOrNull(index - 1)
    return prev == null || (prev is MathLeaf && prev.k == "op" && prev.t !in POSTFIX)
}

private val CLOSING = mapOf("(" to ")", "[" to "]")

/** Знак, которым кончается член строки: сама скобка или скобка-основание степени — «\right)^3». */
private fun closingSign(item: MathNode): String? {
    if (item is MathLeaf) return item.t.takeIf { item.k == "op" }
    item as MathBox
    if (item.k !in setOf("sup", "sub", "subsup")) return null
    val base = item.c[0]
    val leaf = if (base is MathBox && base.k == "row" && base.c.size == 1) base.c[0] else base
    return (leaf as? MathLeaf)?.takeIf { it.k == "op" }?.t
}

/**
 * Высокое — дробь где угодно, кроме показателей и индексов: под корнем, в модуле, в основании степени. Дробь в
 * показателе группу снаружи не растягивает; внутри самого показателя скобки вокруг неё растягиваются — в его кегле.
 */
private fun tall(node: MathNode): Boolean =
    node is MathBox &&
        when (node.k) {
            "frac" -> true
            "row", "sqrt", "abs", "over" -> node.c.any(::tall)
            "root" -> tall(node.c[1])
            "sup", "sub", "subsup" -> tall(node.c[0])
            else -> false
        }

/**
 * Где кончаются скобки, растянутые на высоту дроби (#54, как на вебе): индекс парной закрывающей, если внутри есть
 * дробь. Иначе null, и скобки остаются знаками шрифта. Такая группа — одно место в тексте: строка формулы внутри неё не
 * делится, а длинная группа переносится внутри своих скобок (#62).
 */
internal fun stretchedEnd(
    items: List<MathNode>,
    start: Int,
): Int? {
    val first = (items[start] as? MathLeaf)?.takeIf { it.k == "op" }?.t
    if (first == null || first !in CLOSING) return null
    // Скобки разного вида считаются вместе: у полуоткрытых промежутков «(½, 1] или [2, 3)» первая «(» не пара «)».
    val open = ArrayDeque<String>()
    for (index in start until items.size) {
        val item = items[index]
        val sign = closingSign(item)
        if (item is MathLeaf && item.k == "op" && item.t in CLOSING) {
            open.addLast(item.t)
        } else if (sign != null && sign in CLOSING.values) {
            if (CLOSING[open.removeLast()] != sign) return null
            if (open.isEmpty()) return index.takeIf { items.subList(start + 1, index).any(::tall) }
        }
    }
    return null
}

/**
 * Части строки для переноса: граница — после знака операции или запятой, но не после знака числа и не внутри скобок,
 * растянутых на высоту дроби. Так делятся и верхняя строка формулы в тексте (MathText), и строки внутри растянутых
 * скобок (#62) — переносы в обоих местах одни, как <wbr> после .bin и .comma на вебе.
 */
internal fun breakPieces(items: List<MathNode>): List<List<MathNode>> {
    val out = mutableListOf<MutableList<MathNode>>(mutableListOf())
    var stretchedUntil = -1
    items.forEachIndexed { index, item ->
        out.last() += item
        if (index > stretchedUntil) stretchedEnd(items, index)?.let { stretchedUntil = it }
        val op = (item as? MathLeaf)?.takeIf { it.k == "op" }?.t
        if (op != null && op in BREAKABLE && !isUnarySign(items, index) && index > 0 && index < items.size - 1 && index >= stretchedUntil) {
            out += mutableListOf<MathNode>()
        }
    }
    return out.filter { it.isNotEmpty() }
}

/**
 * Бокс, уменьшенный целиком преобразованием холста: ширина ровно в factor раз меньше. Повторная вёрстка в мелком
 * кегле её не гарантирует — ширины букв округляются, а линия дроби не тоньше пикселя.
 */
internal fun MathBoxLayout.scaledBy(factor: Float): MathBoxLayout {
    val original = this
    return MathBoxLayout(
        width * factor,
        ascent * factor,
        descent * factor,
        tallAscent * factor,
        tallDescent * factor,
        inkAscent * factor,
        inkDescent * factor,
    ) { x, baseline ->
        withTransform({ scale(factor, factor, Offset(x, baseline)) }) { original.draw(this, x, baseline) }
    }
}

/** Рамка — дробь, корень, модуль, черта, скобки: высокая часть, и строку она раздвигает вся. */
private fun frame(
    width: Float,
    ascent: Float,
    descent: Float,
    tallDescent: Float = descent,
    draw: DrawScope.(x: Float, baseline: Float) -> Unit,
) = MathBoxLayout(width, ascent, descent, ascent, tallDescent, ascent, descent, draw)

// Доли кегля — те же, что в apps/web/src/math/Math.module.css; в скобках — класс или свойство стиля веба.
private const val FRACTION_SCALE = 0.92f // .frac
private const val NESTED_FRACTION_SCALE = 0.86f // .frac .frac
private const val SCRIPT_SCALE = 0.7f // .sup, .sub
private const val INDEX_SCALE = 0.6f // .rootIndex
private const val AXIS = 0.25f // математическая ось: середина знаков «+» и «=», по ней — черта дроби
private const val RULE = 0.06f // --rule
private const val BINARY_PAD = 0.22f // .bin
private const val BINARY_PAD_SCRIPT = 0.08f // .sup .bin: в показателях знаки теснее
private const val COMMA_PAD = 0.2f // .comma
private const val FRACTION_PAD = 0.18f // .fracNum, .fracDen
private const val FRACTION_GAP = 0.1f // от черты до числителя и знаменателя
private const val FRACTION_MARGIN = 0.12f // .frac
private const val RADICAL_SIGN = 0.62f // .radicalSign
private const val RADICAND_PAD_TOP = 0.1f // .radicand
private const val RADICAND_PAD_LEFT = 0.06f
private const val RADICAND_PAD_RIGHT = 0.12f
private const val RADICAL_STROKE = 1.2f // знак корня чуть толще линии над выражением
private const val INDEX_TUCK = 0.3f // показатель корня заходит на знак
private const val INDEX_HEIGHT = 0.55f // низ показателя корня — на этой доле высоты знака
private const val SUP_RAISE_MIN = 0.42f
private const val SUP_RAISE_TOP = 0.55f // доля показателя, что выше верха основания
private const val SUP_CLEARANCE = 0.3f // низ показателя — не ниже середины строчных букв
private const val SUB_LOWER_MIN = 0.22f
private const val SUB_LOWER_BOTTOM = 0.2f
private const val SCRIPTS_CLEARANCE = 0.08f // между показателем и индексом
private const val SCRIPT_GAP = 0.04f // .id: от основания до показателя
private const val OVERLINE_GAP = 0.06f // .over
private const val ABS_PAD = 0.16f // .abs
private const val ABS_MARGIN = 0.08f // .abs
private const val BRACKET = 0.34f // .bracket
private const val FENCED_PAD = 0.05f // .fenced
private const val FENCE_LINE = 1.15f // .fence: line-height строк внутри растянутых скобок

// Растянутые скобки — те же контуры, что на вебе (viewBox 10 × 40, Formula.tsx): штрих толще в середине, концы тоньше.
// Круглая — наружная и внутренняя кубические кривые, квадратная — многоугольник.
private val ROUND_BRACKETS =
    mapOf(
        "(" to floatArrayOf(9.2f, 0.6f, 2.4f, 8.4f, 2.4f, 31.6f, 9.2f, 39.4f, 9.8f, 38.9f, 5.6f, 31f, 5.6f, 9f, 9.8f, 1.1f),
        ")" to floatArrayOf(0.8f, 0.6f, 7.6f, 8.4f, 7.6f, 31.6f, 0.8f, 39.4f, 0.2f, 38.9f, 4.4f, 31f, 4.4f, 9f, 0.2f, 1.1f),
    )
private val SQUARE_BRACKETS =
    mapOf(
        "[" to floatArrayOf(8.6f, 0.4f, 3.2f, 0.4f, 3.2f, 39.6f, 8.6f, 39.6f, 8.6f, 38.5f, 5.4f, 38.5f, 5.4f, 1.5f, 8.6f, 1.5f),
        "]" to floatArrayOf(1.4f, 0.4f, 6.8f, 0.4f, 6.8f, 39.6f, 1.4f, 39.6f, 1.4f, 38.5f, 4.6f, 38.5f, 4.6f, 1.5f, 1.4f, 1.5f),
    )

/** Контур скобки в прямоугольнике: point переводит точку viewBox 10 × 40 в пиксели. */
private fun bracketPath(
    sign: String,
    point: (Float, Float) -> Offset,
): Path =
    Path().apply {
        val round = ROUND_BRACKETS[sign]
        val v = round ?: SQUARE_BRACKETS.getValue(sign)
        point(v[0], v[1]).let { moveTo(it.x, it.y) }
        if (round == null) {
            for (i in 2 until v.size step 2) point(v[i], v[i + 1]).let { lineTo(it.x, it.y) }
        } else {
            for (from in intArrayOf(2, 10)) {
                val (a, b, c) = Triple(point(v[from], v[from + 1]), point(v[from + 2], v[from + 3]), point(v[from + 4], v[from + 5]))
                cubicTo(a.x, a.y, b.x, b.y, c.x, c.y)
                if (from == 2) point(v[8], v[9]).let { lineTo(it.x, it.y) }
            }
        }
        close()
    }

/**
 * Подъём показателя: над буквой, цифрой и скобкой — доля кегля, как на вебе (решение Даши 06.12.2026: веб — образец
 * формул; #59); над дробью, корнем, чертой и степенью — от их верха. Дробь в показателе (27^{2/3}) стоит над серединой
 * строчных букв основания; хвосты букв и скобок показателя, как и на вебе, могут опускаться ниже.
 */
private fun supRaise(
    base: MathBoxLayout,
    up: MathBoxLayout,
    em: Float,
): Float = maxOf(SUP_RAISE_MIN * em, base.tallAscent - SUP_RAISE_TOP * up.ascent, up.tallDescent + SUP_CLEARANCE * em)

/**
 * Где стоит часть формулы — как классы-предки на вебе: в показателе или индексе знаки теснее
 * (`:is(.sup, .sub, .rootIndex) .bin`), дробь внутри дроби мельче (`.frac .frac`). По кеглю это не угадать: третий
 * уровень дроби (0,92³ ≈ 0,78) мельче порога и получил бы тесные знаки показателя.
 */
internal data class MathPlace(
    val script: Boolean = false,
    val fraction: Boolean = false,
)

internal class MathLayouter(
    private val measurer: TextMeasurer,
    private val style: TextStyle,
    private val family: FontFamily,
    private val emPx: Float,
    private val color: Color,
    private val minRulePx: Float,
    // Шрифты Compose: по ним краска листа меряется тем же начертанием, каким он нарисован (ink).
    private val fonts: FontFamily.Resolver,
) {
    private fun em(scale: Float) = emPx * scale

    private fun rule(scale: Float) = max(minRulePx, RULE * em(scale))

    private fun leaf(
        text: String,
        italic: Boolean,
        scale: Float,
    ): MathBoxLayout {
        val measured =
            measurer.measure(
                text,
                style.copy(
                    fontSize = style.fontSize * scale,
                    fontFamily = family,
                    fontStyle = if (italic) FontStyle.Italic else FontStyle.Normal,
                    color = color,
                    letterSpacing = 0.sp,
                ),
                softWrap = false,
                maxLines = 1,
            )
        val ascent = measured.firstBaseline
        val descent = measured.size.height - ascent
        val (inkAscent, inkDescent) = ink(text, measured, italic) ?: (ascent to descent)
        // Лист — буквы одной строки: высоких частей у него нет.
        return MathBoxLayout(measured.size.width.toFloat(), ascent, descent, 0f, 0f, inkAscent, inkDescent) { x, baseline ->
            drawText(measured, topLeft = Offset(x, baseline - ascent))
        }
    }

    private val inkPaint = Paint()
    private val inkBounds = Rect()

    /**
     * Краска листа над базовой линией и под ней — рамка контуров глифов тем же шрифтом и кеглем в пикселях, что у
     * measured: Typeface — от шрифтов Compose, размер — из layoutInput (при нелинейном системном масштабе он не равен
     * кеглю, умноженному на долю). Рамка целочисленная и округлена наружу — не меньше краски. У пробела контура нет —
     * краска нулевая. Шрифт не нашёлся или рамка пустая у текста со знаками — null, и краска — по строке шрифта: черта
     * корня и шаг строк в скобках тогда выше, но ничего не режут и ни на что не налезают (так же на Apple).
     */
    private fun ink(
        text: String,
        measured: TextLayoutResult,
        italic: Boolean,
    ): Pair<Float, Float>? {
        if (text.isBlank()) return 0f to 0f
        val input = measured.layoutInput
        val style = if (italic) FontStyle.Italic else FontStyle.Normal
        val typeface = fonts.resolve(family, input.style.fontWeight ?: FontWeight.Normal, style).value as? Typeface ?: return null
        inkPaint.typeface = typeface
        inkPaint.textSize = with(input.density) { input.style.fontSize.toPx() }
        inkPaint.getTextBounds(text, 0, text.length, inkBounds)
        if (inkBounds.isEmpty) return null
        return -inkBounds.top.toFloat() to inkBounds.bottom.toFloat()
    }

    // Строка шрифта в кегле scale — подъём и спуск, одни у любого листа: у прямого и курсивного Source Serif 4 они равны.
    private val fontLines = HashMap<Float, MathBoxLayout>()

    private fun fontLine(scale: Float) = fontLines.getOrPut(scale) { leaf("0", italic = false, scale = scale) }

    private fun padded(
        box: MathBoxLayout,
        left: Float,
        right: Float,
    ) = MathBoxLayout(
        box.width + left + right,
        box.ascent,
        box.descent,
        box.tallAscent,
        box.tallDescent,
        box.inkAscent,
        box.inkDescent,
    ) { x, baseline ->
        box.draw(this, x + left, baseline)
    }

    private fun hstack(boxes: List<MathBoxLayout>): MathBoxLayout {
        val ascent = boxes.maxOfOrNull { it.ascent } ?: 0f
        val descent = boxes.maxOfOrNull { it.descent } ?: 0f
        val tallAscent = boxes.maxOfOrNull { it.tallAscent } ?: 0f
        val tallDescent = boxes.maxOfOrNull { it.tallDescent } ?: 0f
        val inkAscent = boxes.maxOfOrNull { it.inkAscent } ?: 0f
        val inkDescent = boxes.maxOfOrNull { it.inkDescent } ?: 0f
        val width = boxes.sumOf { it.width.toDouble() }.toFloat()
        return MathBoxLayout(width, ascent, descent, tallAscent, tallDescent, inkAscent, inkDescent) { x, baseline ->
            var at = x
            for (box in boxes) {
                box.draw(this, at, baseline)
                at += box.width
            }
        }
    }

    fun layout(
        node: MathNode,
        scale: Float = 1f,
        place: MathPlace = MathPlace(),
    ): MathBoxLayout =
        when (node) {
            is MathLeaf -> {
                when (node.k) {
                    "id" -> leaf(node.t, italic = node.t[0] !in GREEK, scale = scale)

                    "num" -> leaf(numberText(node.t), italic = false, scale = scale)

                    // \text{…} с переводом строки рисуется одной строкой, как на вебе: иначе вторая строка пропала бы.
                    "text" -> leaf(node.t.replace(Regex("\\s+"), " "), italic = false, scale = scale)

                    else -> leaf(node.t, italic = false, scale = scale)
                }
            }

            is MathBox -> {
                when (node.k) {
                    "row" -> row(node.c, scale, place)
                    "frac" -> fraction(node.c[0], node.c[1], scale, place)
                    "sqrt" -> radical(layout(node.c[0], scale, place), scale)
                    "root" -> root(node.c[0], node.c[1], scale, place)
                    "sup" -> scripted(node.c[0], sup = node.c[1], sub = null, scale = scale, place = place)
                    "sub" -> scripted(node.c[0], sup = null, sub = node.c[1], scale = scale, place = place)
                    "subsup" -> scripted(node.c[0], sup = node.c[2], sub = node.c[1], scale = scale, place = place)
                    "over" -> overline(layout(node.c[0], scale, place), scale)
                    "abs" -> absolute(layout(node.c[0], scale, place), scale)
                    else -> error("unknown node ${node.k}")
                }
            }
        }

    /** Строка; перенос внутри формулы делает MathText, разбивая верхнюю строку на куски после знаков. */
    fun row(
        items: List<MathNode>,
        scale: Float,
        place: MathPlace = MathPlace(),
    ): MathBoxLayout = hstack(slots(items, scale, place).map { it.box })

    /**
     * Строка, где есть скобки, растянутые на высоту дроби (#62, решение Даши 07.12.2026: как .fence и .fenced на вебе):
     * группа шире maxWidth переносится внутри своих скобок до этой ширины. Группа уже колонки не переносится, даже если
     * строка с её соседями шире («2(x/3 − 1) =» или две группы подряд без знака): на вебе .fence — строчный бокс с
     * max-width 100 %, «(x/3 −» не отрывается от «1)», и строку уменьшает fit, как прежде (#64; так же на Apple). align —
     * где строки группы короче самой длинной, как text-align у ячейки: 0 — слева, 0,5 — по центру (величины QC), 1 —
     * справа. null — переносить нечего.
     */
    fun wrapped(
        items: List<MathNode>,
        scale: Float,
        maxWidth: Float,
        align: Float = 0f,
        place: MathPlace = MathPlace(),
    ): MathBoxLayout? {
        val slots = slots(items, scale, place)
        var wrapped = false
        for (slot in slots) {
            if (slot.box.width <= maxWidth) continue
            slot.box = slot.wrap?.invoke(maxWidth, align) ?: continue
            wrapped = true
        }
        return if (wrapped) hstack(slots.map { it.box }) else null
    }

    /**
     * Член строки: бокс, а у группы в растянутых скобках — ещё её вёрстка с переносом в колонку заданной ширины (#62) со
     * строками на доле align.
     */
    private class Slot(
        var box: MathBoxLayout,
        val wrap: ((width: Float, align: Float) -> MathBoxLayout?)? = null,
    )

    private fun slots(
        items: List<MathNode>,
        scale: Float,
        place: MathPlace,
    ): List<Slot> {
        // В показателе, индексе и показателе корня знаки теснее, как в печатном наборе.
        val binaryPad = em(scale) * if (place.script) BINARY_PAD_SCRIPT else BINARY_PAD
        val slots = mutableListOf<Slot>()
        var index = 0
        while (index < items.size) {
            val item = items[index]
            val end = stretchedEnd(items, index)
            if (end != null) {
                slots += group((item as MathLeaf).t, items.subList(index + 1, end), items[end], scale, place)
                index = end + 1
                continue
            }
            val box = layout(item, scale, place)
            val op = (item as? MathLeaf)?.takeIf { it.k == "op" }?.t
            slots +=
                Slot(
                    when {
                        op != null && op in BINARY && !isUnarySign(items, index) -> padded(box, binaryPad, binaryPad)
                        op == "," -> padded(box, 0f, COMMA_PAD * em(scale))
                        else -> box
                    },
                )
            index++
        }
        return slots
    }

    /** Скобки вокруг дроби — во всю высоту содержимого; степень после «)» — над всей группой, как над дробью. */
    private fun group(
        open: String,
        inner: List<MathNode>,
        last: MathNode,
        scale: Float,
        place: MathPlace,
    ): Slot {
        fun laid(
            lines: List<MathBoxLayout>,
            align: Float = 0f,
        ): MathBoxLayout {
            val fence = fence(open, CLOSING.getValue(open), lines, scale, align)
            return if (last is MathLeaf) fence else scriptedOn(fence, last as MathBox, scale, place)
        }
        // Куски тела между переносами верстаются один раз: группа в строку и строки переноса — те же куски подряд, ширина
        // строки — сумма их ширин. Знак в начале куска и в строке стоит после знака операции — он и там знак числа, — а
        // скобки, растянутые на высоту дроби, границу куска не пересекают, так что сумма точна.
        val pieces = breakPieces(inner).map { row(it, scale, place) }
        val body = hstack(pieces)
        val whole = laid(listOf(body))
        if (pieces.size < 2) return Slot(whole)
        return Slot(whole) { width, align ->
            // Скобки, поля и показатель от переноса не меняются: строкам остаётся колонка без них.
            lines(pieces, width - (whole.width - body.width)).takeIf { it.size > 1 }?.let { laid(it, align) }
        }
    }

    /**
     * Строки группы: куски подряд, пока помещаются в available, — по сумме ширин, без новой вёрстки. Кусок шире available
     * встаёт на свою строку, и всю строку формулы fit всё равно уменьшит до колонки — по нему; поэтому строки набираются до
     * его ширины: уменьшение то же, а строк меньше (как на Apple).
     */
    private fun lines(
        pieces: List<MathBoxLayout>,
        available: Float,
    ): List<MathBoxLayout> {
        val limit = max(available, pieces.maxOf { it.width })
        val out = mutableListOf<MathBoxLayout>()
        var line = mutableListOf<MathBoxLayout>()
        var width = 0f
        for (piece in pieces) {
            if (line.isNotEmpty() && width + piece.width > limit) {
                out += hstack(line)
                line = mutableListOf()
                width = 0f
            }
            line += piece
            width += piece.width
        }
        out += hstack(line)
        return out
    }

    private fun fraction(
        numerator: MathNode,
        denominator: MathNode,
        scale: Float,
        place: MathPlace,
    ): MathBoxLayout {
        val inner = scale * if (place.fraction) NESTED_FRACTION_SCALE else FRACTION_SCALE
        val nested = place.copy(fraction = true)
        val num = layout(numerator, inner, nested)
        val den = layout(denominator, inner, nested)
        val em = em(scale)
        val rule = rule(scale)
        val pad = FRACTION_PAD * em(inner)
        val gap = FRACTION_GAP * em
        val margin = FRACTION_MARGIN * em
        val axis = AXIS * em
        val barWidth = max(num.width, den.width) + 2 * pad
        val ascent = axis + rule / 2 + gap + num.descent + num.ascent
        val descent = -axis + rule / 2 + gap + den.ascent + den.descent
        return frame(barWidth + 2 * margin, ascent, descent) { x, baseline ->
            val left = x + margin
            val bar = baseline - axis
            num.draw(this, left + (barWidth - num.width) / 2, bar - rule / 2 - gap - num.descent)
            drawRect(color, topLeft = Offset(left, bar - rule / 2), size = Size(barWidth, rule))
            den.draw(this, left + (barWidth - den.width) / 2, bar + rule / 2 + gap + den.ascent)
        }
    }

    private fun radical(
        body: MathBoxLayout,
        scale: Float,
    ): MathBoxLayout {
        val em = em(scale)
        val rule = rule(scale)
        val sign = RADICAL_SIGN * em
        val padTop = RADICAND_PAD_TOP * em
        val padLeft = RADICAND_PAD_LEFT * em
        val padRight = RADICAND_PAD_RIGHT * em
        // Черта — над строкой шрифта выражения или над его краской выше неё (#61, решение Даши 07.12.2026, вариант «А»,
        // как на вебе: у .sup line-height 0, и строки текста с корнем ровные). Мера — не ascent выражения: в нём
        // показатель x² строкой шрифта, 0,42 + 0,7 · 1,04 ≈ 1,14 кегля против 1,04 у строки, и черта √(x²+y²) вставала
        // выше, чем у √(x+y). Краска «2» — 0,42 + 0,7 · 0,66 ≈ 0,88 кегля, под чертой с зазором около 0,27 кегля. Рамки в
        // выражении и в показателях (дробь, корень) поднимают черту на весь свой бокс, показатель над рамкой — на свою
        // краску, с зазором в поле над выражением, 0,1 кегля, как на Apple.
        val ascent = max(fontLine(scale).ascent, body.inkAscent) + padTop + rule
        val width = sign + padLeft + body.width + padRight
        // Знак корня тянется на всю высоту бокса, вниз — до низа выражения. Верх бокса — черта: от неё встаёт внешняя
        // степень √(x²)³, выше внутренней «2».
        return frame(width, ascent, body.descent) { x, baseline ->
            val top = baseline - ascent
            val height = ascent + body.descent
            // Тот же знак, что на вебе (viewBox 10 × 20), растянутый на высоту выражения.
            val path =
                Path().apply {
                    fun point(
                        px: Float,
                        py: Float,
                    ) = Offset(x + px * sign / 10f, top + py * height / 20f)
                    point(0.5f, 11.5f).let { moveTo(it.x, it.y) }
                    point(2.6f, 10.4f).let { lineTo(it.x, it.y) }
                    point(5f, 18.6f).let { lineTo(it.x, it.y) }
                    point(9.6f, 0.6f).let { lineTo(it.x, it.y) }
                    point(10f, 0.6f).let { lineTo(it.x, it.y) }
                }
            drawPath(path, color, style = Stroke(width = rule * RADICAL_STROKE))
            drawRect(color, topLeft = Offset(x + sign, top), size = Size(width - sign, rule))
            body.draw(this, x + sign + padLeft, baseline)
        }
    }

    private fun root(
        indexNode: MathNode,
        bodyNode: MathNode,
        scale: Float,
        place: MathPlace,
    ): MathBoxLayout {
        val index = layout(indexNode, scale * INDEX_SCALE, place.copy(script = true))
        val radical = radical(layout(bodyNode, scale, place), scale)
        val shift = max(0f, index.width - INDEX_TUCK * em(scale))
        // Низ показателя — чуть выше середины знака, как в печатном наборе.
        val indexBaseline = radical.descent - INDEX_HEIGHT * (radical.ascent + radical.descent) - index.descent
        val ascent = max(radical.ascent, -indexBaseline + index.ascent)
        return frame(shift + radical.width, ascent, radical.descent, radical.tallDescent) { x, baseline ->
            index.draw(this, x, baseline + indexBaseline)
            radical.draw(this, x + shift, baseline)
        }
    }

    // Скобки на высоту содержимого (#54): бокс скобок — высокая часть, от его верха считается степень. Строк внутри может
    // быть несколько (#62): скобки — на высоту всех.
    private fun fence(
        open: String,
        close: String,
        lines: List<MathBoxLayout>,
        scale: Float,
        align: Float = 0f,
    ): MathBoxLayout {
        val em = em(scale)
        val bracket = BRACKET * em
        val pad = FENCED_PAD * em
        val body = lines.singleOrNull() ?: stacked(lines, scale, align)
        val width = 2 * bracket + 2 * pad + body.width
        return frame(width, body.ascent, body.descent) { x, baseline ->
            val top = baseline - body.ascent
            val height = body.ascent + body.descent
            for ((sign, left) in listOf(open to x, close to x + width - bracket)) {
                drawPath(bracketPath(sign) { px, py -> Offset(left + px * bracket / 10f, top + py * height / 40f) }, color)
            }
            body.draw(this, x + bracket + pad, baseline)
        }
    }

    /**
     * Строки внутри растянутых скобок (#62), как .fenced на вебе: базовая линия — у первой строки, как у flex-элемента;
     * строки — с интервалом line-height 1,15 у .fence: у каждой строки распорка в 1,15 кегля вокруг базовой линии, а дальше
     * её раздвигает только краска (inkAscent, как на Apple): рамки (дроби) — на всю свою высоту, буквы и показатели — по
     * контуру. Показатель над буквой в распорку помещается и шаг не растит, и ничто не налезает на соседнюю строку. Верх
     * первой строки и низ последней — по их боксам, как у группы в одну строку.
     *
     * Строки выравниваются по ячейке, как text-align, который .fenced наследует на вебе (и align на Apple): align — доля
     * разницы с самой широкой строкой слева от строки: 0 — от левого края, 0,5 — по центру (величины QC), 1 — справа.
     */
    private fun stacked(
        lines: List<MathBoxLayout>,
        scale: Float,
        align: Float,
    ): MathBoxLayout {
        val font = fontLine(scale)
        // Поля строки поровну над буквами и под ними, как в CSS; у Source Serif 4 они отрицательные — строка шрифта 1,37.
        val leading = (FENCE_LINE * em(scale) - font.ascent - font.descent) / 2
        val strutAscent = font.ascent + leading
        val strutDescent = font.descent + leading
        val baselines = mutableListOf(0f)
        for (index in 1 until lines.size) {
            val above = lines[index - 1]
            baselines += baselines.last() + max(strutDescent, above.inkDescent) + max(strutAscent, lines[index].inkAscent)
        }
        val ascent = lines.first().ascent
        val descent = baselines.last() + lines.last().descent
        val width = lines.maxOf { it.width }
        return frame(width, ascent, descent) { x, baseline ->
            lines.forEachIndexed { index, line ->
                line.draw(this, x + (width - line.width) * align, baseline + baselines[index])
            }
        }
    }

    // Основание из нескольких членов или со своим индексом — в скобках, как на вебе: иначе x²³ читается степенью 23.
    private fun base(
        node: MathNode,
        scale: Float,
        place: MathPlace,
    ): MathBoxLayout {
        if (node is MathBox && node.k == "row" && (node.c.size > 1 || node.c[0].k in setOf("sup", "sub", "subsup"))) {
            return row(listOf(MathLeaf("op", "(")) + node.c + MathLeaf("op", ")"), scale, place)
        }
        return layout(node, scale, place)
    }

    // Показатель и индекс считаются от бокса основания: над дробью или корнем степень поднимается выше (#54).
    private fun scripted(
        baseNode: MathNode,
        sup: MathNode?,
        sub: MathNode?,
        scale: Float,
        place: MathPlace,
    ): MathBoxLayout = scriptedBox(base(baseNode, scale, place), sup, sub, scale, place)

    /** Показатели «\right)^3»: основание — уже свёрстанные растянутые скобки. */
    private fun scriptedOn(
        base: MathBoxLayout,
        node: MathBox,
        scale: Float,
        place: MathPlace,
    ): MathBoxLayout =
        when (node.k) {
            "sup" -> scriptedBox(base, sup = node.c[1], sub = null, scale = scale, place = place)
            "sub" -> scriptedBox(base, sup = null, sub = node.c[1], scale = scale, place = place)
            else -> scriptedBox(base, sup = node.c[2], sub = node.c[1], scale = scale, place = place)
        }

    private fun scriptedBox(
        base: MathBoxLayout,
        sup: MathNode?,
        sub: MathNode?,
        scale: Float,
        place: MathPlace,
    ): MathBoxLayout {
        val em = em(scale)
        val script = place.copy(script = true)
        val up = sup?.let { layout(it, scale * SCRIPT_SCALE, script) }
        val down = sub?.let { layout(it, scale * SCRIPT_SCALE, script) }
        var raise = up?.let { supRaise(base, it, em) } ?: 0f
        val lower = down?.let { max(SUB_LOWER_MIN * em, base.descent - SUB_LOWER_BOTTOM * em) } ?: 0f
        if (up != null && down != null) {
            // Степень и индекс не наползают друг на друга.
            val clash = (-raise + up.descent) - (lower - down.ascent) + SCRIPTS_CLEARANCE * em
            if (clash > 0) raise += clash
        }
        val gapX = SCRIPT_GAP * em
        val scriptsWidth = max(up?.width ?: 0f, down?.width ?: 0f)
        // Высокий индекс (дробь в индексе) может подняться выше основания — бокс включает и его.
        val ascent = maxOf(base.ascent, up?.let { raise + it.ascent } ?: 0f, down?.let { it.ascent - lower } ?: 0f)
        val descent = max(base.descent, down?.let { lower + it.descent } ?: 0f)
        // Показатель и индекс — высокие части целиком: внешний показатель (x²)³ встаёт над внутренним. Основание — только
        // своими высокими частями: у (x₁)² показатель стоит как над буквой.
        val tallAscent = maxOf(base.tallAscent, up?.let { raise + it.ascent } ?: 0f, down?.let { it.ascent - lower } ?: 0f)
        val tallDescent = max(base.tallDescent, down?.let { lower + it.descent } ?: 0f)
        // Краска показателя и индекса — от их подъёма и опускания, как на Apple: «2» в x² ниже строки шрифта основания, и
        // черта корня над x² стоит как над x (#61); показатель над рамкой ((3/2)², |x|²) или в паре с индексом поднимает её
        // на свою краску, а не на строку шрифта; рамка в показателе — на свой бокс целиком.
        val inkAscent =
            maxOf(
                base.inkAscent,
                up?.let { raise + it.inkAscent } ?: base.inkAscent,
                down?.let { it.inkAscent - lower } ?: base.inkAscent,
            )
        val inkDescent =
            maxOf(
                base.inkDescent,
                down?.let { lower + it.inkDescent } ?: base.inkDescent,
                up?.let { it.inkDescent - raise } ?: base.inkDescent,
            )
        val width = base.width + gapX + scriptsWidth
        return MathBoxLayout(width, ascent, descent, tallAscent, tallDescent, inkAscent, inkDescent) { x, baseline ->
            base.draw(this, x, baseline)
            up?.draw(this, x + base.width + gapX, baseline - raise)
            down?.draw(this, x + base.width + gapX, baseline + lower)
        }
    }

    private fun overline(
        body: MathBoxLayout,
        scale: Float,
    ): MathBoxLayout {
        val rule = rule(scale)
        val gap = OVERLINE_GAP * em(scale)
        val ascent = body.ascent + gap + rule
        return frame(body.width, ascent, body.descent, body.tallDescent) { x, baseline ->
            drawRect(color, topLeft = Offset(x, baseline - ascent), size = Size(body.width, rule))
            body.draw(this, x, baseline)
        }
    }

    private fun absolute(
        body: MathBoxLayout,
        scale: Float,
    ): MathBoxLayout {
        val em = em(scale)
        val rule = rule(scale)
        val pad = ABS_PAD * em
        val margin = ABS_MARGIN * em
        val width = 2 * margin + 2 * rule + 2 * pad + body.width
        // Черты модуля — на всю высоту и глубину выражения.
        return frame(width, body.ascent, body.descent) { x, baseline ->
            val top = baseline - body.ascent
            val height = body.ascent + body.descent
            drawRect(color, topLeft = Offset(x + margin, top), size = Size(rule, height))
            body.draw(this, x + margin + rule + pad, baseline)
            drawRect(color, topLeft = Offset(x + width - margin - rule, top), size = Size(rule, height))
        }
    }
}
