import CoreText
import Foundation
import SwiftUI

/// «Красивый» перенос текста тренировки (#142, как `text-wrap: pretty` у веба и `PrettyText` у Android): последняя
/// строка — не одно слово, тире не начинает строку. SwiftUI сам так не переносит (стиль абзаца pushOut он не берёт),
/// поэтому пробел перед тире всегда неразрывный, а два последних слова связываются неразрывным пробелом, если пара
/// входит в строку: её ширину меряет `MathAwareText` тем же `Text` той же роли.
enum PrettyWrap {
    static let noBreak: Character = "\u{00A0}"

    /// Текст со связанными последними словами и сама пара — для замера её ширины.
    struct Pair: Equatable {
        let bound: String
        let words: String
    }

    /// Пробелы перед тире, отделённым пробелами, — неразрывные (норма типографики), каждый — своим неразрывным: длина
    /// текста не меняется. Формулы \( … \) не трогаются, дефис и тире диапазона без пробелов («2–3») — тоже.
    static func noBreakBeforeDash(_ text: String) -> String {
        var out = ""
        var rest = text[...]
        while let open = rest.range(of: #"\("#), let close = rest[open.upperBound...].range(of: #"\)"#) {
            out += spaced(rest[..<open.lowerBound])
            out += rest[open.lowerBound..<close.upperBound]
            rest = rest[close.upperBound...]
        }
        return out + spaced(rest)
    }

    private static func spaced(_ text: Substring) -> String {
        String(text.replacing(#/[ \t]+(?=[—–]\s)/#) { String(repeating: noBreak, count: $0.output.count) })
    }

    /// Два последних слова, связанные неразрывным пробелом. «Слово» — всё между разрывными пробелами: уже связанное
    /// неразрывным («полнота — thorough.») меряется целиком. Пары нет, если слово одно или в паре формула: её ширину
    /// замер текстом не даст, а текст вплотную к формуле и так склеен с ней.
    static func lastPair(_ text: String, marks: Bool) -> Pair? {
        guard let end = text.lastIndex(where: { !$0.isWhitespace }) else { return nil }
        let body = text[...end]
        // Связывается только обычный пробел: перевод строки автора остаётся, и пара не берёт слово прошлого абзаца.
        guard let space = body.lastIndex(where: breaks), body[space] == " " else { return nil }
        let start = body[..<space].lastIndex(where: breaks).map { body.index(after: $0) } ?? body.startIndex
        let words = body[start...]
        guard start < space, !words.contains(#"\("#), !words.contains(#"\)"#) else { return nil }
        let bound = String(text[..<space]) + String(noBreak) + String(text[text.index(after: space)...])
        let pair = String(body[start..<space]) + String(noBreak) + String(body[body.index(after: space)...])
        // Разметка *…* в тексте не видна и места не занимает.
        return Pair(bound: bound, words: marks ? pair.replacingOccurrences(of: "*", with: "") : pair)
    }

    /// Ширина строки шрифтом роли в кегле size (с «Крупнее» и Dynamic Type) — как её наберёт `Text` с `GPTextModifier`:
    /// переменный шрифт с осью насыщенности по весу роли, трекинг роли. Запас — на округление раскладки SwiftUI.
    static func width(_ text: String, style: GPTextStyle, size: CGFloat) -> CGFloat {
        let attributes: [CFString: Any] = [
            kCTFontFamilyNameAttribute: style.fontFamily,
            kCTFontVariationAttribute: [weightAxis: weights.first { $0.0 == style.weight }?.1 ?? 400],
        ]
        let font = CTFontCreateWithFontDescriptor(
            CTFontDescriptorCreateWithAttributes(attributes as CFDictionary), size, nil)
        let string = NSAttributedString(
            string: text,
            attributes: [
                .init(kCTFontAttributeName as String): font,
                .init(kCTKernAttributeName as String): style.tracking * size,
            ])
        let line = CTLineCreateWithAttributedString(string)
        return CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil)) + slack
    }

    /// Ось насыщенности переменных шрифтов — 'wght'; веса ролей — как в `NativeAppearance`.
    private static let weightAxis = 0x7767_6874
    private static let weights: [(Font.Weight, CGFloat)] = [
        (.regular, 400), (.medium, 500), (.semibold, 600), (.bold, 700), (.heavy, 800),
    ]
    private static let slack: CGFloat = 2

    /// Разрывный пробел: перенос строки возможен только на нём (неразрывный — не он).
    private static func breaks(_ character: Character) -> Bool {
        character.isWhitespace && character != noBreak
    }
}
