import Foundation

// Строка без вёрстки (вердикт, подписи, «Почему не …?») и озвучка для VoiceOver. Перенос apps/web/src/math/math.ts;
// правила закреплены примерами api/conformance/math.json.

let mathBinary: Set<String> = ["+", "−", "×", "÷", "·", "±", "=", "≠", "<", ">", "≤", "≥", "≈", "≅", "∼", "∥", "⊥"]
let mathPostfix: Set<String> = [")", "]", "}", "!", "%", "°", "′"]
private let superscript = Dictionary(uniqueKeysWithValues: zip("0123456789+−=()ni", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ"))
private let subscripts = Dictionary(uniqueKeysWithValues: zip("0123456789+−=()nikmx", "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₙᵢₖₘₓ"))
private let unwrapped: Set<String> = ["num", "id", "abs", "over", "sqrt", "root"]
private let bareBase: Set<String> = ["num", "id", "op", "abs", "over", "text"]
private let scripts: Set<String> = ["sup", "sub", "subsup"]

// Дробь в строке «a/b» связывается слабее соседних «!», «%», «°», «′» и «/»; корень так же.
private let tight: Set<String> = ["!", "%", "°", "′", "/"]

// Целое для смешанного числа — цифры или группы тысяч; «2{,}125» с дробной запятой сюда не подходит.
private func isInteger(_ text: String) -> Bool {
    text.wholeMatch(of: #/[0-9]+|[1-9][0-9]{0,2}(?:,[0-9]{3})+/#) != nil
}

private func items(_ node: MathNode) -> [MathNode] { node.kind == "row" ? node.children : [node] }

private func element(_ list: [MathNode], _ index: Int) -> MathNode? { list.indices.contains(index) ? list[index] : nil }

private func isUnary(_ list: [MathNode], _ index: Int) -> Bool {
    guard let prev = element(list, index - 1) else { return true }
    return prev.kind == "op" && !mathPostfix.contains(prev.text ?? "")
}

/// «+» и «−» в начале строки или сразу после другого знака — знак числа: без отступов, и перенос после него
/// запрещён, как на вебе.
func mathIsUnarySign(_ list: [MathNode], _ index: Int) -> Bool {
    guard case let .leaf("op", t) = list[index], t == "+" || t == "−" else { return false }
    return isUnary(list, index)
}

// Смешанное число — целое и числовая дробь рядом («3\frac{1}{2}» = 3½); число перед другой дробью — множитель.
private func isMixed(_ list: [MathNode], _ index: Int) -> Bool {
    guard let prev = element(list, index - 1), case let .leaf("num", value) = prev, isInteger(value),
        case let .box("frac", c) = list[index]
    else { return false }
    func integer(_ node: MathNode) -> Bool {
        let all = items(node)
        guard all.count == 1, case let .leaf("num", t) = all[0] else { return false }
        return isInteger(t)
    }
    return integer(c[0]) && integer(c[1])
}

// Скобка со степенью «)²» — всё ещё скобка: перед ней знак не нужен.
private func startsWithOp(_ node: MathNode) -> Bool {
    switch node.kind {
    case "op": true
    case "row": !node.children.isEmpty && startsWithOp(node.children[0])
    case let kind where scripts.contains(kind): startsWithOp(node.children[0])
    default: false
    }
}

// Знак умножения в строке и «times» в озвучке — где соседи иначе слились бы: 2·(x + 1)/3, 1/2·3/4, x^k·y, √2·3, 2·³√8.
private func needsTimes(_ list: [MathNode], _ index: Int) -> Bool {
    guard let prev = element(list, index - 1) else { return false }
    let item = list[index]
    if prev.kind == "op" || startsWithOp(item) || isMixed(list, index) { return false }
    if item.kind == "frac" || prev.kind == "frac" || prev.kind == "sqrt" || prev.kind == "root" || item.kind == "root" {
        return true
    }
    let plain = scripts.contains(prev.kind) ? mathPlainOf(prev) : ""
    return plain.contains("^") || plain.contains("_")
}

private func fractionNeedsParens(_ list: [MathNode], _ index: Int) -> Bool {
    let item = list[index]
    guard ["frac", "sqrt", "root"].contains(item.kind) else { return false }
    let next = element(list, index + 1)
    let prev = element(list, index - 1)
    return (next?.kind == "op" && tight.contains(next?.text ?? ""))
        || (item.kind == "frac" && prev?.kind == "op" && prev?.text == "/")
}

// Озвучка не видит Unicode-индексов: после степени или индекса, кроме «в квадрате» и «в кубе», и после модуля
// следующий множитель отделяется «умножить на».
private func speechNeedsTimes(_ list: [MathNode], _ index: Int) -> Bool {
    if needsTimes(list, index) { return true }
    guard let prev = element(list, index - 1) else { return false }
    let item = list[index]
    if prev.kind == "abs" && !startsWithOp(item) { return true }
    if startsWithOp(item) || !scripts.contains(prev.kind) { return false }
    let last = items(prev.children[prev.children.count - 1])
    let value = last.count == 1 && last[0].kind == "num" ? last[0].text : nil
    return prev.kind == "sub" || (value != "2" && value != "3")
}

private func mapped(_ value: String, _ table: [Character: Character]) -> String? {
    let chars = value.filter { !$0.isWhitespace }
    guard chars.allSatisfy({ table[$0] != nil }) else { return nil }
    return String(chars.compactMap { table[$0] })
}

private func group(_ node: MathNode) -> String {
    let all = items(node)
    let text = mathPlainOf(node)
    return all.count == 1 && unwrapped.contains(all[0].kind) ? text : "(\(text))"
}

private func script(_ arg: MathNode, _ table: [Character: Character], _ mark: String) -> String {
    let text = mathPlainOf(arg)
    if let mapped = mapped(text, table) { return mapped }
    let all = items(arg)
    return all.count == 1 && (all[0].kind == "num" || all[0].kind == "id") ? mark + text : "\(mark)(\(text))"
}

/// Основание степени или индекса — в скобках, если это не одно число, переменная, скобка, модуль или черта.
func mathWrapsBase(_ node: MathNode) -> Bool {
    node.kind == "row" ? node.children.count != 1 || mathWrapsBase(node.children[0]) : !bareBase.contains(node.kind)
}

private func base(_ node: MathNode) -> String { mathWrapsBase(node) ? "(\(mathPlainOf(node)))" : mathPlainOf(node) }

func mathPlainOf(_ node: MathNode) -> String {
    switch node {
    case let .leaf(kind, text): return kind == "num" ? numberText(text) : text
    case let .box(kind, c):
        switch kind {
        case "row":
            var out = ""
            for (index, item) in c.enumerated() {
                let op = item.kind == "op" ? item.text : nil
                if let op, mathBinary.contains(op), !((op == "+" || op == "−") && isUnary(c, index)) {
                    out += " \(op) "
                } else if op == "," {
                    out += ", "
                } else {
                    // Знак умножения и скобки дроби — независимо: x·(6/3)!.
                    let text = fractionNeedsParens(c, index) ? "(\(mathPlainOf(item)))" : mathPlainOf(item)
                    out += isMixed(c, index) ? " " + text : needsTimes(c, index) ? "·" + text : text
                }
            }
            return out.replacing(#/ {2,}/#, with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        case "frac": return "\(group(c[0]))/\(group(c[1]))"
        case "sqrt": return "√" + group(c[0])
        // Показатель без надстрочного знака — «√[k]x», как в TeX: «(k)√x» читалось бы как произведение.
        case "root":
            if let index = mapped(mathPlainOf(c[0]), superscript) { return index + "√" + group(c[1]) }
            return "√[\(mathPlainOf(c[0]))]" + group(c[1])
        case "sup": return base(c[0]) + script(c[1], superscript, "^")
        case "sub": return base(c[0]) + script(c[1], subscripts, "_")
        case "subsup": return base(c[0]) + script(c[1], subscripts, "_") + script(c[2], superscript, "^")
        case "over":
            var out = String.UnicodeScalarView()
            for scalar in mathPlainOf(c[0]).unicodeScalars where !scalar.properties.isWhitespace {
                out.append(scalar)
                out.append("\u{305}")
            }
            return String(out)
        case "abs": return "|\(mathPlainOf(c[0]))|"
        default: preconditionFailure("unknown node \(kind)")
        }
    }
}

extension Math {
    static func plain(_ source: String) throws(MathError) -> String { mathPlainOf(try parse(source)) }

    /// Текст поля, где формулы записаны строкой: для вердикта, подписей и подсказок. Битая разметка — как есть.
    static func plainText(_ text: String) -> String {
        guard hasMath(text) else { return text }
        do {
            return try segments(text).map {
                switch $0 {
                case let .text(text): text
                case let .math(source): try plain(source)
                }
            }.joined()
        } catch {
            // Битая разметка: сервер её не пропускает, но на устройстве может лежать старая копия — показываем как есть.
            return text
        }
    }

    /// Текст поля для VoiceOver: формулы — словами на языке окружающего текста. Битая разметка — как есть.
    static func spokenText(_ text: String, english: Bool) -> String {
        guard hasMath(text) else { return text }
        do {
            return try segments(text).map {
                switch $0 {
                case let .text(text): text
                case let .math(source): try speech(source, english: english)
                }
            }.joined()
        } catch {
            return text
        }
    }

    static func speech(_ source: String, english: Bool) throws(MathError) -> String {
        treeSpeech(try parse(source), english: english)
    }

    static func treeSpeech(_ tree: MathNode, english: Bool) -> String {
        let speaker = Speaker(words: english ? wordsEn : wordsRu)
        return speaker.join(speaker.of(tree))
    }
}

// ---------- озвучка ----------

private enum Kind { case id, word, open, close, comma, glue }

private struct Token {
    let t: String
    let kind: Kind
}

private let wordsEn: [String: String] = [
    "+": "plus", "−": "minus", "×": "times", "÷": "divided by", "·": "times", "±": "plus or minus", "=": "equals",
    "≠": "is not equal to", "<": "is less than", ">": "is greater than", "≤": "is less than or equal to",
    "≥": "is greater than or equal to", "≈": "is approximately", "∠": "angle", "△": "triangle",
    "∥": "is parallel to", "⊥": "is perpendicular to", "≅": "is congruent to", "∼": "is similar to",
    "%": "percent", "°": "degrees", "!": "factorial", "…": "and so on", "′": "prime", "/": "over", "π": "pi",
    "θ": "theta", "α": "alpha", "β": "beta", "over": "over", "fraction": "fraction", "numerator": "numerator",
    "denominator": "denominator", "endFraction": "end fraction", "sqrt": "square root of", "cbrt": "cube root of",
    "root": "root of degree", "rootOf": "of", "endRoot": "end root", "squared": "squared", "cubed": "cubed",
    "power": "to the power of", "endPower": "end power", "sub": "sub", "endSub": "end sub",
    "repeating": "repeating", "segment": "segment", "abs": "absolute value of", "endAbs": "end absolute value",
    "and": "and", "wholeAnd": "point", "wholeOneAnd": "point", "periodAfter": "with",
]
private let wordsRu: [String: String] = [
    "+": "плюс", "−": "минус", "×": "умножить на", "÷": "разделить на", "·": "умножить на", "±": "плюс-минус",
    "=": "равно", "≠": "не равно", "<": "меньше", ">": "больше", "≤": "меньше или равно",
    "≥": "больше или равно", "≈": "примерно равно", "∠": "угол", "△": "треугольник", "∥": "параллельна",
    "⊥": "перпендикулярна", "≅": "равен", "∼": "подобен", "%": "процентов", "°": "градусов", "!": "факториал",
    "…": "и так далее", "′": "штрих", "/": "делить на", "π": "пи", "θ": "тета", "α": "альфа", "β": "бета",
    "over": "делить на", "fraction": "дробь", "numerator": "числитель", "denominator": "знаменатель",
    "endFraction": "конец дроби", "sqrt": "корень из", "cbrt": "кубический корень из", "root": "корень степени",
    "rootOf": "из", "endRoot": "конец корня", "squared": "в квадрате", "cubed": "в кубе", "power": "в степени",
    "endPower": "конец степени", "sub": "с индексом", "endSub": "конец индекса", "repeating": "в периоде",
    "segment": "отрезок", "abs": "модуль", "endAbs": "конец модуля", "and": "и", "wholeAnd": "целых и",
    "wholeOneAnd": "целая и", "periodAfter": "и",
]

private func isSimple(_ node: MathNode) -> Bool {
    let all = items(node)
    return all.count == 1 && (all[0].kind == "num" || all[0].kind == "id")
}

/// Черта над цифрами — период десятичной дроби; над буквами — отрезок.
private func isPeriod(_ node: MathNode) -> Bool {
    node.kind == "over" && items(node.children[0]).allSatisfy { $0.kind == "num" }
}

private struct Speaker {
    let words: [String: String]

    private func word(_ key: String) -> Token { Token(t: words[key]!, kind: .word) }
    private var comma: Token { Token(t: ",", kind: .comma) }
    private func closing(_ key: String) -> [Token] { [comma, word(key), comma] }

    // Число перед периодом звучит с ним одним числом, как читают в школе: «0 целых и 3 в периоде», «0,1 и 6 в
    // периоде». Без связки чтение экрана делало паузу на знаке («0, 3 в периоде»), будто это два числа (#58,
    // решение Даши 07.12.2026).
    private func periodPrefix(_ t: String) -> [Token] {
        let whole = t.hasSuffix("{,}") ? String(t.dropLast(3)) : t.hasSuffix(".") ? String(t.dropLast(1)) : nil
        guard let whole else { return [Token(t: numberText(t), kind: .word), word("periodAfter")] }
        // «1 целая», «21 целая», но «11 целых»: согласование с числом, как читают вслух.
        let one = whole.hasSuffix("1") && !whole.hasSuffix("11")
        return [Token(t: whole, kind: .word), word(one ? "wholeOneAnd" : "wholeAnd")]
    }

    func of(_ node: MathNode) -> [Token] {
        switch node {
        case let .leaf(kind, t):
            switch kind {
            case "num": return [Token(t: numberText(t), kind: .word)]
            case "id": return [Token(t: words[t] ?? t, kind: .id)]
            case "text":
                let trimmed = t.trimmingCharacters(in: .whitespacesAndNewlines)
                return trimmed.isEmpty ? [] : [Token(t: trimmed, kind: .word)]
            default: return op(t)
            }
        case let .box(kind, c):
            switch kind {
            case "row":
                return c.indices.flatMap { index -> [Token] in
                    let item = c[index]
                    // Простой модуль, после которого формула продолжается, тоже закрывается вслух.
                    let spoken: [Token] =
                        if case let .leaf("num", t) = item, index + 1 < c.count, isPeriod(c[index + 1]) {
                            periodPrefix(t)
                        } else if item.kind == "abs" && isSimple(item.children[0]) && index < c.count - 1 {
                            of(item) + closing("endAbs")
                        } else {
                            of(item)
                        }
                    let own =
                        fractionNeedsParens(c, index)
                        ? [Token(t: "(", kind: .open)] + spoken + [Token(t: ")", kind: .close)] : spoken
                    if isMixed(c, index) { return [word("and")] + own }
                    if speechNeedsTimes(c, index) { return [Token(t: words["·"]!, kind: .word)] + own }
                    return own
                }
            case "frac":
                let (a, b) = (c[0], c[1])
                if isSimple(a) && isSimple(b) { return of(a) + [word("over")] + of(b) }
                return [word("fraction"), comma, word("numerator")] + of(a) + [comma, word("denominator")] + of(b)
                    + closing("endFraction")
            case "sqrt": return [word("sqrt")] + of(c[0]) + (isSimple(c[0]) ? [] : closing("endRoot"))
            case "root":
                let index = items(c[0])
                let cube = index.count == 1 && index[0] == .leaf("num", "3")
                let head = cube ? [word("cbrt")] : [word("root")] + of(c[0]) + [word("rootOf")]
                return head + of(c[1]) + (isSimple(c[1]) ? [] : closing("endRoot"))
            case "sup": return base(c[0]) + power(c[1])
            case "sub": return base(c[0]) + index(c[1])
            case "subsup": return base(c[0]) + index(c[1]) + power(c[2])
            case "over": return isPeriod(node) ? of(c[0]) + [word("repeating")] : [word("segment")] + of(c[0])
            case "abs": return [word("abs")] + of(c[0]) + (isSimple(c[0]) ? [] : closing("endAbs"))
            default: preconditionFailure("unknown node \(kind)")
            }
        }
    }

    private func op(_ t: String) -> [Token] {
        switch t {
        case "(", "[", "{": [Token(t: t, kind: .open)]
        case ")", "]", "}": [Token(t: t, kind: .close)]
        case ",", ";": [Token(t: t, kind: .comma)]
        case ":", ".": [Token(t: t, kind: .glue)]
        default: [Token(t: words[t] ?? t, kind: .word)]
        }
    }

    private func base(_ node: MathNode) -> [Token] {
        let tokens = of(node)
        return mathWrapsBase(node) ? [Token(t: "(", kind: .open)] + tokens + [Token(t: ")", kind: .close)] : tokens
    }

    private func power(_ arg: MathNode) -> [Token] {
        let all = items(arg)
        let single = all.count == 1 && all[0].kind == "num" ? all[0].text : nil
        if single == "2" { return [word("squared")] }
        if single == "3" { return [word("cubed")] }
        return [word("power")] + of(arg) + (isSimple(arg) ? [] : closing("endPower"))
    }

    private func index(_ arg: MathNode) -> [Token] {
        [word("sub")] + of(arg) + (isSimple(arg) ? [] : closing("endSub"))
    }

    func join(_ tokens: [Token]) -> String {
        // Запятая перед другой запятой, закрывающей скобкой или в конце лишняя: «…, end fraction» в конце формулы.
        let kept = tokens.indices.filter { i in
            tokens[i].kind != .comma
                || (i > 0 && i + 1 < tokens.count && tokens[i + 1].kind != .comma && tokens[i + 1].kind != .close)
        }.map { tokens[$0] }
        var out = ""
        for (i, token) in kept.enumerated() {
            let prev = i > 0 ? kept[i - 1] : nil
            let tight =
                prev == nil || prev?.kind == .open || prev?.kind == .glue || token.kind == .close
                || token.kind == .comma || token.kind == .glue
                || (token.kind == .open
                    && (prev?.kind == .id || prev?.t == wordsEn["′"] || prev?.t == wordsRu["′"]))
            if !tight { out += " " }
            out += token.t
        }
        return out
    }
}
