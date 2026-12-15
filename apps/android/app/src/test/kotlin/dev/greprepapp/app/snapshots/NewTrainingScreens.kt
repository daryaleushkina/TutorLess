package dev.greprepapp.app.snapshots

import androidx.compose.runtime.Composable
import dev.greprepapp.api.models.NumericAnswer
import dev.greprepapp.api.models.Question
import dev.greprepapp.app.feature.training.RecordedAnswer
import dev.greprepapp.app.feature.training.Response
import dev.greprepapp.app.feature.training.SessionActions
import dev.greprepapp.app.feature.training.SessionContent
import dev.greprepapp.app.feature.training.SessionViewModel
import dev.greprepapp.app.feature.training.calculator.CalculatorState
import dev.greprepapp.app.feature.training.calculator.CalculatorUi
import dev.greprepapp.app.feature.training.calculator.pressCalculator
import dev.greprepapp.app.testing.NewQuestionFixtures as Q

object NewTrainingScreens {
    @Composable
    fun Screen(name: String) {
        val (question, response) =
            when (name) {
                "r7", "r7-review" -> Q.rc to Response.Options(listOf("B"))
                "r7-text" -> Q.rc to Response.Options()
                "r7-multi" -> Q.rcMulti to Response.Options(listOf("A", "C"))
                "r7-multi-review" -> Q.rcMulti to Response.Options(listOf("A", "B"))
                "r8", "r8-correct" -> Q.sentence to Response.Sentence("s5")
                "r8-wrong" -> Q.sentence to Response.Sentence("s3")
                "r10" -> Q.multi to Response.Options(listOf("B", "D"))
                "r10-checked" -> Q.multi to Response.Options(listOf("B", "C", "D"))
                "r11", "r11-correct" -> Q.number to Response.Numeric(NumericAnswer(number = "22.5"))
                "r11-bad" -> Q.number to Response.Numeric(NumericAnswer(number = "22,5,0"))
                "r11-long" -> Q.number to Response.Numeric(NumericAnswer(number = "2".repeat(129)))
                "r11b" -> Q.fraction to Response.Numeric(NumericAnswer(numerator = "9", denominator = "15"))
                "formula-qc" -> Q.formulaComparison to Response.Options()
                "formula-qc-review" -> Q.formulaComparison to Response.Options(listOf("A"))
                "formula-qc-long" -> Q.formulaLongGroup to Response.Options()
                "formula-choice" -> Q.formulaChoice to Response.Options()
                "formula-number" -> Q.formulaNumber to Response.Numeric(NumericAnswer(number = "3"))
                "figure-bar", "figure-bar-answer" -> Q.figureBar to Response.Options()
                "figure-line", "figure-line-answer" -> Q.figureLine to Response.Options()
                "figure-line-close" -> Q.figureLineClose to Response.Options()
                "figure-table", "figure-table-answer" -> Q.figureTable to Response.Options()
                "figure-table-wide" -> Q.figureWide to Response.Options()
                "calculator", "calculator-collapsed", "calculator-error" -> Q.number to Response.Options()
                else -> error("Unknown training snapshot: $name")
            }
        // Рисунки после ответа — как на снимках веба: после «Не знаю» (e2e/figures.ts).
        val dontKnow = name.startsWith("figure-") && name.endsWith("-answer")
        // Калькулятор R13 — те же клавиши, что у снимков веба (e2e, calculator-*): пример ETS и деление на ноль.
        val calculator =
            when (name) {
                "calculator", "calculator-collapsed" -> calculator("(8.4+9.3)÷70=±", collapsed = name == "calculator-collapsed")
                "calculator-error" -> calculator("1÷0=")
                else -> CalculatorUi()
            }
        SessionContent(
            calculator = calculator,
            state =
                state(
                    question,
                    response,
                    dontKnow ||
                        name in
                        setOf("r7-review", "r7-multi-review", "r8-correct", "r8-wrong", "r10-checked", "r11-correct", "formula-qc-review"),
                    dontKnow,
                ),
            repeat = SessionViewModel.RepeatState(),
            actions = SessionActions(),
        )
    }

    private fun calculator(
        keys: String,
        collapsed: Boolean = false,
    ) = CalculatorUi(
        open = true,
        collapsed = collapsed,
        state =
            keys
                .map { it.toString() }
                .fold(
                    CalculatorState(),
                ) { state, key -> pressCalculator(state, key) }
                .let { pressCalculator(it, "M+") },
    )

    private fun state(
        question: Question,
        response: Response,
        revealed: Boolean,
        dontKnow: Boolean = false,
    ): SessionViewModel.UiState {
        val training = TrainingScreens.stored(question)
        return SessionViewModel.UiState.Active(
            SessionViewModel.Screen(
                training.copy(
                    answers =
                        if (revealed) {
                            mapOf(0 to RecordedAnswer(0, response, dontKnow, false, "2026-10-06T09:02:00Z", 30_000))
                        } else {
                            emptyMap()
                        },
                ),
                0,
                response,
                null,
                false,
                false,
                false,
            ),
        )
    }
}
