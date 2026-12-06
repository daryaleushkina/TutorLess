package dev.greprepapp.app.feature.math

/*
 * Формулы Quant (#23, решения Даши 05.12.2026: вид как на экзамене, на всех платформах). Запись — подмножество TeX
 * внутри \( … \) в строковых полях задания и разбора. Разбор, строка без вёрстки и озвучка общие для сервера, веба,
 * Android и Apple: их правила закреплены примерами api/conformance/math.json. Этот файл — перенос
 * apps/web/src/math/math.ts; правило меняется сразу во всех и сначала в примерах.
 */

sealed interface MathNode {
    val k: String
}

/** Лист: num — число, id — переменная или греческая буква, op — знак, text — простой текст (\text{…}). */
data class MathLeaf(
    override val k: String,
    val t: String,
) : MathNode

/** Узел с детьми: row, frac, sqrt, root, sup, sub, subsup, over, abs. */
data class MathBox(
    override val k: String,
    val c: List<MathNode>,
) : MathNode

sealed interface Segment {
    data class Text(
        val text: String,
    ) : Segment

    data class Math(
        val source: String,
    ) : Segment
}

class MathError(
    message: String,
) : IllegalArgumentException(message)

private val ASCII_OPS =
    mapOf(
        '+' to "+",
        '-' to "−",
        '=' to "=",
        '<' to "<",
        '>' to ">",
        '(' to "(",
        ')' to ")",
        '[' to "[",
        ']' to "]",
        ',' to ",",
        ';' to ";",
        ':' to ":",
        '!' to "!",
        '/' to "/",
        '.' to ".",
        '\'' to "′",
        '%' to "%",
    )
private const val UNICODE_OPS = "−×÷·±≤≥≠≈°∠△∥⊥≅∼…′"
private const val UNICODE_IDS = "πθαβ"
private val COMMAND_OPS =
    mapOf(
        "times" to "×",
        "div" to "÷",
        "cdot" to "·",
        "pm" to "±",
        "le" to "≤",
        "leq" to "≤",
        "ge" to "≥",
        "geq" to "≥",
        "ne" to "≠",
        "neq" to "≠",
        "approx" to "≈",
        "angle" to "∠",
        "triangle" to "△",
        "parallel" to "∥",
        "perp" to "⊥",
        "cong" to "≅",
        "sim" to "∼",
        "degree" to "°",
        "circ" to "°",
        "ldots" to "…",
        "dots" to "…",
        "cdots" to "…",
        "%" to "%",
        "{" to "{",
        "}" to "}",
    )
private val COMMAND_IDS = mapOf("pi" to "π", "theta" to "θ", "alpha" to "α", "beta" to "β")
private val SPACING = setOf(",", ";", ":", "!", "quad", "qquad")
private val IGNORED = setOf("left", "right")

/** Число на экране, в строке и в озвучке: дробная запятая «0{,}25» показывается как «0,25». */
internal fun numberText(t: String): String = t.replace("{,}", ",")

// Группы тысяч — «1,000», «2,500,000»: без ведущего нуля и ровно по три цифры. «(0,100)» и «(1, 250)» — пары чисел.
// Дробная часть — «3.25» или русская «0{,}25», как в TeX (решение Даши 07.12.2026); за «{,}» — цифры или период
// «0{,}\overline{3}». В дереве число хранит запись как есть: «2{,}125» не спутать с тысячами «2,125».
private val NUMBER = Regex("""^(?:[1-9]\d{0,2}(?:,\d{3})+(?!\d)|\d+)(?:\.\d*|\{,\}(?:\d+|(?=\\overline(?![A-Za-z]))))?|^\.\d+""")

// Пробелы — только ASCII: у разных платформ «пробел» шире или уже, а сервер и клиенты должны принимать одно и то же.
private fun isSpace(c: Char) = c == ' ' || c == '\t' || c == '\n' || c == '\r'

private fun isLatin(c: Char) = c in 'a'..'z' || c in 'A'..'Z'

private const val STOP_RVERT = "rvert"

private class Parser(
    private val src: String,
) {
    private var pos = 0

    fun parse(): MathNode {
        val items = row(null)
        if (pos < src.length) throw MathError("unexpected \"${src[pos]}\"")
        if (items.isEmpty()) throw MathError("empty formula")
        return MathBox("row", items)
    }

    private fun skipSpaces() {
        while (pos < src.length && isSpace(src[pos])) pos++
    }

    // Команда целиком: «\rvertfoo» — не «\rvert» и «foo», а неизвестная команда.
    private fun commandIs(name: String): Boolean =
        src.startsWith("\\$name", pos) && src.getOrNull(pos + name.length + 1)?.let(::isLatin) != true

    // stop: "}" — конец группы, "]" — показателя корня, "|" — модуля из «|», STOP_RVERT — модуля из \lvert, null — записи.
    private fun row(stop: String?): List<MathNode> {
        val items = mutableListOf<MathNode>()
        while (true) {
            skipSpaces()
            if (pos >= src.length) {
                if (stop != null) throw MathError("missing \"$stop\"")
                return items
            }
            val ch = src[pos]
            when {
                (stop == "}" && ch == '}') || (stop == "]" && ch == ']') || (stop == "|" && ch == '|') -> {
                    pos++
                    return items
                }

                commandIs("rvert") -> {
                    if (stop != STOP_RVERT) throw MathError("\"\\rvert\" without \"\\lvert\"")
                    pos += 6
                    return items
                }

                ch == '}' -> {
                    throw MathError("unexpected \"}\"")
                }

                ch == '^' || ch == '_' -> {
                    script(items, ch)
                }

                ch == '{' -> {
                    pos++
                    val inner = row("}")
                    skipSpaces()
                    // Группа перед ^ или _ — основание целиком, как в TeX; иначе она только группирует.
                    if (src.getOrNull(pos) == '^' || src.getOrNull(pos) == '_') {
                        if (inner.isEmpty()) throw MathError("empty base")
                        items += MathBox("row", inner)
                    } else {
                        items += inner
                    }
                }

                ch == '|' || commandIs("lvert") -> {
                    // «|» открывает модуль или закрывает модуль из «|»; \lvert только открывает, \rvert только
                    // закрывает — так пишется вложенный модуль.
                    val lvert = ch != '|'
                    pos += if (lvert) 6 else 1
                    val inner = row(if (lvert) STOP_RVERT else "|")
                    if (inner.isEmpty()) throw MathError("empty absolute value")
                    items += MathBox("abs", listOf(MathBox("row", inner)))
                }

                else -> {
                    items += atom(single = false)
                }
            }
        }
    }

    // Один элемент; single — аргумент без скобок: одна цифра, буква или команда (\frac12, x^2).
    private fun atom(single: Boolean): List<MathNode> {
        val ch = src[pos]
        if (ch.isAsciiDigit() || (ch == '.' && src.getOrNull(pos + 1)?.isAsciiDigit() == true)) {
            if (single) {
                pos++
                return listOf(MathLeaf("num", ch.toString()))
            }
            val match = NUMBER.find(src.substring(pos))!!.value
            pos += match.length
            return listOf(MathLeaf("num", match))
        }
        if (isLatin(ch)) {
            pos++
            return listOf(MathLeaf("id", ch.toString()))
        }
        if (ch == '\\') return command(single)
        ASCII_OPS[ch]?.let {
            pos++
            return listOf(MathLeaf("op", it))
        }
        if (ch in UNICODE_OPS) {
            pos++
            return listOf(MathLeaf("op", ch.toString()))
        }
        if (ch in UNICODE_IDS) {
            pos++
            return listOf(MathLeaf("id", ch.toString()))
        }
        throw MathError("unsupported character \"$ch\"")
    }

    private fun command(single: Boolean): List<MathNode> {
        val start = pos + 1
        var end = start
        while (end < src.length && isLatin(src[end])) end++
        if (end == start) {
            if (start >= src.length) throw MathError("lone \"\\\"")
            end = start + 1
        }
        val name = src.substring(start, end)
        pos = end
        when (name) {
            "frac", "dfrac", "tfrac" -> {
                return listOf(MathBox("frac", listOf(arg(), arg())))
            }

            "sqrt" -> {
                skipSpaces()
                if (src.getOrNull(pos) == '[') {
                    pos++
                    val index = row("]")
                    if (index.isEmpty()) throw MathError("empty root index")
                    return listOf(MathBox("root", listOf(MathBox("row", index), arg())))
                }
                return listOf(MathBox("sqrt", listOf(arg())))
            }

            "overline" -> {
                return listOf(MathBox("over", listOf(arg())))
            }

            "text", "mathrm" -> {
                return listOf(MathLeaf("text", rawGroup()))
            }
        }
        if (name in SPACING || name in IGNORED) {
            if (single) throw MathError("\"\\$name\" is not an argument")
            return emptyList()
        }
        COMMAND_OPS[name]?.let { return listOf(MathLeaf("op", it)) }
        COMMAND_IDS[name]?.let { return listOf(MathLeaf("id", it)) }
        throw MathError("unknown command \"\\$name\"")
    }

    private fun rawGroup(): String {
        skipSpaces()
        if (src.getOrNull(pos) != '{') throw MathError("\"\\text\" needs {…}")
        val close = src.indexOf('}', pos + 1)
        if (close < 0) throw MathError("missing \"}\"")
        val value = src.substring(pos + 1, close)
        if (value.isBlank()) throw MathError("empty text")
        pos = close + 1
        return value
    }

    private fun arg(): MathNode {
        skipSpaces()
        if (pos >= src.length) throw MathError("missing argument")
        if (src[pos] == '{') {
            pos++
            val inner = row("}")
            if (inner.isEmpty()) throw MathError("empty argument")
            return MathBox("row", inner)
        }
        if (src[pos] in "}^_]") throw MathError("missing argument")
        val items = atom(single = true)
        if (items.size != 1) throw MathError("missing argument")
        return MathBox("row", items)
    }

    private fun script(
        items: MutableList<MathNode>,
        mark: Char,
    ) {
        pos++
        val base = items.removeLastOrNull() ?: throw MathError("\"$mark\" without a base")
        val value = arg() as MathBox
        // x^\circ — градусы, а не степень.
        val only = value.c.singleOrNull()
        if (mark == '^' && only is MathLeaf && only.k == "op" && only.t == "°") {
            items += base
            items += only
            return
        }
        when {
            base is MathBox && base.k == "sup" && mark == '_' -> items += MathBox("subsup", listOf(base.c[0], value, base.c[1]))
            base is MathBox && base.k == "sub" && mark == '^' -> items += MathBox("subsup", listOf(base.c[0], base.c[1], value))
            base.k == "sup" || base.k == "sub" || base.k == "subsup" -> throw MathError("double \"$mark\"")
            else -> items += MathBox(if (mark == '^') "sup" else "sub", listOf(base, value))
        }
    }
}

private fun Char.isAsciiDigit() = this in '0'..'9'

fun parseMath(source: String): MathNode = Parser(source).parse()

/** Текст поля на куски: обычный текст и формулы \( … \). Битая формула или разметка — MathError. */
fun mathSegments(text: String): List<Segment> {
    val out = mutableListOf<Segment>()
    var pos = 0
    while (true) {
        val open = text.indexOf("\\(", pos)
        val stray = text.indexOf("\\)", pos)
        if (stray >= 0 && (open < 0 || stray < open)) throw MathError("\"\\)\" without \"\\(\"")
        if (open < 0) {
            if (pos < text.length) out += Segment.Text(text.substring(pos))
            return out
        }
        if (open > pos) out += Segment.Text(text.substring(pos, open))
        val close = text.indexOf("\\)", open + 2)
        if (close < 0) throw MathError("\"\\(\" without \"\\)\"")
        val source = text.substring(open + 2, close)
        if ("\\(" in source) throw MathError("nested formula")
        parseMath(source)
        out += Segment.Math(source)
        pos = close + 2
    }
}

fun hasMath(text: String): Boolean = "\\(" in text
