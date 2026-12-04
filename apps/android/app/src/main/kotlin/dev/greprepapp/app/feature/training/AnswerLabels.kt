package dev.greprepapp.app.feature.training

import dev.greprepapp.api.models.NumericEntry

/**
 * Подпись варианта внутри русской или английской фразы разбора и единицы у числа. Правила общие для трёх
 * клиентов — `api/conformance/answer-labels.json`.
 */
internal object AnswerLabels {
    private val proseEnd = Regex("[.!?…\\s]+$")
    private val formulaEnd = Regex("(?<![.…])[.?]+$")
    private val formulaEllipsis = Regex("(\\.\\.\\.|…)$")
    private val word = Regex("\\p{L}{2,}")
    private const val NBSP = ' '

    /**
     * #46 (решение Даши 04.12.2026): конечный знак предложения срезается, иначе «…increase.?»; несколько слов —
     * в кавычках, чтобы было видно, где кончается английский текст. Одно слово остаётся как есть. У формулы
     * срезается только одиночная «.» или «?»: «!» там — факториал («5!»), а многоточие — период или продолжение ряда
     * («0.333…», «1, 2, 3, …»).
     */
    fun label(
        text: String,
        english: Boolean,
    ): String {
        val trimmed = text.trim()
        val prose = word.findAll(trimmed).count() >= 2
        val bare =
            when {
                prose -> trimmed.replace(proseEnd, "")
                formulaEllipsis.containsMatchIn(trimmed) -> trimmed
                else -> trimmed.replace(formulaEnd, "")
            }
        if (bare.none { it.isWhitespace() }) return bare
        return if (english) "“$bare”" else "«$bare»"
    }

    /** «equivocal», «equivocal и obdurate», «a, b и c». */
    fun list(
        items: List<String>,
        english: Boolean,
    ): String {
        val labels = items.map { label(it, english) }
        if (labels.size <= 1) return labels.joinToString("")
        return labels.dropLast(1).joinToString(", ") + (if (english) " and " else " и ") + labels.last()
    }

    /**
     * #45: символ валюты слева — вплотную («$22.5»), слово — через неразрывный пробел; справа градус вплотную,
     * процент — через пробел по-русски и вплотную по-английски, остальное — через пробел. У дроби единиц нет:
     * сервер их там не принимает.
     */
    fun withUnits(
        value: String,
        entry: NumericEntry?,
        english: Boolean,
    ): String {
        if (entry?.format != NumericEntry.Format.NUMBER) return value
        val before = entry.unitBefore?.let { if (isSymbol(it)) it else "$it$NBSP" }.orEmpty()
        val after = entry.unitAfter?.let { if (it == "°" || (it == "%" && english)) it else "$NBSP$it" }.orEmpty()
        return before + value + after
    }

    private fun isSymbol(unit: String) = unit.codePointCount(0, unit.length) == 1 && !Character.isLetterOrDigit(unit.codePointAt(0))
}
