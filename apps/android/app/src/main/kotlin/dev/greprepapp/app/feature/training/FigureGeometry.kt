package dev.greprepapp.app.feature.training

import android.icu.text.BreakIterator
import dev.greprepapp.api.models.DataFigure
import dev.greprepapp.api.models.DataSeries
import java.math.BigDecimal
import java.math.BigInteger
import java.math.MathContext
import java.math.RoundingMode
import java.util.Locale

/**
 * Геометрия рисунков Data Interpretation — та же, что у веба (`apps/web/src/training/figureGeometry.ts`); случаи общие
 * для трёх клиентов — `api/conformance/figure-geometry.json`. Шкала считается в десятичных целых (BigInteger): шаги
 * 1/2/5 не копят ошибку Double, а пределы оси нормализуются до вычитания, так что даже ±Double.MAX_VALUE даёт конечную
 * шкалу.
 */
internal object FigureGeometry {
    private const val SCALE_INTERVALS = 4L
    private val NICE_STEPS = listOf(1L, 2L, 5L, 10L).map(BigInteger::valueOf)

    /** Ближе к нулю Double не бывает (5e-324): деления мельче слиплись бы в одинаковые нули. */
    private const val MIN_EXPONENT = -324

    /** Пределы договора (`api/openapi.yaml`, DataFigure). */
    const val CATEGORIES_MAX = 100
    const val SERIES_MAX = 20

    /** Шаг подписи по умолчанию — в долях обычной буквы. */
    const val LABEL_LIMIT = 18.0

    class Tick(
        val value: Double,
        val ratio: Double,
    )

    /** Шкала всех рядов сразу: ratio — доля высоты от верха графика, ноль всегда на шкале. */
    class Scale(
        val ticks: List<Tick>,
        private val ratioOf: (Double) -> Double,
    ) {
        fun ratio(value: Double): Double = ratioOf(value)
    }

    /** Десятичная запись числа: coefficient × 10^exponent (кратчайшие цифры, как у JS). */
    private class Decimal(
        val coefficient: BigInteger,
        val exponent: Int,
    )

    private fun decimal(value: Double): Decimal {
        if (value == 0.0) return Decimal(BigInteger.ZERO, 0)
        val (digits, point) = shortest(value)
        val coefficient = BigInteger(digits)
        return Decimal(if (value < 0) coefficient.negate() else coefficient, point - digits.length)
    }

    fun scale(series: List<DataSeries>): Scale {
        val decimals = series.flatMap { it.propertyValues }.map(::decimal)
        val exponent = minOf(decimals.minOfOrNull { it.exponent } ?: 0, 0) - 1

        fun integer(v: Decimal): BigInteger = v.coefficient * BigInteger.TEN.pow(v.exponent - exponent)
        val integers = decimals.map(::integer)
        val low = integers.fold(BigInteger.ZERO) { a, b -> a.min(b) }
        val highest = integers.fold(BigInteger.ZERO) { a, b -> a.max(b) }
        // Одни нули — шкала до единицы.
        val high =
            if (highest.signum() != 0) {
                highest
            } else if (low.signum() == 0) {
                BigInteger.TEN.pow(-exponent)
            } else {
                BigInteger.ZERO
            }
        val range = high - low
        val intervals = BigInteger.valueOf(SCALE_INTERVALS)
        val decade = BigInteger.TEN.pow(maxOf(0, (range / intervals).toString().length - 1))
        var step = NICE_STEPS.first { it * decade * intervals >= range } * decade
        if (exponent < MIN_EXPONENT) step = step.max(BigInteger.valueOf(5) * BigInteger.TEN.pow(MIN_EXPONENT - exponent))
        val bottom = if (low.signum() < 0) -((-low + step - BigInteger.ONE) / step) * step else BigInteger.ZERO
        val top = (high + step - BigInteger.ONE) / step * step
        val normalExponent = maxOf(bottom.abs().toString().length, top.toString().length) - 1 + exponent

        fun normalized(v: BigInteger): Double = "${v}e${exponent - normalExponent}".toDouble()
        val lower = normalized(bottom)
        val upper = normalized(top)
        val ratio = { value: Double -> (upper - normalized(integer(decimal(value)))) / (upper - lower) }
        val ticks = ArrayList<Tick>()
        var tick = bottom
        while (tick <= top) {
            val value = "${tick}e$exponent".toDouble()
            // Край оси может лежать за пределом Double, но не превращается в подпись Infinity.
            if (value.isFinite()) ticks += Tick(value, ratio(value))
            tick += step
        }
        return Scale(ticks, ratio)
    }

    /** Подпись числа — как Number#toString в JS (кратчайшая запись, «1e+30»), минус в начале — «−», без «−0». */
    fun value(value: Double): String = jsNumber(value).let { if (it.startsWith('-')) "−" + it.substring(1) else it }

    private fun jsNumber(value: Double): String {
        if (value == 0.0) return "0"
        val sign = if (value < 0) "-" else ""
        val (digits, n) = shortest(value)
        val k = digits.length
        val text =
            when {
                n in k..21 -> {
                    digits + "0".repeat(n - k)
                }

                n in 1..21 -> {
                    digits.substring(0, n) + "." + digits.substring(n)
                }

                n in -5..0 -> {
                    "0." + "0".repeat(-n) + digits
                }

                else -> {
                    val power = n - 1
                    val mantissa = if (k == 1) digits else digits[0] + "." + digits.substring(1)
                    mantissa + "e" + (if (power < 0) "-" else "+") + kotlin.math.abs(power)
                }
            }
        return sign + text
    }

    /**
     * Кратчайшие цифры, по которым Double читается обратно без потерь, и положение точки n: |value| = 0.digits × 10^n —
     * как Number#toString в JS. На каждой длине p проверяются ближайшее p-значное десятичное и его соседи: у степеней
     * двойки интервал обратного чтения несимметричен, и ближайшее может не читаться, а сосед — читаться (2⁻²⁴, внешнее
     * ревью). Из читающихся выбирается ближайшее к точному значению, при равенстве — с чётной последней цифрой. Не
     * Double.toString: на старых JVM и в ART он иногда даёт лишнюю цифру.
     */
    private fun shortest(value: Double): Pair<String, Int> {
        val magnitude = kotlin.math.abs(value)
        val exact = BigDecimal(magnitude)
        for (precision in 1..17) {
            val nearest = exact.round(MathContext(precision, RoundingMode.HALF_EVEN))
            val unit = BigDecimal.ONE.scaleByPowerOfTen(-nearest.scale())
            val best =
                listOf(nearest, nearest - unit, nearest + unit)
                    .filter { it.signum() > 0 && it.precision() <= precision && it.toString().toDouble() == magnitude }
                    .minWithOrNull(
                        compareBy<BigDecimal> { (it - exact).abs() }.thenBy { it.unscaledValue().testBit(0) },
                    ) ?: continue
            val stripped = best.stripTrailingZeros()
            val digits = stripped.unscaledValue().toString()
            return digits to digits.length - stripped.scale()
        }
        error("No round-trip decimal for $value")
    }

    /** Графемы: составной символ (эмодзи с оттенком, буква с ударением) не рвётся при переносе. */
    private fun graphemes(text: String): List<String> {
        val iterator = BreakIterator.getCharacterInstance(Locale.ENGLISH)
        iterator.setText(text)
        val parts = ArrayList<String>()
        var start = iterator.first()
        var end = iterator.next()
        while (end != BreakIterator.DONE) {
            parts += text.substring(start, end)
            start = end
            end = iterator.next()
        }
        return parts
    }

    private fun graphemeUnits(grapheme: String): Double =
        when {
            grapheme.any { it == 'W' || it == 'M' } || grapheme.codePoints().anyMatch { it > LATIN_END } -> 2.0
            grapheme.any { it in 'A'..'Z' || it == 'm' || it == 'w' } -> 1.5
            else -> 1.0
        }

    /** Консервативная ширина в долях обычной буквы: широкие глифы не налезают на соседнюю категорию. */
    fun labelUnits(label: String): Double = graphemes(label).sumOf(::graphemeUnits)

    /** Переносит и слова, и неразрывные длинные метки, сохраняя весь текст. */
    fun label(
        label: String,
        limit: Double = LABEL_LIMIT,
    ): List<String> {
        val lines = ArrayList<String>()
        var line = ""

        fun append(part: String) {
            if (line.isNotEmpty() && labelUnits("$line $part") > limit) {
                lines += line
                line = ""
            }
            line += (if (line.isEmpty()) "" else " ") + part
        }
        for (word in jsTrim(label).split(WORD_BREAK)) {
            if (word.any { it == NO_BREAK_SPACE || it == NARROW_NO_BREAK_SPACE }) {
                append(word)
                continue
            }
            var part = ""
            for (character in graphemes(word)) {
                if (part.isNotEmpty() && labelUnits(part + character) > limit) {
                    append(part)
                    part = ""
                }
                part += character
            }
            if (part.isNotEmpty()) append(part)
        }
        if (line.isNotEmpty()) lines += line
        return lines
    }

    /** Подписи совпадающих точек расходятся по вертикали, порядок рядов сохраняет привязку. */
    fun labelPositions(
        positions: List<Double>,
        top: Double,
        bottom: Double,
        gap: Double,
    ): List<Double> {
        val sorted = positions.withIndex().sortedBy { it.value }
        val placed = sorted.mapIndexed { i, point -> maxOf(top + i * gap, point.value) }.toMutableList()
        for (i in placed.indices.reversed()) {
            val next = if (i + 1 < placed.size) placed[i + 1] - gap else bottom
            placed[i] = minOf(placed[i], bottom - (placed.size - 1 - i) * gap, next)
        }
        val result = DoubleArray(positions.size)
        sorted.forEachIndexed { i, point -> result[point.index] = placed[i] }
        return result.toList()
    }

    /**
     * Размеры подписей значений линейного графика в координатах рисунка (y растёт вниз): база подписи над точкой — на
     * [above] выше центра маркера, под точкой — на [below] ниже; подпись занимает [база − ascent, база + descent], маркер с
     * запасом — [центр ± marker]; база — в [top, bottom], в стопке — не ближе [gap].
     */
    data class LineLabelMetrics(
        val above: Double,
        val below: Double,
        val ascent: Double,
        val descent: Double,
        val marker: Double,
        val top: Double,
        val bottom: Double,
        val gap: Double,
    )

    /**
     * Подписи значений одной категории линейного графика (как figureLineLabels у веба): ни подпись, ни маркер другого ряда
     * не ложатся на подпись. Сначала каждая подпись — у своей точки: сверху, а если там чужой маркер или подпись — снизу
     * (решение Даши 15.12.2026: нижняя из близких точек подписывается под маркером). Нет места и там — стопка в порядке точек
     * вне маркеров, с выносными линиями; не помещается и стопка — подписи расходятся только между собой.
     */
    fun lineLabels(
        points: List<Double>,
        m: LineLabelMetrics,
    ): List<Double> =
        lineLabelsBeside(points, m) ?: lineLabelsStacked(points, m) ?: labelPositions(points.map { it - m.above }, m.top, m.bottom, m.gap)

    /** Порядок точек сверху вниз, равные — по порядку рядов (сортировка устойчива). */
    private fun topDown(points: List<Double>) = points.indices.sortedBy { points[it] }

    private fun lineLabelsBeside(
        points: List<Double>,
        m: LineLabelMetrics,
    ): List<Double>? {
        val taken = points.mapTo(ArrayList()) { (it - m.marker) to (it + m.marker) }
        val result = DoubleArray(points.size)
        for (index in topDown(points)) {
            val y = points[index]
            val baseline =
                listOf(y - m.above, y + m.below).firstOrNull { b ->
                    b >= m.top && b <= m.bottom && taken.all { (start, end) -> b - m.ascent >= end || b + m.descent <= start }
                } ?: return null
            result[index] = baseline
            taken += (baseline - m.ascent) to (baseline + m.descent)
        }
        return result.toList()
    }

    /** Стопка в порядке точек: базовые линии не ближе gap, в [top, bottom] и вне маркеров, каждая — как можно ближе к месту над своей точкой, выше его. */
    private fun lineLabelsStacked(
        points: List<Double>,
        m: LineLabelMetrics,
    ): List<Double>? {
        // База b запрещена, если подпись [b − ascent, b + descent] задевает маркер [y − marker, y + marker].
        val blocked = points.map { (it - m.marker - m.descent) to (it + m.marker + m.ascent) }

        fun inside(b: Double) = blocked.firstOrNull { (start, end) -> start < b && b < end }

        fun down(from: Double): Double {
            var b = from
            while (true) b = inside(b)?.second ?: return b
        }

        fun up(from: Double): Double {
            var b = from
            while (true) b = inside(b)?.first ?: return b
        }
        val order = topDown(points)
        // Самое высокое место каждой подписи, чтобы над ней поместились все верхние.
        val highest = ArrayList<Double>(order.size)
        order.indices.forEach { i -> highest += down(if (i == 0) m.top else highest[i - 1] + m.gap) }
        if (highest.last() > m.bottom) return null
        val result = DoubleArray(points.size)
        var below = m.bottom + m.gap
        for (i in order.indices.reversed()) {
            val index = order[i]
            // Не выше своего самого высокого места: below − gap в плавающей точке бывает на долю ниже highest[i], и up()
            // перенёс бы подпись через весь запрещённый интервал, а следующие — за верх графика (внешнее ревью).
            below = up(maxOf(minOf(maxOf(points[index] - m.above, highest[i]), below - m.gap), highest[i]))
            result[index] = below
        }
        return result.toList()
    }

    /** Кривые данные (длины рядов не совпадают, пусто, сверх договора) — не рисуются: вместо рисунка описание. */
    fun valid(figure: DataFigure): Boolean =
        figure.categories.size in 1..CATEGORIES_MAX &&
            figure.categories.all { jsTrim(it).isNotEmpty() } &&
            figure.series.size in 1..SERIES_MAX &&
            figure.series.all { series ->
                series.propertyValues.size == figure.categories.size &&
                    series.propertyValues.all { it.isFinite() }
            }

    /** Ровно те знаки, что снимает String#trim в JS: Kotlin isWhitespace снял бы и U+001C–U+001F. */
    private fun jsTrim(text: String): String = text.trim { it in JS_SPACES || Character.getType(it) == Character.SPACE_SEPARATOR.toInt() }

    private const val JS_SPACES = "\t\n\u000B\u000C\r  "
    private val WORD_BREAK = Regex("[ \\t\\r\\n\\u000C\\u000B]+")
    private const val NO_BREAK_SPACE = ' '
    private const val NARROW_NO_BREAK_SPACE = ' '
    private const val LATIN_END = 0x24F
}
