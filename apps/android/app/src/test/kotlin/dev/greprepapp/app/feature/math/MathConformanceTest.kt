package dev.greprepapp.app.feature.math

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/** Общие примеры формул (#23): сервер, веб, Android и Apple разбирают, пишут строкой и озвучивают одинаково. */
class MathConformanceTest {
    private val fixture =
        checkNotNull(javaClass.getResourceAsStream("/math.json")) { "Missing api/conformance/math.json test resource" }
            .bufferedReader()
            .use { Json.parseToJsonElement(it.readText()).jsonObject }

    private fun JsonElement.str(key: String) = jsonObject.getValue(key).jsonPrimitive.content

    private fun tree(node: MathNode): JsonElement =
        when (node) {
            is MathLeaf -> JsonObject(mapOf("k" to JsonPrimitive(node.k), "t" to JsonPrimitive(node.t)))
            is MathBox -> JsonObject(mapOf("k" to JsonPrimitive(node.k), "c" to JsonArray(node.c.map(::tree))))
        }

    @Test fun formulasMatchTheSharedExamples() {
        val formulas = fixture.getValue("formulas").jsonArray
        check(formulas.size > 50)
        for (c in formulas) {
            val name = c.str("name")
            val source = c.str("source")
            val parsed = parseMath(source)
            assertEquals("$name: tree", c.jsonObject.getValue("tree"), tree(parsed))
            assertEquals("$name: plain", c.str("plain"), mathPlain(source))
            val speech = c.jsonObject.getValue("speech")
            assertEquals("$name: speech en", speech.str("en"), mathSpeech(source, english = true))
            assertEquals("$name: speech ru", speech.str("ru"), mathSpeech(source, english = false))
        }
    }

    @Test fun invalidFormulasAreRejected() {
        for (c in fixture.getValue("invalidFormulas").jsonArray) {
            assertThrows(c.str("name"), MathError::class.java) { parseMath(c.str("source")) }
        }
    }

    @Test fun textsSplitIntoSegments() {
        for (c in fixture.getValue("texts").jsonArray) {
            val expected =
                c.jsonObject.getValue("segments").jsonArray.map {
                    val o = it.jsonObject
                    o["math"]?.let { m -> Segment.Math(m.jsonPrimitive.content) } ?: Segment.Text(o.getValue("text").jsonPrimitive.content)
                }
            assertEquals(c.str("name"), expected, mathSegments(c.str("text")))
            assertEquals(c.str("name"), c.str("plain"), plainText(c.str("text")))
        }
        for (c in fixture.getValue("invalidTexts").jsonArray) {
            assertThrows(c.str("name"), MathError::class.java) { mathSegments(c.str("text")) }
        }
        assertEquals("If \\(x > 1, then", plainText("If \\(x > 1, then"))
    }
}
