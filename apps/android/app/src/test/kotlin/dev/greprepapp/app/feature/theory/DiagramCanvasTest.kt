package dev.greprepapp.app.feature.theory

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.font.createFontFamilyResolver
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.test.core.app.ApplicationProvider
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.Gp
import dev.greprepapp.design.GpTheme
import dev.greprepapp.design.StudySection
import greprep.design.GpColors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Схема по своду DESIGN.md («Схема теории (R18)»): классы группы действуют вместе с классами элемента (договор,
 * TheoryBlock.svg), толщины, пунктир, кегль и цвета подписей — одни на веб, Apple и Android.
 */
@RunWith(RobolectricTestRunner::class)
class DiagramCanvasTest {
    @get:Rule val compose = createAppComposeRule()

    private val palette =
        DiagramPalette(
            line = Color(0xFF000001),
            strong = Color(0xFF000002),
            muted = Color(0xFF000003),
            accent = Color(0xFF000004),
            accentText = Color(0xFF000005),
            area = Color(0xFF000006),
            areaAccent = Color(0xFF000007),
            label = Color(0xFF000008),
            labelSmall = Color(0xFF000009),
        )

    // Плотность 1: единица схемы — один пиксель, кегль подписи в пикселях равен её размеру в единицах.
    private val measurer =
        TextMeasurer(createFontFamilyResolver(ApplicationProvider.getApplicationContext()), Density(1f), LayoutDirection.Ltr)

    private fun ops(body: String) =
        diagramOps(SvgDiagramParser.parse("<svg viewBox=\"0 0 300 200\">$body</svg>")!!, palette, measurer, Density(1f), TextStyle())

    private fun shape(body: String) = ops(body).single() as DrawOp.Shape

    private fun labels(body: String) = (ops(body).single() as DrawOp.Label).pieces.map { it.first.layoutInput.style }

    // Каскад как CSS веба (api/conformance/svg.json, styles; полный набор — SvgConformanceTest): свойство, которое свои
    // классы не задают, приходит от группы, а заданное своим классом — своё. Раньше классы группы просто складывались со
    // своими, и групповой класс перебивал свой.
    @Test fun groupClassesFillInWhatTheElementsOwnDoNotSet() {
        val dashed = shape("<g class=\"muted\"><line x1=\"0\" y1=\"0\" x2=\"9\" y2=\"9\" class=\"dashed\"/></g>")
        assertEquals(palette.muted, dashed.stroke)
        assertTrue(dashed.dashed)
        val nested = shape("<g class=\"accent\"><g class=\"bold\"><path d=\"M0 0 L9 9\" class=\"line\"/></g></g>")
        assertEquals(palette.line, nested.stroke)
        assertEquals(DiagramStyle.STROKE, nested.strokeWidth)
        val inherited = shape("<g class=\"accent\"><g class=\"bold\"><path d=\"M0 0 L9 9\"/></g></g>")
        assertEquals(palette.accent, inherited.stroke)
        assertEquals(DiagramStyle.STROKE_BOLD, inherited.strokeWidth)
        assertEquals(palette.label, labels("<g class=\"muted\"><text x=\"1\" y=\"9\" class=\"label\">a</text></g>").single().color)
        assertEquals(palette.muted, labels("<g class=\"muted\"><text x=\"1\" y=\"9\">a</text></g>").single().color)
    }

    @Test fun strokesFollowTheSharedTable() {
        assertEquals(2f, shape("<line x1=\"0\" y1=\"0\" x2=\"9\" y2=\"9\" class=\"line\"/>").strokeWidth)
        assertEquals(1.25f, shape("<line x1=\"0\" y1=\"0\" x2=\"9\" y2=\"9\" class=\"line thin\"/>").strokeWidth)
        assertEquals(3f, shape("<line x1=\"0\" y1=\"0\" x2=\"9\" y2=\"9\" class=\"line bold\"/>").strokeWidth)
        val accent = shape("<line x1=\"0\" y1=\"0\" x2=\"9\" y2=\"9\" class=\"accent\"/>")
        assertEquals(2.5f, accent.strokeWidth)
        assertEquals(palette.accent, accent.stroke)
        // Как в CSS веба: толщина thin и bold перекрывает толщину accent.
        assertEquals(1.25f, shape("<line x1=\"0\" y1=\"0\" x2=\"9\" y2=\"9\" class=\"accent thin\"/>").strokeWidth)
        assertEquals(listOf(6f, 5f), listOf(DiagramStyle.DASH, DiagramStyle.GAP))
        assertEquals(palette.area, shape("<rect width=\"9\" height=\"9\" class=\"line area\"/>").fill)
        val point = shape("<circle cx=\"5\" cy=\"5\" r=\"5\" class=\"point accent\"/>")
        assertEquals(palette.accent, point.fill)
    }

    @Test fun labelsAreSixteenAndThirteenUnitsInTheTextFont() {
        val (label, small) = labels("<text x=\"1\" y=\"20\" class=\"label\">a<tspan class=\"label-small\">1</tspan></text>")
        assertEquals(16f, label.fontSize.value)
        assertEquals(FontWeight.Medium, label.fontWeight)
        assertEquals(palette.label, label.color)
        assertEquals(13f, small.fontSize.value)
        assertEquals(FontWeight.Medium, small.fontWeight)
        assertEquals(palette.labelSmall, small.color)
        // Индекс акцентной подписи — мелкий и text-2, жирность — от подписи, как у веба (tspan наследует свойства text).
        val (accent, index) =
            labels(
                "<text x=\"1\" y=\"20\" class=\"label-accent\">x<tspan dy=\"4\" class=\"label-small\">1</tspan></text>",
            )
        assertEquals(palette.accentText, accent.color)
        assertEquals(FontWeight.Bold, accent.fontWeight)
        assertEquals(16f, accent.fontSize.value)
        assertEquals(palette.labelSmall, index.color)
        assertEquals(FontWeight.Bold, index.fontWeight)
        assertEquals(13f, index.fontSize.value)
        // Кусок tspan без своих классов — как вся подпись.
        val (plain, tail) = labels("<text x=\"1\" y=\"20\" class=\"label-small muted\">a<tspan dy=\"4\">1</tspan></text>")
        assertEquals(palette.muted, plain.color)
        assertEquals(plain, tail)
    }

    @Test fun themeGivesAreaSurfaceThreeAndAccentTheSectionInk() {
        lateinit var colors: GpColors
        lateinit var verbal: DiagramPalette
        compose.setContent {
            GpTheme {
                colors = Gp.colors
                verbal = diagramPalette(StudySection.Verbal)
            }
        }
        compose.waitForIdle()
        assertEquals(colors.surface3, verbal.area)
        assertEquals(colors.verbalInk, verbal.accent)
        assertEquals(colors.verbalInk, verbal.accentText)
        assertEquals(colors.verbalSoft, verbal.areaAccent)
        assertEquals(colors.text3, verbal.muted)
    }
}
