import CoreGraphics
import Foundation
import SwiftUI

/// Схема статьи теории (R18): своё дерево из безопасного подмножества SVG (описание `TheoryBlock.svg` в договоре).
/// Разметка не вставляется как есть: XMLParser читает только белый список элементов и атрибутов, незнакомое
/// пропускается вместе с поддеревом. Цветов в схеме нет — их даёт тема по классам, поэтому одна схема читается
/// в светлой и тёмной теме.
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
        let classes: Classes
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
        let classes: Classes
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
        static let labelSizes: Classes = [.label, .labelSmall, .labelAccent]

        /// Незнакомый класс пропускается: схема, написанная под новую версию, рисуется тем, что известно.
        init(attribute: String?) {
            self = (attribute ?? "").split(whereSeparator: \.isWhitespace).reduce(into: []) {
                $0.formUnion(Self.names[$1] ?? [])
            }
        }
        init(rawValue: Int) { self.rawValue = rawValue }
    }

    /// nil — не схема: нет корня svg с viewBox, битый XML, DOCTYPE. Экран тогда показывает словесное описание.
    static func parse(_ svg: String) -> TheoryDiagram? {
        // Внутренние сущности DOCTYPE XMLParser раскрывает сам, в атрибутах — даже без запроса. Сервер такие схемы
        // не пропускает, веб и Android их не рисуют — здесь тоже, до разбора.
        guard svg.range(of: "<!DOCTYPE", options: .caseInsensitive) == nil, let data = svg.data(using: .utf8) else {
            return nil
        }
        let reader = Reader()
        let parser = XMLParser(data: data)
        parser.shouldResolveExternalEntities = false
        parser.shouldProcessNamespaces = false
        parser.delegate = reader
        guard parser.parse(), let viewBox = reader.viewBox else { return nil }
        return TheoryDiagram(viewBox: viewBox, marks: reader.marks)
    }
}

// MARK: - Разбор XML

extension TheoryDiagram {
    private final class Reader: NSObject, XMLParserDelegate {
        private struct Frame {
            let transform: CGAffineTransform
            let classes: Classes
        }
        private struct TextBuilder {
            let origin: CGPoint
            let anchor: Anchor
            let baseline: Baseline
            let transform: CGAffineTransform
            let classes: Classes
            var runs: [Run] = []
            /// Атрибуты открытого tspan ждут его текста: сдвиг принадлежит первому куску внутри.
            var pendingShift = CGVector.zero
            var pendingX: CGFloat?
            var pendingY: CGFloat?
            var spanClasses: [Classes] = []
        }

        private(set) var viewBox: CGRect?
        private(set) var marks: [Mark] = []
        private var frames: [Frame] = []
        private var text: TextBuilder?
        /// Глубина внутри незнакомого элемента: его поддерево целиком пропускается.
        private var skipping = 0
        private var sawRoot = false

        private static let shapes: Set<String> = ["line", "polyline", "polygon", "path", "circle", "ellipse", "rect"]

        func parser(
            _ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?,
            attributes: [String: String]
        ) {
            if skipping > 0 {
                skipping += 1
                return
            }
            if !sawRoot {
                sawRoot = true
                guard name == "svg", let box = Self.viewBox(attributes["viewBox"]) else {
                    parser.abortParsing()
                    return
                }
                viewBox = box
                frames.append(Frame(transform: .identity, classes: []))
                return
            }
            let parent = frames.last ?? Frame(transform: .identity, classes: [])
            let own = Self.transform(attributes["transform"])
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
                builder.spanClasses.append(classes)
                text = builder
                return
            }
            switch name {
            case "g":
                frames.append(Frame(transform: transform, classes: parent.classes.union(classes)))
            case "text":
                let x = Self.number(attributes["x"]) + Self.number(attributes["dx"])
                let y = Self.number(attributes["y"]) + Self.number(attributes["dy"])
                text = TextBuilder(
                    origin: CGPoint(x: x, y: y), anchor: Self.anchor(attributes["text-anchor"]),
                    baseline: Self.baseline(attributes["dominant-baseline"]), transform: transform,
                    classes: parent.classes.union(classes))
            case _ where Self.shapes.contains(name):
                if let path = Self.path(name, attributes) {
                    marks.append(
                        .shape(
                            Shape(
                                path: path.applying(transform), classes: parent.classes.union(classes),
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
            let classes = builder.spanClasses.reduce(builder.classes) { inherited, own in
                // Размер tspan перекрывает размер text, цвет копится: «x<tspan class="label-small">1</tspan>» в
                // акцентной подписи — мелкий индекс того же акцентного цвета.
                own.isDisjoint(with: Classes.labelSizes)
                    ? inherited.union(own) : inherited.subtracting([.label, .labelSmall]).union(own)
            }
            builder.runs.append(
                Run(
                    text: string, shift: builder.pendingShift, x: builder.pendingX, y: builder.pendingY,
                    classes: classes))
            builder.pendingShift = .zero
            builder.pendingX = nil
            builder.pendingY = nil
            text = builder
        }

        func parser(
            _ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?
        ) {
            if skipping > 0 {
                skipping -= 1
                return
            }
            if var builder = text {
                if name == "tspan" {
                    if !builder.spanClasses.isEmpty { builder.spanClasses.removeLast() }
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

        static func number(_ value: String?) -> CGFloat { optionalNumber(value) ?? 0 }

        static func optionalNumber(_ value: String?) -> CGFloat? {
            guard let value, let number = Double(value.trimmingCharacters(in: .whitespaces)), number.isFinite else {
                return nil
            }
            return CGFloat(number)
        }

        static func viewBox(_ value: String?) -> CGRect? {
            guard let value else { return nil }
            var scanner = NumberScanner(value)
            var numbers: [CGFloat] = []
            while let number = scanner.number() { numbers.append(number) }
            guard numbers.count == 4, numbers[2] > 0, numbers[3] > 0, scanner.atEnd else { return nil }
            return CGRect(x: numbers[0], y: numbers[1], width: numbers[2], height: numbers[3])
        }

        static func anchor(_ value: String?) -> Anchor {
            switch value?.trimmingCharacters(in: .whitespaces) {
            case "middle": .middle
            case "end": .end
            default: .start
            }
        }

        static func baseline(_ value: String?) -> Baseline {
            switch value?.trimmingCharacters(in: .whitespaces) {
            case "middle", "central": .middle
            case "hanging": .hanging
            default: .alphabetic
            }
        }

        /// Список `translate(x [y])` и `rotate(a [cx cy])` слева направо, как в SVG; прочие функции пропускаются.
        static func transform(_ value: String?) -> CGAffineTransform {
            guard let value else { return .identity }
            var result = CGAffineTransform.identity
            var rest = Substring(value)
            while let open = rest.firstIndex(of: "("), let close = rest[open...].firstIndex(of: ")") {
                let name = rest[..<open].trimmingCharacters(in: .whitespaces.union(CharacterSet(charactersIn: ",")))
                var scanner = NumberScanner(String(rest[rest.index(after: open)..<close]))
                var args: [CGFloat] = []
                while let number = scanner.number() { args.append(number) }
                var step: CGAffineTransform?
                switch (name, args.count) {
                case ("translate", 1): step = CGAffineTransform(translationX: args[0], y: 0)
                case ("translate", 2): step = CGAffineTransform(translationX: args[0], y: args[1])
                case ("rotate", 1): step = CGAffineTransform(rotationAngle: args[0] * .pi / 180)
                case ("rotate", 3):
                    step = CGAffineTransform(translationX: -args[1], y: -args[2])
                        .concatenating(CGAffineTransform(rotationAngle: args[0] * .pi / 180))
                        .concatenating(CGAffineTransform(translationX: args[1], y: args[2]))
                default: step = nil
                }
                // «translate(…) rotate(…)»: сначала поворот точки, потом сдвиг — правая функция ближе к точке.
                if let step { result = step.concatenating(result) }
                rest = rest[rest.index(after: close)...]
            }
            return result
        }

        static func path(_ name: String, _ a: [String: String]) -> Path? {
            switch name {
            case "line":
                return Path {
                    $0.move(to: CGPoint(x: number(a["x1"]), y: number(a["y1"])))
                    $0.addLine(to: CGPoint(x: number(a["x2"]), y: number(a["y2"])))
                }
            case "polyline", "polygon":
                var scanner = NumberScanner(a["points"] ?? "")
                var points: [CGPoint] = []
                while let x = scanner.number(), let y = scanner.number() { points.append(CGPoint(x: x, y: y)) }
                guard points.count >= 2 else { return nil }
                return Path {
                    $0.addLines(points)
                    if name == "polygon" { $0.closeSubpath() }
                }
            case "circle":
                let r = number(a["r"])
                guard r > 0 else { return nil }
                return Path(
                    ellipseIn: CGRect(x: number(a["cx"]) - r, y: number(a["cy"]) - r, width: r * 2, height: r * 2))
            case "ellipse":
                let rx = number(a["rx"])
                let ry = number(a["ry"])
                guard rx > 0, ry > 0 else { return nil }
                return Path(
                    ellipseIn: CGRect(x: number(a["cx"]) - rx, y: number(a["cy"]) - ry, width: rx * 2, height: ry * 2))
            case "rect":
                let rect = CGRect(
                    x: number(a["x"]), y: number(a["y"]), width: number(a["width"]), height: number(a["height"]))
                guard rect.width > 0, rect.height > 0 else { return nil }
                // Как в SVG: задан один радиус — второй равен ему; не больше половины стороны.
                let rx = optionalNumber(a["rx"]) ?? optionalNumber(a["ry"]) ?? 0
                let ry = optionalNumber(a["ry"]) ?? rx
                let corner = CGSize(width: min(max(0, rx), rect.width / 2), height: min(max(0, ry), rect.height / 2))
                return corner == .zero ? Path(rect) : Path(roundedRect: rect, cornerSize: corner)
            case "path":
                return PathData.path(a["d"] ?? "")
            default:
                return nil
            }
        }

        /// Пробелы — как у SVG по умолчанию: переводы строк — пробелы, подряд — один, по краям подписи — нет.
        static func collapsed(_ runs: [Run]) -> [Run] {
            // XMLParser отдаёт текст кусками (например, до и после «&lt;»): соседние куски одного вида — один.
            var merged: [Run] = []
            for run in runs {
                if let last = merged.last, last.classes == run.classes, run.shift == .zero, run.x == nil, run.y == nil {
                    merged[merged.count - 1] = Run(
                        text: last.text + run.text, shift: last.shift, x: last.x, y: last.y, classes: last.classes)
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
                out.append(Run(text: text, shift: run.shift, x: run.x, y: run.y, classes: run.classes))
            }
            if let last = out.indices.last(where: { !out[$0].text.isEmpty }), out[last].text.hasSuffix(" ") {
                let run = out[last]
                out[last] = Run(
                    text: String(run.text.dropLast()), shift: run.shift, x: run.x, y: run.y, classes: run.classes)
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

/// Схема по ширине колонки; линии — постоянной толщины в точках, подписи масштабируются вместе с чертежом.
struct TheoryDiagramView: View {
    let diagram: TheoryDiagram
    let section: StudySection
    @Environment(\.gpType) private var type

    /// Крупнее 1,25 подписи схемы на iPad и Mac обгоняли бы текст статьи; на телефоне схема только уменьшается.
    static let maxScale: CGFloat = 1.25

    var body: some View {
        let box = diagram.viewBox
        Canvas { context, size in
            let scale = size.width / box.width
            let toView = CGAffineTransform(translationX: -box.minX, y: -box.minY)
                .concatenating(CGAffineTransform(scaleX: scale, y: scale))
            for mark in diagram.marks {
                switch mark {
                case let .shape(shape): draw(shape, in: context, transform: toView)
                case let .label(label): draw(label, in: context, transform: toView)
                }
            }
        }
        .aspectRatio(box.width / box.height, contentMode: .fit)
        .frame(maxWidth: box.width * Self.maxScale)
    }

    private func ink(_ classes: TheoryDiagram.Classes) -> Color {
        if classes.contains(.accent) || classes.contains(.labelAccent) { return section.ink }
        if classes.contains(.muted) { return Color(.text3) }
        return Color(.text)
    }

    private func draw(_ shape: TheoryDiagram.Shape, in context: GraphicsContext, transform: CGAffineTransform) {
        let path = shape.path.applying(transform)
        let c = shape.classes
        if shape.fillable {
            if c.contains(.point) {
                context.fill(path, with: .color(ink(c)))
            } else if c.contains(.areaAccent) {
                context.fill(path, with: .color(section.tint))
            } else if c.contains(.area) {
                context.fill(path, with: .color(Color(.lineStrong)))
            }
        }
        // Фигура без классов линии и заливки рисуется основной линией: иначе автор не увидел бы её вовсе.
        let lineClasses: TheoryDiagram.Classes = [.line, .thin, .bold, .dashed, .accent]
        let filledOnly = !c.isDisjoint(with: [.point, .area, .areaAccent]) && c.isDisjoint(with: lineClasses)
        guard !filledOnly else { return }
        // Толщины — как у веба и Android (2, 1,25 и 3): схема одинаково читается на всех платформах.
        let width =
            c.contains(.bold) ? GPSize.hairline * 3 : c.contains(.thin) ? GPSize.hairline * 1.25 : GPSize.hairline * 2
        let style = StrokeStyle(
            lineWidth: width, lineCap: .round, lineJoin: .round,
            dash: c.contains(.dashed) ? [GPSpace.s6, GPSpace.s4] : [])
        context.stroke(path, with: .color(ink(c)), style: style)
    }

    /// Размеры подписей — в единицах viewBox, из ролей текста: обычная — body, мелкая — caption.
    private func labelStyle(_ classes: TheoryDiagram.Classes) -> (font: Font, color: Color) {
        let accent = classes.contains(.accent) || classes.contains(.labelAccent)
        if classes.contains(.labelSmall) {
            let color = accent || classes.contains(.muted) ? ink(classes) : Color(.text2)
            return (.custom(GPType.fontFamily, fixedSize: type.caption.size).weight(.regular), color)
        }
        let weight: Font.Weight = accent ? .semibold : .medium
        return (.custom(GPType.fontFamily, fixedSize: type.body.size).weight(weight), ink(classes))
    }

    private func draw(_ label: TheoryDiagram.Label, in context: GraphicsContext, transform: CGAffineTransform) {
        var context = context
        context.concatenate(label.transform.concatenating(transform))
        let unbounded = CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        let pieces = label.runs.map { run in
            let style = labelStyle(run.classes)
            var text = context.resolve(Text(verbatim: run.text).font(style.font))
            text.shading = .color(style.color)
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
