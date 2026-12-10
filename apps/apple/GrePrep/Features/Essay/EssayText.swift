import Foundation

/// Чистые правила эссе (X8–X10): абзацы и слова — как у сервера (`internal/essay`), полоса балла, «было — стало».
enum EssayText {
    /// Меньше сервер не оценивает (`essay.MinWords`): «Для оценки нужно хотя бы 50 слов».
    static let minimumWords = 50
    /// Длина задания Issue на экзамене и таймера тренировки (`essay.TimedMinutes`).
    static let timedMinutes = 30
    /// Предел `minutes` в договоре (`EssayEvaluate.minutes`): сутки.
    static let maximumMinutes = 1440
    /// Длина текста эссе в договоре (`EssayBody.body`).
    static let maximumLength = 20000

    /// Абзацы — непустые строки без пробелов по краям, как `essay.Paragraphs`: номер абзаца в советах и в «переписать
    /// абзац» — индекс в этом списке. Делим по скалярам: у Swift «\r\n» — один символ, и деление по `Character` его
    /// не разрезало бы, а сервер режет по «\n» и обрезает «\r» вместе с пробелами.
    static func paragraphs(_ body: String) -> [String] {
        body.unicodeScalars.split(separator: "\n", omittingEmptySubsequences: false).compactMap { line in
            let paragraph = String(String.UnicodeScalarView(line)).trimmingCharacters(in: .whitespacesAndNewlines)
            return paragraph.isEmpty ? nil : paragraph
        }
    }

    /// Слова как `countWords` веба и `essay.CountWords` сервера: буквы и цифры; дефис и апостроф — только внутри слова.
    static func words(_ text: String) -> Int {
        var count = 0
        var token = ""
        func close() {
            if token.unicodeScalars.contains(where: { !joiners.contains($0) }) { count += 1 }
            token = ""
        }
        for scalar in text.unicodeScalars {
            if isWordPart(scalar) || joiners.contains(scalar) {
                token.unicodeScalars.append(scalar)
            } else {
                close()
            }
        }
        close()
        return count
    }

    private static let joiners: Set<Unicode.Scalar> = ["'", "’", "-"]

    private static func isWordPart(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter, .decimalNumber: true
        default: false
        }
    }

    /// Балл шкалы 0–6 с шагом 0,5: целый — без дробной части, иначе одна цифра после запятой языка («3,5» и «3.5»).
    static func score(_ value: Double, locale: Locale) -> String {
        value.formatted(.number.precision(.fractionLength(0...1)).locale(locale))
    }

    /// Полоса «3,5–4,5»; совпавшие концы (у края шкалы) — одним числом.
    static func range(_ band: EssayBand, locale: Locale) -> String {
        band.low == band.high
            ? score(band.low, locale: locale) : "\(score(band.low, locale: locale))–\(score(band.high, locale: locale))"
    }

    /// «14 января» — дата сброса оценок и строки «Моих эссе».
    static func day(_ date: Date, locale: Locale) -> String {
        date.formatted(.dateTime.day().month(.wide).locale(locale))
    }

    /// Минуты письма по таймеру клиента: начатая минута считается (30:01 — уже дольше 30), не больше суток договора.
    static func minutes(from start: Date, to now: Date) -> Int {
        min(maximumMinutes, max(0, Int((now.timeIntervalSince(start) / 60).rounded(.up))))
    }

    /// Секунды до конца 30 минут; 0 — время вышло (писать можно дальше).
    static func remainingSeconds(from start: Date, to now: Date) -> Int {
        max(0, timedMinutes * 60 - Int(now.timeIntervalSince(start).rounded(.down)))
    }

    /// «29:41» — минуты и секунды таймера.
    static func clock(_ seconds: Int) -> String {
        String(format: "%d:%02d", seconds / 60, seconds % 60)
    }

    /// Новый абзац для проверки — одна строка: сервер принимает абзац без переводов строки, а перенос внутри поля —
    /// это пробел, а не новый абзац.
    static func oneParagraph(_ text: String) -> String {
        text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }.joined(separator: " ")
    }

    /// Текст с пробелами, сведёнными к одному, — как сервер сравнивает абзацы (`strings.Fields`).
    static func normalized(_ text: String) -> String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// Где в абзаце цитата совета: модель цитирует дословно (сервер сверяет), но пробелы могли схлопнуться.
    static func quoteRange(_ quote: String, in paragraph: String) -> Range<String.Index>? {
        let trimmed = quote.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        return paragraph.range(of: trimmed)
    }

    enum Change: Equatable {
        case same(String)
        case removed(String)
        case added(String)
    }

    /// «Было — стало» внутри абзаца по словам (наибольшая общая подпоследовательность): неизменённое — как есть,
    /// убранное и добавленное — кусками, как правка в макете X10 Б. Пробелы остаются у своих слов.
    static func diff(_ before: String, _ after: String) -> [Change] {
        let old = tokens(before)
        let new = tokens(after)
        var lengths = Array(repeating: Array(repeating: 0, count: new.count + 1), count: old.count + 1)
        for i in stride(from: old.count - 1, through: 0, by: -1) {
            for j in stride(from: new.count - 1, through: 0, by: -1) {
                lengths[i][j] =
                    old[i].word == new[j].word ? lengths[i + 1][j + 1] + 1 : max(lengths[i + 1][j], lengths[i][j + 1])
            }
        }
        var changes: [Change] = []
        func append(_ change: Change) {
            switch (changes.last, change) {
            case let (.same(a)?, .same(b)): changes[changes.count - 1] = .same(a + b)
            case let (.removed(a)?, .removed(b)): changes[changes.count - 1] = .removed(a + b)
            case let (.added(a)?, .added(b)): changes[changes.count - 1] = .added(a + b)
            default: changes.append(change)
            }
        }
        var i = 0
        var j = 0
        while i < old.count || j < new.count {
            if i < old.count, j < new.count, old[i].word == new[j].word {
                append(.same(new[j].text))
                i += 1
                j += 1
            } else if i < old.count, j == new.count || lengths[i + 1][j] >= lengths[i][j + 1] {
                // При равенстве сначала убранное, потом добавленное — как читается правка «было → стало».
                append(.removed(old[i].text))
                i += 1
            } else {
                append(.added(new[j].text))
                j += 1
            }
        }
        return readable(changes)
    }

    /// Переписанный абзац совпадает с прежним только служебными словами («the», «in»): такие островки в середине
    /// правки делают её пёстрой. Одно-два общих слова между правками уходят в правку, а в каждом куске правки сначала
    /// всё убранное, потом всё добавленное — как «было → стало» на макете X10 Б.
    private static func readable(_ changes: [Change]) -> [Change] {
        var parts = changes
        var changed = true
        while changed {
            changed = false
            var out: [Change] = []
            var removed = ""
            var added = ""
            func close() {
                if !removed.isEmpty { out.append(.removed(removed)) }
                if !added.isEmpty { out.append(.added(added)) }
                removed = ""
                added = ""
            }
            for (index, part) in parts.enumerated() {
                switch part {
                case let .removed(text): removed += text
                case let .added(text): added += text
                case let .same(text):
                    let inside = index > 0 && index + 1 < parts.count
                    if inside, words(text) <= 2, !removed.isEmpty || !added.isEmpty {
                        removed += text
                        added += text
                        changed = true
                    } else {
                        close()
                        out.append(part)
                    }
                }
            }
            close()
            parts = out
        }
        return parts
    }

    /// Слово с пробелом после него: склейка кусков возвращает текст как есть.
    private static func tokens(_ text: String) -> [(word: Substring, text: String)] {
        var out: [(Substring, String)] = []
        var index = text.startIndex
        while index < text.endIndex {
            let wordEnd = text[index...].firstIndex(where: \.isWhitespace) ?? text.endIndex
            let spaceEnd = text[wordEnd...].firstIndex(where: { !$0.isWhitespace }) ?? text.endIndex
            out.append((text[index..<wordEnd], String(text[index..<spaceEnd])))
            index = spaceEnd
        }
        return out
    }
}
