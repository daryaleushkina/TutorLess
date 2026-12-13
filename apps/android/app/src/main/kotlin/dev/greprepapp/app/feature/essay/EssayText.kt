package dev.greprepapp.app.feature.essay

import dev.greprepapp.api.models.Essay
import dev.greprepapp.api.models.EssayBand
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Duration
import java.time.Instant
import java.util.Locale

/*
 * Правила текста эссе — те же, что у сервера (server/internal/essay): абзацы, счёт слов, поиск цитаты совета. Номер
 * абзаца в советах и в «Переписать абзац» — индекс в списке абзацев, поэтому клиент делит текст ровно как сервер.
 */

/** Наименьшая длина эссе для оценки (essay.MinWords сервера): короче — 422 essay_too_short. */
const val ESSAY_MIN_WORDS = 50

/** Предел текста эссе в договоре (EssayBody.body, maxLength). */
const val ESSAY_MAX_LENGTH = 20_000

/** Предел переписанного абзаца в договоре (EssayRewriteRequest.text, maxLength). */
const val PARAGRAPH_MAX_LENGTH = 5_000

/** Время тренировочного эссе с таймером, как в экзамене (essay.TimedMinutes сервера). */
val ESSAY_TIME: Duration = Duration.ofMinutes(30)

/** Предел минут письма в договоре (EssayEvaluate.minutes, maximum). */
private const val MAX_MINUTES = 1440L

/**
 * unicode.IsSpace Go: управляющие пробелы Latin-1 и NEL плюс всё, что Unicode относит к разделителям (Zs, Zl, Zp).
 * Char.isWhitespace Kotlin сюда не годится: он считает пробелом и разделители полей U+001C–U+001F, а Go — нет.
 */
internal fun Char.isGoSpace(): Boolean =
    this == '\t' || this == '\n' || this == '\u000B' || this == '\u000C' || this == '\r' || this == '\u0085' || Character.isSpaceChar(this)

/** Абзацы — как essay.Paragraphs сервера: непустые строки текста без пробелов по краям. */
fun essayParagraphs(body: String): List<String> = body.split('\n').map { line -> line.trim { it.isGoSpace() } }.filter { it.isNotEmpty() }

/**
 * Пробелы схлопнуты, края без них — как strings.Join(strings.Fields(s), " ") сервера: так он решает, что абзац не
 * изменился (тот же текст — 400, проверка не тратится).
 */
fun normalizeSpaces(text: String): String = text.split { it.isGoSpace() }.filter { it.isNotEmpty() }.joinToString(" ")

/** split по признаку знака: у Kotlin есть только по разделителям-строкам. */
private fun String.split(isSeparator: (Char) -> Boolean): List<String> {
    val out = mutableListOf<String>()
    var start = 0
    for (i in indices) {
        if (isSeparator(this[i])) {
            out += substring(start, i)
            start = i + 1
        }
    }
    out += substring(start)
    return out
}

/**
 * Слова — как essay.CountWords сервера и countWords веба: куски из букв, цифр, апострофов и дефисов, в которых есть
 * хотя бы одна буква или цифра («don’t» и «well-known» — по одному слову, одинокое тире — не слово).
 */
fun countWords(text: String): Int {
    var words = 0
    var inWord = false
    var counted = false
    var i = 0
    while (i < text.length) {
        val point = text.codePointAt(i)
        val core = Character.isLetter(point) || Character.getType(point) == Character.DECIMAL_DIGIT_NUMBER.toInt()
        val joiner = point == '\''.code || point == '’'.code || point == '-'.code
        if (core || joiner) {
            if (!inWord) {
                inWord = true
                counted = false
            }
            if (core && !counted) {
                words++
                counted = true
            }
        } else {
            inWord = false
        }
        i += Character.charCount(point)
    }
    return words
}

/** Кавычки и тире, которые сервер не различает при поиске цитаты (quoteReplacer в scorer.go). */
private fun Char.quoteFold(): Char =
    when (this) {
        '’', '‘' -> '\''
        '“', '”', '«', '»' -> '"'
        '—', '–' -> '-'
        else -> Character.toLowerCase(this)
    }

/** Края цитаты, которые сервер срезает (trimQuote): кавычки, многоточия и точки, которые добавляет модель. */
private const val QUOTE_EDGES = " \t\"'“”«»‘’…."

/** Пометка советов в абзаце: подсвеченный кусок и номера всех советов, чьи цитаты в нём (с единицы, по порядку). */
data class TipMark(
    val range: IntRange,
    val numbers: List<Int>,
)

/**
 * Пометки из цитат советов абзаца (место и номер). Пересекающиеся и вложенные цитаты — тренировочный оценщик кладёт
 * цитату языка внутрь цитаты связности — одна пометка на объединённый кусок с номерами всех этих советов: номер не теряется.
 */
fun mergeTipMarks(marks: List<Pair<IntRange, Int>>): List<TipMark> {
    val merged = mutableListOf<TipMark>()
    marks.sortedWith(compareBy({ it.first.first }, { it.second })).forEach { (range, number) ->
        val last = merged.lastOrNull()
        if (last != null && range.first <= last.range.last) {
            merged[merged.lastIndex] = TipMark(last.range.first..maxOf(last.range.last, range.last), (last.numbers + number).sorted())
        } else {
            merged += TipMark(range, listOf(number))
        }
    }
    return merged
}

/**
 * Где в абзаце цитата совета: тот же поиск, что у сервера (normalizeQuote) — без разницы в регистре, виде кавычек и
 * тире, числе пробелов и кавычках с многоточиями по краям. Возвращает места в исходном абзаце (конец — не включая)
 * или null, если цитаты в абзаце нет: тогда пометки в тексте нет, а совет остаётся.
 */
fun quoteRange(
    paragraph: String,
    quote: String,
): IntRange? {
    val needle = fold(quote.trim { it.isGoSpace() }.trim { it in QUOTE_EDGES }).text
    if (needle.isEmpty()) return null
    val hay = fold(paragraph)
    val at = hay.text.indexOf(needle)
    if (at < 0) return null
    return hay.origins[at] until hay.origins[at + needle.length - 1] + 1
}

private class Folded(
    val text: String,
    val origins: IntArray,
)

/** Текст для поиска цитаты и место каждого его знака в исходном: пробелы схлопнуты в один, края без пробелов. */
private fun fold(source: String): Folded {
    val out = StringBuilder(source.length)
    val origins = IntArray(source.length)
    var pendingSpace = false
    source.forEachIndexed { index, char ->
        if (char.isGoSpace()) {
            pendingSpace = out.isNotEmpty()
        } else {
            if (pendingSpace) {
                origins[out.length] = index - 1
                out.append(' ')
                pendingSpace = false
            }
            origins[out.length] = index
            out.append(char.quoteFold())
        }
    }
    return Folded(out.toString(), origins)
}

/** Кусок «было — стало»: без изменений, убрано или добавлено. */
enum class DiffKind { Same, Removed, Added }

data class DiffPart(
    val kind: DiffKind,
    val text: String,
)

/** Больше клеток в таблице сравнения не считаем: абзац длиной в договорный предел показывается целиком «было» и «стало». */
private const val DIFF_CELLS_MAX = 1_000_000

/**
 * «Было — стало» внутри абзаца (макет X10, вариант Б): сравнение по словам, убранное — перед добавленным. Пробелы между
 * двумя правками уходят в обе правки, иначе зачёркнутое рвалось бы на каждом пробеле; короткое общее слово посреди
 * переписанного предложения — тоже (cleanup). Одинаковые начало и конец отрезаются до сравнения — обычная правка меняет
 * середину, и таблица выходит маленькой.
 */
fun wordDiff(
    before: String,
    after: String,
): List<DiffPart> {
    val a = tokens(before)
    val b = tokens(after)
    var head = 0
    while (head < a.size && head < b.size && a[head] == b[head]) head++
    var tail = 0
    while (tail < a.size - head && tail < b.size - head && a[a.size - 1 - tail] == b[b.size - 1 - tail]) tail++
    val middleA = a.subList(head, a.size - tail)
    val middleB = b.subList(head, b.size - tail)
    val raw = mutableListOf<DiffPart>()
    a.subList(0, head).forEach { raw += DiffPart(DiffKind.Same, it) }
    if ((middleA.size + 1).toLong() * (middleB.size + 1) > DIFF_CELLS_MAX) {
        raw += DiffPart(DiffKind.Removed, middleA.joinToString(""))
        raw += DiffPart(DiffKind.Added, middleB.joinToString(""))
    } else {
        raw += lcsDiff(middleA, middleB)
    }
    a.subList(a.size - tail, a.size).forEach { raw += DiffPart(DiffKind.Same, it) }
    return cleanup(merge(raw.filter { it.text.isNotEmpty() }))
}

/**
 * Смысловая чистка, как cleanupSemantic в diff-match-patch: общий кусок между двумя правками, короче каждой из них,
 * становится частью обеих. Иначе переписанное предложение рвалось бы на совпавших «residents» и «delivery» и читалось
 * лоскутами вместо «было одно предложение — стало другое».
 */
private fun cleanup(parts: List<DiffPart>): List<DiffPart> {
    var current = parts
    while (true) {
        val index =
            current.indices.firstOrNull { i ->
                val part = current[i]
                part.kind == DiffKind.Same &&
                    i > 0 &&
                    i < current.lastIndex &&
                    part.text.length < editSize(current, i - 1, -1) &&
                    part.text.length < editSize(current, i + 1, 1)
            } ?: return current
        val absorbed = current.toMutableList()
        val text = absorbed.removeAt(index).text
        absorbed.addAll(index, listOf(DiffPart(DiffKind.Removed, text), DiffPart(DiffKind.Added, text)))
        current = merge(absorbed)
    }
}

/** Размер правки рядом с общим куском: большее из убранного и добавленного; с краю общего куска нет правки — 0. */
private fun editSize(
    parts: List<DiffPart>,
    from: Int,
    step: Int,
): Int {
    var removed = 0
    var added = 0
    var i = from
    while (i in parts.indices && parts[i].kind != DiffKind.Same) {
        if (parts[i].kind == DiffKind.Removed) removed += parts[i].text.length else added += parts[i].text.length
        i += step
    }
    return maxOf(removed, added)
}

/** Слова и пробелы между ними — отдельными кусками: пробел совпадает с пробелом, и правка не съедает соседнее слово. */
private fun tokens(text: String): List<String> {
    val out = mutableListOf<String>()
    var start = 0
    for (i in 1..text.length) {
        if (i == text.length || text[i].isGoSpace() != text[start].isGoSpace()) {
            out += text.substring(start, i)
            start = i
        }
    }
    return out
}

private fun lcsDiff(
    a: List<String>,
    b: List<String>,
): List<DiffPart> {
    // lcs[i][j] — длина общей подпоследовательности хвостов a[i..] и b[j..]; таблица одной строкой.
    val width = b.size + 1
    val lcs = IntArray((a.size + 1) * width)
    for (i in a.indices.reversed()) {
        for (j in b.indices.reversed()) {
            lcs[i * width + j] =
                if (a[i] == b[j]) lcs[(i + 1) * width + j + 1] + 1 else maxOf(lcs[(i + 1) * width + j], lcs[i * width + j + 1])
        }
    }
    val out = mutableListOf<DiffPart>()
    var i = 0
    var j = 0
    while (i < a.size || j < b.size) {
        when {
            i < a.size && j < b.size && a[i] == b[j] -> {
                out += DiffPart(DiffKind.Same, a[i++])
                j++
            }

            j == b.size || (i < a.size && lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]) -> {
                out += DiffPart(DiffKind.Removed, a[i++])
            }

            else -> {
                out += DiffPart(DiffKind.Added, b[j++])
            }
        }
    }
    return out
}

/** Склеить соседние куски: правки подряд — в одно «убрано» и одно «добавлено», пробел между правками — в обе. */
private fun merge(parts: List<DiffPart>): List<DiffPart> {
    val out = mutableListOf<DiffPart>()
    var index = 0
    while (index < parts.size) {
        val part = parts[index]
        if (part.kind == DiffKind.Same) {
            val last = out.lastOrNull()
            if (last?.kind == DiffKind.Same) out[out.lastIndex] = DiffPart(DiffKind.Same, last.text + part.text) else out += part
            index++
            continue
        }
        val removed = StringBuilder()
        val added = StringBuilder()
        var end = index
        while (end < parts.size) {
            val next = parts[end]
            val bridge =
                next.kind == DiffKind.Same && next.text.all { it.isGoSpace() } &&
                    parts.getOrNull(end + 1)?.kind.let { it != null && it != DiffKind.Same }
            when {
                next.kind == DiffKind.Removed -> {
                    removed.append(next.text)
                }

                next.kind == DiffKind.Added -> {
                    added.append(next.text)
                }

                bridge -> {
                    removed.append(next.text)
                    added.append(next.text)
                }

                else -> {
                    break
                }
            }
            end++
        }
        if (removed.isNotEmpty()) out += DiffPart(DiffKind.Removed, removed.toString())
        if (added.isNotEmpty()) out += DiffPart(DiffKind.Added, added.toString())
        index = end
    }
    return out
}

/** Между убранным и добавленным встык — пробел, как у веба: иначе «permits forPontevedra» слипались бы в одно слово. */
fun separated(parts: List<DiffPart>): List<DiffPart> =
    parts.flatMapIndexed { index, part ->
        val next = parts.getOrNull(index + 1)
        val glued =
            part.kind == DiffKind.Removed &&
                next?.kind == DiffKind.Added &&
                !part.text.last().isGoSpace() &&
                !next.text.first().isGoSpace()
        if (glued) listOf(part, DiffPart(DiffKind.Same, " ")) else listOf(part)
    }

/**
 * Балл 0–6 шагом 0,5 для экрана: целый — без дробной части («4»), половина — с десятичным знаком языка («3,5» по-русски,
 * «3.5» по-английски). Значение не на шаге округляется до ближайшей половины.
 */
fun formatScore(
    value: BigDecimal,
    decimalSeparator: Char,
): String {
    val halves = value.multiply(BigDecimal(2)).setScale(0, RoundingMode.HALF_UP).toInt()
    val whole = halves / 2
    return if (halves % 2 == 0) "$whole" else "$whole${decimalSeparator}5"
}

/** «3,5–4,5»; полоса из одной точки — одно число. */
fun bandRange(
    band: EssayBand,
    decimalSeparator: Char,
): String {
    val low = formatScore(band.low, decimalSeparator)
    val high = formatScore(band.high, decimalSeparator)
    return if (low == high) low else "$low–$high"
}

/**
 * Минуты письма для оценки (EssayEvaluate.minutes): начатая минута считается целой — 30:20 уже «дольше 30», как видит
 * человек по таймеру. Часы устройства могли уйти назад — не меньше нуля; не больше предела договора.
 */
fun writingMinutes(
    startedAt: Instant,
    now: Instant,
): Int {
    val seconds = Duration.between(startedAt, now).seconds.coerceAtLeast(0)
    return ((seconds + SECONDS_IN_MINUTE - 1) / SECONDS_IN_MINUTE).coerceAtMost(MAX_MINUTES).toInt()
}

/**
 * Эссе по часам устройства (#79): startedAt сервера с поправкой serverNow − время получения ответа по часам устройства,
 * как веб (essay/rules.ts, essayOnDevice). Таймер 30 минут и минуты письма считает устройство, и спешащие или отстающие
 * часы иначе съели бы или добавили время. Тренировка на Android берёт началом само время получения ответа
 * (TrainingRepository.start, startedAtMillis) — для только что начатой это то же самое, а эссе открывают и через дни.
 * Приводится каждый ответ сервера с эссе в момент получения; без serverNow (старый сервер) или с неразобранным временем —
 * startedAt как есть. serverNow после приведения убирается: повторное приведение ничего не меняет.
 */
fun essayOnDevice(
    essay: Essay,
    receivedAt: Instant,
): Essay {
    val serverNow = essay.serverNow ?: return essay
    val started = parseTime(essay.startedAt)
    val server = parseTime(serverNow)
    if (started == null || server == null) return essay.copy(serverNow = null)
    return essay.copy(startedAt = started.minus(Duration.between(receivedAt, server)).toString(), serverNow = null)
}

/** Сколько осталось на таймере, не меньше нуля. */
fun timeLeft(
    startedAt: Instant,
    now: Instant,
): Duration = Duration.between(now, startedAt.plus(ESSAY_TIME)).let { if (it.isNegative) Duration.ZERO else it }

/** «29:41» — минуты и секунды таймера. */
fun clockText(left: Duration): String = "%d:%02d".format(Locale.ROOT, left.toMinutes(), left.seconds % SECONDS_IN_MINUTE)

private const val SECONDS_IN_MINUTE = 60L
