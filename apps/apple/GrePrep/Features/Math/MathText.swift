import SwiftUI

// Формулы в тексте (#23): каждая формула — картинка-маска внутри Text, на базовой линии строки и цвета текста;
// VoiceOver читает подпись с формулами словами. Без формул — тот же Text, что был до них.

// Кегль формулы — как на вебе и Android: на 8 % крупнее окружающего текста.
private let mathSize: CGFloat = 1.08

// Короткая формула («AB = 1») — одна картинка: переезжает на строку целиком. Длинная делится после знаков, как на вебе.
private let wholeUpTo = 16

// U+2060 между формулой и вплотную стоящим текстом: картинку в тексте Unicode разрешает переносить с обеих сторон,
// и запятая после формулы уезжала бы в начало следующей строки.
private let joiner = "\u{2060}"

private let breakable = mathBinary.union([","])

enum MathPieces {
    /// Части верхней строки формулы для переноса: граница — после знака операции или запятой, но не после знака числа.
    static func split(_ tree: MathNode) -> [[MathNode]] {
        let items = tree.kind == "row" ? tree.children : [tree]
        var out: [[MathNode]] = [[]]
        for (index, item) in items.enumerated() {
            out[out.count - 1].append(item)
            if case let .leaf("op", op) = item, breakable.contains(op), !mathIsUnarySign(items, index), index > 0,
                index < items.count - 1
            {
                out.append([])
            }
        }
        return out.filter { !$0.isEmpty }
    }

    /// Боксы картинок формулы для колонки ширины maxWidth: короткая формула целиком, длинная — частями после знаков;
    /// часть шире колонки (длинная дробь в узкой ячейке QC при «Крупнее») уменьшается до неё, а не обрезается.
    static func boxes(_ tree: MathNode, layouter: MathLayouter, maxWidth: CGFloat) -> [MathBoxLayout] {
        let whole = layouter.row(tree.kind == "row" ? tree.children : [tree], scale: 1)
        if mathPlainOf(tree).utf16.count <= wholeUpTo && whole.width <= maxWidth { return [whole] }
        return split(tree).map { items in
            let box = layouter.row(items, scale: 1)
            return box.width <= maxWidth ? box : box.scaled(by: maxWidth / box.width)
        }
    }
}

/// Готовые картинки формул: одна и та же формула рисуется заново только при смене кегля, экрана или ширины.
@MainActor
private enum MathPictureCache {
    struct Key: Hashable {
        let source: String
        let em: CGFloat
        let scale: CGFloat
        let width: CGFloat
    }
    private static var store: [Key: [MathPicture]] = [:]
    private static let limit = 300

    static func pictures(_ source: String, tree: MathNode, em: CGFloat, scale: CGFloat, width: CGFloat)
        -> [MathPicture]?
    {
        let key = Key(source: source, em: em, scale: scale, width: width)
        if let hit = store[key] { return hit }
        let layouter = MathLayouter(em: em, minRule: 1 / scale)
        let pictures = MathPieces.boxes(tree, layouter: layouter, maxWidth: width).compactMap {
            $0.picture(displayScale: scale, em: em)
        }
        guard !pictures.isEmpty else { return nil }
        if store.count >= limit { store.removeAll(keepingCapacity: true) }
        store[key] = pictures
        return pictures
    }
}

/// Text поля задания или разбора: формулы \( … \) нарисованы (#23); без них — обычный Text роли. marks — разметка
/// разборов: *слово* курсивом. serif — простой текст шрифтом формул (величины QC). Битая разметка — как есть.
struct MathAwareText: View {
    let text: String
    let role: KeyPath<GPType, GPTextStyle>
    var english = true
    var marks = false
    var serif = false
    @Environment(\.gpType) private var type

    var body: some View {
        MathTextBody(
            text: text, style: GPTextRoleModifier.style(type[keyPath: role], math: serif), english: english,
            marks: marks)
    }
}

private struct MathTextBody: View {
    let text: String
    let style: GPTextStyle
    let english: Bool
    let marks: Bool
    @Environment(\.textScale) private var textScale
    @Environment(\.displayScale) private var displayScale
    @Environment(\.multilineTextAlignment) private var textAlignment
    @ScaledMetric private var scale: CGFloat = 1
    /// Ширина колонки: раскладка делит формулу шире неё и уменьшает неделимую часть.
    @State private var width = CGFloat.infinity

    init(text: String, style: GPTextStyle, english: Bool, marks: Bool) {
        self.text = text
        self.style = style
        self.english = english
        self.marks = marks
        _scale = ScaledMetric(wrappedValue: 1, relativeTo: style.relativeTo)
    }

    var body: some View {
        if Math.hasMath(text), let built = build() {
            built.text.accessibilityLabel(Text(verbatim: built.spoken)).modifier(GPTextModifier(style))
                .frame(maxWidth: .infinity, alignment: frameAlignment)
                .onGeometryChange(for: CGFloat.self) {
                    $0.size.width
                } action: {
                    width = $0
                }
        } else {
            (marks ? Text(TrainingText.explanation(text)) : Text(verbatim: text)).modifier(GPTextModifier(style))
        }
    }

    private var frameAlignment: Alignment {
        switch textAlignment {
        case .center: .center
        case .trailing: .trailing
        default: .leading
        }
    }

    private enum Item {
        case text(String, italic: Bool)
        case math([MathPicture])
    }

    private func build() -> (text: Text, spoken: String)? {
        let em = style.size * textScale * scale * mathSize
        var items: [Item] = []
        var spoken = ""
        do {
            // Выделение *…* разбирается раньше формул: оно может обнимать формулу, как на вебе и Android.
            for (piece, italic) in marks ? TrainingText.emphasisPieces(text) : [(text, false)] {
                for segment in try Math.segments(piece) {
                    switch segment {
                    case let .text(value):
                        items.append(.text(value, italic: italic))
                        spoken += value
                    case let .math(source):
                        let tree = try Math.parse(source)
                        spoken += Math.treeSpeech(tree, english: english)
                        guard
                            let pictures = MathPictureCache.pictures(
                                source, tree: tree, em: em, scale: displayScale, width: width)
                        else { return nil }
                        items.append(.math(pictures))
                    }
                }
            }
        } catch {
            // Битая разметка: сервер её не пропускает, но на устройстве может лежать старая копия — показываем как есть.
            return nil
        }
        var interpolation = LocalizedStringKey.StringInterpolation(
            literalCapacity: 0, interpolationCount: items.count * 3)
        for (index, item) in items.enumerated() {
            switch item {
            case let .text(value, italic):
                if italic {
                    var emphasized = AttributedString(value)
                    emphasized.inlinePresentationIntent = .emphasized
                    interpolation.appendInterpolation(emphasized)
                } else {
                    interpolation.appendInterpolation(Text(verbatim: value))
                }
            case let .math(pictures):
                if index > 0, glued(items[index - 1], before: true) {
                    interpolation.appendInterpolation(Text(verbatim: joiner))
                }
                for picture in pictures {
                    interpolation.appendInterpolation(
                        Text(Image(decorative: picture.image, scale: picture.scale).renderingMode(.template))
                            .baselineOffset(-picture.descent))
                }
                if index + 1 < items.count, glued(items[index + 1], before: false) {
                    interpolation.appendInterpolation(Text(verbatim: joiner))
                }
            }
        }
        // Склейка без литерала: ключ «%@%@…» не попадает в каталог строк, а Text + Text в SDK 26 устарел.
        return (Text(LocalizedStringKey(stringInterpolation: interpolation)), spoken)
    }

    /// Текст вплотную к формуле (перед ней — before) или другая формула: перенос между ними запрещён.
    private func glued(_ item: Item, before: Bool) -> Bool {
        switch item {
        case .math: true
        case let .text(value, _): (before ? value.last : value.first).map { !$0.isWhitespace } ?? false
        }
    }
}
