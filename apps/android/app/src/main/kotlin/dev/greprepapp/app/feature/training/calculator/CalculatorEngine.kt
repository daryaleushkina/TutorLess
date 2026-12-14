package dev.greprepapp.app.feature.training.calculator

import java.math.BigInteger

/*
 * Калькулятор экзамена GRE — как у веба (`apps/web/src/training/calculator/engine.ts`), общие примеры трёх клиентов —
 * `api/conformance/calculator.json`. Поведение — как на экзамене (решение Даши 17.11.2026: «всё как на реальном
 * экзамене»; ETS, «GRE Guidelines to Using the On-screen Calculator»): на дисплее до 8 цифр, результат больше
 * 99 999 999 — ошибка, меньше 0,0000001 — ноль, ошибку снимает только C, порядок действий арифметический, √ и ±
 * действуют на число на дисплее, память — как у обычного калькулятора. Числа — точные дроби: 1 ÷ 3 × 3 = 1.
 */

private const val DISPLAY_DIGITS = 8
private val LIMIT = BigInteger.TEN.pow(DISPLAY_DIGITS)
private const val ROOT_DIGITS = 30
private const val MAX_TOKENS = 256
private val TWO = BigInteger.valueOf(2)

/** Точная дробь в несократимом виде, знаменатель положителен. */
data class Fraction(
    val n: BigInteger,
    val d: BigInteger,
) {
    companion object {
        val ZERO = Fraction(BigInteger.ZERO, BigInteger.ONE)
    }
}

enum class CalculatorError(
    val code: String,
) {
    DIVISION_ZERO("division_zero"),
    NEGATIVE_ROOT("negative_root"),
    OVERFLOW("overflow"),
    PARENTHESES("parentheses"),
    INCOMPLETE("incomplete"),
}

/** Элемент выражения: число, знак действия или скобка. */
sealed interface CalculatorToken {
    data class Number(
        val value: Fraction,
    ) : CalculatorToken

    data class Operator(
        val sign: Char,
    ) : CalculatorToken

    data object Open : CalculatorToken

    data object Close : CalculatorToken
}

/**
 * Состояние калькулятора. shown — точное значение того, что сейчас на дисплее: с ним работают √, ± и M+, когда своего
 * операнда ещё нет. announcement растёт, когда калькулятор объявляет диктору результат или ошибку (не на каждую цифру).
 */
data class CalculatorState(
    val tokens: List<CalculatorToken> = emptyList(),
    val entry: String = "",
    val value: Fraction? = null,
    val memory: Fraction = Fraction.ZERO,
    val shown: Fraction = Fraction.ZERO,
    val display: String = "",
    val expression: String = "",
    val error: CalculatorError? = null,
    val evaluated: Boolean = false,
    val announcement: Int = 0,
) {
    val hasMemory: Boolean get() = memory.n.signum() != 0
}

private class CalculationError(
    val error: CalculatorError,
) : Exception(error.code)

private fun power(n: Int): BigInteger = BigInteger.TEN.pow(n)

private fun fraction(
    n: BigInteger,
    d: BigInteger = BigInteger.ONE,
): Fraction {
    if (d.signum() == 0) throw CalculationError(CalculatorError.DIVISION_ZERO)
    val sign = if (d.signum() < 0) -1 else 1
    val gcd = n.gcd(d).takeIf { it.signum() != 0 } ?: BigInteger.ONE
    return Fraction(n.multiply(BigInteger.valueOf(sign.toLong())) / gcd, d.abs() / gcd)
}

private fun decimal(input: String): Fraction {
    val negative = input.startsWith("-")
    val digits = input.removePrefix("-")
    val whole = digits.substringBefore('.')
    val part = digits.substringAfter('.', "")
    val value = fraction(BigInteger(whole.ifEmpty { "0" } + part), power(part.length))
    return if (negative) value.copy(n = value.n.negate()) else value
}

/** Дисплей на 8 цифр: целая часть и знаки после точки делят их между собой; округление — половина от нуля. */
private fun format(value: Fraction): String {
    val n = value.n.abs()
    // Меньше 10⁻⁷ по модулю — ноль, как у ETS (и без «-0»).
    if (n * power(DISPLAY_DIGITS - 1) < value.d) return "0"
    // Больше 99 999 999 — ERROR, как у ETS, ещё до округления: 99 999 999,4 тоже больше.
    if (n > (LIMIT - BigInteger.ONE) * value.d) throw CalculationError(CalculatorError.OVERFLOW)
    val whole = n / value.d
    val decimals = maxOf(0, DISPLAY_DIGITS - (if (whole.signum() != 0) whole.toString().length else 1))
    val scaled = (n * power(decimals) * TWO + value.d) / (value.d * TWO)
    val digits = scaled.toString().padStart(decimals + 1, '0')
    val integer = digits.substring(0, digits.length - decimals)
    val tail = digits.substring(digits.length - decimals).trimEnd('0')
    return (if (value.n.signum() < 0) "-" else "") + integer + (if (tail.isNotEmpty()) ".$tail" else "")
}

private fun operation(
    a: Fraction,
    op: Char,
    b: Fraction,
): Fraction =
    when (op) {
        '+' -> fraction(a.n * b.d + b.n * a.d, a.d * b.d)
        '−' -> fraction(a.n * b.d - b.n * a.d, a.d * b.d)
        '×' -> fraction(a.n * b.n, a.d * b.d)
        else -> fraction(a.n * b.d, a.d * b.n)
    }

/** Целый корень (Ньютон, как у веба): BigInteger.sqrt() есть только с Android 12, а приложение — с Android 8. */
private fun isqrt(n: BigInteger): BigInteger {
    if (n < TWO) return n
    var root = BigInteger.ONE.shiftLeft((n.bitLength() + 1) / 2)
    while (true) {
        val next = (root + n / root) / TWO
        if (next >= root) return root
        root = next
    }
}

private fun sqrt(value: Fraction): Fraction {
    if (value.n.signum() < 0) throw CalculationError(CalculatorError.NEGATIVE_ROOT)
    // Полные квадраты — точно: иначе (1 ÷ 9) √ × 3 − 1 оставляет хвост вместо нуля.
    val n = isqrt(value.n)
    val d = isqrt(value.d)
    if (n * n == value.n && d * d == value.d) return fraction(n, d)
    // Остальное — 30 верных знаков, намного больше 8 на дисплее.
    return fraction(isqrt(value.n * value.d * power(ROOT_DIGITS * 2)), value.d * power(ROOT_DIGITS))
}

private fun evaluate(tokens: List<CalculatorToken>): Fraction {
    var cursor = 0

    fun sum(): Fraction {
        fun atom(): Fraction =
            when (val token = tokens.getOrNull(cursor++)) {
                is CalculatorToken.Number -> {
                    token.value
                }

                CalculatorToken.Open -> {
                    val result = sum()
                    if (tokens.getOrNull(cursor++) != CalculatorToken.Close) throw CalculationError(CalculatorError.PARENTHESES)
                    result
                }

                else -> {
                    throw CalculationError(if (token == CalculatorToken.Close) CalculatorError.PARENTHESES else CalculatorError.INCOMPLETE)
                }
            }

        fun product(): Fraction {
            var result = atom()
            while (true) {
                val op = (tokens.getOrNull(cursor) as? CalculatorToken.Operator)?.sign?.takeIf { it == '×' || it == '÷' } ?: break
                cursor++
                result = operation(result, op, atom())
            }
            return result
        }

        var result = product()
        while (true) {
            val op = (tokens.getOrNull(cursor) as? CalculatorToken.Operator)?.sign?.takeIf { it == '+' || it == '−' } ?: break
            cursor++
            result = operation(result, op, product())
        }
        return result
    }
    val result = sum()
    if (cursor != tokens.size) throw CalculationError(CalculatorError.PARENTHESES)
    return result
}

private fun expression(tokens: List<CalculatorToken>): String =
    tokens.joinToString(" ") {
        when (it) {
            is CalculatorToken.Number -> format(it.value)
            is CalculatorToken.Operator -> it.sign.toString()
            CalculatorToken.Open -> "("
            CalculatorToken.Close -> ")"
        }
    }

private fun CalculatorState.current(): Fraction? = if (entry.isNotEmpty()) decimal(entry) else value

private fun CalculatorState.flush(): MutableList<CalculatorToken> =
    tokens.toMutableList().also { list ->
        current()?.let {
            list +=
                CalculatorToken.Number(it)
        }
    }

private fun digitCount(entry: String): Int = entry.count { it in '0'..'9' }

/** Число встаёт на дисплей (format проверяет лимит) и объявляется. */
private fun CalculatorState.showing(value: Fraction): CalculatorState =
    copy(entry = "", value = value, shown = value, display = format(value), announcement = announcement + 1)

private fun CalculatorState.cleared(): CalculatorState = CalculatorState(memory = memory, announcement = announcement)

private val OPERATORS = setOf('+', '−', '×', '÷')

private fun lastGroupStart(tokens: List<CalculatorToken>): Int {
    var nesting = 0
    for (i in tokens.indices.reversed()) {
        when (tokens[i]) {
            CalculatorToken.Close -> nesting++
            CalculatorToken.Open -> if (--nesting == 0) return i
            else -> Unit
        }
    }
    throw CalculationError(CalculatorError.PARENTHESES)
}

/** Последняя скобочная группа: её значение и выражение без неё. */
private fun removeGroup(tokens: List<CalculatorToken>): Pair<Fraction, List<CalculatorToken>> {
    val start = lastGroupStart(tokens)
    return evaluate(tokens.subList(start, tokens.size)) to tokens.subList(0, start)
}

/** Нажатие клавиши: новое состояние. Клавиатурные «,», «*», «/», «-» — то же, что «.», «×», «÷», «−». */
fun pressCalculator(
    previous: CalculatorState,
    input: String,
): CalculatorState {
    val key =
        when (input) {
            "," -> "."
            "*" -> "×"
            "/" -> "÷"
            "-" -> "−"
            else -> input
        }
    if (key == "C") return previous.cleared()
    // Ошибку снимает только C — как на экзамене.
    if (previous.error != null) return previous
    return try {
        press(previous, key)
    } catch (failure: CalculationError) {
        previous.copy(error = failure.error, display = "", announcement = previous.announcement + 1)
    }
}

private fun press(
    previous: CalculatorState,
    key: String,
): CalculatorState {
    var state = previous
    val last = state.tokens.lastOrNull()
    val result =
        when {
            key == "MC" -> {
                return state.copy(memory = Fraction.ZERO)
            }

            key.length == 1 && (key[0] in '0'..'9' || key[0] == '.') -> {
                return digit(state, key[0])
            }

            key == "CE" -> {
                if (state.evaluated) return state.cleared()
                var tokens = state.tokens
                if (state.current() == null && last == CalculatorToken.Close) tokens = removeGroup(tokens).second
                return state.copy(
                    tokens = tokens,
                    entry = "",
                    value = null,
                    shown = Fraction.ZERO,
                    display = "",
                    expression = expression(tokens),
                )
            }

            key == "MR" -> {
                if (state.evaluated) {
                    state = state.cleared()
                } else if (last == CalculatorToken.Close) {
                    state = state.copy(tokens = removeGroup(state.tokens).second)
                }
                return state.showing(state.memory).copy(expression = expression(state.tokens))
            }

            key == "M+" -> {
                // В память — число с дисплея; ввод на этом заканчивается, следующая цифра начинает новое число.
                val value = state.current() ?: state.shown
                val memory = operation(state.memory, '+', value)
                format(memory)
                return if (state.entry.isNotEmpty()) state.copy(entry = "", value = value, memory = memory) else state.copy(memory = memory)
            }

            key == "±" || key == "√" -> {
                return signOrRoot(state, key)
            }

            key == "(" -> {
                val tokens: MutableList<CalculatorToken> = if (state.evaluated) mutableListOf() else state.flush()
                val end = tokens.lastOrNull()
                if (end is CalculatorToken.Number || end == CalculatorToken.Close) tokens += CalculatorToken.Operator('×')
                tokens += CalculatorToken.Open
                state.copy(tokens = tokens, entry = "", value = null, evaluated = false, expression = expression(tokens))
            }

            key == ")" -> {
                val tokens = state.flush()
                if (tokens.count { it == CalculatorToken.Open } <= tokens.count { it == CalculatorToken.Close }) {
                    throw CalculationError(CalculatorError.PARENTHESES)
                }
                tokens += CalculatorToken.Close
                val group = evaluate(tokens.subList(lastGroupStart(tokens), tokens.size))
                state.copy(
                    tokens = tokens,
                    entry = "",
                    value = null,
                    shown = group,
                    display = format(group),
                    expression = expression(tokens),
                )
            }

            key.length == 1 && key[0] in OPERATORS -> {
                val sign = key[0]
                val tokens: MutableList<CalculatorToken> =
                    if (state.evaluated) mutableListOf(CalculatorToken.Number(state.current() ?: Fraction.ZERO)) else state.flush()
                if (tokens.lastOrNull() is CalculatorToken.Operator) {
                    tokens[tokens.lastIndex] = CalculatorToken.Operator(sign)
                } else {
                    // Знак в начале или после «(» действует на ноль: «− (2 + 3)» — это 0 − 5.
                    if (tokens.isEmpty() || tokens.last() == CalculatorToken.Open) tokens += CalculatorToken.Number(Fraction.ZERO)
                    tokens += CalculatorToken.Operator(sign)
                }
                state.copy(tokens = tokens, entry = "", value = null, evaluated = false, expression = expression(tokens))
            }

            key == "=" -> {
                if (state.evaluated || (state.tokens.isEmpty() && state.current() == null)) return state
                val tokens = state.flush()
                return state
                    .copy(tokens = emptyList())
                    .showing(evaluate(tokens))
                    .copy(expression = "${expression(tokens)} =", evaluated = true)
            }

            else -> {
                return state
            }
        }
    if (result.tokens.size > MAX_TOKENS) throw CalculationError(CalculatorError.OVERFLOW)
    return result
}

private fun digit(
    previous: CalculatorState,
    key: Char,
): CalculatorState {
    var state = previous
    if (state.evaluated) state = state.cleared()
    if (state.entry.isEmpty() && state.value == null && state.tokens.lastOrNull() == CalculatorToken.Close) {
        state = state.copy(tokens = state.tokens + CalculatorToken.Operator('×'))
    }
    var entry = state.entry.ifEmpty { if (key == '.') "0" else "" }
    if (key == '.' && '.' in entry) return state
    entry = LEADING_ZEROS.replace(entry + key, "$1")
    if (digitCount(entry) > DISPLAY_DIGITS) return state
    return state.copy(entry = entry, value = null, shown = decimal(entry), display = entry, expression = expression(state.tokens))
}

private val LEADING_ZEROS = Regex("^(-?)0+(?=\\d)")

private fun signOrRoot(
    previous: CalculatorState,
    key: String,
): CalculatorState {
    var state = previous
    if (key == "±" && state.entry.isNotEmpty()) {
        // У нуля знака нет: «-0» не показывается и не уходит в ответ.
        if (decimal(state.entry).n.signum() == 0) return state
        val entry = if (state.entry.startsWith("-")) state.entry.substring(1) else "-${state.entry}"
        return state.copy(entry = entry, shown = decimal(entry), display = entry, announcement = state.announcement + 1)
    }
    if (state.evaluated) state = state.copy(evaluated = false)
    var value = state.current()
    if (value == null && state.tokens.lastOrNull() == CalculatorToken.Close) {
        val (group, rest) = removeGroup(state.tokens)
        value = group
        state = state.copy(tokens = rest)
    }
    // После знака действия берётся число с дисплея: 9 + √ — это 9 + 3.
    val operand = value ?: state.shown
    val next = if (key == "±") operand.copy(n = operand.n.negate()) else sqrt(operand)
    return state.showing(next).copy(expression = expression(state.tokens))
}

/** В ответ уходит ровно то, что на дисплее (Transfer Display у ETS); точка в конце ввода не нужна. null — переносить нечего. */
fun calculatorAnswer(state: CalculatorState): String? {
    if (state.error != null || state.display.isEmpty()) return null
    return state.display.removeSuffix(".")
}
