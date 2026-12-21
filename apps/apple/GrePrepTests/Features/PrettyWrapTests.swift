import CoreGraphics
import SwiftUI
import Testing

@testable import GrePrep

/// «Красивый» перенос тренировки (#142) и значок вердикта у первой строки (#134) — те же случаи, что у веба и Android.
@Suite("Красивый перенос и значок у первой строки")
struct PrettyWrapTests {
    @Test(
        "тире, отделённое пробелами, не начинает строку; формулы, дефис и диапазон не трогаются",
        arguments: [
            ("нужна полнота — thorough.", "нужна полнота\u{00A0}— thorough."),
            ("Depot 1 — weekly parcels", "Depot 1\u{00A0}— weekly parcels"),
            ("range 2–3 days", "range 2–3 days"),
            ("a – b", "a\u{00A0}– b"),
            ("well-known", "well-known"),
            ("уже\u{00A0}— готово", "уже\u{00A0}— готово"),
            ("конец —", "конец —"),
            ("два  — пробела", "два\u{00A0}\u{00A0}— пробела"),
            (#"x \(a – b\) — y"#, "x \\(a – b\\)\u{00A0}— y"),
            (#"\(\frac{1}{2}\) — это \(x\)"#, "\\(\\frac{1}{2}\\)\u{00A0}— это \\(x\\)"),
        ])
    func dash(text: String, expected: String) {
        #expect(PrettyWrap.noBreakBeforeDash(text) == expected)
    }

    @Test("два последних слова связываются неразрывным пробелом, и пара меряется целиком")
    func lastPair() {
        #expect(
            PrettyWrap.lastPair("than West.", marks: false)
                == .init(bound: "than\u{00A0}West.", words: "than\u{00A0}West."))
        #expect(
            PrettyWrap.lastPair("days on which East sent more than West.", marks: false)
                == .init(bound: "days on which East sent more than\u{00A0}West.", words: "than\u{00A0}West."))
        // Связанное неразрывным («полнота — thorough.») — одно слово для переноса: пара берёт его целиком.
        #expect(
            PrettyWrap.lastPair("нужна полнота\u{00A0}— thorough.", marks: false)
                == .init(bound: "нужна полнота\u{00A0}—\u{00A0}thorough.", words: "полнота\u{00A0}—\u{00A0}thorough."))
        #expect(PrettyWrap.lastPair("a b ", marks: false) == .init(bound: "a\u{00A0}b ", words: "a\u{00A0}b"))
        // Пара — в пределах последнего абзаца: перевод строки перед ней остаётся.
        #expect(
            PrettyWrap.lastPair("Ответ:\n42 и", marks: false)
                == .init(bound: "Ответ:\n42\u{00A0}и", words: "42\u{00A0}и"))
        // Разметка *…* в замер не идёт: её не видно.
        #expect(
            PrettyWrap.lastPair("*yet* спорит", marks: true)
                == .init(bound: "*yet*\u{00A0}спорит", words: "yet\u{00A0}спорит"))
    }

    /// Перевод строки автора не связывается, и пара не тянет слово из прошлого абзаца (внешнее ревью).
    @Test(
        "без пары: одно слово, формула в паре или перевод строки перед последним словом",
        arguments: ["one", "  ", #"равно \(x\)"#, #"\(x\) thorough."#, #"значит \(a + b\)"#, "Ответ:\n42"])
    func noPair(text: String) {
        #expect(PrettyWrap.lastPair(text, marks: false) == nil)
    }

    /// Ширина пары считается CoreText без вида-замера (он попадал в дерево доступности): она должна совпадать с тем, как
    /// пару наберёт сам `Text` роли — тем же шрифтом, весом и трекингом. Запас `slack` — 2 pt.
    @MainActor @Test("ширина пары по CoreText — как у Text той же роли")
    func pairWidth() throws {
        let roles: [KeyPath<GPType, GPTextStyle>] = [\.opt, \.explainBody, \.h3, \.meta, \.qText]
        let words = "information\u{00A0}given."
        for role in roles {
            let style = GPType.dark[keyPath: role]
            let image = try #require(
                ImageRenderer(content: Text(verbatim: words).modifier(GPTextModifier(style)).fixedSize()).cgImage)
            let measured = PrettyWrap.width(words, style: style, size: style.size)
            #expect(measured >= CGFloat(image.width) - 1, "\(role): CoreText \(measured), Text \(image.width)")
            #expect(measured <= CGFloat(image.width) + 3, "\(role): CoreText \(measured), Text \(image.width)")
        }
    }

    /// Значок рядом с текстом в несколько строк — у центра первой строки, а не по центру всего блока: разница была бы
    /// в половину строки (≈ 13 pt у h3), допуск — 2 pt на разницу центра строки и середины её букв.
    @MainActor @Test("значок стоит у центра первой строки текста")
    func iconByFirstLine() throws {
        let view = HStack(alignment: .firstLineCenter, spacing: 12) {
            Circle().fill(Color(red: 1, green: 0, blue: 0)).frame(width: 32, height: 32)
            Text(verbatim: "Ответ сохранён — проверить не удалось, и ещё одна строка").gpText(\.h3)
                .foregroundStyle(Color.black).fixedSize(horizontal: false, vertical: true).firstLineCenter(\.h3)
        }
        .frame(width: 220, alignment: .topLeading).padding(8).background(Color.white).gpDesignTokens()
        let image = try #require(ImageRenderer(content: view).cgImage)
        let rows = try Self.rows(image)
        let red = rows.indices.filter { rows[$0].red }
        let dark = rows.indices.filter { rows[$0].dark }
        let first = try #require(dark.first)
        // Строки текста разделены пустыми рядами: первая — до первого разрыва.
        let line = dark.prefix { $0 - first == dark.firstIndex(of: $0)! - dark.startIndex }
        let lines = zip(dark, dark.dropFirst()).filter { $1 - $0 > 1 }.count + 1
        #expect(lines >= 2, "текст в несколько строк")
        let icon = Double(try #require(red.first) + (try #require(red.last))) / 2
        let center = Double(first + (try #require(line.last))) / 2
        #expect(abs(icon - center) <= 2, "центр значка \(icon), центр первой строки \(center)")
    }

    /// Ряды картинки: есть ли в ряду красный (значок) и тёмный (текст) пиксель.
    private static func rows(_ image: CGImage) throws -> [(red: Bool, dark: Bool)] {
        let width = image.width
        let height = image.height
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        return try bytes.withUnsafeMutableBytes { buffer in
            let context = try #require(
                CGContext(
                    data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                    space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            // CGContext рисует снизу вверх: ряд 0 буфера — верх картинки.
            return (0..<height).map { y in
                var red = false
                var dark = false
                for x in 0..<width {
                    let offset = (y * width + x) * 4
                    let (r, g, b) = (Int(buffer[offset]), Int(buffer[offset + 1]), Int(buffer[offset + 2]))
                    if r > 200, g < 60, b < 60 { red = true }
                    if r < 90, g < 90, b < 90 { dark = true }
                }
                return (red, dark)
            }
        }
    }
}
