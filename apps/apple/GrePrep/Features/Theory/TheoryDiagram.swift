import CoreGraphics
import Foundation
import SwiftUI

/// Схема статьи теории (R18): своё дерево из безопасного подмножества SVG (описание `TheoryBlock.svg` в договоре).
/// Разметка не вставляется как есть: XMLParser читает только белый список элементов и атрибутов, незнакомое
/// пропускается вместе с поддеревом, значения — по грамматике сервера (`SvgValues`). Цветов в схеме нет — их даёт тема
/// по классам, поэтому одна схема читается в светлой и тёмной теме.
struct TheoryDiagram: Equatable, Sendable {
    let viewBox: CGRect
    let marks: [Mark]

    enum Mark: Equatable, Sendable {
        case shape(Shape)
        case label(Label)
    }

    /// Фигура уже в координатах viewBox: translate и rotate групп и самой фигуры применены при разборе.
    struct Shape: Equatable, Sendable {
        let path: Path
        let style: ShapeStyle
        /// Линия и ломаная не заливаются даже с `area`: у них нет площади.
        let fillable: Bool
    }

    /// Подпись: базовая точка (x, y) в своей системе, поворот — `transform`, нижние индексы — сдвиги tspan.
    struct Label: Equatable, Sendable {
        let origin: CGPoint
        let anchor: Anchor
        let baseline: Baseline
        let transform: CGAffineTransform
        let runs: [Run]
    }

    struct Run: Equatable, Sendable {
        let text: String
        /// Сдвиг пера перед куском (dx, dy): в SVG он сохраняется и для следующих кусков.
        let shift: CGVector
        /// Абсолютная позиция tspan (x, y), если задана.
        let x: CGFloat?
        let y: CGFloat?
        let style: LabelStyle
    }

    /// Вид куска подписи — каскадом, как CSS веба (`Theory.module.css`, общие случаи `styles` в
    /// `api/conformance/svg.json`): text наследует вид от групп, tspan — от своего text, а свои классы задают только
    /// свои свойства в порядке правил: `label`, `label-small`, `label-accent`, `muted`. Подписи не обводятся никогда.
    struct LabelStyle: Equatable, Sendable {
        enum Ink: Equatable, Sendable { case text, text2, text3, accent }
        var ink = Ink.text
        var small = false
        var bold = false

        func applying(_ classes: Classes) -> LabelStyle {
            var style = self
            if classes.contains(.label) {
                style.ink = .text
                style.small = false
            }
            if classes.contains(.labelSmall) {
                style.ink = .text2
                style.small = true
            }
            // `accent` подпись не красит: цвет раздела у подписи — только от `label-accent` (общие случаи, `styles`).
            if classes.contains(.labelAccent) {
                style.ink = .accent
                style.bold = true
            }
            if classes.contains(.muted) { style.ink = .text3 }
            return style
        }
    }

    /// Оформление фигуры, разрешённое по классам. nil у свойства — его не задал ни один класс: штриха или заливки нет.
    struct ShapeStyle: Equatable, Sendable {
        enum Fill: Equatable, Sendable { case surface3, accentSoft, text, accent }
        var stroke: LabelStyle.Ink?
        var width: CGFloat?
        var dashed = false
        var fill: Fill?

        /// Классы элемента поверх унаследованного — в порядке правил веба (`Theory.module.css`): line, muted, accent,
        /// thin, bold, dashed, area, area-accent, point (point с accent у того же элемента — accent).
        func applying(_ c: Classes) -> ShapeStyle {
            var style = self
            if c.contains(.line) {
                style.stroke = .text2
                style.width = DiagramStyle.stroke
            }
            if c.contains(.muted) {
                style.stroke = .text3
                style.width = DiagramStyle.stroke
            }
            if c.contains(.accent) {
                style.stroke = .accent
                style.width = DiagramStyle.strokeAccent
            }
            if c.contains(.thin) { style.width = DiagramStyle.strokeThin }
            if c.contains(.bold) { style.width = DiagramStyle.strokeBold }
            if c.contains(.dashed) { style.dashed = true }
            if c.contains(.area) { style.fill = .surface3 }
            if c.contains(.areaAccent) { style.fill = .accentSoft }
            if c.contains(.point) { style.fill = c.contains(.accent) ? .accent : .text }
            return style
        }
    }

    /// Разрешённое оформление элемента схемы — для сверки с общими случаями (`api/conformance/svg.json`, `styles`).
    enum ElementStyle: Equatable, Sendable {
        case shape(ShapeStyle)
        case label(LabelStyle)
    }

    enum Anchor: Equatable, Sendable { case start, middle, end }
    enum Baseline: Equatable, Sendable { case alphabetic, middle, hanging }

    struct Classes: OptionSet, Hashable, Sendable {
        let rawValue: Int
        static let line = Classes(rawValue: 1 << 0)
        static let thin = Classes(rawValue: 1 << 1)
        static let dashed = Classes(rawValue: 1 << 2)
        static let bold = Classes(rawValue: 1 << 3)
        static let accent = Classes(rawValue: 1 << 4)
        static let area = Classes(rawValue: 1 << 5)
        static let areaAccent = Classes(rawValue: 1 << 6)
        static let point = Classes(rawValue: 1 << 7)
        static let label = Classes(rawValue: 1 << 8)
        static let labelSmall = Classes(rawValue: 1 << 9)
        static let labelAccent = Classes(rawValue: 1 << 10)
        static let muted = Classes(rawValue: 1 << 11)

        private static let names: [Substring: Classes] = [
            "line": .line, "thin": .thin, "dashed": .dashed, "bold": .bold, "accent": .accent, "area": .area,
            "area-accent": .areaAccent, "point": .point, "label": .label, "label-small": .labelSmall,
            "label-accent": .labelAccent, "muted": .muted,
        ]

        /// Незнакомый класс пропускается: схема, написанная под новую версию, рисуется тем, что известно.
        init(attribute: String?) {
            self = (attribute ?? "").split(whereSeparator: \.isWhitespace).reduce(into: []) {
                $0.formUnion(Self.names[$1] ?? [])
            }
        }
        init(rawValue: Int) { self.rawValue = rawValue }
    }

    static let svgNamespace = "http://www.w3.org/2000/svg"

    /// nil — не схема: нет корня svg с viewBox «0 0 W H» (W, H ≤ 640), чужое пространство имён корня, битый XML,
    /// DOCTYPE. Экран тогда показывает словесное описание.
    static func parse(_ svg: String) -> TheoryDiagram? {
        read(svg)?.diagram
    }

    /// Оформление каждого элемента по пути «индекс/индекс…» от корня svg (текст не считается) — для тестов каскада.
    static func styles(_ svg: String) -> [String: ElementStyle]? {
        read(svg, recordsStyles: true)?.styles
    }

    private static func read(_ svg: String, recordsStyles: Bool = false) -> (
        diagram: TheoryDiagram, styles: [String: ElementStyle]
    )? {
        // Внутренние сущности DOCTYPE XMLParser раскрывает сам, в атрибутах — даже без запроса. Сервер такие схемы
        // не пропускает, веб и Android их не рисуют — здесь тоже, до разбора.
        guard svg.range(of: "<!DOCTYPE", options: .caseInsensitive) == nil, let data = svg.data(using: .utf8) else {
            return nil
        }
        let reader = Reader(recordsStyles: recordsStyles)
        let parser = XMLParser(data: data)
        parser.shouldResolveExternalEntities = false
        parser.shouldProcessNamespaces = false
        parser.delegate = reader
        guard parser.parse(), let viewBox = reader.viewBox else { return nil }
        return (TheoryDiagram(viewBox: viewBox, marks: reader.marks), reader.styles)
    }
}

// MARK: - Разбор XML

extension TheoryDiagram {
    private final class Reader: NSObject, XMLParserDelegate {
        /// Открытая группа: её сдвиг и оформление, уже разрешённое каскадом от корня, — его наследуют фигуры и подписи
        /// внутри, а их свои классы задают свои свойства поверх (как CSS веба, `api/conformance/svg.json`, `styles`).
        private struct Frame {
            let transform: CGAffineTransform
            let shape: ShapeStyle
            let label: LabelStyle
        }
        private struct TextBuilder {
            let origin: CGPoint
            let anchor: Anchor
            let baseline: Baseline
            let transform: CGAffineTransform
            let style: LabelStyle
            var runs: [Run] = []
            /// Атрибуты открытого tspan ждут его текста: сдвиг принадлежит первому куску внутри.
            var pendingShift = CGVector.zero
            var pendingX: CGFloat?
            var pendingY: CGFloat?
            /// Вид открытых tspan: вложенный наследует вид внешнего.
            var spanStyles: [LabelStyle] = []
        }

        private(set) var viewBox: CGRect?
        private(set) var marks: [Mark] = []
        private let recordsStyles: Bool
        private(set) var styles: [String: ElementStyle] = [:]
        /// Путь открытого элемента от корня (индексы среди элементов-соседей) и счётчики детей открытых элементов.
        private var path: [Int] = []
        private var children: [Int] = []

        init(recordsStyles: Bool) {
            self.recordsStyles = recordsStyles
        }

        private func record(_ style: ElementStyle) {
            if recordsStyles { styles[path.map(String.init).joined(separator: "/")] = style }
        }
        private var frames: [Frame] = []
        private var text: TextBuilder?
        /// Глубина внутри незнакомого элемента: его поддерево целиком пропускается.
        private var skipping = 0
        private var sawRoot = false

        private static let shapes: Set<String> = ["line", "polyline", "polygon", "path", "circle", "ellipse", "rect"]

        /// Как на сервере и вебе: у элемента пространство имён SVG или никакого. Пространство без префикса задаёт
        /// `xmlns`; префикс у имени элемента — чужое имя, его нет в белом списке.
        private static func svgSpace(_ attributes: [String: String]) -> Bool {
            attributes["xmlns"].map { $0 == TheoryDiagram.svgNamespace } ?? true
        }

        func parser(
            _ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?,
            attributes: [String: String]
        ) {
            if sawRoot, !children.isEmpty {
                path.append(children[children.count - 1])
                children[children.count - 1] += 1
            }
            children.append(0)
            if skipping > 0 {
                skipping += 1
                return
            }
            if !sawRoot {
                sawRoot = true
                guard name == "svg", Self.svgSpace(attributes),
                    let size = attributes["viewBox"].flatMap(SvgValues.viewBox)
                else {
                    parser.abortParsing()
                    return
                }
                viewBox = CGRect(origin: .zero, size: size)
                frames.append(Frame(transform: .identity, shape: ShapeStyle(), label: LabelStyle()))
                return
            }
            guard Self.svgSpace(attributes) else {
                skipping = 1
                return
            }
            let parent = frames.last ?? Frame(transform: .identity, shape: ShapeStyle(), label: LabelStyle())
            // transform не по грамматике не читается целиком, как на вебе: элемент рисуется без него.
            let own = attributes["transform"].flatMap(SvgValues.transform) ?? .identity
            let transform = own.concatenating(parent.transform)
            let classes = Classes(attribute: attributes["class"])
            if var builder = text {
                // Внутри text разрешён только tspan; остальное — мимо, как незнакомое.
                guard name == "tspan" else {
                    skipping = 1
                    return
                }
                builder.pendingShift = CGVector(
                    dx: builder.pendingShift.dx + Self.number(attributes["dx"]),
                    dy: builder.pendingShift.dy + Self.number(attributes["dy"]))
                builder.pendingX = Self.optionalNumber(attributes["x"]) ?? builder.pendingX
                builder.pendingY = Self.optionalNumber(attributes["y"]) ?? builder.pendingY
                let spanStyle = (builder.spanStyles.last ?? builder.style).applying(classes)
                builder.spanStyles.append(spanStyle)
                record(.label(spanStyle))
                text = builder
                return
            }
            switch name {
            case "g":
                frames.append(
                    Frame(
                        transform: transform, shape: parent.shape.applying(classes),
                        label: parent.label.applying(classes)))
            case "text":
                let x = Self.number(attributes["x"]) + Self.number(attributes["dx"])
                let y = Self.number(attributes["y"]) + Self.number(attributes["dy"])
                let style = parent.label.applying(classes)
                record(.label(style))
                text = TextBuilder(
                    origin: CGPoint(x: x, y: y), anchor: Self.anchor(attributes["text-anchor"]),
                    baseline: Self.baseline(attributes["dominant-baseline"]), transform: transform, style: style)
            case _ where Self.shapes.contains(name):
                let style = parent.shape.applying(classes)
                record(.shape(style))
                if let path = Self.path(name, attributes) {
                    marks.append(
                        .shape(
                            Shape(
                                path: path.applying(transform), style: style,
                                fillable: name != "line" && name != "polyline")))
                }
                // Фигуры пустые по договору; что бы ни лежало внутри — не рисуется.
                skipping = 1
            default:
                skipping = 1
            }
        }

        func parser(_ parser: XMLParser, foundCharacters string: String) {
            guard skipping == 0, var builder = text else { return }
            builder.runs.append(
                Run(
                    text: string, shift: builder.pendingShift, x: builder.pendingX, y: builder.pendingY,
                    style: builder.spanStyles.last ?? builder.style))
            builder.pendingShift = .zero
            builder.pendingX = nil
            builder.pendingY = nil
            text = builder
        }

        func parser(
            _ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?
        ) {
            defer {
                children.removeLast()
                if !path.isEmpty { path.removeLast() }
            }
            if skipping > 0 {
                skipping -= 1
                return
            }
            if var builder = text {
                if name == "tspan" {
                    if !builder.spanStyles.isEmpty { builder.spanStyles.removeLast() }
                    text = builder
                    return
                }
                text = nil
                let runs = Self.collapsed(builder.runs)
                if !runs.isEmpty {
                    marks.append(
                        .label(
                            Label(
                                origin: builder.origin, anchor: builder.anchor, baseline: builder.baseline,
                                transform: builder.transform, runs: runs)))
                }
                return
            }
            if name == "g" || name == "svg", !frames.isEmpty { frames.removeLast() }
        }

        // MARK: Атрибуты

        /// Значение не по грамматике — как отсутствующее атрибута (веб его тоже не передаёт в разметку).
        static func number(_ value: String?) -> CGFloat { optionalNumber(value) ?? 0 }

        static func optionalNumber(_ value: String?) -> CGFloat? { value.flatMap(SvgValues.number) }

        static func size(_ value: String?) -> CGFloat? { value.flatMap(SvgValues.size) }

        static func anchor(_ value: String?) -> Anchor {
            switch value {
            case "middle": .middle
            case "end": .end
            default: .start
            }
        }

        static func baseline(_ value: String?) -> Baseline {
            switch value {
            case "middle", "central": .middle
            case "hanging": .hanging
            default: .alphabetic
            }
        }

        static func path(_ name: String, _ a: [String: String]) -> Path? {
            switch name {
            case "line":
                return Path {
                    $0.move(to: CGPoint(x: number(a["x1"]), y: number(a["y1"])))
                    $0.addLine(to: CGPoint(x: number(a["x2"]), y: number(a["y2"])))
                }
            case "polyline", "polygon":
                guard let points = a["points"].flatMap(SvgValues.points) else { return nil }
                return Path {
                    $0.addLines(points)
                    if name == "polygon" { $0.closeSubpath() }
                }
            case "circle":
                guard let r = size(a["r"]), r > 0 else { return nil }
                return Path(
                    ellipseIn: CGRect(x: number(a["cx"]) - r, y: number(a["cy"]) - r, width: r * 2, height: r * 2))
            case "ellipse":
                guard let rx = size(a["rx"]), let ry = size(a["ry"]), rx > 0, ry > 0 else { return nil }
                return Path(
                    ellipseIn: CGRect(x: number(a["cx"]) - rx, y: number(a["cy"]) - ry, width: rx * 2, height: ry * 2))
            case "rect":
                guard let width = size(a["width"]), let height = size(a["height"]), width > 0, height > 0 else {
                    return nil
                }
                let rect = CGRect(x: number(a["x"]), y: number(a["y"]), width: width, height: height)
                // Как в SVG: задан один радиус — второй равен ему; не больше половины стороны.
                let rx = size(a["rx"]) ?? size(a["ry"]) ?? 0
                let ry = size(a["ry"]) ?? rx
                let corner = CGSize(width: min(rx, rect.width / 2), height: min(ry, rect.height / 2))
                return corner == .zero ? Path(rect) : Path(roundedRect: rect, cornerSize: corner)
            case "path":
                // Путь не по грамматике сервера не рисуется вовсе, а не до первой ошибки.
                guard let d = a["d"], SvgValues.path(d) else { return nil }
                return PathData.path(d)
            default:
                return nil
            }
        }

        /// Пробелы — как у SVG по умолчанию: переводы строк — пробелы, подряд — один, по краям подписи — нет.
        static func collapsed(_ runs: [Run]) -> [Run] {
            // XMLParser отдаёт текст кусками (например, до и после «&lt;»): соседние куски одного вида — один.
            var merged: [Run] = []
            for run in runs {
                if let last = merged.last, last.style == run.style, run.shift == .zero, run.x == nil, run.y == nil {
                    merged[merged.count - 1] = Run(
                        text: last.text + run.text, shift: last.shift, x: last.x, y: last.y, style: last.style)
                } else {
                    merged.append(run)
                }
            }
            var out: [Run] = []
            var previousEndsWithSpace = true
            for run in merged {
                var text = ""
                for character in run.text {
                    let space = character.isWhitespace
                    if space && (previousEndsWithSpace || text.last == " ") { continue }
                    text.append(space ? " " : character)
                    previousEndsWithSpace = false
                }
                if let last = text.last { previousEndsWithSpace = last == " " }
                out.append(Run(text: text, shift: run.shift, x: run.x, y: run.y, style: run.style))
            }
            if let last = out.indices.last(where: { !out[$0].text.isEmpty }), out[last].text.hasSuffix(" ") {
                let run = out[last]
                out[last] = Run(
                    text: String(run.text.dropLast()), shift: run.shift, x: run.x, y: run.y, style: run.style)
            }
            // Пустой кусок со сдвигом сохраняется: dy в SVG двигает и следующий текст.
            out.removeAll { $0.text.isEmpty && $0.shift == .zero && $0.x == nil && $0.y == nil }
            return out.contains(where: { !$0.text.isEmpty }) ? out : []
        }
    }
}

// MARK: - Числа и путь

/// Числа SVG подряд: «10,20», «-5-3» (два числа), «.5.5» (два числа), «1e-2».
struct NumberScanner {
    private let bytes: [UInt8]
    private(set) var index = 0

    init(_ text: String) { bytes = Array(text.utf8) }

    var atEnd: Bool {
        var probe = self
        probe.skipSeparators()
        return probe.index >= bytes.count
    }

    mutating func skipSeparators() {
        while index < bytes.count, [0x20, 0x09, 0x0A, 0x0D, 0x2C].contains(bytes[index]) { index += 1 }
    }

    /// Следующая буква команды пути, если она стоит первой.
    mutating func command() -> UInt8? {
        skipSeparators()
        guard index < bytes.count else { return nil }
        let byte = bytes[index]
        guard (0x41...0x5A).contains(byte) || (0x61...0x7A).contains(byte), byte != 0x65, byte != 0x45 else {
            return nil
        }
        index += 1
        return byte
    }

    /// Флаг дуги — одна цифра 0 или 1: «a10 10 0 01 20 20» — законная запись.
    mutating func flag() -> Bool? {
        skipSeparators()
        guard index < bytes.count, bytes[index] == 0x30 || bytes[index] == 0x31 else { return nil }
        defer { index += 1 }
        return bytes[index] == 0x31
    }

    mutating func number() -> CGFloat? {
        skipSeparators()
        let start = index
        var end = index
        if end < bytes.count, bytes[end] == 0x2B || bytes[end] == 0x2D { end += 1 }
        var digits = 0
        while end < bytes.count, (0x30...0x39).contains(bytes[end]) {
            end += 1
            digits += 1
        }
        if end < bytes.count, bytes[end] == 0x2E {
            end += 1
            while end < bytes.count, (0x30...0x39).contains(bytes[end]) {
                end += 1
                digits += 1
            }
        }
        guard digits > 0 else { return nil }
        if end < bytes.count, bytes[end] == 0x65 || bytes[end] == 0x45 {
            var exponent = end + 1
            if exponent < bytes.count, bytes[exponent] == 0x2B || bytes[exponent] == 0x2D { exponent += 1 }
            let digitsStart = exponent
            while exponent < bytes.count, (0x30...0x39).contains(bytes[exponent]) { exponent += 1 }
            if exponent > digitsStart { end = exponent }
        }
        guard let value = Double(String(decoding: bytes[start..<end], as: UTF8.self)), value.isFinite else {
            return nil
        }
        index = end
        return CGFloat(value)
    }
}

/// Команды `d`: M L H V C S Q T A Z, прописные — абсолютные, строчные — относительные; дуги — кривыми Безье.
enum PathData {
    static func path(_ d: String) -> Path? {
        var scanner = NumberScanner(d)
        var path = Path()
        var current = CGPoint.zero
        var start = CGPoint.zero
        var lastControl: CGPoint?
        var lastCommand: UInt8 = 0
        var command: UInt8?
        var started = false
        while true {
            if let next = scanner.command() {
                command = next
            } else if scanner.atEnd {
                break
            } else if command == nil || command == 0x5A || command == 0x7A {
                // Числа без команды или после Z — путь испорчен: рисуем то, что уже разобрали.
                break
            }
            guard let op = command else { break }
            let relative = op >= 0x61
            let base = relative ? current : .zero
            func point() -> CGPoint? {
                guard let x = scanner.number(), let y = scanner.number() else { return nil }
                return CGPoint(x: base.x + x, y: base.y + y)
            }
            var handled = true
            switch op | 0x20 {
            case 0x6D:  // m
                guard let p = point() else {
                    handled = false
                    break
                }
                path.move(to: p)
                current = p
                start = p
                started = true
                // Пары после moveto — это lineto той же относительности.
                command = relative ? 0x6C : 0x4C
                lastControl = nil
            case 0x6C:  // l
                guard started, let p = point() else {
                    handled = false
                    break
                }
                path.addLine(to: p)
                current = p
                lastControl = nil
            case 0x68:  // h
                guard started, let x = scanner.number() else {
                    handled = false
                    break
                }
                current = CGPoint(x: (relative ? current.x : 0) + x, y: current.y)
                path.addLine(to: current)
                lastControl = nil
            case 0x76:  // v
                guard started, let y = scanner.number() else {
                    handled = false
                    break
                }
                current = CGPoint(x: current.x, y: (relative ? current.y : 0) + y)
                path.addLine(to: current)
                lastControl = nil
            case 0x63:  // c
                guard started, let c1 = point(), let c2 = point(), let p = point() else {
                    handled = false
                    break
                }
                path.addCurve(to: p, control1: c1, control2: c2)
                lastControl = c2
                current = p
            case 0x73:  // s
                guard started, let c2 = point(), let p = point() else {
                    handled = false
                    break
                }
                let reflects = [0x63, 0x73].contains(lastCommand | 0x20)
                let c1 = reflects ? reflect(lastControl, around: current) : current
                path.addCurve(to: p, control1: c1, control2: c2)
                lastControl = c2
                current = p
            case 0x71:  // q
                guard started, let c = point(), let p = point() else {
                    handled = false
                    break
                }
                path.addQuadCurve(to: p, control: c)
                lastControl = c
                current = p
            case 0x74:  // t
                guard started, let p = point() else {
                    handled = false
                    break
                }
                let reflects = [0x71, 0x74].contains(lastCommand | 0x20)
                let c = reflects ? reflect(lastControl, around: current) : current
                path.addQuadCurve(to: p, control: c)
                lastControl = c
                current = p
            case 0x61:  // a
                guard started, let rx = scanner.number(), let ry = scanner.number(), let angle = scanner.number(),
                    let large = scanner.flag(), let sweep = scanner.flag(), let p = point()
                else {
                    handled = false
                    break
                }
                addArc(
                    &path, from: current, radii: CGSize(width: rx, height: ry), angle: angle, large: large,
                    sweep: sweep, to: p)
                current = p
                lastControl = nil
            case 0x7A:  // z
                if started { path.closeSubpath() }
                current = start
                lastControl = nil
            default:
                handled = false
            }
            guard handled else { break }
            lastCommand = op
        }
        return path.isEmpty ? nil : path
    }

    private static func reflect(_ control: CGPoint?, around point: CGPoint) -> CGPoint {
        guard let control else { return point }
        return CGPoint(x: 2 * point.x - control.x, y: 2 * point.y - control.y)
    }

    /// Дуга SVG (концы и радиусы) → центр и углы (SVG 1.1, F.6.5) → кривые Безье по четверти окружности.
    static func addArc(
        _ path: inout Path, from p0: CGPoint, radii: CGSize, angle: CGFloat, large: Bool, sweep: Bool, to p1: CGPoint
    ) {
        guard p0 != p1 else { return }
        var rx = abs(radii.width)
        var ry = abs(radii.height)
        guard rx > 0, ry > 0 else {
            path.addLine(to: p1)
            return
        }
        let phi = angle * .pi / 180
        let cosPhi = cos(phi)
        let sinPhi = sin(phi)
        let dx = (p0.x - p1.x) / 2
        let dy = (p0.y - p1.y) / 2
        let x1 = cosPhi * dx + sinPhi * dy
        let y1 = -sinPhi * dx + cosPhi * dy
        // Радиусы меньше половины хорды увеличиваются, как велит SVG.
        let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
        // Радиус 1e-200 в квадрате — ноль, и дуга ушла бы в бесконечность и NaN: такая дуга рисуется отрезком.
        guard lambda.isFinite else {
            path.addLine(to: p1)
            return
        }
        if lambda > 1 {
            rx *= sqrt(lambda)
            ry *= sqrt(lambda)
        }
        let numerator = max(0, rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1)
        let denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1
        var coefficient = denominator > 0 ? sqrt(numerator / denominator) : 0
        if large == sweep { coefficient = -coefficient }
        let cx1 = coefficient * rx * y1 / ry
        let cy1 = -coefficient * ry * x1 / rx
        let cx = cosPhi * cx1 - sinPhi * cy1 + (p0.x + p1.x) / 2
        let cy = sinPhi * cx1 + cosPhi * cy1 + (p0.y + p1.y) / 2
        func angleBetween(_ u: CGVector, _ v: CGVector) -> CGFloat {
            atan2(u.dx * v.dy - u.dy * v.dx, u.dx * v.dx + u.dy * v.dy)
        }
        let startVector = CGVector(dx: (x1 - cx1) / rx, dy: (y1 - cy1) / ry)
        let endVector = CGVector(dx: (-x1 - cx1) / rx, dy: (-y1 - cy1) / ry)
        let theta = angleBetween(CGVector(dx: 1, dy: 0), startVector)
        var delta = angleBetween(startVector, endVector)
        if !sweep, delta > 0 { delta -= 2 * .pi }
        if sweep, delta < 0 { delta += 2 * .pi }
        // Ни одно число дальше не должно быть бесконечным или NaN: Int(NaN) обрывает приложение.
        guard [rx, ry, cx, cy, theta, delta].allSatisfy(\.isFinite) else {
            path.addLine(to: p1)
            return
        }
        let segments = max(1, Int((abs(delta) / (.pi / 2)).rounded(.up)))
        let step = delta / CGFloat(segments)
        let handle = 4 / 3 * tan(step / 4)
        func onEllipse(_ ux: CGFloat, _ uy: CGFloat) -> CGPoint {
            CGPoint(x: cx + rx * ux * cosPhi - ry * uy * sinPhi, y: cy + rx * ux * sinPhi + ry * uy * cosPhi)
        }
        var from = theta
        for segment in 0..<segments {
            let to = from + step
            let c1 = onEllipse(cos(from) - handle * sin(from), sin(from) + handle * cos(from))
            let c2 = onEllipse(cos(to) + handle * sin(to), sin(to) - handle * cos(to))
            // Последняя точка — ровно конец дуги: накопленная погрешность не размыкает фигуру.
            let end = segment == segments - 1 ? p1 : onEllipse(cos(to), sin(to))
            path.addCurve(to: end, control1: c1, control2: c2)
            from = to
        }
    }
}

// MARK: - Рисование

/// Свод параметров схемы — `DESIGN.md`, «Схема теории (R18)», один на веб, Apple и Android. Числа — в единицах самой
/// схемы (viewBox), а не в точках: схема ужимается и растёт целиком, вместе с линиями и подписями.
enum DiagramStyle {
    static let stroke: CGFloat = 2
    static let strokeThin: CGFloat = 1.25
    static let strokeBold: CGFloat = 3
    static let strokeAccent: CGFloat = 2.5
    static let dash: [CGFloat] = [6, 5]
    static let label: CGFloat = 16
    static let labelSmall: CGFloat = 13
    /// В статье схема не крупнее ×1,15 задуманного: крупнее она становится плакатом, крупно её смотрят во весь экран.
    static let maxScale: CGFloat = 1.15
}

/// Схема на холсте: вписана в кадр по центру (с полями `inset`), поверх — масштаб и сдвиг просмотра во весь экран.
/// Одна и та же для статьи и для листа: там она только больше и без предела ×1,15.
struct TheoryDiagramCanvas: View, Animatable {
    let diagram: TheoryDiagram
    let section: StudySection
    var inset: CGFloat = 0
    var zoom = DiagramZoom.fit

    /// Шаг масштаба (двойное нажатие) анимируется: холст рисуется заново на каждом кадре перехода.
    var animatableData: AnimatablePair<CGFloat, AnimatablePair<CGFloat, CGFloat>> {
        get { AnimatablePair(zoom.scale, AnimatablePair(zoom.x, zoom.y)) }
        set { zoom = DiagramZoom(scale: newValue.first, x: newValue.second.first, y: newValue.second.second) }
    }

    /// Из координат viewBox в точки холста.
    nonisolated static func placement(_ box: CGRect, in size: CGSize, inset: CGFloat, zoom: DiagramZoom)
        -> CGAffineTransform
    {
        let width = max(0, size.width - inset * 2)
        let height = max(0, size.height - inset * 2)
        let scale = min(width / box.width, height / box.height)
        let fit = CGAffineTransform(translationX: -box.minX, y: -box.minY)
            .concatenating(CGAffineTransform(scaleX: scale, y: scale))
            .concatenating(
                CGAffineTransform(
                    translationX: (size.width - box.width * scale) / 2, y: (size.height - box.height * scale) / 2))
        return fit.concatenating(CGAffineTransform(a: zoom.scale, b: 0, c: 0, d: zoom.scale, tx: zoom.x, ty: zoom.y))
    }

    var body: some View {
        let diagram = diagram
        let section = section
        let inset = inset
        let zoom = zoom
        Canvas { context, size in
            let transform = Self.placement(diagram.viewBox, in: size, inset: inset, zoom: zoom)
            guard transform.a.isFinite, transform.a > 0 else { return }
            let painter = Painter(section: section)
            for mark in diagram.marks {
                switch mark {
                case let .shape(shape): painter.draw(shape, in: context, transform: transform)
                case let .label(label): painter.draw(label, in: context, transform: transform)
                }
            }
        }
    }

    /// Штрих фигуры по разрешённому оформлению; nil — штриха нет: у фигуры только заливка. Фигура без штриха и
    /// заливки (договор её не пропускает) рисуется основной линией: иначе её не видно вовсе.
    nonisolated static func stroke(_ style: TheoryDiagram.ShapeStyle, fillable: Bool) -> (
        ink: TheoryDiagram.LabelStyle.Ink, width: CGFloat
    )? {
        if let ink = style.stroke { return (ink, style.width ?? DiagramStyle.stroke) }
        if fillable, style.fill != nil { return nil }
        return (.text2, DiagramStyle.stroke)
    }

    /// Цвета и толщины по классам — как CSS веба (`Theory.module.css`): у линии `text-2`, у вспомогательной `text-3`,
    /// у акцента — `*-ink` раздела; заливки `surface-3` и `*-soft` раздела; точка — `text`, с акцентом — `*-ink`.
    private struct Painter {
        let section: StudySection

        func draw(_ shape: TheoryDiagram.Shape, in context: GraphicsContext, transform: CGAffineTransform) {
            var context = context
            context.concatenate(transform)
            let style = shape.style
            if shape.fillable, let fill = style.fill {
                let paint =
                    switch fill {
                    case .surface3: Color(.surface3)
                    case .accentSoft: section.tint
                    case .text: Color(.text)
                    case .accent: section.ink
                    }
                context.fill(shape.path, with: .color(paint))
            }
            guard let stroke = TheoryDiagramCanvas.stroke(style, fillable: shape.fillable) else { return }
            let strokeStyle = StrokeStyle(
                lineWidth: stroke.width, lineCap: .round, lineJoin: .round,
                dash: style.dashed ? DiagramStyle.dash : [])
            context.stroke(shape.path, with: .color(color(stroke.ink)), style: strokeStyle)
        }

        private func color(_ ink: TheoryDiagram.LabelStyle.Ink) -> Color {
            switch ink {
            case .text: Color(.text)
            case .text2: Color(.text2)
            case .text3: Color(.text3)
            case .accent: section.ink
            }
        }

        /// Подписи — шрифт текста, `medium`; `label-accent` — `bold`; кегль 16 и 13 — в единицах схемы.
        func draw(_ label: TheoryDiagram.Label, in context: GraphicsContext, transform: CGAffineTransform) {
            var context = context
            context.concatenate(label.transform.concatenating(transform))
            let unbounded = CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
            let pieces = label.runs.map { run in
                let font = Font.custom(
                    GPType.fontFamily, fixedSize: run.style.small ? DiagramStyle.labelSmall : DiagramStyle.label
                ).weight(run.style.bold ? .bold : .medium)
                var text = context.resolve(Text(verbatim: run.text).font(font))
                text.shading = .color(color(run.style.ink))
                let size = text.measure(in: unbounded)
                return (run: run, text: text, size: size, baseline: text.firstBaseline(in: size))
            }
            guard let first = pieces.first(where: { !$0.run.text.isEmpty }) else { return }
            let width = pieces.reduce(0) { $0 + $1.size.width + $1.run.shift.dx }
            let lift: CGFloat =
                switch label.baseline {
                case .alphabetic: 0
                case .middle: first.baseline - first.size.height / 2
                case .hanging: first.baseline
                }
            var pen = CGPoint(
                x: label.origin.x - (label.anchor == .middle ? width / 2 : label.anchor == .end ? width : 0),
                y: label.origin.y + lift)
            for piece in pieces {
                if let x = piece.run.x { pen.x = x }
                if let y = piece.run.y { pen.y = y + lift }
                pen.x += piece.run.shift.dx
                pen.y += piece.run.shift.dy
                guard !piece.run.text.isEmpty else { continue }
                context.draw(piece.text, at: CGPoint(x: pen.x, y: pen.y - piece.baseline), anchor: .topLeading)
                pen.x += piece.size.width
            }
        }
    }
}

/// Схема в статье: по ширине колонки с пропорциями viewBox, без прокрутки вбок и не крупнее ×1,15.
struct TheoryDiagramView: View {
    let diagram: TheoryDiagram
    let section: StudySection

    var body: some View {
        let box = diagram.viewBox
        TheoryDiagramCanvas(diagram: diagram, section: section)
            .aspectRatio(box.width / box.height, contentMode: .fit)
            .frame(maxWidth: box.width * DiagramStyle.maxScale)
    }
}
