import Foundation

/// Калькулятор экзамена GRE — как на экзамене (решение Даши 17.11.2026: «всё как на реальном экзамене»). Источник — ETS,
/// «GRE Guidelines to Using the On-screen Calculator»: на дисплее до 8 цифр, результат больше 99 999 999 — ошибка,
/// результат меньше 0,0000001 — ноль, ошибку снимает только C, порядок действий арифметический, √ и ± действуют на
/// число на дисплее, память — как у обычного калькулятора. Перенос движка веба (`calculator/engine.ts`) один к одному;
/// общие примеры трёх клиентов — `api/conformance/calculator.json`.
enum CalculatorEngine {
    private static let displayDigits = 8
    private static let limit = ExactInteger.tenToThe(displayDigits)
    private static let rootDigits = 30
    private static let maxTokens = 256
    /// Знаменатель длиннее — дробь округляется до `keptDigits` знаков после запятой. Иначе повторы через память
    /// (MC M+ × MR =) возводят дробь в квадрат, и за десяток нажатий в ней тысячи цифр, а точная арифметика на главном
    /// акторе подвешивает экран (обзор). 60 знаков — с огромным запасом над 8 на дисплее и 30 у корня.
    private static let maxDenominatorDigits = 120
    private static let keptDigits = 60
    /// Меньше 10⁻⁵⁰ по модулю — ноль: столько остаётся только от округления выше (x × y ÷ y − x), а с ним следующий √
    /// дал бы ошибку отрицательного корня там, где точная дробь веба даёт ноль (обзор). С клавиатуры такое число не
    /// набрать, на дисплее и так ноль.
    private static let noiseDigits = 50

    enum Failure: String, Error, Sendable {
        case divisionZero = "division_zero"
        case negativeRoot = "negative_root"
        case overflow
        case parentheses
        case incomplete
    }

    /// Точная дробь: знаменатель положителен, дробь несократима.
    struct Fraction: Equatable, Sendable {
        let n: ExactInteger
        let d: ExactInteger
        static let zero = Fraction(n: .zero, d: ExactInteger(1))
    }

    enum Operator: String, Sendable {
        case plus = "+"
        case minus = "−"
        case times = "×"
        case divide = "÷"
    }

    enum Token: Equatable, Sendable {
        case number(Fraction)
        case op(Operator)
        case open
        case close

        var isNumber: Bool { if case .number = self { true } else { false } }
        var isOperator: Bool { if case .op = self { true } else { false } }
    }

    struct State: Equatable, Sendable {
        var tokens: [Token] = []
        var entry = ""
        var value: Fraction?
        var memory = Fraction.zero
        /// Точное значение того, что сейчас на дисплее: с ним работают √, ± и M+, когда своего операнда ещё нет.
        var shown = Fraction.zero
        var display = ""
        var expression = ""
        var error: Failure?
        var evaluated = false
        /// Счёт объявлений диктору: растёт с результатом и ошибкой, а не с каждой цифрой.
        var announcement = 0

        /// В памяти не ноль — горит «M».
        var hasMemory: Bool { !memory.n.isZero }

        /// В ответ уходит ровно то, что на дисплее (Transfer Display у ETS); точка в конце ввода не нужна.
        var answer: String? {
            guard error == nil, !display.isEmpty else { return nil }
            return display.hasSuffix(".") ? String(display.dropLast()) : display
        }
    }

    /// Клавиша, нажатая на калькуляторе или с клавиатуры: «,» — точка, «*», «/», «-» — знаки действий.
    static func press(_ previous: State, _ input: String) -> State {
        let key = keyboardKeys[input] ?? input
        if key == "C" { return cleared(previous) }
        // Ошибку снимает только C — как на экзамене.
        if previous.error != nil { return previous }
        do {
            return try apply(previous, key)
        } catch {
            var state = previous
            state.error = error
            state.display = ""
            state.announcement += 1
            return state
        }
    }

    private static let keyboardKeys = [",": ".", "*": "×", "/": "÷", "-": "−"]

    private static func cleared(_ state: State) -> State {
        var next = State()
        next.memory = state.memory
        next.announcement = state.announcement
        return next
    }

    private static func apply(_ previous: State, _ key: String) throws(Failure) -> State {
        var state = previous
        if key == "MC" {
            state.memory = .zero
            return state
        }
        if key.count == 1, let character = key.first, character == "." || ("0"..."9").contains(character) {
            if state.evaluated { state = cleared(state) }
            if state.entry.isEmpty && state.value == nil && state.tokens.last == .close {
                state.tokens.append(.op(.times))
            }
            var entry = state.entry.isEmpty ? (key == "." ? "0" : "") : state.entry
            if key == "." && entry.contains(".") { return state }
            entry = withoutLeadingZeros(entry + key)
            if entry.filter({ $0 != "-" && $0 != "." }).count > displayDigits { return state }
            state.entry = entry
            state.value = nil
            state.shown = try decimal(entry)
            state.display = entry
            state.expression = try expression(state.tokens)
            return state
        }
        switch key {
        case "CE":
            if state.evaluated { return cleared(state) }
            if try current(state) == nil && state.tokens.last == .close { _ = try removeGroup(&state) }
            state.entry = ""
            state.value = nil
            state.shown = .zero
            state.display = ""
            state.expression = try expression(state.tokens)
            return state
        case "MR":
            if state.evaluated {
                state = cleared(state)
            } else if state.tokens.last == .close {
                _ = try removeGroup(&state)
            }
            state = try showing(state, state.memory)
            state.expression = try expression(state.tokens)
            return state
        case "M+":
            // В память — число с дисплея; ввод на этом заканчивается, следующая цифра начинает новое число.
            let value = try current(state) ?? state.shown
            let memory = try operation(state.memory, .plus, value)
            _ = try format(memory)
            if !state.entry.isEmpty {
                state.entry = ""
                state.value = value
            }
            state.memory = memory
            return state
        case "±", "√":
            if key == "±" && !state.entry.isEmpty {
                // У нуля знака нет: «-0» не показывается и не уходит в ответ.
                if try decimal(state.entry).n.isZero { return state }
                let entry = state.entry.hasPrefix("-") ? String(state.entry.dropFirst()) : "-" + state.entry
                state.entry = entry
                state.shown = try decimal(entry)
                state.display = entry
                state.announcement += 1
                return state
            }
            state.evaluated = false
            var value = try current(state)
            if value == nil && state.tokens.last == .close { value = try removeGroup(&state) }
            // После знака действия берётся число с дисплея: 9 + √ — это 9 + 3.
            let operand = value ?? state.shown
            state = try showing(state, key == "±" ? Fraction(n: -operand.n, d: operand.d) : sqrt(operand))
            state.expression = try expression(state.tokens)
            return state
        case "(":
            var tokens = state.evaluated ? [] : try flush(state)
            if tokens.last?.isNumber == true || tokens.last == .close { tokens.append(.op(.times)) }
            tokens.append(.open)
            state.tokens = tokens
            state.entry = ""
            state.value = nil
            state.evaluated = false
            state.expression = try expression(tokens)
        case ")":
            var tokens = try flush(state)
            if tokens.count(where: { $0 == .open }) <= tokens.count(where: { $0 == .close }) {
                throw .parentheses
            }
            tokens.append(.close)
            let group = try evaluate(Array(tokens[try lastGroupStart(tokens)...]))
            state.tokens = tokens
            state.entry = ""
            state.value = nil
            state.shown = group
            state.display = try format(group)
            state.expression = try expression(tokens)
        case "=":
            if state.evaluated { return state }
            if state.tokens.isEmpty, try current(state) == nil { return state }
            let tokens = try flush(state)
            var result = state
            result.tokens = []
            result = try showing(result, try evaluate(tokens))
            result.expression = try expression(tokens) + " ="
            result.evaluated = true
            return result
        default:
            guard let op = Operator(rawValue: key) else { return state }
            var tokens = state.evaluated ? [.number(try current(state) ?? .zero)] : try flush(state)
            if let last = tokens.indices.last, tokens[last].isOperator {
                tokens[last] = .op(op)
            } else {
                // Знак в начале или после «(» действует на ноль: «− (2 + 3)» — это 0 − 5.
                if tokens.isEmpty || tokens.last == .open { tokens.append(.number(.zero)) }
                tokens.append(.op(op))
            }
            state.tokens = tokens
            state.entry = ""
            state.value = nil
            state.evaluated = false
            state.expression = try expression(tokens)
        }
        if state.tokens.count > maxTokens { throw .overflow }
        return state
    }

    /// «007» → «7», «-05» → «-5», «0.5» остаётся (`replace(/^(-?)0+(?=\d)/, '$1')` веба).
    private static func withoutLeadingZeros(_ entry: String) -> String {
        let negative = entry.hasPrefix("-")
        var digits = Substring(negative ? entry.dropFirst() : entry[...])
        while digits.first == "0", let next = digits.dropFirst().first, next.isASCII, next.isNumber {
            digits = digits.dropFirst()
        }
        return (negative ? "-" : "") + digits
    }

    // MARK: Числа.

    private static func fraction(_ n: ExactInteger, _ d: ExactInteger = ExactInteger(1)) throws(Failure) -> Fraction {
        if d.isZero { throw .divisionZero }
        let (n, d) = d.isNegative ? (-n, -d) : (n, d)
        let divisor = ExactInteger.gcd(n, d)
        let reduced = Fraction(n: n / divisor, d: d / divisor)
        if !reduced.n.isZero && reduced.n.magnitude * .tenToThe(noiseDigits) < reduced.d { return .zero }
        guard reduced.d.digitCount > maxDenominatorDigits else { return reduced }
        // Половина — от нуля, как на дисплее.
        let scale = ExactInteger.tenToThe(keptDigits)
        let two = ExactInteger(2)
        let magnitude = (reduced.n.magnitude * scale * two + reduced.d) / (reduced.d * two)
        let rounded = reduced.n.isNegative ? -magnitude : magnitude
        let common = ExactInteger.gcd(rounded, scale)
        return Fraction(n: rounded / common, d: scale / common)
    }

    private static func decimal(_ input: String) throws(Failure) -> Fraction {
        let negative = input.hasPrefix("-")
        let unsigned = negative ? input.dropFirst() : input[...]
        let parts = unsigned.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false)
        let whole = parts.first.map(String.init) ?? ""
        let fractional = parts.count > 1 ? String(parts[1]) : ""
        // Ввод состоит из цифр: калькулятор сам собирает его по клавишам.
        let digits = ExactInteger((whole.isEmpty ? "0" : whole) + fractional) ?? .zero
        let value = try fraction(digits, .tenToThe(fractional.count))
        return negative ? Fraction(n: -value.n, d: value.d) : value
    }

    /// Дисплей на 8 цифр: целая часть и знаки после точки делят их между собой; округление — половина от нуля.
    private static func format(_ value: Fraction) throws(Failure) -> String {
        let n = value.n.magnitude
        // Меньше 10⁻⁷ по модулю — ноль, как у ETS (и без «-0»).
        if n * .tenToThe(displayDigits - 1) < value.d { return "0" }
        // Больше 99 999 999 — ERROR, как у ETS, ещё до округления: 99 999 999,4 тоже больше.
        if (limit - ExactInteger(1)) * value.d < n { throw .overflow }
        let whole = n / value.d
        let decimals = max(0, displayDigits - (whole.isZero ? 1 : whole.digitCount))
        let two = ExactInteger(2)
        let scaled = (n * .tenToThe(decimals) * two + value.d) / (value.d * two)
        let text = scaled.description
        let digits = String(repeating: "0", count: max(0, decimals + 1 - text.count)) + text
        let integer = digits.dropLast(decimals)
        var tail = digits.suffix(decimals)
        while tail.last == "0" { tail = tail.dropLast() }
        return (value.n.isNegative ? "-" : "") + integer + (tail.isEmpty ? "" : "." + tail)
    }

    private static func operation(_ a: Fraction, _ op: Operator, _ b: Fraction) throws(Failure) -> Fraction {
        switch op {
        case .plus: try fraction(a.n * b.d + b.n * a.d, a.d * b.d)
        case .minus: try fraction(a.n * b.d - b.n * a.d, a.d * b.d)
        case .times: try fraction(a.n * b.n, a.d * b.d)
        case .divide: try fraction(a.n * b.d, a.d * b.n)
        }
    }

    private static func sqrt(_ value: Fraction) throws(Failure) -> Fraction {
        if value.n.isNegative { throw .negativeRoot }
        // Полные квадраты — точно: иначе (1 ÷ 9) √ × 3 − 1 оставляет хвост вместо нуля.
        let (n, d) = (value.n.squareRootFloor, value.d.squareRootFloor)
        if n * n == value.n && d * d == value.d { return try fraction(n, d) }
        // Остальное — 30 верных знаков, намного больше 8 на дисплее.
        let scaled = (value.n * value.d * .tenToThe(rootDigits * 2)).squareRootFloor
        return try fraction(scaled, value.d * .tenToThe(rootDigits))
    }

    // MARK: Выражение.

    private static func evaluate(_ tokens: [Token]) throws(Failure) -> Fraction {
        var cursor = 0
        func atom() throws(Failure) -> Fraction {
            let token = cursor < tokens.count ? tokens[cursor] : nil
            cursor += 1
            switch token {
            case .number(let value): return value
            case .open:
                let result = try sum()
                let closing = cursor < tokens.count ? tokens[cursor] : nil
                cursor += 1
                if closing != .close { throw .parentheses }
                return result
            case .close: throw .parentheses
            case .op, nil: throw .incomplete
            }
        }
        func product() throws(Failure) -> Fraction {
            var result = try atom()
            while cursor < tokens.count, case .op(let op) = tokens[cursor], op == .times || op == .divide {
                cursor += 1
                result = try operation(result, op, try atom())
            }
            return result
        }
        func sum() throws(Failure) -> Fraction {
            var result = try product()
            while cursor < tokens.count, case .op(let op) = tokens[cursor], op == .plus || op == .minus {
                cursor += 1
                result = try operation(result, op, try product())
            }
            return result
        }
        let result = try sum()
        if cursor != tokens.count { throw .parentheses }
        return result
    }

    private static func expression(_ tokens: [Token]) throws(Failure) -> String {
        var parts: [String] = []
        for token in tokens {
            switch token {
            case .number(let value): parts.append(try format(value))
            case .op(let op): parts.append(op.rawValue)
            case .open: parts.append("(")
            case .close: parts.append(")")
            }
        }
        return parts.joined(separator: " ")
    }

    private static func current(_ state: State) throws(Failure) -> Fraction? {
        state.entry.isEmpty ? state.value : try decimal(state.entry)
    }

    private static func flush(_ state: State) throws(Failure) -> [Token] {
        guard let value = try current(state) else { return state.tokens }
        return state.tokens + [.number(value)]
    }

    /// Число встаёт на дисплей (format проверяет предел) и объявляется.
    private static func showing(_ state: State, _ value: Fraction) throws(Failure) -> State {
        var next = state
        next.entry = ""
        next.value = value
        next.shown = value
        next.display = try format(value)
        next.announcement += 1
        return next
    }

    private static func lastGroupStart(_ tokens: [Token]) throws(Failure) -> Int {
        var nesting = 0
        for index in tokens.indices.reversed() {
            if tokens[index] == .close {
                nesting += 1
            } else if tokens[index] == .open {
                nesting -= 1
                if nesting == 0 { return index }
            }
        }
        throw .parentheses
    }

    private static func removeGroup(_ state: inout State) throws(Failure) -> Fraction {
        let start = try lastGroupStart(state.tokens)
        let value = try evaluate(Array(state.tokens[start...]))
        state.tokens = Array(state.tokens[..<start])
        return value
    }
}
