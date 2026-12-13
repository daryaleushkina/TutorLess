import Foundation
import Testing

@testable import GrePrep

@Suite("Эссе: абзацы, слова, полоса и «было — стало»")
struct EssayTextTests {
    @Test("абзацы — непустые строки без пробелов по краям, как essay.Paragraphs сервера")
    func paragraphs() {
        #expect(EssayText.paragraphs("") == [])
        #expect(EssayText.paragraphs("\n \n\t\n") == [])
        #expect(EssayText.paragraphs("One.\n\nTwo.") == ["One.", "Two."])
        // «\r\n» — один Character у Swift: делим по скалярам, «\r» уходит вместе с пробелами, как у сервера.
        #expect(EssayText.paragraphs("  One. \r\nTwo.\r\n\r\n\u{00A0}Three.\u{00A0}") == ["One.", "Two.", "Three."])
        #expect(EssayText.paragraphs("Single line") == ["Single line"])
    }

    @Test(
        "слова — как countWords веба: дефис и апостроф только внутри слова",
        arguments: [
            ("", 0),
            ("One two  three", 3),
            ("well-known isn't it’s", 3),
            ("-- ' ’ - --", 0),
            ("'quoted' -dash- end-", 3),
            ("In 1999, 42 cities", 4),
            ("Эссе на русском — тоже слова", 5),
            ("e.g. U.S.", 4),
            ("tab\tnew\nline", 3),
        ])
    func words(text: String, count: Int) {
        #expect(EssayText.words(text) == count)
    }

    @Test("балл — десятичная запятая в русском, точка в английском, целый — без дроби")
    func scores() {
        let ru = Locale(identifier: "ru")
        let en = Locale(identifier: "en")
        #expect(EssayText.score(3.5, locale: ru) == "3,5")
        #expect(EssayText.score(3.5, locale: en) == "3.5")
        #expect(EssayText.score(4, locale: ru) == "4")
        #expect(EssayText.score(0, locale: en) == "0")
        #expect(EssayText.range(.init(low: 3.5, high: 4.5, nearest: 4), locale: ru) == "3,5–4,5")
        #expect(EssayText.range(.init(low: 5.5, high: 6, nearest: 6), locale: en) == "5.5–6")
        #expect(EssayText.range(.init(low: 6, high: 6, nearest: 6), locale: ru) == "6")
        let date = Date(timeIntervalSince1970: 1_768_348_800)
        #expect(EssayText.day(date, locale: ru).contains("январ"))
        #expect(EssayText.day(date, locale: en).contains("January"))
    }

    @Test("минуты и таймер: начатая минута считается, предел — сутки, после 30 минут — «время вышло»")
    func timer() {
        let start = Date(timeIntervalSince1970: 1_000_000)
        #expect(EssayText.minutes(from: start, to: start) == 0)
        #expect(EssayText.minutes(from: start, to: start.addingTimeInterval(-60)) == 0)
        #expect(EssayText.minutes(from: start, to: start.addingTimeInterval(30 * 60)) == 30)
        #expect(EssayText.minutes(from: start, to: start.addingTimeInterval(30 * 60 + 1)) == 31)
        #expect(EssayText.minutes(from: start, to: start.addingTimeInterval(3 * 86_400)) == 1440)
        #expect(EssayText.remainingSeconds(from: start, to: start) == 1800)
        #expect(EssayText.remainingSeconds(from: start, to: start.addingTimeInterval(679.6)) == 1121)
        #expect(EssayText.remainingSeconds(from: start, to: start.addingTimeInterval(4000)) == 0)
        #expect(EssayText.clock(1121) == "18:41")
        #expect(EssayText.clock(5) == "0:05")
    }

    @Test("начало — по часам устройства с поправкой serverNow (#79); без serverNow и повторно — как есть")
    func essayOnDevice() {
        // Часы устройства спешат на 5 минут: сервер начал эссе в 12:00 по своим часам и ответил в 12:01, устройство
        // получило ответ в 12:06 по своим — начало по часам устройства 12:05, и таймер показывает 29 минут, а не 24.
        var server = EssayFixture.essay(body: "")
        server.serverNow = EssayFixture.started.addingTimeInterval(60)
        let received = EssayFixture.started.addingTimeInterval(6 * 60)
        let device = EssayText.onDevice(server, receivedAt: received)
        #expect(device.startedAt == EssayFixture.started.addingTimeInterval(5 * 60))
        #expect(device.serverNow == nil)
        #expect(device.savedAt == server.savedAt, "отметка правки — часы устройства, её сервер сравнивает сам")
        #expect(EssayText.remainingSeconds(from: device.startedAt, to: received) == 29 * 60)
        #expect(EssayText.onDevice(device, receivedAt: received.addingTimeInterval(3600)) == device)
        // Часы отстают на 3 минуты — время не прибавляется.
        let late = EssayText.onDevice(server, receivedAt: EssayFixture.started.addingTimeInterval(-2 * 60))
        #expect(late.startedAt == EssayFixture.started.addingTimeInterval(-3 * 60))
        let old = EssayFixture.essay(body: "")
        #expect(EssayText.onDevice(old, receivedAt: received) == old, "старый сервер без serverNow — как есть")
    }

    @Test("абзац для проверки — одна строка; цитата ищется в абзаце")
    func paragraphHelpers() {
        #expect(EssayText.oneParagraph("  First line \n\n second  line\r\n") == "First line second  line")
        #expect(EssayText.oneParagraph(" \n ") == "")
        let paragraph = "Closing a city center to cars is usually presented as simple gain."
        let range = EssayText.quoteRange(" as simple gain ", in: paragraph)
        #expect(range.map { String(paragraph[$0]) } == "as simple gain")
        #expect(EssayText.quoteRange("not there", in: paragraph) == nil)
        #expect(EssayText.quoteRange("  ", in: paragraph) == nil)
    }

    @Test("большой абзац: без квадратичной таблицы — середина целиком «было — стало», общие края как есть")
    func largeDiffFallsBack() {
        // 1200 × 1200 слов — полтора миллиона клеток: по словам такой абзац не сравнивается.
        let old = (0..<300).map { "old\($0) shared three words" }.joined(separator: " ")
        let new = (0..<300).map { "new\($0) shared three words" }.joined(separator: " ")
        let changes = EssayText.diff("Start here. " + old + " Same end.", "Start here. " + new + " Same end.")
        #expect(
            changes == [
                .same("Start here. "),
                .removed((0..<299).map { "old\($0) shared three words " }.joined() + "old299 "),
                .added((0..<299).map { "new\($0) shared three words " }.joined() + "new299 "),
                .same("shared three words Same end."),
            ])
    }

    @Test("большой абзац с одной правкой — по словам: общие края не входят в таблицу")
    func largeLocalEdit() {
        let head = (0..<1000).map { "head\($0)" }.joined(separator: " ")
        let tail = (0..<1000).map { "tail\($0)" }.joined(separator: " ")
        #expect(
            EssayText.diff(head + " old " + tail, head + " new " + tail) == [
                .same(head + " "), .removed("old "), .added("new "), .same(tail),
            ])
    }

    @Test("абзац для диктора: номер совета словами, без знаков «❶»; на экране — знак")
    @MainActor func spokenMarks() {
        let paragraph = "Closing a city center is usually presented as simple gain: cleaner air."
        let marks: [EssayMarkedText.Mark] = [
            .init(number: 3, quote: "as simple gain"), .init(number: 1, quote: "absent"),
        ]
        let spoken = EssayMarkedText.spoken(paragraph, marks: marks, locale: Locale(identifier: "ru"))
        #expect(spoken == "Closing a city center is usually presented as simple gain (совет 3): cleaner air. (совет 1)")
        #expect(!spoken.contains("❶") && !spoken.contains("❸"))
        let shown = String(EssayMarkedText.attributed(paragraph, marks: marks).characters)
        #expect(shown.contains("gain\u{00A0}❸:"))
        #expect(shown.hasSuffix("\u{00A0}❶"))
        #expect(EssayText.normalized("  a \n b\t c ") == "a b c")
    }

    @Test("«было — стало» по словам: неизменённое, убранное и добавленное — кусками, склейка возвращает тексты")
    func diff() {
        let before = "With those in place, the benefits reach nearly everyone."
        let after = "With those exceptions in place, the benefits reach everyone today."
        let changes = EssayText.diff(before, after)
        #expect(
            changes == [
                .same("With those "), .added("exceptions "), .same("in place, the benefits reach "),
                .removed("nearly everyone."), .added("everyone today."),
            ])
        // Склейка кусков возвращает оба текста как есть.
        let old = changes.map { change -> String in
            switch change {
            case let .same(text), let .removed(text): text
            case .added: ""
            }
        }
        let new = changes.map { change -> String in
            switch change {
            case let .same(text), let .added(text): text
            case .removed: ""
            }
        }
        #expect(old.joined() == before)
        #expect(new.joined() == after)
        // Переписанный абзац, общий с прежним одним служебным словом: правка целиком, без пёстрых островков.
        #expect(
            EssayText.diff("The cities where cars work best pair the ban", "Pontevedra closed the center in 1999") == [
                .removed("The cities where cars work best pair the ban"),
                .added("Pontevedra closed the center in 1999"),
            ])
        #expect(EssayText.diff("Same text.", "Same text.") == [.same("Same text.")])
        // Общее начало и конец — как есть, середина — правкой.
        #expect(
            EssayText.diff("Keep this. Old middle words here. Keep end.", "Keep this. New middle. Keep end.") == [
                .same("Keep this. "), .removed("Old middle words here. "), .added("New middle. "), .same("Keep end."),
            ])
        #expect(EssayText.diff("", "New text") == [.added("New text")])
        #expect(EssayText.diff("Old text", "") == [.removed("Old text")])
        #expect(EssayText.diff(" lead", "lead") == [.removed(" "), .same("lead")])
    }
}
