import Foundation

/// Целое любой длины для точной проверки ввода числа (`training-answer.ts` веба считает на BigInt). Ответ — до 128
/// знаков, ключ округляется до десятков знаков после запятой: ни Int, ни Decimal (38 цифр) этого не вмещают, а
/// Double ошибается уже на «3.5000000000000000001» (общий пример `number_no_tolerance`). Своё, а не библиотека:
/// нужно пять действий, а зависимость — вес и обновления (AGENTS.md, «Границы»).
struct ExactInteger: Hashable, Sendable, Comparable, CustomStringConvertible {
    /// Модуль по основанию 10⁹, младшие разряды первыми, без нулей в старших; ноль — пустой массив.
    private let limbs: [UInt32]
    /// Знак; у нуля всегда false, поэтому равенство и хэш по полям верны.
    private let negative: Bool
    private static let base: UInt64 = 1_000_000_000

    private init(limbs: [UInt32], negative: Bool) {
        var trimmed = limbs
        while trimmed.last == 0 { trimmed.removeLast() }
        self.limbs = trimmed
        self.negative = negative && !trimmed.isEmpty
    }

    init(_ value: Int) {
        var rest = value.magnitude
        var limbs: [UInt32] = []
        while rest > 0 {
            limbs.append(UInt32(rest % UInt(Self.base)))
            rest /= UInt(Self.base)
        }
        self.init(limbs: limbs, negative: value < 0)
    }

    /// Запись «-?[0-9]+» без пробелов и знака «+»; иное — nil. Форму ввода проверяет вызывающий, здесь — только цифры.
    init?(_ text: Substring) {
        let bytes = Array(text.utf8)
        let negative = bytes.first == UInt8(ascii: "-")
        let digits = negative ? bytes.dropFirst() : bytes[...]
        guard !digits.isEmpty, digits.allSatisfy({ $0 >= UInt8(ascii: "0") && $0 <= UInt8(ascii: "9") }) else {
            return nil
        }
        var limbs: [UInt32] = []
        var end = digits.endIndex
        while end > digits.startIndex {
            let start = max(digits.startIndex, end - 9)
            limbs.append(digits[start..<end].reduce(UInt32(0)) { $0 * 10 + UInt32($1 - UInt8(ascii: "0")) })
            end = start
        }
        self.init(limbs: limbs, negative: negative)
    }

    init?(_ text: String) { self.init(text[...]) }

    static let zero = ExactInteger(limbs: [], negative: false)

    static func tenToThe(_ power: Int) -> ExactInteger {
        precondition(power >= 0, "negative power of ten")
        let digits = "1" + String(repeating: "0", count: power)
        // Запись из одних цифр всегда разбирается.
        return ExactInteger(digits[...]) ?? .zero
    }

    var isZero: Bool { limbs.isEmpty }
    var isNegative: Bool { negative }
    var magnitude: ExactInteger { ExactInteger(limbs: limbs, negative: false) }

    var description: String {
        guard let top = limbs.last else { return "0" }
        let tail = limbs.dropLast().reversed().map { limb in
            let digits = String(limb)
            return String(repeating: "0", count: 9 - digits.count) + digits
        }
        return (negative ? "-" : "") + String(top) + tail.joined()
    }

    static prefix func - (value: ExactInteger) -> ExactInteger {
        ExactInteger(limbs: value.limbs, negative: !value.negative)
    }

    static func + (lhs: ExactInteger, rhs: ExactInteger) -> ExactInteger {
        if lhs.negative == rhs.negative {
            return ExactInteger(limbs: add(lhs.limbs, rhs.limbs), negative: lhs.negative)
        }
        switch compare(lhs.limbs, rhs.limbs) {
        case .orderedSame: return .zero
        case .orderedDescending: return ExactInteger(limbs: subtract(lhs.limbs, rhs.limbs), negative: lhs.negative)
        case .orderedAscending: return ExactInteger(limbs: subtract(rhs.limbs, lhs.limbs), negative: rhs.negative)
        }
    }

    static func - (lhs: ExactInteger, rhs: ExactInteger) -> ExactInteger { lhs + -rhs }

    static func * (lhs: ExactInteger, rhs: ExactInteger) -> ExactInteger {
        ExactInteger(limbs: multiply(lhs.limbs, rhs.limbs), negative: lhs.negative != rhs.negative)
    }

    /// Деление с остатком к нулю, как `/` и `%` у BigInt: остаток со знаком делимого.
    func quotientAndRemainder(dividingBy divisor: ExactInteger) -> (quotient: ExactInteger, remainder: ExactInteger) {
        precondition(!divisor.isZero, "division by zero")
        let (quotient, remainder) = Self.divide(limbs, divisor.limbs)
        return (
            ExactInteger(limbs: quotient, negative: negative != divisor.negative),
            ExactInteger(limbs: remainder, negative: negative)
        )
    }

    static func < (lhs: ExactInteger, rhs: ExactInteger) -> Bool {
        if lhs.negative != rhs.negative { return lhs.negative }
        let order = compare(lhs.limbs, rhs.limbs)
        return lhs.negative ? order == .orderedDescending : order == .orderedAscending
    }

    // MARK: Модули.

    private static func compare(_ a: [UInt32], _ b: [UInt32]) -> ComparisonResult {
        if a.count != b.count { return a.count < b.count ? .orderedAscending : .orderedDescending }
        for index in a.indices.reversed() where a[index] != b[index] {
            return a[index] < b[index] ? .orderedAscending : .orderedDescending
        }
        return .orderedSame
    }

    private static func add(_ a: [UInt32], _ b: [UInt32]) -> [UInt32] {
        var out: [UInt32] = []
        out.reserveCapacity(max(a.count, b.count) + 1)
        var carry: UInt64 = 0
        for index in 0..<max(a.count, b.count) {
            let sum = UInt64(index < a.count ? a[index] : 0) + UInt64(index < b.count ? b[index] : 0) + carry
            out.append(UInt32(sum % base))
            carry = sum / base
        }
        if carry > 0 { out.append(UInt32(carry)) }
        return out
    }

    /// a ≥ b по модулю.
    private static func subtract(_ a: [UInt32], _ b: [UInt32]) -> [UInt32] {
        var out: [UInt32] = []
        out.reserveCapacity(a.count)
        var borrow: Int64 = 0
        for index in a.indices {
            var difference = Int64(a[index]) - Int64(index < b.count ? b[index] : 0) - borrow
            borrow = difference < 0 ? 1 : 0
            if difference < 0 { difference += Int64(base) }
            out.append(UInt32(difference))
        }
        return out
    }

    private static func multiply(_ a: [UInt32], _ b: [UInt32]) -> [UInt32] {
        guard !a.isEmpty, !b.isEmpty else { return [] }
        var out = [UInt64](repeating: 0, count: a.count + b.count)
        for i in a.indices {
            var carry: UInt64 = 0
            for j in b.indices {
                // (10⁹ − 1)² + 2·10⁹ укладывается в UInt64 с запасом.
                let product = UInt64(a[i]) * UInt64(b[j]) + out[i + j] + carry
                out[i + j] = product % base
                carry = product / base
            }
            var index = i + b.count
            while carry > 0 {
                let sum = out[index] + carry
                out[index] = sum % base
                carry = sum / base
                index += 1
            }
        }
        return out.map { UInt32($0) }
    }

    /// Деление столбиком по разрядам 10⁹: цифра частного ищется двоичным поиском. Числа здесь — десятки разрядов, так
    /// что простота важнее скорости алгоритма D Кнута.
    private static func divide(_ a: [UInt32], _ b: [UInt32]) -> ([UInt32], [UInt32]) {
        guard compare(a, b) != .orderedAscending else { return ([], a) }
        var quotient = [UInt32](repeating: 0, count: a.count)
        var remainder: [UInt32] = []
        for index in a.indices.reversed() {
            remainder.insert(a[index], at: 0)
            while remainder.last == 0 { remainder.removeLast() }
            var low: UInt64 = 0
            var high: UInt64 = base - 1
            while low < high {
                let middle = (low + high + 1) / 2
                if compare(multiply(b, [UInt32(middle)]).trimmed, remainder) == .orderedDescending {
                    high = middle - 1
                } else {
                    low = middle
                }
            }
            if low > 0 { remainder = subtract(remainder, multiply(b, [UInt32(low)]).trimmed).trimmed }
            quotient[index] = UInt32(low)
        }
        return (quotient.trimmed, remainder)
    }
}

extension [UInt32] {
    fileprivate var trimmed: [UInt32] {
        var out = self
        while out.last == 0 { out.removeLast() }
        return out
    }
}

// Действия шкалы рисунков (`FigureGeometry`) и калькулятора ETS (`CalculatorEngine`): веб считает их на BigInt.
extension ExactInteger {
    static func / (lhs: ExactInteger, rhs: ExactInteger) -> ExactInteger {
        lhs.quotientAndRemainder(dividingBy: rhs).quotient
    }

    static func % (lhs: ExactInteger, rhs: ExactInteger) -> ExactInteger {
        lhs.quotientAndRemainder(dividingBy: rhs).remainder
    }

    /// Число цифр модуля, как `toString().length` у неотрицательного BigInt: у нуля — одна.
    var digitCount: Int { magnitude.description.count }

    /// Наибольший общий делитель модулей (Евклид); у двух нулей — ноль.
    static func gcd(_ a: ExactInteger, _ b: ExactInteger) -> ExactInteger {
        var (x, y) = (a.magnitude, b.magnitude)
        while !y.isZero { (x, y) = (y, x % y) }
        return x
    }

    /// Целая часть квадратного корня неотрицательного числа. Ньютон сверху: начало 10^⌈цифр/2⌉ не меньше корня, и
    /// последовательность убывает, пока не остановится на ответе.
    var squareRootFloor: ExactInteger {
        precondition(!isNegative, "square root of a negative number")
        let two = ExactInteger(2)
        if self < two { return self }
        var root = ExactInteger.tenToThe((digitCount + 1) / 2)
        while true {
            let next = (root + self / root) / two
            if !(next < root) { return root }
            root = next
        }
    }
}
