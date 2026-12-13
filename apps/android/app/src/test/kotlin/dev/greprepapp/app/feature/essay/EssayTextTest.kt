package dev.greprepapp.app.feature.essay

import dev.greprepapp.api.models.EssayBand
import dev.greprepapp.app.testing.EssayFixtures
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.math.BigDecimal
import java.time.Duration
import java.time.Instant

/** Правила текста эссе — те же, что у сервера (server/internal/essay) и веба (apps/web/src/mock/rules.ts). */
class EssayTextTest {
    @Test
    fun paragraphsAreNonEmptyLinesTrimmedLikeGo() {
        assertEquals(emptyList<String>(), essayParagraphs(""))
        assertEquals(emptyList<String>(), essayParagraphs(" \n\t\n\u00A0\n"))
        assertEquals(listOf("One.", "Two."), essayParagraphs("One.\n\nTwo."))
        assertEquals(listOf("One.", "Two."), essayParagraphs("  One.  \r\n\u2003Two.\u0085\n"))
        // U+001C Go пробелом не считает (Kotlin isWhitespace считал бы): строка из него — абзац, как у сервера.
        assertEquals(listOf("\u001C"), essayParagraphs("\u001C\n"))
        assertTrue(' '.isGoSpace())
        assertFalse('\u001F'.isGoSpace())
        assertFalse('a'.isGoSpace())
    }

    @Test
    fun spacesCollapseLikeTheServerComparesParagraphs() {
        assertEquals("One two three.", normalizeSpaces("  One\ttwo \u00A0 three.\u2003"))
        assertEquals("", normalizeSpaces(" \t "))
        assertEquals("Same.", normalizeSpaces("Same."))
    }

    @Test
    fun wordsAreCountedLikeTheServer() {
        // Те же случаи, что у веба (rules.test.ts, «счётчик слов совпадает с сервером»).
        val cases =
            listOf(
                "" to 0,
                "  " to 0,
                "One two" to 2,
                "It’s well-known: 42 cities!" to 4,
                "don't — stop" to 2,
                "Улицы и площади" to 3,
                "a\nb\tc" to 3,
                "I think - no, I know" to 5,
                "'quoted' word" to 2,
                "- ’ '" to 0,
            )
        cases.forEach { (text, words) -> assertEquals(text, words, countWords(text)) }
        // Буква вне базовой плоскости — одно слово, как руна у Go.
        assertEquals(2, countWords("𝐀bc dé"))
        assertEquals(1, countWords("٣٤"))
    }

    // Тренировочный оценщик кладёт цитату языка внутрь цитаты связности: пометка одна на объединённый кусок, номера —
    // всех советов, по порядку; отдельная цитата — своя пометка.
    @Test
    fun overlappingTipQuotesShareOneMarkWithEveryNumber() {
        assertEquals(
            listOf(TipMark(0..20, listOf(1, 2)), TipMark(30..35, listOf(3))),
            mergeTipMarks(listOf((30..35) to 3, (0..20) to 1, (5..9) to 2)),
        )
        // Задевающие друг друга — тоже одна пометка на весь общий кусок.
        assertEquals(listOf(TipMark(0..25, listOf(1, 2))), mergeTipMarks(listOf((10..25) to 2, (0..20) to 1)))
        // Соседние, но не пересекающиеся — две.
        assertEquals(listOf(TipMark(0..4, listOf(2)), TipMark(5..9, listOf(1))), mergeTipMarks(listOf((5..9) to 1, (0..4) to 2)))
    }

    @Test
    fun quoteIsFoundTheWayTheServerMatchesIt() {
        val paragraph = "Closing a city  center to cars is usually presented as simple gain: cleaner air — and “quiet” streets."
        assertEquals(
            paragraph.indexOf("as simple gain").let { it until it + "as simple gain".length },
            quoteRange(paragraph, "as simple gain"),
        )
        // Регистр, многоточия и кавычки по краям, число пробелов, вид кавычек и тире — не важны.
        val range = quoteRange(paragraph, "…CITY center to…")!!
        assertEquals("city  center to", paragraph.substring(range))
        // Кавычка на краю цитаты срезается, как у сервера (trimQuote): пометка кончается на слове.
        assertEquals("air — and “quiet", paragraph.substring(quoteRange(paragraph, "air - and \"quiet\"")!!))
        assertNull(quoteRange(paragraph, "not in the text"))
        assertNull(quoteRange(paragraph, " “…” "))
    }

    @Test
    fun diffKeepsSameWordsAndGroupsEdits() {
        assertEquals(listOf(DiffPart(DiffKind.Same, "One two.")), wordDiff("One two.", "One two."))
        assertEquals(
            listOf(DiffPart(DiffKind.Same, "With those "), DiffPart(DiffKind.Added, "exceptions "), DiffPart(DiffKind.Same, "in place.")),
            wordDiff("With those in place.", "With those exceptions in place."),
        )
        // Две соседние правки с пробелом между ними — одно «было» и одно «стало», а не лоскуты на каждом слове.
        assertEquals(
            listOf(
                DiffPart(DiffKind.Same, "Keep "),
                DiffPart(DiffKind.Removed, "old words"),
                DiffPart(DiffKind.Added, "new text"),
                DiffPart(DiffKind.Same, " here."),
            ),
            wordDiff("Keep old words here.", "Keep new text here."),
        )
        assertEquals(listOf(DiffPart(DiffKind.Removed, "Gone.")), wordDiff("Gone.", ""))
        assertEquals(listOf(DiffPart(DiffKind.Added, "New.")), wordDiff("", "New."))
        assertEquals(emptyList<DiffPart>(), wordDiff("", ""))
    }

    @Test
    fun diffInsideUnchangedEdgesUsesTheTable() {
        val parts = wordDiff("A b c d e f.", "A x c y e f.")
        assertEquals(
            listOf(
                DiffPart(DiffKind.Same, "A "),
                DiffPart(DiffKind.Removed, "b"),
                DiffPart(DiffKind.Added, "x"),
                DiffPart(DiffKind.Same, " c "),
                DiffPart(DiffKind.Removed, "d"),
                DiffPart(DiffKind.Added, "y"),
                DiffPart(DiffKind.Same, " e f."),
            ),
            parts,
        )
        // Слово переехало: общее остаётся на месте, а не уходит в правку.
        assertEquals(
            listOf(
                DiffPart(DiffKind.Same, "one "),
                DiffPart(DiffKind.Removed, "two "),
                DiffPart(DiffKind.Same, "three"),
                DiffPart(DiffKind.Added, " two"),
            ),
            wordDiff("one two three", "one three two"),
        )
    }

    @Test
    fun rewrittenSentenceReadsAsOneEditNotPatches() {
        val parts = wordDiff(EssayFixtures.paragraphs[3], EssayFixtures.REWRITTEN_PARAGRAPH)
        // Как в макете X10: второе предложение заменено целиком, в третьем добавлено одно слово.
        assertEquals(
            parts.joinToString("\n"),
            listOf(DiffKind.Same, DiffKind.Removed, DiffKind.Added, DiffKind.Same, DiffKind.Added, DiffKind.Same),
            parts.map { it.kind },
        )
        assertEquals("This does not defeat the claim so much as qualify it. ", parts[0].text)
        assertTrue(parts[1].text.startsWith("The cities where") && parts[1].text.endsWith("night buses."))
        assertTrue(parts[2].text.startsWith("Pontevedra") && parts[2].text.endsWith("own garages."))
        assertEquals(" exceptions", parts[4].text)
        // Текст «было» и «стало» собирается из кусков без потерь.
        assertEquals(EssayFixtures.paragraphs[3], parts.filter { it.kind != DiffKind.Added }.joinToString("") { it.text })
        assertEquals(EssayFixtures.REWRITTEN_PARAGRAPH, parts.filter { it.kind != DiffKind.Removed }.joinToString("") { it.text })
        // На экране убранное и добавленное встык разделены пробелом.
        assertEquals(DiffPart(DiffKind.Same, " "), separated(parts)[2])
        assertEquals(
            listOf(DiffPart(DiffKind.Removed, "a "), DiffPart(DiffKind.Added, "b")),
            separated(listOf(DiffPart(DiffKind.Removed, "a "), DiffPart(DiffKind.Added, "b"))),
        )
    }

    @Test
    fun hugeRewriteFallsBackToWholeBeforeAndAfter() {
        val before = (1..1200).joinToString(" ") { "a$it" }
        val after = (1..1200).joinToString(" ") { "b$it" }
        assertEquals(listOf(DiffPart(DiffKind.Removed, before), DiffPart(DiffKind.Added, after)), wordDiff(before, after))
    }

    @Test
    fun scoresUseTheLanguageDecimalSeparator() {
        assertEquals("4", formatScore(BigDecimal("4"), ','))
        assertEquals("4", formatScore(BigDecimal("4.0"), ','))
        assertEquals("3,5", formatScore(BigDecimal("3.5"), ','))
        assertEquals("3.5", formatScore(BigDecimal("3.5"), '.'))
        assertEquals("0", formatScore(BigDecimal.ZERO, ','))
        assertEquals("6", formatScore(BigDecimal("6"), ','))
        // Не на шаге 0,5 — к ближайшей половине.
        assertEquals("3,5", formatScore(BigDecimal("3.4"), ','))
        assertEquals("4", formatScore(BigDecimal("3.8"), ','))
        assertEquals("3,5–4,5", bandRange(EssayBand(BigDecimal("3.5"), BigDecimal("4.5"), BigDecimal("4")), ','))
        assertEquals("2.5–3.5", bandRange(EssayBand(BigDecimal("2.5"), BigDecimal("3.5"), BigDecimal("3")), '.'))
        assertEquals("4", bandRange(EssayBand(BigDecimal("4"), BigDecimal("4"), BigDecimal("4")), ','))
    }

    @Test
    fun minutesCountAStartedMinuteAsWhole() {
        val start = Instant.parse("2026-12-10T11:00:00Z")
        assertEquals(0, writingMinutes(start, start))
        assertEquals(1, writingMinutes(start, start.plusSeconds(1)))
        assertEquals(30, writingMinutes(start, start.plusSeconds(30 * 60)))
        assertEquals(31, writingMinutes(start, start.plusSeconds(30 * 60 + 20)))
        // Часы устройства ушли назад — не меньше нуля; сутки и больше — предел договора.
        assertEquals(0, writingMinutes(start, start.minusSeconds(90)))
        assertEquals(1440, writingMinutes(start, start.plusSeconds(3 * 24 * 3600)))
    }

    @Test
    fun timerCountsDownToZeroAndPrintsMinutesAndSeconds() {
        val start = Instant.parse("2026-12-10T11:00:00Z")
        assertEquals(Duration.ofMinutes(30), timeLeft(start, start))
        assertEquals(Duration.ofSeconds(1), timeLeft(start, start.plusSeconds(30 * 60 - 1)))
        assertEquals(Duration.ZERO, timeLeft(start, start.plusSeconds(40 * 60)))
        assertEquals("30:00", clockText(Duration.ofMinutes(30)))
        assertEquals("29:41", clockText(Duration.ofSeconds(29 * 60 + 41)))
        assertEquals("0:05", clockText(Duration.ofSeconds(5)))
    }

    // Как веб (essay/rules.test.ts, #79): часы устройства спешат на 5 минут — сервер начал эссе в 10:00 по своим и ответил
    // в 10:01, устройство получило ответ в 10:06 по своим: начало по часам устройства 10:05, на таймере 29 минут, а не 24.
    @Test
    fun essayStartMovesToTheDeviceClockByServerNowOnce() {
        val server = EssayFixtures.writing.copy(startedAt = "2026-12-10T10:00:00Z", serverNow = "2026-12-10T10:01:00Z")
        val received = Instant.parse("2026-12-10T10:06:00Z")
        val device = essayOnDevice(server, received)
        assertEquals("2026-12-10T10:05:00Z", device.startedAt)
        assertNull(device.serverNow)
        assertEquals(Duration.ofMinutes(29), timeLeft(parseTime(device.startedAt)!!, received))
        // Отстающие часы — в другую сторону; доли секунды не теряются.
        assertEquals(
            "2026-12-10T09:55:00.250Z",
            essayOnDevice(server.copy(serverNow = "2026-12-10T10:01:00.250Z"), Instant.parse("2026-12-10T09:56:00.500Z")).startedAt,
        )
        // Уже приведённое и эссе без serverNow — как есть; неразобранное время — начало как есть.
        assertEquals(device, essayOnDevice(device, Instant.parse("2026-12-10T11:00:00Z")))
        assertEquals(EssayFixtures.writing, essayOnDevice(EssayFixtures.writing, received))
        assertEquals(server.copy(serverNow = null), essayOnDevice(server.copy(serverNow = "soon"), received))
    }

    @Test
    fun timesParseWithZoneOrOffsetAndBadOnesAreNull() {
        assertEquals(Instant.parse("2026-12-10T09:00:00Z"), parseTime("2026-12-10T12:00:00+03:00"))
        assertEquals(Instant.parse("2026-12-10T09:00:00.123456Z"), parseTime("2026-12-10T09:00:00.123456Z"))
        assertNull(parseTime("yesterday"))
    }
}
