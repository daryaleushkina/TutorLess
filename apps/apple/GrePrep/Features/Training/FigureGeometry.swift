import Foundation
import GPAPI

/// Отрезок рисунка по вертикали: начало и конец.
typealias FigureSpan = (start: Double, end: Double)

/// Геометрия рисунков Data Interpretation — та же, что у веба (`apps/web/src/training/figureGeometry.ts`) и Android
/// (`FigureGeometry.kt`); случаи общие для трёх клиентов — `api/conformance/figure-geometry.json`. Шкала считается в
/// десятичных целых (`ExactInteger`): шаги 1/2/5 не копят ошибку Double, а пределы оси нормализуются до вычитания, так
/// что даже ±Double.greatestFiniteMagnitude даёт конечную шкалу.
enum FigureGeometry {
    /// Пределы договора (`api/openapi.yaml`, DataFigure).
    static let categoriesMax = 100
    static let seriesMax = 20
    /// Ширина строки подписи категории по умолчанию — в долях обычной буквы.
    static let labelLimit = 18.0

    private static let scaleIntervals = ExactInteger(4)
    private static let niceSteps = [1, 2, 5, 10].map(ExactInteger.init)
    /// Ближе к нулю Double не бывает (5e-324): деления мельче слиплись бы в одинаковые нули.
    private static let minExponent = -324

    struct Tick: Equatable, Sendable {
        let value: Double
        let ratio: Double
    }

    /// Шкала всех рядов сразу: `ratio` — доля высоты от верха графика, ноль всегда на шкале.
    struct Scale: Sendable {
        let ticks: [Tick]
        let ratio: @Sendable (Double) -> Double
    }

    /// Десятичная запись числа: coefficient × 10^exponent (кратчайшие цифры, как у JS).
    private struct Decimal {
        let coefficient: ExactInteger
        let exponent: Int
    }

    private static func decimal(_ value: Double) -> Decimal {
        if value == 0 { return Decimal(coefficient: .zero, exponent: 0) }
        let (digits, point) = shortest(value)
        // Запись из одних цифр всегда разбирается.
        let coefficient = ExactInteger(digits) ?? .zero
        return Decimal(coefficient: value < 0 ? -coefficient : coefficient, exponent: point - digits.count)
    }

    /// Шкала по значениям всех рядов.
    static func scale(_ series: [[Double]]) -> Scale {
        let decimals = series.flatMap { $0 }.map(decimal)
        let exponent = min(decimals.map(\.exponent).min() ?? 0, 0) - 1
        @Sendable func integer(_ v: Decimal) -> ExactInteger { v.coefficient * .tenToThe(v.exponent - exponent) }
        let integers = decimals.map(integer)
        let low = integers.reduce(ExactInteger.zero) { min($0, $1) }
        let highest = integers.reduce(ExactInteger.zero) { max($0, $1) }
        // Одни нули — шкала до единицы.
        let high = !highest.isZero ? highest : low.isZero ? ExactInteger.tenToThe(-exponent) : .zero
        let range = high - low
        let decade = ExactInteger.tenToThe(max(0, (range / scaleIntervals).digitCount - 1))
        // 10 × decade × 4 ≥ range всегда: decade — старший разряд range / 4.
        var step = (niceSteps.first { !($0 * decade * scaleIntervals < range) } ?? ExactInteger(10)) * decade
        if exponent < minExponent { step = max(step, ExactInteger(5) * .tenToThe(minExponent - exponent)) }
        let one = ExactInteger(1)
        let bottom = low.isNegative ? -((-low + step - one) / step) * step : .zero
        let top = (high + step - one) / step * step
        let normalExponent = max(bottom.digitCount, top.digitCount) - 1 + exponent
        @Sendable func normalized(_ v: ExactInteger) -> Double { number("\(v)e\(exponent - normalExponent)") }
        let lower = normalized(bottom)
        let upper = normalized(top)
        let ratio: @Sendable (Double) -> Double = { value in
            (upper - normalized(integer(decimal(value)))) / (upper - lower)
        }
        var ticks: [Tick] = []
        var tick = bottom
        while !(top < tick) {
            let value = number("\(tick)e\(exponent)")
            // Край оси может лежать за пределом Double, но не превращается в подпись Infinity.
            if value.isFinite { ticks.append(Tick(value: value, ratio: ratio(value))) }
            tick = tick + step
        }
        return Scale(ticks: ticks, ratio: ratio)
    }

    /// Запись «цифры e степень» — как `Number(…)` в JS: ближайшее Double, за пределом — бесконечность.
    private static func number(_ text: String) -> Double {
        // Запись строится из целого и степени и всегда разбирается.
        Double(text) ?? .nan
    }

    /// Подпись числа — как Number#toString в JS (кратчайшая запись, «1e+30»), минус в начале — «−», без «−0».
    static func value(_ value: Double) -> String {
        let text = jsNumber(value)
        return text.hasPrefix("-") ? "−" + text.dropFirst() : text
    }

    private static func jsNumber(_ value: Double) -> String {
        if value == 0 { return "0" }
        let sign = value < 0 ? "-" : ""
        let (digits, n) = shortest(value)
        let k = digits.count
        let text: String
        if k <= n && n <= 21 {
            text = digits + String(repeating: "0", count: n - k)
        } else if 0 < n && n <= 21 {
            text = String(digits.prefix(n)) + "." + digits.dropFirst(n)
        } else if -6 < n && n <= 0 {
            text = "0." + String(repeating: "0", count: -n) + digits
        } else {
            let power = n - 1
            let mantissa = k == 1 ? digits : String(digits.prefix(1)) + "." + digits.dropFirst()
            text = mantissa + "e" + (power < 0 ? "-" : "+") + String(abs(power))
        }
        return sign + text
    }

    /// Кратчайшие цифры, по которым Double читается обратно без потерь, и положение точки n: |value| = 0.digits × 10^n —
    /// как Number#toString в JS. `description` Swift (SwiftDtoa) даёт ту же запись: кратчайшую из читающихся и ближайшую
    /// к точному значению; здесь из неё убираются точка, степень и лишние нули.
    static func shortest(_ value: Double) -> (digits: String, point: Int) {
        let text = value.magnitude.description
        let parts = text.split(separator: "e", maxSplits: 1)
        let mantissa = parts.first.map(String.init) ?? text
        let power = parts.count > 1 ? Int(parts[1]) ?? 0 : 0
        let pieces = mantissa.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false)
        let whole = pieces.first.map(String.init) ?? ""
        let fraction = pieces.count > 1 ? String(pieces[1]) : ""
        var digits = Substring(whole + fraction)
        var point = whole.count + power
        while digits.first == "0" {
            digits = digits.dropFirst()
            point -= 1
        }
        while digits.last == "0" { digits = digits.dropLast() }
        return (String(digits), point)
    }

    // MARK: Подписи.

    private static let latinEnd: UInt32 = 0x24F

    private static func graphemeUnits(_ grapheme: Character) -> Double {
        let scalars = grapheme.unicodeScalars
        if scalars.contains(where: { $0 == "W" || $0 == "M" || $0.value > latinEnd }) { return 2 }
        if scalars.contains(where: { ("A"..."Z").contains($0) || $0 == "m" || $0 == "w" }) { return 1.5 }
        return 1
    }

    /// Консервативная ширина в долях обычной буквы: широкие глифы не налезают на соседнюю категорию.
    static func labelUnits(_ label: String) -> Double { label.reduce(0) { $0 + graphemeUnits($1) } }

    /// Переносит и слова, и неразрывные длинные метки, сохраняя весь текст.
    static func label(_ label: String, limit: Double = labelLimit) -> [String] {
        var lines: [String] = []
        var line = ""
        func append(_ part: String) {
            if !line.isEmpty && labelUnits(line + " " + part) > limit {
                lines.append(line)
                line = ""
            }
            line += (line.isEmpty ? "" : " ") + part
        }
        for word in words(jsTrim(label)) {
            if word.unicodeScalars.contains(where: { $0 == noBreakSpace || $0 == narrowNoBreakSpace }) {
                append(word)
                continue
            }
            var part = ""
            for character in word {
                if !part.isEmpty && labelUnits(part + String(character)) > limit {
                    append(part)
                    part = ""
                }
                part.append(character)
            }
            if !part.isEmpty { append(part) }
        }
        if !line.isEmpty { lines.append(line) }
        return lines
    }

    /// Слова, как `split(/[ \t\r\n\f\v]+/)` в JS: делит по кодовым точкам, а не по графемам Swift («\r\n» — одна графема,
    /// и пробел с последующим знаком ударения — тоже).
    private static func words(_ text: String) -> [String] {
        var words: [String] = []
        var current = String.UnicodeScalarView()
        for scalar in text.unicodeScalars {
            if wordBreaks.contains(scalar) {
                if !current.isEmpty { words.append(String(current)) }
                current = String.UnicodeScalarView()
            } else {
                current.append(scalar)
            }
        }
        words.append(String(current))
        return words
    }

    /// Ровно те знаки, что снимает String#trim в JS (WhiteSpace и LineTerminator); по кодовым точкам.
    static func jsTrim(_ text: String) -> String {
        let scalars = Array(text.unicodeScalars)
        guard let first = scalars.firstIndex(where: { !jsSpace($0) }),
            let last = scalars.lastIndex(where: { !jsSpace($0) })
        else { return "" }
        var view = String.UnicodeScalarView()
        view.append(contentsOf: scalars[first...last])
        return String(view)
    }

    private static func jsSpace(_ scalar: Unicode.Scalar) -> Bool {
        jsSpaces.contains(scalar) || scalar.properties.generalCategory == .spaceSeparator
    }

    private static let jsSpaces: Set<Unicode.Scalar> = [
        "\t", "\n", "\u{0B}", "\u{0C}", "\r", " ", "\u{A0}", "\u{FEFF}", "\u{2028}", "\u{2029}",
    ]
    private static let wordBreaks: Set<Unicode.Scalar> = [" ", "\t", "\r", "\n", "\u{0C}", "\u{0B}"]
    private static let noBreakSpace: Unicode.Scalar = "\u{A0}"
    private static let narrowNoBreakSpace: Unicode.Scalar = "\u{202F}"

    /// Порядок точек сверху вниз; равные — по порядку рядов (сортировка Swift устойчивость не обещает — индекс явно).
    private static func topDown(_ points: [Double]) -> [Int] {
        points.indices.sorted { (points[$0], $0) < (points[$1], $1) }
    }

    /// Подписи совпадающих точек расходятся по вертикали, порядок рядов сохраняет привязку.
    static func labelPositions(_ positions: [Double], top: Double, bottom: Double, gap: Double) -> [Double] {
        let sorted = topDown(positions)
        var placed = sorted.enumerated().map { i, index in max(top + Double(i) * gap, positions[index]) }
        for i in placed.indices.reversed() {
            let next = i + 1 < placed.count ? placed[i + 1] - gap : bottom
            placed[i] = min(placed[i], bottom - Double(placed.count - 1 - i) * gap, next)
        }
        var result = [Double](repeating: 0, count: positions.count)
        for (i, index) in sorted.enumerated() { result[index] = placed[i] }
        return result
    }

    /// Размеры подписей значений линейного графика в координатах рисунка (y растёт вниз): база подписи над точкой — на
    /// `above` выше центра маркера, под точкой — на `below` ниже; подпись занимает [база − ascent, база + descent],
    /// маркер с запасом — [центр ± marker]; база — в [top, bottom], в стопке — не ближе `gap`.
    struct LineLabelMetrics: Equatable, Sendable {
        var above, below, ascent, descent, marker, top, bottom, gap: Double
    }

    /// Подписи значений одной категории линейного графика (как `figureLineLabels` у веба): ни подпись, ни маркер другого
    /// ряда не ложатся на подпись. Каждая подпись — у своей точки: сверху, а если там чужой маркер, подпись или своя
    /// линия — снизу (решения Даши 15.12.2026: нижняя из близких точек подписывается под маркером, подпись не ложится на
    /// свою линию). `own` — по вертикали, где своя линия ряда проходит у маркера под шириной подписи. Нет места и там —
    /// ближайшее свободное место с выносной линией, в порядке точек; не нашлось и его — стопка всей категории вне
    /// маркеров; не помещается и стопка — подписи расходятся только между собой.
    static func lineLabels(_ points: [Double], _ m: LineLabelMetrics, own: [[FigureSpan]] = []) -> [Double] {
        lineLabelsBeside(points, m, own) ?? lineLabelsStacked(points, m, own)
            ?? labelPositions(points.map { $0 - m.above }, top: m.top, bottom: m.bottom, gap: m.gap)
    }

    private static func lineLabelsBeside(_ points: [Double], _ m: LineLabelMetrics, _ own: [[FigureSpan]]) -> [Double]?
    {
        var taken: [FigureSpan] = points.map { ($0 - m.marker, $0 + m.marker) }
        var result = [Double](repeating: 0, count: points.count)
        let order = topDown(points)
        for (i, index) in order.enumerated() {
            let y = points[index]
            // База b запрещена, если подпись [b − ascent, b + descent] задевает занятое: маркеры, поставленные подписи,
            // свою линию.
            let blocked = (taken + (own.indices.contains(index) ? own[index] : [])).map {
                (start: $0.start - m.descent, end: $0.end + m.ascent)
            }
            func inside(_ b: Double) -> FigureSpan? { blocked.first { $0.start < b && b < $0.end } }
            // Порядок подписей — порядок точек: не выше подписей верхних точек и не ниже следующей точки ниже
            // (совпадающая точка не в счёт: её маркер — тот же, что свой).
            let next = order.first { points[$0] > y }
            let ceiling = max(m.top, order.prefix(i).map { result[$0] }.max() ?? m.top)
            let floor = min(m.bottom, next.map { points[$0] } ?? .infinity)
            // Над точкой, иначе под ней; занято — ближайшее свободное выше места над точкой или ниже места под ней (при
            // равенстве — выше), с выносной линией. Свободное своё место сдвига не требует и выигрывает само.
            let above = y - m.above
            let below = y + m.below
            var up = above
            while let hit = inside(up) { up = hit.start }
            var down = below
            while let hit = inside(down) { down = hit.end }
            let options = [(b: up, shift: above - up), (b: down, shift: down - below)]
                .filter { $0.b >= ceiling && $0.b <= floor }
            // min(by:) отдаёт первый из равных — при равенстве выше, как sort у веба.
            guard let baseline = options.min(by: { $0.shift < $1.shift })?.b else { return nil }
            result[index] = baseline
            taken.append((baseline - m.ascent, baseline + m.descent))
        }
        return result
    }

    /// Стопка в порядке точек: базовые линии не ближе gap, в [top, bottom], вне маркеров и своей линии, каждая — как
    /// можно ближе к месту над своей точкой, выше него.
    private static func lineLabelsStacked(_ points: [Double], _ m: LineLabelMetrics, _ own: [[FigureSpan]]) -> [Double]?
    {
        // База b запрещена, если подпись [b − ascent, b + descent] задевает маркер [y − marker, y + marker] или свою линию.
        func blocking(_ span: FigureSpan) -> FigureSpan { (span.start - m.descent, span.end + m.ascent) }
        let markers = points.map { blocking(($0 - m.marker, $0 + m.marker)) }
        let blockedFor = points.indices.map { index in
            markers + (own.indices.contains(index) ? own[index] : []).map(blocking)
        }
        func inside(_ index: Int, _ b: Double) -> FigureSpan? { blockedFor[index].first { $0.start < b && b < $0.end } }
        func down(_ index: Int, _ from: Double) -> Double {
            var b = from
            while let hit = inside(index, b) { b = hit.end }
            return b
        }
        func up(_ index: Int, _ from: Double) -> Double {
            var b = from
            while let hit = inside(index, b) { b = hit.start }
            return b
        }
        let order = topDown(points)
        // Самое высокое место каждой подписи, чтобы над ней поместились все верхние.
        var highest: [Double] = []
        for (i, index) in order.enumerated() { highest.append(down(index, i == 0 ? m.top : highest[i - 1] + m.gap)) }
        guard let lowest = highest.last, lowest <= m.bottom else { return highest.isEmpty ? [] : nil }
        var result = [Double](repeating: 0, count: points.count)
        var below = m.bottom + m.gap
        for i in order.indices.reversed() {
            let index = order[i]
            // Не выше своего самого высокого места: below − gap в плавающей точке бывает на долю ниже highest[i], и up()
            // перенёс бы подпись через весь запрещённый интервал, а следующие — за верх графика (внешнее ревью веба).
            below = up(index, max(min(max(points[index] - m.above, highest[i]), below - m.gap), highest[i]))
            result[index] = below
        }
        return result
    }

    /// Кривые данные (длины рядов не совпадают, пусто, сверх договора) не рисуются: вместо рисунка — описание.
    static func valid(categories: [String], series: [[Double]]) -> Bool {
        (1...categoriesMax).contains(categories.count) && categories.allSatisfy { !jsTrim($0).isEmpty }
            && (1...seriesMax).contains(series.count)
            && series.allSatisfy { values in values.count == categories.count && values.allSatisfy(\.isFinite) }
    }

    static func valid(_ figure: Components.Schemas.DataFigure) -> Bool {
        valid(categories: figure.categories, series: figure.series.map(\.values))
    }
}
