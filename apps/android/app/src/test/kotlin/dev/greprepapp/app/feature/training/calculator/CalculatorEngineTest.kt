package dev.greprepapp.app.feature.training.calculator

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

/** Общие примеры трёх клиентов: `api/conformance/calculator.json` (веб — engine.test.ts). */
class CalculatorEngineTest {
    @Serializable
    private data class Display(
        val keys: String? = null,
        val press: List<String>? = null,
        val display: String,
    )

    @Serializable
    private data class Failure(
        val keys: String,
        val error: String,
    )

    @Serializable
    private data class Answer(
        val keys: String,
        val answer: String?,
    )

    @Serializable
    private data class Announcement(
        val keys: String,
        val count: Int,
    )

    @Serializable
    private data class Cases(
        @SerialName("\$comment") val comment: String,
        val displays: List<Display>,
        val errors: List<Failure>,
        val errorKeys: List<String>,
        val answers: List<Answer>,
        val announcements: List<Announcement>,
        val overflowKey: String,
        val overflowCount: Int,
    )

    private val cases =
        checkNotNull(javaClass.getResourceAsStream("/calculator.json")) { "Missing api/conformance/calculator.json test resource" }
            .bufferedReader()
            .use { Json.decodeFromString<Cases>(it.readText()) }

    /** Строка разбирается на клавиши; M+, MR, MC, CE и C — пробелами вокруг: «5 M+ C». */
    private fun keys(expression: String): List<String> =
        expression.split(' ').flatMap { part ->
            if (part in
                setOf("M+", "MR", "MC", "CE", "C")
            ) {
                listOf(part)
            } else {
                part.codePoints().toArray().map { String(Character.toChars(it)) }
            }
        }

    private fun calculate(input: List<String>): CalculatorState = input.fold(CalculatorState(), ::pressCalculator)

    @Test fun displaysFollowTheSharedExamples() {
        for (case in cases.displays) {
            val input = case.press ?: keys(checkNotNull(case.keys))
            assertEquals(input.joinToString(" "), case.display, calculate(input).display)
        }
    }

    @Test fun errorsAreClearedOnlyByC() {
        for (case in cases.errors) {
            val state = calculate(keys(case.keys))
            assertEquals(case.keys, case.error, state.error?.code)
            assertEquals(case.keys, "", state.display)
            for (key in cases.errorKeys) assertSame("${case.keys} $key", state, pressCalculator(state, key))
            val clear = pressCalculator(state, "C")
            assertNull(clear.error)
            assertEquals("7", pressCalculator(clear, "7").display)
        }
    }

    @Test fun transferSendsTheDisplay() {
        for (case in cases.answers) assertEquals(case.keys, case.answer, calculatorAnswer(calculate(keys(case.keys))))
    }

    @Test fun resultsAndErrorsAreAnnouncedDigitsAreNot() {
        for (case in cases.announcements) assertEquals(case.keys, case.count, calculate(keys(case.keys)).announcement)
    }

    @Test fun theExpressionIsBounded() {
        assertEquals(CalculatorError.OVERFLOW, calculate(List(cases.overflowCount) { cases.overflowKey }).error)
    }
}
