package dev.greprepapp.app.feature.training

import dev.greprepapp.api.models.NumericEntry
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

/** Общие примеры трёх клиентов (#45, #46): `api/conformance/answer-labels.json`. */
class AnswerLabelsTest {
    @Serializable
    private data class Label(
        val name: String,
        val text: String,
        val ru: String,
        val en: String,
    )

    @Serializable
    private data class Items(
        val name: String,
        val items: List<String>,
        val ru: String,
        val en: String,
    )

    @Serializable
    private data class Units(
        val name: String,
        val value: String,
        val unitBefore: String? = null,
        val unitAfter: String? = null,
        val ru: String,
        val en: String,
    )

    @Serializable
    private data class Examples(
        val labels: List<Label>,
        val lists: List<Items>,
        val units: List<Units>,
    )

    private val examples =
        checkNotNull(javaClass.getResourceAsStream("/answer-labels.json")) { "Missing api/conformance/answer-labels.json test resource" }
            .bufferedReader()
            .use { Json.decodeFromString<Examples>(it.readText()) }

    @Test fun labelsFollowTheSharedExamples() {
        for (english in listOf(false, true)) {
            examples.labels.forEach { assertEquals(it.name, if (english) it.en else it.ru, AnswerLabels.label(it.text, english)) }
            examples.lists.forEach { assertEquals(it.name, if (english) it.en else it.ru, AnswerLabels.list(it.items, english)) }
            examples.units.forEach {
                val entry = NumericEntry(NumericEntry.Format.NUMBER, unitBefore = it.unitBefore, unitAfter = it.unitAfter)
                assertEquals(it.name, if (english) it.en else it.ru, AnswerLabels.withUnits(it.value, entry, english))
            }
        }
    }

    @Test fun fractionsAndMissingEntriesCarryNoUnits() {
        assertEquals("1/2", AnswerLabels.withUnits("1/2", NumericEntry(NumericEntry.Format.FRACTION, unitAfter = "%"), english = false))
        assertEquals("3", AnswerLabels.withUnits("3", null, english = true))
    }
}
