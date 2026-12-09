package dev.greprepapp.app.feature.theory

import dev.greprepapp.app.testing.TheoryFixtures
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Разбор схемы по белому списку: известное — в дерево, незнакомое — мимо, битое — словесное описание. */
@RunWith(RobolectricTestRunner::class)
class SvgDiagramParserTest {
    private fun svg(body: String) = "<svg viewBox=\"0 0 300 200\">$body</svg>"

    private fun single(body: String): SvgNode = SvgDiagramParser.parse(svg(body))!!.nodes.single()

    @Test fun serverExampleBecomesATree() {
        val diagram = SvgDiagramParser.parse(TheoryFixtures.TRIANGLE)!!
        assertEquals(200f, diagram.width)
        assertEquals(120f, diagram.height)
        val polygon = diagram.nodes[0] as SvgNode.Poly
        assertTrue(polygon.closed)
        assertEquals(listOf(20f, 100f, 180f, 100f, 70f, 20f), polygon.points)
        assertEquals(setOf("line", "area"), polygon.classes)
        val point = diagram.nodes[1] as SvgNode.Ellipse
        assertEquals(3f, point.rx)
        assertEquals(3f, point.ry)
        val label = diagram.nodes.last() as SvgNode.Text
        assertEquals(Anchor.Middle, label.anchor)
        // Нижний индекс — свой кусок со сдвигом dy и своим классом.
        assertEquals(listOf("x", "1"), label.runs.map { it.text })
        assertEquals(4f, label.runs[1].dy)
        assertEquals(setOf("label-small"), label.runs[1].classes)
        // Классы подписи — у самого text; его текст и tspan без класса берут их при рисовании, как в CSS веба.
        assertEquals(setOf("label-accent"), label.classes)
        assertEquals(emptySet<String>(), label.runs[0].classes)
    }

    @Test fun everyWhitelistedShapeIsRead() {
        val nodes =
            SvgDiagramParser
                .parse(
                    svg(
                        "<line x1=\"1\" y1=\"2\" x2=\"3\" y2=\"4\" class=\"line dashed\"/>" +
                            "<polyline points=\"0,0 10,10 20,0\" class=\"line\"/>" +
                            "<path d=\"M210,50 A100,100 0 0,1 210,210 Z\" class=\"accent\"/>" +
                            "<ellipse cx=\"5\" cy=\"6\" rx=\"7\" ry=\"8\"/>" +
                            "<rect x=\"1\" y=\"2\" width=\"30\" height=\"10\" rx=\"20\" class=\"area-accent\"/>" +
                            "<g class=\"muted\" transform=\"translate(10, 20) rotate(45 5 5)\"><circle cx=\"1\" cy=\"1\" r=\"2\"/></g>",
                    ),
                )!!
                .nodes
        val line = nodes[0] as SvgNode.Line
        assertEquals(listOf(1f, 2f, 3f, 4f), listOf(line.x1, line.y1, line.x2, line.y2))
        assertEquals(false, (nodes[1] as SvgNode.Poly).closed)
        assertEquals("M210,50 A100,100 0 0,1 210,210 Z", (nodes[2] as SvgNode.Path).d)
        assertEquals(8f, (nodes[3] as SvgNode.Ellipse).ry)
        val rect = nodes[4] as SvgNode.Rect
        // rx больше половины высоты не бывает; ry без своего значения берёт rx.
        assertEquals(15f, rect.rx)
        assertEquals(5f, rect.ry)
        val group = nodes[5] as SvgNode.Group
        assertEquals(listOf(SvgTransform.Translate(10f, 20f), SvgTransform.Rotate(45f, 5f, 5f)), group.transforms)
        assertEquals(setOf("muted"), group.classes)
        assertTrue(group.children.single() is SvgNode.Ellipse)
    }

    @Test fun unknownElementsAttributesAndClassesAreSkipped() {
        val nodes =
            SvgDiagramParser
                .parse(
                    svg(
                        "<script>alert(1)</script><image href=\"x\"/><foreignObject><p>x</p></foreignObject>" +
                            "<svg viewBox=\"0 0 1 1\"><line x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\"/></svg>" +
                            "<line x1=\"0\" y1=\"0\" x2=\"5\" y2=\"5\" class=\"line evil\" style=\"stroke:red\" onclick=\"x()\"/>" +
                            "<x:line xmlns:x=\"urn:other\" x1=\"0\" y1=\"0\" x2=\"9\" y2=\"9\"/>",
                    ),
                )!!
                .nodes
        val line = nodes.single() as SvgNode.Line
        assertEquals(setOf("line"), line.classes)
    }

    @Test fun badShapesAreDroppedNotGuessed() {
        val nodes =
            SvgDiagramParser
                .parse(
                    svg(
                        "<circle cx=\"1\" cy=\"1\"/><circle r=\"-2\"/><ellipse rx=\"3\"/><rect width=\"0\" height=\"3\"/>" +
                            "<polygon points=\"1,2\"/><polyline points=\"1,2 3\"/><path d=\" \"/>" +
                            "<line x1=\"1e3\" y1=\"0\" x2=\"5\" y2=\"5\"/>",
                    ),
                )!!
                .nodes
        // Координата не числом договора — по умолчанию ноль, как в SVG, а не падение.
        assertEquals(0f, (nodes.single() as SvgNode.Line).x1)
    }

    @Test fun transformsOutsideTheWhitelistAreIgnoredAsAWhole() {
        for (transform in listOf(
            "scale(2)",
            "translate(1,2) skewX(3)",
            "rotate(1 2)",
            "translate(a)",
            "translate(1,2,3)",
            "matrix(1 0 0 1 0 0)",
            "translate(1),",
            "translate(1),,rotate(2)",
        )) {
            val node = single("<line x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\" transform=\"$transform\"/>")
            assertEquals(transform, emptyList<SvgTransform>(), node.transforms)
        }
        assertEquals(listOf(SvgTransform.Translate(3f, 0f)), single("<g transform=\"translate(3)\"/>").transforms)
        assertEquals(listOf(SvgTransform.Rotate(-90f, 0f, 0f)), single("<g transform=\"rotate(-90)\"/>").transforms)
        // Запись, которую пропускает сервер (svg_test.go): пробел перед скобкой, запятая между звеньями.
        assertEquals(
            listOf(SvgTransform.Translate(10f, 20f), SvgTransform.Rotate(45f, 0f, 0f), SvgTransform.Translate(-0.5f, 0f)),
            single("<g transform=\"translate(10, 20) rotate(45),translate(-0.5)\"/>").transforms,
        )
        assertEquals(listOf(SvgTransform.Rotate(-90f, 8f, 90f)), single("<g transform=\"rotate (-90 8 90)\"/>").transforms)
    }

    @Test fun textCollapsesSpacesAndKeepsChunks() {
        val text =
            single(
                "<text x=\"10\" y=\"20\" dx=\"2\" dy=\"-1\" text-anchor=\"end\" dominant-baseline=\"middle\" class=\"label\">\n" +
                    "  so   ___ <tspan x=\"40\" y=\"30\" dx=\"1\">next</tspan>  <b>bold</b>\n</text>",
            ) as SvgNode.Text
        assertEquals(Anchor.End, text.anchor)
        assertEquals(Baseline.Middle, text.baseline)
        assertEquals(listOf("so ___ ", "next", " "), text.runs.map { it.text })
        assertEquals(2f, text.runs[0].dx)
        assertEquals(-1f, text.runs[0].dy)
        assertEquals(40f, text.runs[1].x)
        assertEquals(30f, text.runs[1].y)
        assertEquals(1f, text.runs[1].dx)
        assertEquals(setOf("label"), text.classes)
        assertEquals(emptySet<String>(), text.runs[1].classes)
        val hanging = single("<text dominant-baseline=\"hanging\"><tspan dx=\"3\">a</tspan></text>") as SvgNode.Text
        assertEquals(Baseline.Hanging, hanging.baseline)
        assertEquals(Anchor.Start, hanging.anchor)
        assertEquals(3f, hanging.runs.single().dx)
        assertEquals(Anchor.Middle, (single("<text text-anchor=\"middle\">a</text>") as SvgNode.Text).anchor)
        assertEquals(Baseline.Alphabetic, (single("<text dominant-baseline=\"auto\">a</text>") as SvgNode.Text).baseline)
    }

    // dx и dy у text сдвигают первый знак подписи, даже если перед первым tspan в разметке перенос строки и отступ: этот
    // кусок схлопывается в ничто, а сдвиг переходит к следующему.
    @Test fun textShiftSurvivesTheWhitespaceBeforeTheFirstTspan() {
        val text =
            single(
                "<text x=\"10\" y=\"20\" dx=\"3\" dy=\"-2\" class=\"label\">\n  <tspan>A</tspan><tspan dx=\"1\">B</tspan>\n</text>",
            ) as SvgNode.Text
        assertEquals(listOf("A", "B"), text.runs.map { it.text })
        assertEquals(3f, text.runs[0].dx)
        assertEquals(-2f, text.runs[0].dy)
        assertEquals(1f, text.runs[1].dx)
        assertEquals(0f, text.runs[1].dy)
    }

    @Test fun brokenOrForeignRootGivesNoDiagram() {
        for (bad in listOf(
            "",
            "<svg viewBox=\"0 0 300 200\"><line></svg>",
            "<svg><line x1=\"0\"/></svg>",
            "<svg viewBox=\"0 0 641 10\"/>",
            "<svg viewBox=\"0 0 0 10\"/>",
            "<svg viewBox=\"10 0 100 10\"/>",
            "<html viewBox=\"0 0 10 10\"/>",
            "<svg xmlns=\"urn:other\" viewBox=\"0 0 10 10\"/>",
            "<!DOCTYPE svg [<!ENTITY a \"aaaa\">]><svg viewBox=\"0 0 10 10\"><text>&a;</text></svg>",
            "text only",
            "<svg viewBox=\"0 0 10 10\">" + "a".repeat(20_001) + "</svg>",
        )) {
            assertNull(bad.take(40), SvgDiagramParser.parse(bad))
        }
        // Предел — в символах, как у сервера: 𝑥 вне BMP — один символ, хотя в UTF-16 их два.
        val wrapper = "<svg viewBox=\"0 0 10 10\"><text></text></svg>"
        val nearLimit = wrapper.replace("<text>", "<text>" + "𝑥".repeat(20_000 - wrapper.length))
        assertNotNull(SvgDiagramParser.parse(nearLimit))
    }

    @Test fun nestingDeeperThanTheServerAllowsIsCut() {
        val deep = (1..20).joinToString("") { "<g>" } + "<line x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\"/>" + (1..20).joinToString("") { "</g>" }
        var node: SvgNode? = SvgDiagramParser.parse(svg(deep))!!.nodes.single()
        var depth = 0
        while (node is SvgNode.Group) {
            depth++
            node = node.children.singleOrNull()
        }
        assertEquals(16, depth)
        assertNull(node)
    }
}
