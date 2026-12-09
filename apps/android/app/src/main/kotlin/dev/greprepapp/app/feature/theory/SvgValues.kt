package dev.greprepapp.app.feature.theory

/**
 * Грамматика значений атрибутов схемы — перенос server/internal/theory/svgvalues.go (у веба — svgValues.ts), общие
 * случаи — api/conformance/svg.json. Значения разбираются по токенам, как их читает сервер, а не регулярным выражением:
 * иначе клиент рисовал бы то, что импорт не пропускает (« 1», «10001», «0-1 2,3»), и платформы читали бы запись
 * по-разному. Число — необязательный минус, цифры и дробь после точки, без экспоненты, по модулю не больше MAX_COORD и
 * не длиннее MAX_NUMBER_LENGTH знаков. Между числами — пробелы и не больше одной запятой. null — значение не по
 * грамматике: такой атрибут не рисуется.
 */
internal object SvgValues {
    private const val MAX_COORD = 10_000.0
    private const val MAX_NUMBER_LENGTH = 16
    private const val MAX_VIEW_BOX = 640f
    private const val MIN_POINT_NUMBERS = 4
    private const val ROTATE_WITH_CENTER = 3

    /** Сколько чисел у команды пути (заглавная — абсолютные координаты, строчная — относительные). */
    private val PATH_ARGS = mapOf('M' to 2, 'L' to 2, 'T' to 2, 'H' to 1, 'V' to 1, 'C' to 6, 'S' to 4, 'Q' to 4, 'A' to 7, 'Z' to 0)

    private fun Char.isWsp() = this == ' ' || this == '\t' || this == '\n' || this == '\r'

    // Только ASCII: Char.isDigit пропустил бы «١» и другие цифры Юникода, которых сервер не знает.
    private fun Char.isAsciiDigit() = this in '0'..'9'

    /** Разбор значения слева направо; методы двигают позицию, как scanner на сервере. */
    private class Scanner(
        val s: String,
    ) {
        var i = 0

        fun done() = i >= s.length

        fun peek(): Char = if (done()) '\u0000' else s[i]

        fun wsp() {
            while (!done() && peek().isWsp()) i++
        }

        /** Разделитель между числами: пробелы, не больше одной запятой, пробелы; false — разделителя нет. */
        fun sep(): Boolean {
            val start = i
            wsp()
            if (peek() == ',') {
                i++
                wsp()
            }
            return i > start
        }

        fun startsNumber(): Boolean = peek().let { it.isAsciiDigit() || it == '-' || it == '.' }

        private fun digits(): Int {
            val start = i
            while (!done() && peek().isAsciiDigit()) i++
            return i - start
        }

        /** Одно число; null — записи числа здесь нет или она вне пределов. */
        fun number(): Float? {
            val start = i
            if (peek() == '-') i++
            val whole = digits()
            var fraction = -1
            if (peek() == '.') {
                i++
                fraction = digits()
            }
            if ((whole == 0 && fraction <= 0) || fraction == 0) return null
            val text = s.substring(start, i)
            if (text.length > MAX_NUMBER_LENGTH) return null
            val value = text.toDouble()
            return if (kotlin.math.abs(value) > MAX_COORD) null else value.toFloat()
        }

        /** Одно или несколько чисел через разделитель; останавливается перед тем, что числом не начинается. */
        fun numbers(): List<Float>? {
            val out = mutableListOf<Float>()
            while (true) {
                out += number() ?: return null
                val mark = i
                if (!sep() || !startsNumber()) {
                    i = mark
                    return out
                }
            }
        }

        /** После значения остались только пробелы. */
        fun end(): Boolean {
            wsp()
            return done()
        }
    }

    /** Значение целиком — одно число, без пробелов вокруг: координата, сдвиг подписи. */
    fun number(value: String): Float? {
        val p = Scanner(value)
        return p.number()?.takeIf { p.done() }
    }

    /** Размер: число без минуса (и без «-0»). */
    fun size(value: String): Float? = number(value)?.takeIf { !value.startsWith("-") }

    /** Пары координат «x,y x,y …», не меньше двух точек. */
    fun points(value: String): List<Float>? {
        val p = Scanner(value)
        p.wsp()
        val list = p.numbers() ?: return null
        return list.takeIf { p.end() && it.size >= MIN_POINT_NUMBERS && it.size % 2 == 0 }
    }

    /**
     * Данные пути: первой идёт M или m, у каждой команды — группы из своего числа аргументов (повтор группы без новой
     * буквы — та же команда), у дуги A флаги — 0 или 1 и отделены от соседей, у Z аргументов нет. Сам путь строит
     * PathParser Compose — он читает ту же запись.
     */
    fun path(value: String): Boolean {
        val p = Scanner(value)
        p.wsp()
        if (p.done()) return false
        var first = true
        while (!p.done()) {
            val letter = p.peek()
            val command = letter.uppercaseChar()
            val argc = PATH_ARGS[command]?.takeIf { letter in 'A'..'Z' || letter in 'a'..'z' } ?: return false
            if (first && command != 'M') return false
            first = false
            p.i++
            p.wsp()
            if (argc == 0) continue
            while (true) {
                if (!pathGroup(p, command, argc)) return false
                val mark = p.i
                if (!p.sep() || !p.startsNumber()) {
                    p.i = mark
                    p.wsp()
                    break
                }
            }
        }
        return true
    }

    private fun pathGroup(
        p: Scanner,
        command: Char,
        argc: Int,
    ): Boolean {
        for (k in 0 until argc) {
            if (k > 0 && !p.sep()) return false
            if (command == 'A' && (k == ARC_LARGE || k == ARC_SWEEP)) {
                if (p.peek() != '0' && p.peek() != '1') return false
                p.i++
            } else if (p.number() == null) {
                return false
            }
        }
        return true
    }

    /** Цепочка сдвигов translate(x[ y]) и поворотов rotate(a[ cx cy]) через пробел или одну запятую. */
    fun transform(value: String): List<SvgTransform>? {
        val p = Scanner(value)
        p.wsp()
        if (p.done()) return null
        val out = mutableListOf<SvgTransform>()
        while (true) {
            val name = listOf("translate", "rotate").firstOrNull { p.s.startsWith(it, p.i) } ?: return null
            p.i += name.length
            p.wsp()
            if (p.peek() != '(') return null
            p.i++
            p.wsp()
            val args = p.numbers() ?: return null
            p.wsp()
            if (p.peek() != ')') return null
            p.i++
            out +=
                when {
                    name == "translate" && args.size <= 2 -> SvgTransform.Translate(args[0], args.getOrElse(1) { 0f })
                    name == "rotate" && args.size == 1 -> SvgTransform.Rotate(args[0], 0f, 0f)
                    name == "rotate" && args.size == ROTATE_WITH_CENTER -> SvgTransform.Rotate(args[0], args[1], args[2])
                    else -> return null
                }
            p.wsp()
            if (p.done()) return out
            if (p.peek() == ',') {
                p.i++
                p.wsp()
                if (p.done()) return null
            }
        }
    }

    /** viewBox «0 0 W H» через одиночные пробелы, 0 < W, H ≤ 640: ширина и высота. */
    fun viewBox(value: String): Pair<Float, Float>? {
        val parts = value.split(' ')
        if (parts.size != VIEW_BOX_PARTS || parts[0] != "0" || parts[1] != "0") return null
        val width = number(parts[2]) ?: return null
        val height = number(parts[3]) ?: return null
        return (width to height).takeIf { width > 0f && height > 0f && width <= MAX_VIEW_BOX && height <= MAX_VIEW_BOX }
    }

    /** Флаги дуги — четвёртый и пятый аргументы A. */
    private const val ARC_LARGE = 3
    private const val ARC_SWEEP = 4
    private const val VIEW_BOX_PARTS = 4
}
