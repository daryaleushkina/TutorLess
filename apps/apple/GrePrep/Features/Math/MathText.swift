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
        // Внутри скобок, растянутых на высоту дроби, переноса нет: группа рисуется одним боксом, как на вебе (#54).
        var stretchedUntil = -1
        for (index, item) in items.enumerated() {
            out[out.count - 1].append(item)
            if index > stretchedUntil, let end = mathStretchedEnd(items, index) { stretchedUntil = end }
            if case let .leaf("op", op) = item, breakable.contains(op), !mathIsUnarySign(items, index), index > 0,
                index < items.count - 1, index >= stretchedUntil
            {
                out.append([])
            }
        }
        return out.filter { !$0.isEmpty }
    }

    /// Формула целиком и по частям — считаются раз на формулу и кегль; под ширину колонки выбирается только решение.
    struct Parts {
        /// Часть раскладки: -1 — формула целиком; permille — во сколько тысячных уменьшена (1000 — как есть).
        struct Step: Equatable, Hashable {
            let part: Int
            let permille: Int
        }

        let whole: MathBoxLayout
        let short: Bool
        let pieces: [MathBoxLayout]

        init(_ tree: MathNode, layouter: MathLayouter) {
            whole = layouter.row(tree.kind == "row" ? tree.children : [tree], scale: 1)
            short = mathPlainOf(tree).utf16.count <= wholeUpTo
            pieces = split(tree).map { layouter.row($0, scale: 1) }
        }

        /// Короткая формула целиком, длинная — частями после знаков; часть шире колонки (длинная дробь в узкой ячейке
        /// QC при «Крупнее») уменьшается до неё, а не обрезается. Доля — в тысячных: картинки кэшируются по решению,
        /// и окно, которое тянут за край, не перерисовывает формулы на каждом шаге.
        func plan(maxWidth: CGFloat) -> [Step] {
            // Ширина 0 в переходе или у свёрнутого окна — ещё не известна, а не колонка в точку.
            let width = maxWidth > 0 ? maxWidth : .infinity
            if short && whole.width <= width { return [Step(part: -1, permille: 1000)] }
            return pieces.indices.map { index in
                let box = pieces[index].width
                return Step(
                    part: index, permille: box <= width ? 1000 : max(1, Int((width / box * 1000).rounded(.down))))
            }
        }

        func box(_ step: Step) -> MathBoxLayout {
            let box = step.part < 0 ? whole : pieces[step.part]
            return step.permille == 1000 ? box : box.scaled(by: CGFloat(step.permille) / 1000)
        }

        /// Картинки под колонку. Бокс — типографский, а картинка шире него на выступы курсива («f» в конце) и
        /// пиксели экрана: такая часть уменьшается ещё, по самой картинке, — за три шага сходится и с округлением.
        func pictures(maxWidth: CGFloat, render: (Step) -> MathPicture?) -> [MathPicture]? {
            var out: [MathPicture] = []
            for planned in plan(maxWidth: maxWidth) {
                var step = planned
                guard var picture = render(step) else { return nil }
                var attempts = 0
                while maxWidth > 0, picture.width > maxWidth, attempts < 3 {
                    let permille = Int((CGFloat(step.permille) * maxWidth / picture.width).rounded(.down))
                    step = Step(part: step.part, permille: max(1, min(step.permille - 1, permille)))
                    guard let smaller = render(step) else { return nil }
                    picture = smaller
                    attempts += 1
                }
                out.append(picture)
            }
            return out
        }
    }

    static func boxes(_ tree: MathNode, layouter: MathLayouter, maxWidth: CGFloat) -> [MathBoxLayout] {
        let parts = Parts(tree, layouter: layouter)
        return parts.plan(maxWidth: maxWidth).map(parts.box)
    }
}

/// Готовые формулы: раскладка — раз на формулу, кегль и экран; картинка — раз на часть и долю уменьшения.
@MainActor
private enum MathPictureCache {
    private struct LayoutKey: Hashable {
        let source: String
        let em: CGFloat
        let scale: CGFloat
    }
    private struct PictureKey: Hashable {
        let layout: LayoutKey
        let step: MathPieces.Parts.Step
    }
    private static var layouts: [LayoutKey: MathPieces.Parts] = [:]
    private static var pictures: [PictureKey: MathPicture] = [:]
    // Экран тренировки держит десятки формул; потолок — чтобы долгая сессия не копила картинки без конца.
    private static let limit = 500

    static func pictures(_ source: String, tree: MathNode, em: CGFloat, scale: CGFloat, width: CGFloat)
        -> [MathPicture]?
    {
        let layoutKey = LayoutKey(source: source, em: em, scale: scale)
        let parts =
            layouts[layoutKey]
            ?? {
                let parts = MathPieces.Parts(tree, layouter: MathLayouter(em: em, minRule: 1 / scale))
                if layouts.count >= limit { layouts.removeAll(keepingCapacity: true) }
                layouts[layoutKey] = parts
                return parts
            }()
        return parts.pictures(maxWidth: width) { step in
            let key = PictureKey(layout: layoutKey, step: step)
            if let hit = pictures[key] { return hit }
            guard let picture = parts.box(step).picture(displayScale: scale, em: em) else { return nil }
            if pictures.count >= limit { pictures.removeAll(keepingCapacity: true) }
            pictures[key] = picture
            return picture
        }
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
        if Math.hasMath(text) {
            // Ширина меряется и у запасного текста: иначе формула, не собранная в переходе, так и осталась бы TeX.
            Group {
                if let built = build() {
                    built.text.accessibilityLabel(Text(verbatim: built.spoken)).modifier(GPTextModifier(style))
                } else {
                    plain
                }
            }
            .frame(maxWidth: .infinity, alignment: frameAlignment)
            .onGeometryChange(for: CGFloat.self) {
                $0.size.width
            } action: {
                if $0 > 0 { width = $0 }
            }
        } else {
            plain
        }
    }

    private var plain: some View {
        (marks ? Text(TrainingText.explanation(text)) : Text(verbatim: text)).modifier(GPTextModifier(style))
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
