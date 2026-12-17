package dev.greprepapp.app.feature.math

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Обзор интерфейса #142: «красивый» перенос уносил тире в начало строки («полнота / — thorough.»). По норме типографики
 * пробел перед тире, отделённым пробелами, неразрывный; дефис и тире в диапазоне не трогаем, формулы — тоже. Те же
 * случаи, что у веба.
 */
class DashTest {
    @Test fun aSpacedDashStaysOnItsLine() {
        listOf(
            "нужна полнота — thorough." to "нужна полнота\u00a0— thorough.",
            "Depot 1 — weekly parcels" to "Depot 1\u00a0— weekly parcels",
            "range 2–3 days" to "range 2–3 days",
            "a – b" to "a\u00a0– b",
            "well-known" to "well-known",
            "уже\u00a0— готово" to "уже\u00a0— готово",
            "конец —" to "конец —",
            "два  — пробела" to "два\u00a0\u00a0— пробела",
            "x \\(a – b\\) — y" to "x \\(a – b\\)\u00a0— y",
            // Внешнее ревью: границы формулы — буквальные «\(» и «\)», а не любые две обратные косые черты.
            "\\(\\frac{1}{2}\\) — это \\(x\\)" to "\\(\\frac{1}{2}\\)\u00a0— это \\(x\\)",
        ).forEach { (text, expected) -> assertEquals(text, expected, noBreakBeforeDash(text)) }
    }
}
