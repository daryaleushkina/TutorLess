package dev.greprepapp.app.feature.training

import dev.greprepapp.api.models.DataFigure
import dev.greprepapp.api.models.DataSeries
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Общие примеры трёх клиентов: `api/conformance/figure-geometry.json` (веб — figureGeometry.test.ts). Robolectric — ради
 * android.icu: графемы режет BreakIterator Android.
 */
@RunWith(RobolectricTestRunner::class)
class FigureGeometryTest {
    @Serializable
    private data class ScaleCase(
        val name: String,
        val series: List<List<Double>>,
        val ticks: List<Double>,
        val ratios: List<List<Double>>,
    )

    @Serializable
    private data class Bounds(
        val name: String,
        val values: List<Double>,
    )

    @Serializable
    private data class Value(
        val value: Double,
        val text: String,
    )

    @Serializable
    private data class Units(
        val text: String,
        val units: Double,
    )

    @Serializable
    private data class Label(
        val name: String,
        val text: String,
        val limit: Double = FigureGeometry.LABEL_LIMIT,
        val lines: List<String>,
    )

    @Serializable
    private data class Keep(
        val text: String,
        val repeat: Int,
        val limit: Double = FigureGeometry.LABEL_LIMIT,
    )

    @Serializable
    private data class Positions(
        val name: String,
        val positions: List<Double>,
        val top: Double,
        val bottom: Double,
        val gap: Double,
        val placed: List<Double>,
    )

    @Serializable
    private data class LineMetrics(
        val above: Double? = null,
        val below: Double? = null,
        val ascent: Double? = null,
        val descent: Double? = null,
        val marker: Double? = null,
        val top: Double? = null,
        val bottom: Double? = null,
        val gap: Double? = null,
    )

    @Serializable
    private data class LineCase(
        val name: String,
        val points: List<Double>,
        val placed: List<Double>,
        val own: List<List<List<Double>>> = emptyList(),
        val above: Double? = null,
        val below: Double? = null,
        val ascent: Double? = null,
        val descent: Double? = null,
        val marker: Double? = null,
        val top: Double? = null,
        val bottom: Double? = null,
        val gap: Double? = null,
    )

    @Serializable
    private data class LineLabels(
        val metrics: LineMetrics,
        val cases: List<LineCase>,
    )

    @Serializable
    private data class Valid(
        val name: String,
        val categories: List<String>,
        val series: List<List<Double>>,
        val valid: Boolean,
    )

    @Serializable
    private data class Cases(
        @SerialName("\$comment") val comment: String,
        val scale: List<ScaleCase>,
        val bounds: List<Bounds>,
        val values: List<Value>,
        val units: List<Units>,
        val labels: List<Label>,
        val keep: List<Keep>,
        val positions: List<Positions>,
        val lineLabels: LineLabels,
        val valid: List<Valid>,
    )

    private val cases =
        checkNotNull(
            javaClass.getResourceAsStream("/figure-geometry.json"),
        ) { "Missing api/conformance/figure-geometry.json test resource" }
            .bufferedReader()
            .use { Json.decodeFromString<Cases>(it.readText()) }

    private fun series(values: List<List<Double>>) = values.mapIndexed { index, v -> DataSeries("s$index", "Series $index", v) }

    @Test fun scalesFollowTheSharedExamples() {
        for (case in cases.scale) {
            val scale = FigureGeometry.scale(series(case.series))
            assertEquals(case.name, case.ticks, scale.ticks.map { it.value })
            case.ratios.forEach { (value, ratio) -> assertEquals("${case.name} $value", ratio, scale.ratio(value), 1e-12) }
            // Деление стоит там же, где значение его подписи.
            scale.ticks.forEach { tick ->
                assertEquals(case.name, tick.ratio, scale.ratio(FigureGeometry.value(tick.value).replace('−', '-').toDouble()), 0.0)
            }
        }
    }

    @Test fun everyScaleIsFiniteAndHoldsZero() {
        for (case in cases.bounds) {
            val scale = FigureGeometry.scale(series(listOf(case.values)))
            (case.values + 0.0).forEach { assertTrue("${case.name} $it", scale.ratio(it) in 0.0..1.0) }
            assertTrue(case.name, scale.ticks.all { it.value.isFinite() && it.ratio.isFinite() })
            assertTrue(case.name, scale.ratio(case.values.max()) <= scale.ratio(case.values.min()))
        }
    }

    @Test fun numbersAreWrittenLikeTheWeb() {
        cases.values.forEach { assertEquals("${it.value}", it.text, FigureGeometry.value(it.value)) }
    }

    @Test fun labelsWrapLikeTheWeb() {
        cases.units.forEach { assertEquals(it.text, it.units, FigureGeometry.labelUnits(it.text), 0.0) }
        cases.labels.forEach { assertEquals(it.name, it.lines, FigureGeometry.label(it.text, it.limit)) }
        for (case in cases.keep) {
            val label = case.text.repeat(case.repeat)
            val lines = FigureGeometry.label(label, case.limit)
            assertEquals(case.text, label, lines.joinToString(""))
            assertTrue(case.text, lines.all { FigureGeometry.labelUnits(it) <= case.limit })
        }
    }

    @Test fun pointLabelsMoveApart() {
        cases.positions.forEach { assertEquals(it.name, it.placed, FigureGeometry.labelPositions(it.positions, it.top, it.bottom, it.gap)) }
    }

    @Test fun lineLabelsKeepClearOfMarkers() {
        val base = cases.lineLabels.metrics
        for (case in cases.lineLabels.cases) {
            fun pick(
                own: Double?,
                shared: Double?,
            ) = checkNotNull(own ?: shared) { "${case.name}: no metric" }
            val metrics =
                FigureGeometry.LineLabelMetrics(
                    above = pick(case.above, base.above),
                    below = pick(case.below, base.below),
                    ascent = pick(case.ascent, base.ascent),
                    descent = pick(case.descent, base.descent),
                    marker = pick(case.marker, base.marker),
                    top = pick(case.top, base.top),
                    bottom = pick(case.bottom, base.bottom),
                    gap = pick(case.gap, base.gap),
                )
            val own = case.own.map { spans -> spans.map { (start, end) -> start to end } }
            assertEquals(case.name, case.placed, FigureGeometry.lineLabels(case.points, metrics, own))
        }
    }

    @Test fun onlyWellFormedFiguresAreDrawn() {
        for (case in cases.valid) {
            val figure = figure(case.categories, case.series)
            assertEquals(case.name, case.valid, FigureGeometry.valid(figure))
        }
        // NaN и бесконечность в JSON не записать: этот случай — только здесь.
        assertFalse(FigureGeometry.valid(figure(listOf("A", "B", "C"), listOf(listOf(Double.NaN, 0.0, Double.POSITIVE_INFINITY)))))
    }

    private fun figure(
        categories: List<String>,
        values: List<List<Double>>,
    ) = DataFigure("test", DataFigure.Kind.BAR, "Synthetic", "", "", "", categories, series(values), "Synthetic data.")
}
