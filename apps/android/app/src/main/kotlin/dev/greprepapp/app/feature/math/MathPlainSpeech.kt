package dev.greprepapp.app.feature.math

/*
 * Строка без вёрстки (вердикт, подписи, «Почему не …?») и озвучка для TalkBack. Перенос apps/web/src/math/math.ts;
 * правила закреплены примерами api/conformance/math.json.
 */

private val BINARY = setOf("+", "−", "×", "÷", "·", "±", "=", "≠", "<", ">", "≤", "≥", "≈", "≅", "∼", "∥", "⊥")
private val POSTFIX = setOf(")", "]", "}", "!", "%", "°", "′")
private val SUPERSCRIPT = "0123456789+−=()ni".zip("⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ").toMap()
private val SUBSCRIPT = "0123456789+−=()nikmx".zip("₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₙᵢₖₘₓ").toMap()
private val UNWRAPPED = setOf("num", "id", "abs", "over", "sqrt", "root")
private val BARE_BASE = setOf("num", "id", "op", "abs", "over", "text")
private val SCRIPTS = setOf("sup", "sub", "subsup")

// Дробь в строке «a/b» связывается слабее соседних «!», «%», «°», «′» и «/»; корень так же.
private val TIGHT = setOf("!", "%", "°", "′", "/")

// Целое для смешанного числа — цифры или группы тысяч; «2{,}125» с дробной запятой сюда не подходит.
private val INTEGER = Regex("""^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)$""")

private fun children(node: MathNode): List<MathNode> = (node as? MathBox)?.takeIf { it.k == "row" }?.c ?: listOf(node)

private fun MathNode.leafText(): String? = (this as? MathLeaf)?.t

private fun isUnary(
    items: List<MathNode>,
    index: Int,
): Boolean {
    val prev = items.getOrNull(index - 1) ?: return true
    return prev.k == "op" && prev.leafText() !in POSTFIX
}

// Смешанное число — целое и числовая дробь рядом («3\frac{1}{2}» = 3½); число перед другой дробью — множитель.
private fun isMixed(
    items: List<MathNode>,
    index: Int,
): Boolean {
    val prev = items.getOrNull(index - 1)
    val item = items[index]

    fun integer(node: MathNode): Boolean {
        val only = children(node).singleOrNull()
        return only?.k == "num" && INTEGER.matches(only.leafText()!!)
    }
    return item is MathBox && item.k == "frac" && prev?.k == "num" && INTEGER.matches(prev.leafText()!!) &&
        integer(item.c[0]) && integer(item.c[1])
}

// Скобка со степенью «)²» — всё ещё скобка: перед ней знак не нужен.
private fun startsWithOp(node: MathNode): Boolean =
    when {
        node.k == "op" -> true
        node is MathBox && node.k == "row" -> node.c.isNotEmpty() && startsWithOp(node.c[0])
        node is MathBox && node.k in SCRIPTS -> startsWithOp(node.c[0])
        else -> false
    }

// Знак умножения в строке и «times» в озвучке — где соседи иначе слились бы: 2·(x + 1)/3, 1/2·3/4, x^k·y, √2·3, 2·³√8.
private fun needsTimes(
    items: List<MathNode>,
    index: Int,
): Boolean {
    val prev = items.getOrNull(index - 1) ?: return false
    val item = items[index]
    if (prev.k == "op" || startsWithOp(item) || isMixed(items, index)) return false
    if (item.k == "frac" || prev.k == "frac" || prev.k == "sqrt" || prev.k == "root" || item.k == "root") return true
    return prev.k in SCRIPTS && (plainOf(prev).contains('^') || plainOf(prev).contains('_'))
}

private fun fractionNeedsParens(
    items: List<MathNode>,
    index: Int,
): Boolean {
    val item = items[index]
    if (item.k != "frac" && item.k != "sqrt" && item.k != "root") return false
    val next = items.getOrNull(index + 1)
    val prev = items.getOrNull(index - 1)
    return (next?.k == "op" && next.leafText() in TIGHT) || (item.k == "frac" && prev?.k == "op" && prev.leafText() == "/")
}

// Озвучка не видит Unicode-индексов: после степени или индекса, кроме «в квадрате» и «в кубе», и после модуля
// следующий множитель отделяется «умножить на».
private fun speechNeedsTimes(
    items: List<MathNode>,
    index: Int,
): Boolean {
    if (needsTimes(items, index)) return true
    val prev = items.getOrNull(index - 1) ?: return false
    val item = items[index]
    if (prev.k == "abs" && !startsWithOp(item)) return true
    if (startsWithOp(item) || prev.k !in SCRIPTS) return false
    val last = (prev as MathBox).c.last()
    val value = children(last).singleOrNull()?.takeIf { it.k == "num" }?.leafText()
    return prev.k == "sub" || (value != "2" && value != "3")
}

private fun mapped(
    value: String,
    table: Map<Char, Char>,
): String? {
    val chars = value.filterNot { it.isWhitespace() }
    return if (chars.all { it in table }) chars.map { table.getValue(it) }.joinToString("") else null
}

private fun group(node: MathNode): String {
    val items = children(node)
    val text = plainOf(node)
    return if (items.size == 1 && items[0].k in UNWRAPPED) text else "($text)"
}

private fun script(
    arg: MathNode,
    table: Map<Char, Char>,
    mark: String,
): String {
    val text = plainOf(arg)
    mapped(text, table)?.let { return it }
    val items = children(arg)
    return if (items.size == 1 && (items[0].k == "num" || items[0].k == "id")) "$mark$text" else "$mark($text)"
}

// Основание степени или индекса — в скобках, если это не одно число, переменная, скобка, модуль или черта.
internal fun wrapsBase(node: MathNode): Boolean =
    if (node is MathBox && node.k == "row") node.c.size != 1 || wrapsBase(node.c[0]) else node.k !in BARE_BASE

private fun base(node: MathNode) = if (wrapsBase(node)) "(${plainOf(node)})" else plainOf(node)

internal fun plainOf(node: MathNode): String {
    if (node is MathLeaf) return if (node.k == "num") numberText(node.t) else node.t
    node as MathBox
    return when (node.k) {
        "row" -> {
            val out = StringBuilder()
            node.c.forEachIndexed { index, item ->
                val op = item.leafText()
                when {
                    item.k == "op" && op in BINARY && !((op == "+" || op == "−") && isUnary(node.c, index)) -> {
                        out.append(" $op ")
                    }

                    item.k == "op" && op == "," -> {
                        out.append(", ")
                    }

                    else -> {
                        // Знак умножения и скобки дроби — независимо: x·(6/3)!.
                        val text = if (fractionNeedsParens(node.c, index)) "(${plainOf(item)})" else plainOf(item)
                        out.append(
                            if (isMixed(node.c, index)) {
                                " $text"
                            } else if (needsTimes(node.c, index)) {
                                "·$text"
                            } else {
                                text
                            },
                        )
                    }
                }
            }
            out.toString().replace(Regex(" {2,}"), " ").trim()
        }

        "frac" -> {
            "${group(node.c[0])}/${group(node.c[1])}"
        }

        "sqrt" -> {
            "√${group(node.c[0])}"
        }

        // Показатель без надстрочного знака — «√[k]x», как в TeX: «(k)√x» читалось бы как произведение.
        "root" -> {
            mapped(plainOf(node.c[0]), SUPERSCRIPT)?.let { "$it√${group(node.c[1])}" }
                ?: "√[${plainOf(node.c[0])}]${group(node.c[1])}"
        }

        "sup" -> {
            base(node.c[0]) + script(node.c[1], SUPERSCRIPT, "^")
        }

        "sub" -> {
            base(node.c[0]) + script(node.c[1], SUBSCRIPT, "_")
        }

        "subsup" -> {
            base(node.c[0]) + script(node.c[1], SUBSCRIPT, "_") + script(node.c[2], SUPERSCRIPT, "^")
        }

        "over" -> {
            plainOf(node.c[0]).filterNot { it.isWhitespace() }.map { "$it̅" }.joinToString("")
        }

        "abs" -> {
            "|${plainOf(node.c[0])}|"
        }

        else -> {
            error("unknown node ${node.k}")
        }
    }
}

fun mathPlain(source: String): String = plainOf(parseMath(source))

/** Текст поля, где формулы записаны строкой: для вердикта, подписей и подсказок. Битая разметка — как есть. */
fun plainText(text: String): String =
    try {
        mathSegments(text).joinToString("") {
            when (it) {
                is Segment.Math -> mathPlain(it.source)
                is Segment.Text -> it.text
            }
        }
    } catch (_: MathError) {
        // Битая разметка: сервер её не пропускает, но на устройстве может лежать старая копия — показываем как есть.
        text
    }

// ---------- озвучка ----------

private enum class Kind { Id, Word, Open, Close, Comma, Glue }

private data class Token(
    val t: String,
    val kind: Kind,
)

private val WORDS_EN =
    mapOf(
        "+" to "plus",
        "−" to "minus",
        "×" to "times",
        "÷" to "divided by",
        "·" to "times",
        "±" to "plus or minus",
        "=" to "equals",
        "≠" to "is not equal to",
        "<" to "is less than",
        ">" to "is greater than",
        "≤" to "is less than or equal to",
        "≥" to "is greater than or equal to",
        "≈" to "is approximately",
        "∠" to "angle",
        "△" to "triangle",
        "∥" to "is parallel to",
        "⊥" to "is perpendicular to",
        "≅" to "is congruent to",
        "∼" to "is similar to",
        "%" to "percent",
        "°" to "degrees",
        "!" to "factorial",
        "…" to "and so on",
        "′" to "prime",
        "/" to "over",
        "π" to "pi",
        "θ" to "theta",
        "α" to "alpha",
        "β" to "beta",
        "over" to "over",
        "fraction" to "fraction",
        "numerator" to "numerator",
        "denominator" to "denominator",
        "endFraction" to "end fraction",
        "sqrt" to "square root of",
        "cbrt" to "cube root of",
        "root" to "root of degree",
        "rootOf" to "of",
        "endRoot" to "end root",
        "squared" to "squared",
        "cubed" to "cubed",
        "power" to "to the power of",
        "endPower" to "end power",
        "sub" to "sub",
        "endSub" to "end sub",
        "repeating" to "repeating",
        "segment" to "segment",
        "abs" to "absolute value of",
        "endAbs" to "end absolute value",
        "and" to "and",
        "wholeAnd" to "point",
        "wholeOneAnd" to "point",
        "periodAfter" to "with",
    )
private val WORDS_RU =
    mapOf(
        "+" to "плюс",
        "−" to "минус",
        "×" to "умножить на",
        "÷" to "разделить на",
        "·" to "умножить на",
        "±" to "плюс-минус",
        "=" to "равно",
        "≠" to "не равно",
        "<" to "меньше",
        ">" to "больше",
        "≤" to "меньше или равно",
        "≥" to "больше или равно",
        "≈" to "примерно равно",
        "∠" to "угол",
        "△" to "треугольник",
        "∥" to "параллельна",
        "⊥" to "перпендикулярна",
        "≅" to "равен",
        "∼" to "подобен",
        "%" to "процентов",
        "°" to "градусов",
        "!" to "факториал",
        "…" to "и так далее",
        "′" to "штрих",
        "/" to "делить на",
        "π" to "пи",
        "θ" to "тета",
        "α" to "альфа",
        "β" to "бета",
        "over" to "делить на",
        "fraction" to "дробь",
        "numerator" to "числитель",
        "denominator" to "знаменатель",
        "endFraction" to "конец дроби",
        "sqrt" to "корень из",
        "cbrt" to "кубический корень из",
        "root" to "корень степени",
        "rootOf" to "из",
        "endRoot" to "конец корня",
        "squared" to "в квадрате",
        "cubed" to "в кубе",
        "power" to "в степени",
        "endPower" to "конец степени",
        "sub" to "с индексом",
        "endSub" to "конец индекса",
        "repeating" to "в периоде",
        "segment" to "отрезок",
        "abs" to "модуль",
        "endAbs" to "конец модуля",
        "and" to "и",
        "wholeAnd" to "целых и",
        "wholeOneAnd" to "целая и",
        "periodAfter" to "и",
    )

private fun isSimple(node: MathNode): Boolean = children(node).singleOrNull()?.let { it.k == "num" || it.k == "id" } == true

/** Черта над цифрами — период десятичной дроби; над буквами — отрезок. */
private fun isPeriod(node: MathNode): Boolean = node.k == "over" && children((node as MathBox).c[0]).all { it.k == "num" }

private class Speaker(
    private val w: Map<String, String>,
) {
    private fun word(key: String) = Token(w.getValue(key), Kind.Word)

    private val comma = Token(",", Kind.Comma)

    private fun closing(key: String) = listOf(comma, word(key), comma)

    // Число перед периодом звучит с ним одним числом, как читают в школе: «0 целых и 3 в периоде», «0,1 и 6 в
    // периоде». Без связки чтение экрана делало паузу на знаке («0, 3 в периоде»), будто это два числа (#58,
    // решение Даши 07.12.2026).
    private fun periodPrefix(t: String): List<Token> {
        val whole =
            when {
                t.endsWith("{,}") -> t.dropLast(3)
                t.endsWith(".") -> t.dropLast(1)
                else -> null
            }
        return if (whole == null) {
            listOf(Token(numberText(t), Kind.Word), word("periodAfter"))
        } else {
            // «1 целая», «21 целая», но «11 целых»: согласование с числом, как читают вслух.
            listOf(Token(whole, Kind.Word), word(if (Regex("(^|[^1])1$").containsMatchIn(whole)) "wholeOneAnd" else "wholeAnd"))
        }
    }

    fun of(node: MathNode): List<Token> {
        if (node is MathLeaf) {
            return when (node.k) {
                "num" -> listOf(Token(numberText(node.t), Kind.Word))
                "id" -> listOf(Token(w[node.t] ?: node.t, Kind.Id))
                "text" -> if (node.t.isBlank()) emptyList() else listOf(Token(node.t.trim(), Kind.Word))
                else -> op(node.t)
            }
        }
        node as MathBox
        return when (node.k) {
            "row" -> {
                node.c.flatMapIndexed { index, item ->
                    // Простой модуль, после которого формула продолжается, тоже закрывается вслух.
                    val next = node.c.getOrNull(index + 1)
                    val spoken =
                        if (item is MathLeaf && item.k == "num" && next != null && isPeriod(next)) {
                            periodPrefix(item.t)
                        } else if (item.k == "abs" && isSimple((item as MathBox).c[0]) &&
                            index < node.c.size - 1
                        ) {
                            of(item) + closing("endAbs")
                        } else {
                            of(item)
                        }
                    val own =
                        if (fractionNeedsParens(
                                node.c,
                                index,
                            )
                        ) {
                            listOf(Token("(", Kind.Open)) + spoken + Token(")", Kind.Close)
                        } else {
                            spoken
                        }
                    when {
                        isMixed(node.c, index) -> listOf(word("and")) + own
                        speechNeedsTimes(node.c, index) -> listOf(Token(w.getValue("·"), Kind.Word)) + own
                        else -> own
                    }
                }
            }

            "frac" -> {
                val (a, b) = node.c
                if (isSimple(a) && isSimple(b)) {
                    of(a) + word("over") + of(b)
                } else {
                    listOf(word("fraction"), comma, word("numerator")) + of(a) + listOf(comma, word("denominator")) + of(b) +
                        closing("endFraction")
                }
            }

            "sqrt" -> {
                listOf(word("sqrt")) + of(node.c[0]) + if (isSimple(node.c[0])) emptyList() else closing("endRoot")
            }

            "root" -> {
                val (index, body) = node.c
                val cube = children(index).singleOrNull()?.let { it.k == "num" && it.leafText() == "3" } == true
                val head = if (cube) listOf(word("cbrt")) else listOf(word("root")) + of(index) + word("rootOf")
                head + of(body) + if (isSimple(body)) emptyList() else closing("endRoot")
            }

            "sup" -> {
                base(node.c[0]) + power(node.c[1])
            }

            "sub" -> {
                base(node.c[0]) + index(node.c[1])
            }

            "subsup" -> {
                base(node.c[0]) + index(node.c[1]) + power(node.c[2])
            }

            "over" -> {
                if (isPeriod(node)) of(node.c[0]) + word("repeating") else listOf(word("segment")) + of(node.c[0])
            }

            "abs" -> {
                listOf(word("abs")) + of(node.c[0]) + if (isSimple(node.c[0])) emptyList() else closing("endAbs")
            }

            else -> {
                error("unknown node ${node.k}")
            }
        }
    }

    private fun op(t: String): List<Token> =
        when (t) {
            "(", "[", "{" -> listOf(Token(t, Kind.Open))
            ")", "]", "}" -> listOf(Token(t, Kind.Close))
            ",", ";" -> listOf(Token(t, Kind.Comma))
            ":", "." -> listOf(Token(t, Kind.Glue))
            else -> listOf(Token(w[t] ?: t, Kind.Word))
        }

    private fun base(node: MathNode): List<Token> {
        val tokens = of(node)
        return if (wrapsBase(node)) listOf(Token("(", Kind.Open)) + tokens + Token(")", Kind.Close) else tokens
    }

    private fun power(arg: MathNode): List<Token> {
        val single = children(arg).singleOrNull()?.takeIf { it.k == "num" }?.leafText()
        if (single == "2") return listOf(word("squared"))
        if (single == "3") return listOf(word("cubed"))
        return listOf(word("power")) + of(arg) + if (isSimple(arg)) emptyList() else closing("endPower")
    }

    private fun index(arg: MathNode): List<Token> = listOf(word("sub")) + of(arg) + if (isSimple(arg)) emptyList() else closing("endSub")
}

private fun join(tokens: List<Token>): String {
    // Запятая перед другой запятой, закрывающей скобкой или в конце лишняя: «…, end fraction» в конце формулы.
    val kept =
        tokens.filterIndexed { i, token ->
            token.kind != Kind.Comma ||
                (i > 0 && i + 1 < tokens.size && tokens[i + 1].kind != Kind.Comma && tokens[i + 1].kind != Kind.Close)
        }
    val out = StringBuilder()
    kept.forEachIndexed { i, token ->
        val prev = kept.getOrNull(i - 1)
        val tight =
            prev == null || prev.kind == Kind.Open || prev.kind == Kind.Glue || token.kind == Kind.Close ||
                token.kind == Kind.Comma || token.kind == Kind.Glue ||
                (token.kind == Kind.Open && (prev.kind == Kind.Id || prev.t == WORDS_EN.getValue("′") || prev.t == WORDS_RU.getValue("′")))
        if (!tight) out.append(' ')
        out.append(token.t)
    }
    return out.toString()
}

fun mathSpeech(
    source: String,
    english: Boolean,
): String = treeSpeech(parseMath(source), english)

fun treeSpeech(
    tree: MathNode,
    english: Boolean,
): String = join(Speaker(if (english) WORDS_EN else WORDS_RU).of(tree))

fun treePlain(tree: MathNode): String = plainOf(tree)
