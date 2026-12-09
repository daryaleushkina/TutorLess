package dev.greprepapp.app.feature.math

import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.createFontFamilyResolver
import androidx.compose.ui.text.style.Hyphens
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.sp
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Где лежит маркер выделения *…* (Marker.kt): под каждым куском выделения на своей строке. */
@RunWith(RobolectricTestRunner::class)
class MarkerTest {
    private val measurer =
        TextMeasurer(createFontFamilyResolver(ApplicationProvider.getApplicationContext()), Density(1f), LayoutDirection.Ltr)

    private val style = TextStyle(fontSize = 16.sp, lineHeight = 24.sp, lineBreak = LineBreak.Simple, hyphens = Hyphens.None)

    // Выделение переносится внутри слова («cost-effective»: после дефиса или посреди слова — как решит перенос), строка
    // кончается без хвостового пробела. Конец такой строки Compose относит к следующей, и правый край маркера уезжал в
    // начало строки: рамка от левого края до начала выделения, а слово голое. Под каждым куском выделения — от его начала
    // (или левого края строки) до его конца (или правого края строки).
    @Test fun aMarkWrappedInsideAHyphenatedWordCoversItsPartOfEachLine() {
        val text = marked("Это *cost-effective* решение")
        val start = text.text.indexOf("cost")
        val end = start + "cost-effective".length
        val layout =
            measurer.measure(
                text,
                style,
                constraints = Constraints(maxWidth = measurer.measure("Это cost-", style).size.width + 2),
            )
        val lines = layout.getLineForOffset(start)..layout.getLineForOffset(end - 1)
        // Проверка самого случая: хоть одна строка кончается внутри выделения, и не пробелом.
        assertTrue(
            lines.any { line ->
                layout.getLineEnd(line) in (start + 1) until end &&
                    !text.text[layout.getLineEnd(line) - 1].isWhitespace()
            },
        )
        val rects = markRects(text, layout, markMetrics(measurer, style))
        assertEquals(rects.toString(), lines.count(), rects.size)
        rects.zip(lines.toList()).forEach { (rect, line) ->
            val left = if (line == lines.first) layout.getHorizontalPosition(start, true) else layout.getLineLeft(line)
            val right = if (line == lines.last) layout.getHorizontalPosition(end, true) else layout.getLineRight(line)
            assertEquals("строка $line: $rect", left, rect.left, 0.5f)
            assertEquals("строка $line: $rect", right, rect.right, 0.5f)
            assertTrue(rect.right > rect.left)
            assertEquals(line == lines.first, rect.start)
            assertEquals(line == lines.last, rect.end)
        }
    }
}
