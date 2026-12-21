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

// Формула, уходящая под базовую линию (дробь, корень, растянутые скобки), в Text — это верх картинки на линии и низ,
// который дорисовывает MarkedTextRenderer. Картинку целиком опустить через baselineOffset нельзя: SwiftUI оставляет над
// строкой всю её высоту и добавляет сдвиг снизу — над дробью и над перенесённой группой в скобках вырастала пустая
// полоса на глубину формулы. Своей базовой линии у картинки в Text нет (UIImage.withBaselineOffset и
// NSImage.alignmentRect он не читает, NSTextAttachment не рисует), проверено 07.12.2026 на iOS 27 и macOS 27.
// Место под линией держит U+200C со сдвигом вниз, своим шрифтом в 1 pt: нулевой ширины, перенос рядом с картинкой не
// меняет (U+2060 склеил бы её со следующей частью формулы), снизу резервирует глубину формулы без глубины шрифта
// текста. U+034F, U+2060 и U+200B сразу за картинкой SwiftUI склеивает с ней, и строка теряет высоту верха картинки:
// формула лезла на строку выше (в Source Serif и Onest; проверено 07.12.2026, тест deepFormula…).
private let reserveBelow = "\u{200C}"

/// Низ формулы под базовой линией: картинка и масштаб её пикселей. Рисуется под раном верха.
private struct MathTail: TextAttribute {
    let image: CGImage
    let scale: CGFloat
}

/// Выделение `*…*` в разборах и теории — маркером, как `<mark>` на вебе (DESIGN.md, «Маркер», решение Даши
/// 07.12.2026): подложка `highlight`, цвет текста прежний. Курсива нет: у Onest нет курсивного начертания, и выделение
/// было не видно вовсе. Атрибут — у кусков текста и у формул внутри выделения: рамку рисует `MarkedTextRenderer`.
struct TextHighlight: TextAttribute {
    /// Пробел внутри выделения: подсвечивается только между словами одной строки. Висячий пробел в конце строки и
    /// пробел в её начале — нет, как у `mark` на вебе: иначе маркер вылезал бы за край колонки.
    var gap = false

    /// Куски выделенного текста: слова и пробелы между ними — каждый со своим атрибутом.
    static func parts(_ text: String) -> [(String, TextHighlight)] {
        var out: [(String, TextHighlight)] = []
        for character in text {
            let gap = character.isWhitespace
            if let last = out.last, last.1.gap == gap {
                out[out.count - 1].0.append(character)
            } else {
                out.append((String(character), TextHighlight(gap: gap)))
            }
        }
        return out
    }
}

/// Рисует текст как есть: под выделенными кусками — подложку маркера, под верхом каждой глубокой формулы — её низ.
struct MarkedTextRenderer: TextRenderer {
    func draw(layout: Text.Layout, in ctx: inout GraphicsContext) {
        // Сначала маркер всех строк, затем текст: подложка следующей строки не ложится на хвосты букв предыдущей.
        for line in layout {
            var mark: CGRect?
            // Пробелы после последнего слова: войдут в подложку, только если на этой строке за ними будет ещё слово.
            var gap: CGRect?
            for run in line {
                guard let highlight = run[TextHighlight.self] else {
                    if let rect = mark { fill(rect, in: &ctx) }
                    mark = nil
                    gap = nil
                    continue
                }
                let rect = Self.bounds(of: run)
                if highlight.gap {
                    gap = gap.map { $0.union(rect) } ?? rect
                    continue
                }
                // Соседние выделенные куски строки (слова, пробелы и формулы) — одна подложка, без стыков скруглений.
                mark = mark.map { $0.union(gap ?? rect).union(rect) } ?? rect
                gap = nil
            }
            if let rect = mark { fill(rect, in: &ctx) }
        }
        for line in layout {
            for run in line {
                ctx.draw(run)
                guard let tail = run[MathTail.self] else { continue }
                // Шаблон без своего цвета, как и верх в Text: цвет — стиль переднего плана окружения, как у текста.
                var image = ctx.resolve(Image(decorative: tail.image, scale: tail.scale).renderingMode(.template))
                image.shading = .foreground
                let bounds = run.typographicBounds
                ctx.draw(
                    image,
                    in: CGRect(
                        x: bounds.rect.minX, y: bounds.origin.y, width: CGFloat(tail.image.width) / tail.scale,
                        height: CGFloat(tail.image.height) / tail.scale))
            }
        }
    }

    /// Рамка куска: высота шрифта строки; у глубокой формулы — вместе с её низом под линией.
    private static func bounds(of run: Text.Layout.Run) -> CGRect {
        let bounds = run.typographicBounds
        var rect = bounds.rect
        if let tail = run[MathTail.self] {
            rect = rect.union(
                CGRect(
                    x: rect.minX, y: bounds.origin.y, width: rect.width, height: CGFloat(tail.image.height) / tail.scale
                ))
        }
        return rect
    }

    /// Как `mark` на вебе: поле в полпикселя шкалы по бокам и скругление в треть малого радиуса.
    private func fill(_ rect: CGRect, in ctx: inout GraphicsContext) {
        let padded = rect.insetBy(dx: -GPSpace.s2 / 2, dy: 0)
        ctx.fill(Path(roundedRect: padded, cornerRadius: GPRadius.s / 3), with: .color(Color(.highlight)))
    }
}

private let breakable = mathBinary.union([","])

enum MathPieces {
    /// Где строку можно перенести: индексы членов, после которых граница, — после знака операции или запятой, но не
    /// после знака числа. Внутри скобок, растянутых на высоту дроби, границ нет: группа — одна часть, как на вебе
    /// (#54), а шире колонки переносит строки сама, по этим же правилам для своих членов (#62).
    static func breaks(_ items: [MathNode]) -> [Int] {
        var out: [Int] = []
        var stretchedUntil = -1
        for (index, item) in items.enumerated() {
            if index > stretchedUntil, let end = mathStretchedEnd(items, index) { stretchedUntil = end }
            if case let .leaf("op", op) = item, breakable.contains(op), !mathIsUnarySign(items, index), index > 0,
                index < items.count - 1, index >= stretchedUntil
            {
                out.append(index)
            }
        }
        return out
    }

    /// Части верхней строки формулы для переноса.
    static func split(_ tree: MathNode) -> [[MathNode]] {
        let items = tree.kind == "row" ? tree.children : [tree]
        guard !items.isEmpty else { return [] }
        var out: [[MathNode]] = []
        var start = 0
        for cut in breaks(items) + [items.count - 1] {
            out.append(Array(items[start...cut]))
            start = cut + 1
        }
        return out
    }

    /// Формула целиком и по частям — считаются раз на формулу и кегль; под ширину колонки выбирается только решение.
    struct Parts {
        /// Часть раскладки: -1 — формула целиком; permille — во сколько тысячных уменьшена (1000 — как есть); breaks —
        /// переносы внутри растянутых скобок (#62): индексы членов части, после которых кончается строка группы.
        struct Step: Equatable, Hashable {
            let part: Int
            let permille: Int
            let breaks: [Int]

            init(part: Int, permille: Int, breaks: [Int] = []) {
                self.part = part
                self.permille = permille
                self.breaks = breaks
            }
        }

        /// Растянутая группа части, которую можно перенести: куски её тела между границами переноса — где кончается
        /// кусок (индекс члена части) и его ширина. Строка группы — куски подряд: ширины кусков в сумме дают её ширину.
        /// frame — ширина скобок, их полей и показателя после «)»: она от переноса не меняется.
        private struct Group {
            let ends: [Int]
            let widths: [CGFloat]
            let frame: CGFloat
            var width: CGFloat { widths.reduce(0, +) }

            /// Строки не шире available: куски — в строку, пока помещаются. Кусок шире строки стоит на своей, и часть
            /// всё равно уменьшится до колонки — по нему; тогда строки набираются до его ширины: уменьшение то же, а
            /// строк меньше.
            func wrap(_ available: CGFloat) -> (cuts: [Int], widest: CGFloat) {
                let limit = max(available, widths.max() ?? 0)
                var cuts: [Int] = []
                var line: CGFloat = 0
                var widest: CGFloat = 0
                for (k, width) in widths.enumerated() {
                    if k > 0, line + width > limit {
                        cuts.append(ends[k - 1])
                        widest = max(widest, line)
                        line = 0
                    }
                    line += width
                }
                return (cuts, max(widest, line))
            }
        }

        let whole: MathBoxLayout
        let short: Bool
        let pieces: [MathBoxLayout]
        private let items: [[MathNode]]
        private let groups: [[Group]]
        private let layouter: MathLayouter
        private let align: CGFloat

        /// align — где строки растянутой группы короче самой длинной, как text-align ячейки на вебе: 0,5 — по центру.
        init(_ tree: MathNode, layouter: MathLayouter, align: CGFloat = 0) {
            whole = layouter.row(tree.kind == "row" ? tree.children : [tree], scale: 1)
            short = mathPlainOf(tree).utf16.count <= wholeUpTo
            items = split(tree)
            pieces = items.map { layouter.row($0, scale: 1) }
            groups = items.map { Self.groups($0, layouter: layouter) }
            self.layouter = layouter
            self.align = align
        }

        /// Растянутые группы верхнего уровня части, в которых есть где перенести; вложенные группы не переносятся.
        private static func groups(_ items: [MathNode], layouter: MathLayouter) -> [Group] {
            var out: [Group] = []
            var index = 0
            while index < items.count {
                guard let end = mathStretchedEnd(items, index) else {
                    index += 1
                    continue
                }
                let body = Array(items[(index + 1)..<end])
                var ends: [Int] = []
                var widths: [CGFloat] = []
                var start = 0
                for cut in breaks(body) + [body.count - 1] {
                    ends.append(index + 1 + cut)
                    widths.append(layouter.row(Array(body[start...cut]), scale: 1).width)
                    start = cut + 1
                }
                if ends.count > 1 {
                    let group = layouter.row(Array(items[index...end]), scale: 1).width
                    out.append(Group(ends: ends, widths: widths, frame: group - widths.reduce(0, +)))
                }
                index = end + 1
            }
            return out
        }

        /// Короткая формула целиком, длинная — частями после знаков. Растянутая группа шире колонки переносится внутри
        /// своих скобок до ширины колонки (#62): как .fence на вебе, у которого max-width — вся колонка. Группа уже
        /// колонки не переносится, даже если часть с её соседями шире («2(x/3 − 1) =»): «(x/3 −» не отрывается от «1)»,
        /// часть уменьшается, как раньше. Часть, что шире колонки и после переносов (длинная дробь в узкой ячейке QC
        /// при «Крупнее»), уменьшается до неё, а не обрезается. Решение — переносы и доля в тысячных: картинки кэшируются
        /// по нему, и окно, которое тянут за край, не перерисовывает формулы на каждом шаге. Считается сложением ширин,
        /// без новой вёрстки.
        func plan(maxWidth: CGFloat) -> [Step] {
            // Ширина 0 в переходе или у свёрнутого окна — ещё не известна, а не колонка в точку.
            let width = maxWidth > 0 ? maxWidth : .infinity
            if short && whole.width <= width { return [Step(part: -1, permille: 1000)] }
            return pieces.indices.map { index in
                var box = pieces[index].width
                var breaks: [Int] = []
                for group in groups[index] where group.frame + group.width > width {
                    let wrapped = group.wrap(width - group.frame)
                    breaks += wrapped.cuts
                    box -= group.width - wrapped.widest
                }
                return Step(
                    part: index, permille: box <= width ? 1000 : max(1, Int((width / box * 1000).rounded(.down))),
                    breaks: breaks.sorted())
            }
        }

        func box(_ step: Step) -> MathBoxLayout {
            let box =
                step.part < 0
                ? whole
                : step.breaks.isEmpty
                    ? pieces[step.part]
                    : layouter.row(items[step.part], scale: 1, breaks: Set(step.breaks), align: align)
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
                    step = Step(
                        part: step.part, permille: max(1, min(step.permille - 1, permille)), breaks: step.breaks)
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
        let align: CGFloat
    }
    private struct PictureKey: Hashable {
        let layout: LayoutKey
        let step: MathPieces.Parts.Step
    }
    private static var layouts: [LayoutKey: MathPieces.Parts] = [:]
    private static var pictures: [PictureKey: MathPicture] = [:]
    // Экран тренировки держит десятки формул; потолок — чтобы долгая сессия не копила картинки без конца.
    private static let limit = 500

    static func pictures(
        _ source: String, tree: MathNode, em: CGFloat, scale: CGFloat, align: CGFloat, width: CGFloat
    ) -> [MathPicture]? {
        let layoutKey = LayoutKey(source: source, em: em, scale: scale, align: align)
        let parts =
            layouts[layoutKey]
            ?? {
                let parts = MathPieces.Parts(tree, layouter: MathLayouter(em: em, minRule: 1 / scale), align: align)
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
/// разборов и теории: *слово* маркером. serif — простой текст шрифтом формул (величины QC). pretty — «красивый» перенос
/// тренировки (`PrettyWrap`, #142): тянется на ширину колонки, чтобы мерить её. Битая разметка — как есть.
struct MathAwareText: View {
    let text: String
    let role: KeyPath<GPType, GPTextStyle>
    var english = true
    var marks = false
    var serif = false
    var pretty = false
    @Environment(\.gpType) private var type

    var body: some View {
        MathTextBody(
            text: text, style: GPTextRoleModifier.style(type[keyPath: role], math: serif), english: english,
            marks: marks, pretty: pretty)
    }
}

/// Колонка «красивого» переноса (`PrettyWrap`): тянется на ширину колонки и меряет её; ширину пары последних слов
/// считает CoreText шрифтом роли (`PrettyWrap.width`). Невидимый `Text`-замер попадал в дерево доступности с
/// идентификатором текста, и сценарии находили два элемента (гейт 21.12.2026). `content(true)` — пара входит и её можно
/// связать неразрывным пробелом.
struct PrettyColumn<Content: View>: View {
    let pair: String?
    let style: GPTextStyle
    let alignment: Alignment
    let content: (Bool) -> Content
    @Environment(\.textScale) private var textScale
    @ScaledMetric private var scale: CGFloat = 1
    // До замера колонки пара связана: она почти всегда входит, и первый кадр сразу без висячего слова; не вошла —
    // отпускается после замера. Обратный выбор показывал бы висячее слово в первом кадре каждого такого текста.
    @State private var width = CGFloat.infinity

    init(
        pair: String?, style: GPTextStyle, alignment: Alignment = .leading,
        @ViewBuilder content: @escaping (Bool) -> Content
    ) {
        self.pair = pair
        self.style = style
        self.alignment = alignment
        self.content = content
        _scale = ScaledMetric(wrappedValue: 1, relativeTo: style.relativeTo)
    }

    var body: some View {
        let fits = pair.map { PrettyWrap.width($0, style: style, size: style.size * scale * textScale) <= width }
        content(fits ?? false)
            .frame(maxWidth: .infinity, alignment: alignment)
            .onGeometryChange(for: CGFloat.self) {
                $0.size.width
            } action: {
                if $0 > 0 { width = $0 }
            }
    }
}

private struct MathTextBody: View {
    let text: String
    let style: GPTextStyle
    let english: Bool
    let marks: Bool
    let pretty: Bool
    @Environment(\.textScale) private var textScale
    @Environment(\.displayScale) private var displayScale
    @Environment(\.multilineTextAlignment) private var textAlignment
    @ScaledMetric private var scale: CGFloat = 1
    /// Ширина колонки: раскладка делит формулу шире неё и уменьшает неделимую часть.
    @State private var width = CGFloat.infinity

    init(text: String, style: GPTextStyle, english: Bool, marks: Bool, pretty: Bool) {
        self.text = text
        self.style = style
        self.english = english
        self.marks = marks
        self.pretty = pretty
        _scale = ScaledMetric(wrappedValue: 1, relativeTo: style.relativeTo)
    }

    /// Текст «красивого» переноса: тире не начинает строку всегда, пара последних слов связана, пока входит в колонку.
    var body: some View {
        if pretty {
            let source = PrettyWrap.noBreakBeforeDash(text)
            let pair = PrettyWrap.lastPair(source, marks: marks)
            PrettyColumn(pair: pair?.words, style: style, alignment: frameAlignment) { bind in
                content(bind ? pair?.bound ?? source : source)
            }
        } else {
            content(text)
        }
    }

    /// Неразрывные пробелы «красивого» переноса — дело вида: диктор и сценарии получают исходный текст.
    @ViewBuilder private func content(_ shown: String) -> some View {
        if Math.hasMath(shown) {
            // Ширина меряется и у запасного текста: иначе формула, не собранная в переходе, так и осталась бы TeX.
            Group {
                if let built = build(shown) {
                    built.accessibilityLabel(Text(verbatim: speech(text) ?? Math.plainText(text)))
                        .textRenderer(MarkedTextRenderer()).modifier(GPTextModifier(style))
                } else {
                    plain(shown)
                }
            }
            .frame(maxWidth: .infinity, alignment: frameAlignment)
            .onGeometryChange(for: CGFloat.self) {
                $0.size.width
            } action: {
                if $0 > 0 { width = $0 }
            }
        } else if shown == text {
            plain(shown)
        } else {
            plain(shown).accessibilityLabel(marks ? Self.marked(text) : Text(verbatim: text))
        }
    }

    @ViewBuilder private func plain(_ text: String) -> some View {
        if marks {
            Self.marked(text).textRenderer(MarkedTextRenderer()).modifier(GPTextModifier(style))
        } else {
            Text(verbatim: text).modifier(GPTextModifier(style))
        }
    }

    /// Текст без формул с выделениями: куски `*…*` несут атрибут маркера, остальная разметка — буквально.
    static func marked(_ text: String) -> Text {
        let pieces = TrainingText.emphasisPieces(text)
        var interpolation = LocalizedStringKey.StringInterpolation(literalCapacity: 0, interpolationCount: pieces.count)
        for (piece, marked) in pieces {
            guard marked else {
                interpolation.appendInterpolation(Text(verbatim: piece))
                continue
            }
            for (part, highlight) in TextHighlight.parts(piece) {
                interpolation.appendInterpolation(Text(verbatim: part).customAttribute(highlight))
            }
        }
        return Text(LocalizedStringKey(stringInterpolation: interpolation))
    }

    private var frameAlignment: Alignment {
        switch textAlignment {
        case .center: .center
        case .trailing: .trailing
        default: .leading
        }
    }

    /// Строки внутри растянутых скобок (#62) — как text-align у ячейки на вебе: в величинах QC по центру.
    private var lineAlign: CGFloat {
        switch textAlignment {
        case .center: 0.5
        case .trailing: 1
        default: 0
        }
    }

    private enum Item {
        case text(String, marked: Bool)
        case math([MathPicture], marked: Bool)
    }

    /// Подпись словами: формулы — речью, разметка *…* не читается. Без раскладки формул — только разбор.
    private func speech(_ text: String) -> String? {
        do {
            var spoken = ""
            for (piece, _) in marks ? TrainingText.emphasisPieces(text) : [(text, false)] {
                for segment in try Math.segments(piece) {
                    switch segment {
                    case let .text(value): spoken += value
                    case let .math(source): spoken += Math.treeSpeech(try Math.parse(source), english: english)
                    }
                }
            }
            return spoken
        } catch {
            return nil
        }
    }

    private func build(_ text: String) -> Text? {
        let em = style.size * textScale * scale * mathSize
        var items: [Item] = []
        do {
            // Выделение *…* разбирается раньше формул: оно может обнимать формулу, как на вебе и Android.
            for (piece, marked) in marks ? TrainingText.emphasisPieces(text) : [(text, false)] {
                for segment in try Math.segments(piece) {
                    switch segment {
                    case let .text(value):
                        items.append(.text(value, marked: marked))
                    case let .math(source):
                        let tree = try Math.parse(source)
                        guard
                            let pictures = MathPictureCache.pictures(
                                source, tree: tree, em: em, scale: displayScale, align: lineAlign, width: width)
                        else { return nil }
                        items.append(.math(pictures, marked: marked))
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
            case let .text(value, marked):
                if marked {
                    for (part, highlight) in TextHighlight.parts(value) {
                        interpolation.appendInterpolation(Text(verbatim: part).customAttribute(highlight))
                    }
                } else {
                    interpolation.appendInterpolation(Text(verbatim: value))
                }
            case let .math(pictures, marked):
                // Формула внутри выделения — под той же подложкой, со склейками и местом под линией.
                func append(_ part: Text) {
                    interpolation.appendInterpolation(marked ? part.customAttribute(TextHighlight()) : part)
                }
                if index > 0, glued(items[index - 1], before: true) {
                    append(Text(verbatim: joiner))
                }
                for picture in pictures {
                    if let halves = picture.halves {
                        append(
                            Text(Image(decorative: halves.top, scale: picture.scale).renderingMode(.template))
                                .customAttribute(MathTail(image: halves.below, scale: picture.scale)))
                        append(
                            Text(verbatim: reserveBelow).font(.system(size: 1))
                                .baselineOffset(-CGFloat(halves.below.height) / picture.scale))
                    } else {
                        // Над линией целиком (или почти): сдвиг вверх места сверху лишнего не оставляет.
                        append(
                            Text(Image(decorative: picture.image, scale: picture.scale).renderingMode(.template))
                                .baselineOffset(-picture.descent))
                    }
                }
                if index + 1 < items.count, glued(items[index + 1], before: false) {
                    append(Text(verbatim: joiner))
                }
            }
        }
        // Склейка без литерала: ключ «%@%@…» не попадает в каталог строк, а Text + Text в SDK 26 устарел.
        return Text(LocalizedStringKey(stringInterpolation: interpolation))
    }

    /// Текст вплотную к формуле (перед ней — before) или другая формула: перенос между ними запрещён.
    private func glued(_ item: Item, before: Bool) -> Bool {
        switch item {
        case .math: true
        case let .text(value, _): (before ? value.last : value.first).map { !$0.isWhitespace } ?? false
        }
    }
}
