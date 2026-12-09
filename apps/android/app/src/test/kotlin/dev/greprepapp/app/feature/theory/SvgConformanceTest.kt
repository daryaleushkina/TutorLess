package dev.greprepapp.app.feature.theory

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Общие случаи схемы теории (api/conformance/svg.json): сервер пропускает при импорте ровно те значения, которые рисуют
 * веб, Android и Apple, а схема целиком рисуется или заменяется описанием одинаково на всех клиентах.
 */
@RunWith(RobolectricTestRunner::class)
class SvgConformanceTest {
    private val fixture: JsonObject =
        checkNotNull(javaClass.getResourceAsStream("/svg.json")) { "Missing api/conformance/svg.json test resource" }
            .bufferedReader()
            .use { Json.parseToJsonElement(it.readText()).jsonObject }

    /** Вид значения → «рисуется ли»: та же грамматика, что у сервера (svgvalues.go). */
    private val grammar: Map<String, (String) -> Boolean> =
        mapOf(
            "number" to { value -> SvgValues.number(value) != null },
            "size" to { value -> SvgValues.size(value) != null },
            "points" to { value -> SvgValues.points(value) != null },
            "path" to SvgValues::path,
            "transform" to { value -> SvgValues.transform(value) != null },
            "viewBox" to { value -> SvgValues.viewBox(value) != null },
        )

    @Test fun everyValueIsReadLikeTheServerReadsIt() {
        val values = fixture.getValue("values").jsonObject
        // Новый вид в общем файле без проверки здесь — ошибка теста, а не тихий пропуск.
        assertEquals(grammar.keys, values.keys)
        val wrong =
            values.flatMap { (kind, cases) ->
                val accepts = grammar.getValue(kind)
                val valid =
                    cases.jsonObject
                        .getValue("valid")
                        .jsonArray
                        .map { it.jsonPrimitive.content }
                val invalid =
                    cases.jsonObject
                        .getValue("invalid")
                        .jsonArray
                        .map { it.jsonPrimitive.content }
                check(valid.isNotEmpty() && invalid.isNotEmpty())
                valid.filterNot(accepts).map { "$kind «$it» должно рисоваться" } +
                    invalid.filter(accepts).map { "$kind «$it» не должно рисоваться" }
            }
        assertEquals(emptyList<String>(), wrong)
    }

    @Test fun documentsAreDrawnOrDescribedLikeOnEveryClient() {
        val documents = fixture.getValue("documents").jsonArray
        check(documents.isNotEmpty())
        val wrong =
            documents.mapNotNull { document ->
                val case = document.jsonObject
                val name = case.getValue("name").jsonPrimitive.content
                val drawn = case.getValue("drawn").jsonPrimitive.boolean
                val parsed = SvgDiagramParser.parse(case.getValue("svg").jsonPrimitive.content) != null
                if (parsed == drawn) null else "$name: drawn=$drawn, а разбор ${if (parsed) "рисует" else "не рисует"}"
            }
        assertEquals(emptyList<String>(), wrong)
    }

    @Test fun parsedValuesKeepTheirNumbers() {
        assertEquals(-0.5f, SvgValues.number("-.5"))
        assertEquals(listOf(0f, 0f, 10f, 10f), SvgValues.points(" 0 , 0 10,10 "))
        assertEquals(360f to 0.5f, SvgValues.viewBox("0 0 360 .5"))
        assertEquals(
            listOf(SvgTransform.Translate(1f, 2f), SvgTransform.Rotate(-90f, 8f, 90f), SvgTransform.Translate(3f, 0f)),
            SvgValues.transform(" translate( 1 , 2 ) rotate(-90, 8, 90),translate(3)"),
        )
    }
}
