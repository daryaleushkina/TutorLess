package dev.greprepapp.app.feature.training.calculator

import androidx.compose.ui.unit.IntOffset
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import javax.inject.Inject
import javax.inject.Singleton

/** Число, перенесённое в поле ответа (Transfer Display): id отличает повторный перенос того же числа; поле — вопроса questionId. */
data class CalculatorTransfer(
    val id: Int,
    val questionId: String,
    val text: String,
)

/**
 * Калькулятор сессии на экране. open — открыт; collapsed — шторка телефона свёрнута до дисплея (решение Даши 13.11.2026);
 * position — левый верхний угол окна планшета, null — у правого края под шапкой; transfer — последний перенос в поле.
 */
data class CalculatorUi(
    val open: Boolean = false,
    val collapsed: Boolean = false,
    val state: CalculatorState = CalculatorState(),
    val position: IntOffset? = null,
    val transfer: CalculatorTransfer? = null,
)

/**
 * Калькуляторы сессий — в памяти приложения, как Map у веба (`calculator/store.ts`): число и память переживают уход с
 * экрана тренировки и поворот, но не перезапуск приложения (у веба — перезагрузку страницы). Итог тренировки стирает.
 */
@Singleton
class SessionCalculators
    @Inject
    constructor() {
        private val sessions = HashMap<String, MutableStateFlow<CalculatorUi>>()

        @Synchronized
        fun of(sessionId: String): StateFlow<CalculatorUi> = flow(sessionId).asStateFlow()

        @Synchronized
        fun update(
            sessionId: String,
            change: (CalculatorUi) -> CalculatorUi,
        ) = flow(sessionId).update(change)

        /** Итог: число и память больше не нужны. Поток остаётся — экран, который на него смотрит, видит пустой калькулятор. */
        @Synchronized
        fun clear(sessionId: String) {
            sessions[sessionId]?.value = CalculatorUi()
        }

        private fun flow(sessionId: String) = sessions.getOrPut(sessionId) { MutableStateFlow(CalculatorUi()) }
    }
