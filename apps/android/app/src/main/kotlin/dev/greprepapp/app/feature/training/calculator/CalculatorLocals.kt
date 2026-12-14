package dev.greprepapp.app.feature.training.calculator

import androidx.compose.ui.geometry.Rect

/** Поля ответа на экране (у дроби — два) в координатах окна: окно калькулятора на планшете их обходит, как у веба. */
internal class CalculatorFields {
    // Не состояние Compose: поле сообщает рамку на каждом кадре прокрутки, а окно обходит его только при открытии, смене
    // вопроса и размере, как у веба, — иначе экран пересобирался бы каждый кадр, а окно прыгало (обзор кода 3б-2).
    private val fields = HashMap<String, Rect>()

    fun report(
        tag: String,
        bounds: Rect,
    ) {
        fields[tag] = bounds
    }

    /** Общая рамка всех полей; полей нет — null. */
    val union: Rect? get() =
        fields.values.reduceOrNull {
            a,
            b,
            ->
            Rect(minOf(a.left, b.left), minOf(a.top, b.top), maxOf(a.right, b.right), maxOf(a.bottom, b.bottom))
        }
}

/**
 * Связь поля ответа с калькулятором сессии: перенос числа (transfer), куда сообщать границы полей (fields) и свёрнута ли
 * шторка (folded) — её сворачивают ради поля, и оно поднимается над ней, как у веба.
 */
internal class CalculatorLink(
    val transfer: CalculatorTransfer?,
    val fields: CalculatorFields,
    val folded: Boolean,
    val onTransferred: (Int) -> Unit,
)
