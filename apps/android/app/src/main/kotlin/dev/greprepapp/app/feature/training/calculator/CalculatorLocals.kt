package dev.greprepapp.app.feature.training.calculator

import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.geometry.Rect

/** Поля ответа на экране (у дроби — два) в координатах окна: окно калькулятора на планшете их обходит, как у веба. */
internal class CalculatorFields {
    private val fields = mutableStateMapOf<String, Rect>()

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

internal val LocalCalculatorFields = staticCompositionLocalOf<CalculatorFields?> { null }

/** Шторка калькулятора свёрнута до дисплея: её сворачивают ради поля ответа — оно поднимается над ней, как у веба. */
internal val LocalCalculatorFolded = compositionLocalOf { false }
