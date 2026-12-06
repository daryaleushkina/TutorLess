import Foundation

// Формулы Quant (#23, решения Даши 05.12.2026: вид как на экзамене, на всех платформах). Запись — подмножество TeX
// внутри \( … \) в строковых полях задания и разбора. Разбор, строка без вёрстки и озвучка общие для сервера, веба,
// Android и Apple: их правила закреплены примерами api/conformance/math.json. Этот файл — перенос
// apps/web/src/math/math.ts; правило меняется сразу во всех и сначала в примерах.

/// Узел дерева формулы. Лист: num — число, id — переменная или греческая буква, op — знак, text — простой текст
/// (\text{…}). Узел с детьми: row, frac, sqrt, root, sup, sub, subsup, over, abs.
indirect enum MathNode: Equatable, Sendable {
    case leaf(String, String)
    case box(String, [MathNode])

    var kind: String {
        switch self {
        case let .leaf(kind, _), let .box(kind, _): kind
        }
    }

    /// Текст листа; у узла с детьми — nil.
    var text: String? {
        if case let .leaf(_, text) = self { return text }
        return nil
    }

    /// Дети узла; у листа — пусто.
    var children: [MathNode] {
        if case let .box(_, children) = self { return children }
        return []
    }
}

/// Кусок текста поля: обычный текст или исходник формулы между \( и \).
enum MathSegment: Equatable, Sendable {
    case text(String)
    case math(String)
}

struct MathError: Error, Equatable {
    let message: String
}

private let asciiOps: [Unicode.Scalar: String] = [
    "+": "+", "-": "−", "=": "=", "<": "<", ">": ">", "(": "(", ")": ")", "[": "[", "]": "]", ",": ",", ";": ";",
    ":": ":", "!": "!", "/": "/", ".": ".", "'": "′", "%": "%",
]
private let unicodeOps = Set("−×÷·±≤≥≠≈°∠△∥⊥≅∼…′".unicodeScalars)
private let unicodeIds = Set("πθαβ".unicodeScalars)
private let commandOps: [String: String] = [
    "times": "×", "div": "÷", "cdot": "·", "pm": "±", "le": "≤", "leq": "≤", "ge": "≥", "geq": "≥", "ne": "≠",
    "neq": "≠", "approx": "≈", "angle": "∠", "triangle": "△", "parallel": "∥", "perp": "⊥", "cong": "≅",
    "sim": "∼", "degree": "°", "circ": "°", "ldots": "…", "dots": "…", "cdots": "…", "%": "%", "{": "{", "}": "}",
]
private let commandIds = ["pi": "π", "theta": "θ", "alpha": "α", "beta": "β"]
private let spacing: Set<String> = [",", ";", ":", "!", "quad", "qquad"]
private let ignored: Set<String> = ["left", "right"]

// Группы тысяч — «1,000», «2,500,000»: без ведущего нуля и ровно по три цифры. «(0,100)» и «(1, 250)» — пары чисел.
// Дробная часть — «3.25» или русская «0{,}25», как в TeX (решение Даши 07.12.2026); за «{,}» — цифры или период
// «0{,}\overline{3}». В дереве число хранит запись как есть: «2{,}125» не спутать с тысячами «2,125».
// Цифры — только ASCII: \d в Swift ловит и арабские, и деванагари.
/// Число на экране, в строке и в озвучке: дробная запятая «0{,}25» показывается как «0,25».
func numberText(_ t: String) -> String { t.replacing("{,}", with: ",") }

private func numberPrefix(_ text: String) -> Substring? {
    // Многострочный литерал — расширенный режим: пробелы и переводы строк в нём не значат ничего.
    let number =
        #/
        ^(?:[1-9][0-9]{0,2}(?:,[0-9]{3})+(?![0-9])|[0-9]+)
        (?:\.[0-9]*|\{,\}(?:[0-9]+|(?=\\overline(?![A-Za-z]))))?
        |^\.[0-9]+
        /#
    return text.prefixMatch(of: number)?.output
}

// Пробелы — только ASCII: у разных платформ «пробел» шире или уже, а сервер и клиенты должны принимать одно и то же.
private func isSpace(_ c: Unicode.Scalar) -> Bool { c == " " || c == "\t" || c == "\n" || c == "\r" }
private func isLatin(_ c: Unicode.Scalar) -> Bool { ("a"..."z").contains(c) || ("A"..."Z").contains(c) }
private func isDigit(_ c: Unicode.Scalar) -> Bool { ("0"..."9").contains(c) }

private let stopRvert = "rvert"

/// Разбор по Unicode-скалярам: позиции совпадают с UTF-16 у Kotlin, веба и Go (вне BMP в записи ничего нет).
private struct Parser {
    let src: [Unicode.Scalar]
    var pos = 0

    init(_ source: String) { src = Array(source.unicodeScalars) }

    mutating func parse() throws(MathError) -> MathNode {
        let items = try row(stop: nil)
        if pos < src.count { throw MathError(message: "unexpected \"\(src[pos])\"") }
        if items.isEmpty { throw MathError(message: "empty formula") }
        return .box("row", items)
    }

    private func at(_ index: Int) -> Unicode.Scalar? { index < src.count ? src[index] : nil }

    private mutating func skipSpaces() {
        while pos < src.count, isSpace(src[pos]) { pos += 1 }
    }

    private func startsWith(_ text: String, at index: Int) -> Bool {
        let scalars = Array(text.unicodeScalars)
        guard index + scalars.count <= src.count else { return false }
        return Array(src[index..<index + scalars.count]) == scalars
    }

    // Команда целиком: «\rvertfoo» — не «\rvert» и «foo», а неизвестная команда.
    private func commandIs(_ name: String) -> Bool {
        startsWith("\\" + name, at: pos) && !(at(pos + name.unicodeScalars.count + 1).map(isLatin) ?? false)
    }

    // stop: "}" — конец группы, "]" — показателя корня, "|" — модуля из «|», stopRvert — модуля из \lvert, nil — записи.
    private mutating func row(stop: String?) throws(MathError) -> [MathNode] {
        var items: [MathNode] = []
        while true {
            skipSpaces()
            guard pos < src.count else {
                if let stop { throw MathError(message: "missing \"\(stop)\"") }
                return items
            }
            let ch = src[pos]
            if (stop == "}" && ch == "}") || (stop == "]" && ch == "]") || (stop == "|" && ch == "|") {
                pos += 1
                return items
            } else if commandIs("rvert") {
                if stop != stopRvert { throw MathError(message: "\"\\rvert\" without \"\\lvert\"") }
                pos += 6
                return items
            } else if ch == "}" {
                throw MathError(message: "unexpected \"}\"")
            } else if ch == "^" || ch == "_" {
                try script(&items, mark: ch)
            } else if ch == "{" {
                pos += 1
                let inner = try row(stop: "}")
                skipSpaces()
                // Группа перед ^ или _ — основание целиком, как в TeX; иначе она только группирует.
                if at(pos) == "^" || at(pos) == "_" {
                    if inner.isEmpty { throw MathError(message: "empty base") }
                    items.append(.box("row", inner))
                } else {
                    items += inner
                }
            } else if ch == "|" || commandIs("lvert") {
                // «|» открывает модуль или закрывает модуль из «|»; \lvert только открывает, \rvert только
                // закрывает — так пишется вложенный модуль.
                let lvert = ch != "|"
                pos += lvert ? 6 : 1
                let inner = try row(stop: lvert ? stopRvert : "|")
                if inner.isEmpty { throw MathError(message: "empty absolute value") }
                items.append(.box("abs", [.box("row", inner)]))
            } else {
                items += try atom(single: false)
            }
        }
    }

    // Один элемент; single — аргумент без скобок: одна цифра, буква или команда (\frac12, x^2).
    private mutating func atom(single: Bool) throws(MathError) -> [MathNode] {
        let ch = src[pos]
        if isDigit(ch) || (ch == "." && (at(pos + 1).map(isDigit) ?? false)) {
            if single {
                pos += 1
                return [.leaf("num", String(ch))]
            }
            let rest = String(String.UnicodeScalarView(src[pos...]))
            guard let match = numberPrefix(rest) else { throw MathError(message: "bad number") }
            let value = String(match)
            pos += value.unicodeScalars.count
            return [.leaf("num", value)]
        }
        if isLatin(ch) {
            pos += 1
            return [.leaf("id", String(ch))]
        }
        if ch == "\\" { return try command(single: single) }
        if let op = asciiOps[ch] {
            pos += 1
            return [.leaf("op", op)]
        }
        if unicodeOps.contains(ch) {
            pos += 1
            return [.leaf("op", String(ch))]
        }
        if unicodeIds.contains(ch) {
            pos += 1
            return [.leaf("id", String(ch))]
        }
        throw MathError(message: "unsupported character \"\(ch)\"")
    }

    private mutating func command(single: Bool) throws(MathError) -> [MathNode] {
        let start = pos + 1
        var end = start
        while end < src.count, isLatin(src[end]) { end += 1 }
        if end == start {
            if start >= src.count { throw MathError(message: "lone \"\\\"") }
            end = start + 1
        }
        let name = String(String.UnicodeScalarView(src[start..<end]))
        pos = end
        switch name {
        case "frac", "dfrac", "tfrac": return [.box("frac", [try arg(), try arg()])]
        case "sqrt":
            skipSpaces()
            if at(pos) == "[" {
                pos += 1
                let index = try row(stop: "]")
                if index.isEmpty { throw MathError(message: "empty root index") }
                return [.box("root", [.box("row", index), try arg()])]
            }
            return [.box("sqrt", [try arg()])]
        case "overline": return [.box("over", [try arg()])]
        case "text", "mathrm": return [.leaf("text", try rawGroup())]
        default: break
        }
        if spacing.contains(name) || ignored.contains(name) {
            if single { throw MathError(message: "\"\\\(name)\" is not an argument") }
            return []
        }
        if let op = commandOps[name] { return [.leaf("op", op)] }
        if let id = commandIds[name] { return [.leaf("id", id)] }
        throw MathError(message: "unknown command \"\\\(name)\"")
    }

    private mutating func rawGroup() throws(MathError) -> String {
        skipSpaces()
        if at(pos) != "{" { throw MathError(message: "\"\\text\" needs {…}") }
        guard let close = src[(pos + 1)...].firstIndex(of: "}") else { throw MathError(message: "missing \"}\"") }
        let value = String(String.UnicodeScalarView(src[(pos + 1)..<close]))
        if value.allSatisfy(\.isWhitespace) { throw MathError(message: "empty text") }
        pos = close + 1
        return value
    }

    private mutating func arg() throws(MathError) -> MathNode {
        skipSpaces()
        guard pos < src.count else { throw MathError(message: "missing argument") }
        if src[pos] == "{" {
            pos += 1
            let inner = try row(stop: "}")
            if inner.isEmpty { throw MathError(message: "empty argument") }
            return .box("row", inner)
        }
        if "}^_]".unicodeScalars.contains(src[pos]) { throw MathError(message: "missing argument") }
        let items = try atom(single: true)
        guard items.count == 1 else { throw MathError(message: "missing argument") }
        return .box("row", items)
    }

    private mutating func script(_ items: inout [MathNode], mark: Unicode.Scalar) throws(MathError) {
        pos += 1
        guard let base = items.popLast() else { throw MathError(message: "\"\(mark)\" without a base") }
        let value = try arg()
        // x^\circ — градусы, а не степень.
        if mark == "^", value.children.count == 1, value.children[0] == .leaf("op", "°") {
            items.append(base)
            items.append(value.children[0])
            return
        }
        switch (base, mark) {
        case let (.box("sup", c), "_"): items.append(.box("subsup", [c[0], value, c[1]]))
        case let (.box("sub", c), "^"): items.append(.box("subsup", [c[0], c[1], value]))
        default:
            if ["sup", "sub", "subsup"].contains(base.kind) { throw MathError(message: "double \"\(mark)\"") }
            items.append(.box(mark == "^" ? "sup" : "sub", [base, value]))
        }
    }
}

enum Math {
    static func parse(_ source: String) throws(MathError) -> MathNode {
        var parser = Parser(source)
        return try parser.parse()
    }

    /// Текст поля на куски: обычный текст и формулы \( … \). Битая формула или разметка — MathError.
    static func segments(_ text: String) throws(MathError) -> [MathSegment] {
        var out: [MathSegment] = []
        var pos = text.startIndex
        while true {
            let open = text.range(of: "\\(", options: .literal, range: pos..<text.endIndex)
            let stray = text.range(of: "\\)", options: .literal, range: pos..<text.endIndex)
            if let stray, open.map({ stray.lowerBound < $0.lowerBound }) ?? true {
                throw MathError(message: "\"\\)\" without \"\\(\"")
            }
            guard let open else {
                if pos < text.endIndex { out.append(.text(String(text[pos...]))) }
                return out
            }
            if open.lowerBound > pos { out.append(.text(String(text[pos..<open.lowerBound]))) }
            guard let close = text.range(of: "\\)", options: .literal, range: open.upperBound..<text.endIndex) else {
                throw MathError(message: "\"\\(\" without \"\\)\"")
            }
            let source = String(text[open.upperBound..<close.lowerBound])
            if source.contains("\\(") { throw MathError(message: "nested formula") }
            _ = try parse(source)
            out.append(.math(source))
            pos = close.upperBound
        }
    }

    static func hasMath(_ text: String) -> Bool { text.contains("\\(") }
}
