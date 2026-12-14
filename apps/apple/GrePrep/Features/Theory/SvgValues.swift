import CoreGraphics
import Foundation

/// Грамматика значений атрибутов схемы — как у сервера (`server/internal/theory/svgcheck/values.go`) и веба
/// (`apps/web/src/theory/svgValues.ts`), общие случаи — `api/conformance/svg.json`. Значение разбирается по токенам,
/// а не набором символов: иначе приложение рисовало бы то, что импорт не пропускает («1e3», «0-1», «M0-1»), и платформы
/// читали бы одну запись по-разному. Число — необязательный минус, цифры и дробь после точки, без экспоненты и «+», по
/// модулю не больше 10 000 и не длиннее 16 знаков; между числами — пробелы и не больше одной запятой. Значение не по
/// грамматике схема не рисует: атрибут считается отсутствующим, как на вебе.
enum SvgValues {
    static let maxCoord: Double = 10_000
    static let maxNumberLength = 16
    static let maxViewBox: CGFloat = 640

    /// Значение целиком — одно число без пробелов вокруг: координата, сдвиг подписи.
    static func number(_ value: String) -> CGFloat? {
        var scanner = Scanner(value)
        guard let number = scanner.number(), scanner.done else { return nil }
        return number
    }

    /// Размер: число без минуса (и без «-0»).
    static func size(_ value: String) -> CGFloat? {
        value.hasPrefix("-") ? nil : number(value)
    }

    /// Пары координат «x,y x,y …», не меньше двух точек.
    static func points(_ value: String) -> [CGPoint]? {
        var scanner = Scanner(value)
        scanner.whitespace()
        guard let list = scanner.numbers(), scanner.end(), list.count >= 4, list.count % 2 == 0 else { return nil }
        return stride(from: 0, to: list.count, by: 2).map { CGPoint(x: list[$0], y: list[$0 + 1]) }
    }

    /// Сколько чисел у команды пути (по заглавной букве: строчная — та же команда в относительных координатах).
    private static let pathArguments: [UInt8: Int] = [
        0x4D: 2, 0x4C: 2, 0x54: 2, 0x48: 1, 0x56: 1, 0x43: 6, 0x53: 4, 0x51: 4, 0x41: 7, 0x5A: 0,
    ]

    /// Данные пути: первой идёт M или m, у каждой команды — группы из своего числа аргументов (повтор группы без новой
    /// буквы — та же команда), у дуги A флаги — 0 или 1 и отделены от соседей, у Z аргументов нет.
    static func path(_ value: String) -> Bool {
        var scanner = Scanner(value)
        scanner.whitespace()
        guard !scanner.done else { return false }
        var first = true
        while !scanner.done {
            let letter = scanner.peek
            let command = (0x61...0x7A).contains(letter) ? letter - 0x20 : letter
            guard (0x41...0x5A).contains(command), let count = pathArguments[command], !first || command == 0x4D
            else { return false }
            first = false
            scanner.advance()
            scanner.whitespace()
            guard count > 0 else { continue }
            while true {
                guard pathGroup(&scanner, arc: command == 0x41, count: count) else { return false }
                let mark = scanner.index
                if !scanner.separator() || !scanner.startsNumber {
                    scanner.index = mark
                    scanner.whitespace()
                    break
                }
            }
        }
        return true
    }

    private static func pathGroup(_ scanner: inout Scanner, arc: Bool, count: Int) -> Bool {
        for k in 0..<count {
            if k > 0, !scanner.separator() { return false }
            if arc, k == 3 || k == 4 {
                guard scanner.peek == 0x30 || scanner.peek == 0x31 else { return false }
                scanner.advance()
                continue
            }
            guard scanner.number() != nil else { return false }
        }
        return true
    }

    /// Цепочка сдвигов `translate(x[ y])` и поворотов `rotate(a[ cx cy])` через пробел или одну запятую; результат —
    /// как в SVG: правая функция ближе к точке.
    static func transform(_ value: String) -> CGAffineTransform? {
        var scanner = Scanner(value)
        scanner.whitespace()
        guard !scanner.done else { return nil }
        var result = CGAffineTransform.identity
        while true {
            let translate = scanner.consume("translate")
            guard translate || scanner.consume("rotate") else { return nil }
            scanner.whitespace()
            guard scanner.peek == 0x28 else { return nil }
            scanner.advance()
            scanner.whitespace()
            guard let args = scanner.numbers() else { return nil }
            scanner.whitespace()
            guard scanner.peek == 0x29 else { return nil }
            scanner.advance()
            let step: CGAffineTransform
            switch (translate, args.count) {
            case (true, 1): step = CGAffineTransform(translationX: args[0], y: 0)
            case (true, 2): step = CGAffineTransform(translationX: args[0], y: args[1])
            case (false, 1): step = CGAffineTransform(rotationAngle: args[0] * .pi / 180)
            case (false, 3):
                step = CGAffineTransform(translationX: -args[1], y: -args[2])
                    .concatenating(CGAffineTransform(rotationAngle: args[0] * .pi / 180))
                    .concatenating(CGAffineTransform(translationX: args[1], y: args[2]))
            default: return nil
            }
            result = step.concatenating(result)
            scanner.whitespace()
            if scanner.done { return result }
            if scanner.peek == 0x2C {
                scanner.advance()
                scanner.whitespace()
                if scanner.done { return nil }
            }
        }
    }

    /// viewBox «0 0 W H» через одиночные пробелы, 0 < W, H ≤ 640.
    static func viewBox(_ value: String) -> CGSize? {
        let parts = value.split(separator: " ", omittingEmptySubsequences: false)
        guard parts.count == 4, parts[0] == "0", parts[1] == "0", let width = number(String(parts[2])),
            let height = number(String(parts[3])), width > 0, width <= maxViewBox, height > 0, height <= maxViewBox
        else { return nil }
        return CGSize(width: width, height: height)
    }

    /// Разбор слева направо по байтам UTF-8: всё, что грамматике нужно, — ASCII; остальное — чужой символ.
    private struct Scanner {
        let bytes: [UInt8]
        var index = 0

        init(_ text: String) { bytes = Array(text.utf8) }

        var done: Bool { index >= bytes.count }
        var peek: UInt8 { done ? 0 : bytes[index] }
        mutating func advance() { index += 1 }

        private static func isWhitespace(_ byte: UInt8) -> Bool {
            byte == 0x20 || byte == 0x09 || byte == 0x0A || byte == 0x0D
        }
        private static func isDigit(_ byte: UInt8) -> Bool { (0x30...0x39).contains(byte) }

        mutating func whitespace() {
            while !done, Self.isWhitespace(peek) { advance() }
        }

        /// Разделитель между числами: пробелы, не больше одной запятой, пробелы; false — разделителя нет.
        mutating func separator() -> Bool {
            let start = index
            whitespace()
            if peek == 0x2C {
                advance()
                whitespace()
            }
            return index > start
        }

        var startsNumber: Bool { Self.isDigit(peek) || peek == 0x2D || peek == 0x2E }

        private mutating func digits() -> Int {
            let start = index
            while !done, Self.isDigit(peek) { advance() }
            return index - start
        }

        /// Одно число; nil — записи числа здесь нет или она вне пределов.
        mutating func number() -> CGFloat? {
            let start = index
            if peek == 0x2D { advance() }
            let whole = digits()
            var fraction = -1
            if peek == 0x2E {
                advance()
                fraction = digits()
            }
            guard whole > 0 || fraction > 0, fraction != 0, index - start <= maxNumberLength,
                let value = Double(String(decoding: bytes[start..<index], as: UTF8.self)), abs(value) <= maxCoord
            else { return nil }
            return CGFloat(value)
        }

        /// Одно или несколько чисел через разделитель; останавливается перед тем, что числом не начинается.
        mutating func numbers() -> [CGFloat]? {
            var out: [CGFloat] = []
            while true {
                guard let value = number() else { return nil }
                out.append(value)
                let mark = index
                if !separator() || !startsNumber {
                    index = mark
                    return out
                }
            }
        }

        /// После значения остались только пробелы.
        mutating func end() -> Bool {
            whitespace()
            return done
        }

        /// Имя функции transform на этом месте (с учётом регистра, как на сервере).
        mutating func consume(_ word: String) -> Bool {
            let target = Array(word.utf8)
            guard index + target.count <= bytes.count, Array(bytes[index..<index + target.count]) == target else {
                return false
            }
            index += target.count
            return true
        }
    }
}
