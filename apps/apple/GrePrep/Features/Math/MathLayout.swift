import CoreGraphics
import CoreText
import Foundation

// Вёрстка формулы (#23): боксы из CoreText, рисование в CGContext, доли кегля — как на вебе
// (apps/web/src/math/Math.module.css) и на Android (MathLayout.kt). Координаты рисования — y вниз, как у Android:
// контекст картинки перевёрнут один раз, и геометрия переносится без пересчёта знаков.

/// Бокс формулы: ширина, высота над и под базовой линией и рисование от левого края на базовой линии.
///
/// ascent и descent — по строке шрифта: столько места бокс занимает в строке. tallAscent и tallDescent — высота и
/// глубина только высоких частей (дробь, корень, черта, модуль, вложенная степень), от них считается показатель
/// степени. Буквы, цифры, знаки и скобки высоты не дают: поля строки шрифта над «x» и «)» подняли бы показатель выше,
/// чем на вебе, где подъём над ними один и тот же (#59).
///
/// inkAscent и inkDescent — докуда бокс рисует: буква, цифра и знак — по контуру глифа, рамка (дробь, корень, модуль,
/// черта, растянутые скобки) — по своему боксу целиком, показатель и индекс — своей краской и рамками от своего подъёма.
/// От них — черта корня (#61) и интервал строк внутри растянутых скобок (#62). Пустые поля шрифта над буквой и под ней
/// там держит распорка строки, как на вебе, а показатель над буквой строку не раздвигает: у .sup и .sub на вебе
/// line-height 0. Поле шрифта для этого не годится: над цифрой показателя оно поднимало черту на 0,11 кегля выше, чем
/// у корня без показателя. Одни рамки без показателей — тоже: показатель над рамкой выступает над ней краской на 0,06
/// кегля, и черта внешнего корня (\sqrt{(3/2)^2+1}) прошла бы почти по нему.
struct MathBoxLayout {
    let width: CGFloat
    let ascent: CGFloat
    let descent: CGFloat
    let tallAscent: CGFloat
    let tallDescent: CGFloat
    let inkAscent: CGFloat
    let inkDescent: CGFloat
    let draw: (CGContext, CGFloat, CGFloat) -> Void

    /// Рамка рисует на весь свой бокс: без отдельной краски inkAscent и inkDescent — это ascent и descent.
    init(
        width: CGFloat, ascent: CGFloat, descent: CGFloat, tallAscent: CGFloat, tallDescent: CGFloat,
        inkAscent: CGFloat? = nil, inkDescent: CGFloat? = nil, draw: @escaping (CGContext, CGFloat, CGFloat) -> Void
    ) {
        self.width = width
        self.ascent = ascent
        self.descent = descent
        self.tallAscent = tallAscent
        self.tallDescent = tallDescent
        self.inkAscent = inkAscent ?? ascent
        self.inkDescent = inkDescent ?? descent
        self.draw = draw
    }

    /// Бокс, уменьшенный целиком преобразованием контекста: ширина ровно в factor раз меньше. Повторная вёрстка в
    /// мелком кегле её не гарантирует — ширины букв округляются, а линия дроби не тоньше пикселя.
    func scaled(by factor: CGFloat) -> MathBoxLayout {
        let original = self
        return MathBoxLayout(
            width: width * factor, ascent: ascent * factor, descent: descent * factor,
            tallAscent: tallAscent * factor, tallDescent: tallDescent * factor, inkAscent: inkAscent * factor,
            inkDescent: inkDescent * factor
        ) { ctx, x, y in
            ctx.saveGState()
            ctx.translateBy(x: x, y: y)
            ctx.scaleBy(x: factor, y: factor)
            original.draw(ctx, 0, 0)
            ctx.restoreGState()
        }
    }
}

private let greek = Set("πθαβ")

// Доли кегля — те же, что в apps/web/src/math/Math.module.css; в скобках — класс или свойство стиля веба.
private enum Ratio {
    static let fractionScale: CGFloat = 0.92  // .frac
    static let nestedFractionScale: CGFloat = 0.86  // .frac .frac
    static let scriptScale: CGFloat = 0.7  // .sup, .sub
    static let indexScale: CGFloat = 0.6  // .rootIndex
    static let axis: CGFloat = 0.25  // математическая ось: середина знаков «+» и «=», по ней — черта дроби
    static let rule: CGFloat = 0.06  // --rule
    static let binaryPad: CGFloat = 0.22  // .bin
    static let binaryPadScript: CGFloat = 0.08  // .sup .bin: в показателях знаки теснее
    static let commaPad: CGFloat = 0.2  // .comma
    static let fractionPad: CGFloat = 0.18  // .fracNum, .fracDen
    static let fractionGap: CGFloat = 0.1  // от черты до числителя и знаменателя
    static let fractionMargin: CGFloat = 0.12  // .frac
    static let radicalSign: CGFloat = 0.62  // .radicalSign
    static let radicandPadTop: CGFloat = 0.1  // .radicand
    static let radicandPadLeft: CGFloat = 0.06
    static let radicandPadRight: CGFloat = 0.12
    static let radicalStroke: CGFloat = 1.2  // знак корня чуть толще линии над выражением
    static let indexTuck: CGFloat = 0.3  // показатель корня заходит на знак
    static let indexHeight: CGFloat = 0.55  // низ показателя корня — на этой доле высоты знака
    static let supRaiseMin: CGFloat = 0.42
    static let supRaiseTop: CGFloat = 0.55  // доля показателя, что выше верха основания
    static let supClearance: CGFloat = 0.3  // низ показателя — не ниже середины строчных букв
    static let subLowerMin: CGFloat = 0.22
    static let subLowerBottom: CGFloat = 0.2
    static let scriptsClearance: CGFloat = 0.08  // между показателем и индексом
    static let scriptGap: CGFloat = 0.04  // .id: от основания до показателя
    static let overlineGap: CGFloat = 0.06  // .over
    static let absPad: CGFloat = 0.16  // .abs
    static let absMargin: CGFloat = 0.08  // .abs
    static let bracket: CGFloat = 0.34  // .bracket
    static let fencedPad: CGFloat = 0.05  // .fenced
    static let fenceLineHeight: CGFloat = 1.15  // .fence: line-height — шаг строк внутри растянутых скобок
}

private let closingBracket = ["(": ")", "[": "]"]

/// Знак, которым кончается член строки: сама скобка или скобка-основание степени — «\right)^3».
private func closingSign(_ item: MathNode) -> String? {
    if case let .leaf("op", t) = item { return t }
    guard ["sup", "sub", "subsup"].contains(item.kind) else { return nil }
    let base = item.children[0]
    let leaf = base.kind == "row" && base.children.count == 1 ? base.children[0] : base
    if case let .leaf("op", t) = leaf { return t }
    return nil
}

/// Высокое — дробь где угодно, кроме показателей и индексов: под корнем, в модуле, в основании степени. Дробь в
/// показателе группу снаружи не растягивает; внутри самого показателя скобки вокруг неё растягиваются — в его кегле.
private func isTall(_ node: MathNode) -> Bool {
    switch node.kind {
    case "frac": true
    case "row", "sqrt", "abs", "over": node.children.contains(where: isTall)
    case "root": isTall(node.children[1])
    case "sup", "sub", "subsup": isTall(node.children[0])
    default: false
    }
}

/// Где кончаются скобки, растянутые на высоту дроби (#54, как на вебе): индекс парной закрывающей, если внутри есть
/// дробь. Иначе nil, и скобки остаются знаками шрифта. Верхняя строка формулы внутри таких скобок не делится: группу
/// шире колонки переносит она сама, внутри скобок (#62).
func mathStretchedEnd(_ items: [MathNode], _ start: Int) -> Int? {
    guard case let .leaf("op", first) = items[start], closingBracket[first] != nil else { return nil }
    // Скобки разного вида считаются вместе: у полуоткрытых промежутков «(½, 1] или [2, 3)» первая «(» не пара «)».
    var open: [String] = []
    for index in start..<items.count {
        if case let .leaf("op", sign) = items[index], closingBracket[sign] != nil {
            open.append(sign)
        } else if let sign = closingSign(items[index]), closingBracket.values.contains(sign) {
            guard let last = open.popLast(), closingBracket[last] == sign else { return nil }
            if open.isEmpty { return items[(start + 1)..<index].contains(where: isTall) ? index : nil }
        }
    }
    return nil
}

/// Растянутые скобки — те же контуры, что на вебе (viewBox 10 × 40, Formula.tsx): штрих толще в середине, концы
/// тоньше. Круглая — наружная и внутренняя кубические кривые, квадратная — многоугольник.
private let roundBrackets: [String: [CGFloat]] = [
    "(": [9.2, 0.6, 2.4, 8.4, 2.4, 31.6, 9.2, 39.4, 9.8, 38.9, 5.6, 31, 5.6, 9, 9.8, 1.1],
    ")": [0.8, 0.6, 7.6, 8.4, 7.6, 31.6, 0.8, 39.4, 0.2, 38.9, 4.4, 31, 4.4, 9, 0.2, 1.1],
]
private let squareBrackets: [String: [CGFloat]] = [
    "[": [8.6, 0.4, 3.2, 0.4, 3.2, 39.6, 8.6, 39.6, 8.6, 38.5, 5.4, 38.5, 5.4, 1.5, 8.6, 1.5],
    "]": [1.4, 0.4, 6.8, 0.4, 6.8, 39.6, 1.4, 39.6, 1.4, 38.5, 4.6, 38.5, 4.6, 1.5, 1.4, 1.5],
]

private func bracketPath(_ sign: String, _ point: (CGFloat, CGFloat) -> CGPoint) -> CGPath {
    let path = CGMutablePath()
    let round = roundBrackets[sign]
    let v = round ?? squareBrackets[sign]!
    path.move(to: point(v[0], v[1]))
    if round == nil {
        for i in stride(from: 2, to: v.count, by: 2) { path.addLine(to: point(v[i], v[i + 1])) }
    } else {
        path.addCurve(to: point(v[6], v[7]), control1: point(v[2], v[3]), control2: point(v[4], v[5]))
        path.addLine(to: point(v[8], v[9]))
        path.addCurve(to: point(v[14], v[15]), control1: point(v[10], v[11]), control2: point(v[12], v[13]))
    }
    path.closeSubpath()
    return path
}

/// Подъём показателя: над буквой, цифрой и скобкой — доля кегля, как на вебе (решение Даши 06.12.2026: веб — образец
/// формул; #59); над дробью, корнем, чертой и степенью — от их верха. Дробь в показателе (27^{2/3}) стоит над серединой
/// строчных букв основания; хвосты букв и скобок показателя, как и на вебе, могут опускаться ниже.
private func supRaise(base: MathBoxLayout, up: MathBoxLayout, em: CGFloat) -> CGFloat {
    max(
        Ratio.supRaiseMin * em, base.tallAscent - Ratio.supRaiseTop * up.ascent,
        up.tallDescent + Ratio.supClearance * em)
}

/// Где стоит часть формулы — как классы-предки на вебе: в показателе или индексе знаки теснее
/// (`:is(.sup, .sub, .rootIndex) .bin`), дробь внутри дроби мельче (`.frac .frac`). По кеглю это не угадать:
/// третий уровень дроби (0,92³ ≈ 0,78) мельче порога и получил бы тесные знаки показателя.
struct MathPlace {
    var script = false
    var fraction = false
}

struct MathLayouter {
    /// PostScript-имена вшитых Source Serif 4: прямой — экземпляр переменного шрифта, курсив — свой файл.
    static let romanFont = "SourceSerif4Roman-Regular"
    static let italicFont = "SourceSerif4Italic-Italic"

    /// Кегль формулы, pt.
    let em: CGFloat
    /// Самая тонкая линия — один пиксель экрана.
    let minRule: CGFloat

    private func em(_ scale: CGFloat) -> CGFloat { em * scale }
    private func rule(_ scale: CGFloat) -> CGFloat { max(minRule, Ratio.rule * em(scale)) }

    private func leaf(_ text: String, italic: Bool, scale: CGFloat) -> MathBoxLayout {
        let font = CTFontCreateWithName((italic ? Self.italicFont : Self.romanFont) as CFString, em(scale), nil)
        let attributed = NSAttributedString(
            string: text,
            attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true,
            ])
        let line = CTLineCreateWithAttributedString(attributed)
        var ascent: CGFloat = 0
        var descent: CGFloat = 0
        var leading: CGFloat = 0
        let width = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, &leading))
        // Краска — рамка контуров глифов (y вверх от базовой линии): она не зависит от настроек графического контекста,
        // и контекст ей не нужен, в отличие от CTLineGetImageBounds. У пробела контура нет — краска нулевая. Рамка не
        // измерилась у текста с буквами (null или нулевая высота) — краска по строке шрифта: черта корня и шаг строк в
        // скобках тогда как до #61 и #62 — выше, но ничего не режут и ни на что не налезают. Ноль провёл бы черту сквозь
        // показатель над рамкой (\sqrt{(3/2)^2+1}) и сдвинул бы строки в скобках на него.
        let ink = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
        let measured = !ink.isNull && (ink.height > 0 || text.allSatisfy(\.isWhitespace))
        // Лист — буквы одной строки: высоких частей у него нет.
        return MathBoxLayout(
            width: width, ascent: ascent, descent: descent, tallAscent: 0, tallDescent: 0,
            inkAscent: measured ? ink.maxY : ascent, inkDescent: measured ? -ink.minY : descent
        ) { ctx, x, baseline in
            ctx.textPosition = CGPoint(x: x, y: baseline)
            CTLineDraw(line, ctx)
        }
    }

    /// Подъём и глубина строки шрифта формул в этом кегле — распорка строки: на вебе строку держит и пустое поле шрифта
    /// над буквой. Прямое и курсивное начертания Source Serif 4 по ним совпадают.
    private func fontLine(_ scale: CGFloat) -> (ascent: CGFloat, descent: CGFloat) {
        let font = CTFontCreateWithName(Self.romanFont as CFString, em(scale), nil)
        return (CTFontGetAscent(font), CTFontGetDescent(font))
    }

    private func padded(_ box: MathBoxLayout, left: CGFloat, right: CGFloat) -> MathBoxLayout {
        MathBoxLayout(
            width: box.width + left + right, ascent: box.ascent, descent: box.descent, tallAscent: box.tallAscent,
            tallDescent: box.tallDescent, inkAscent: box.inkAscent, inkDescent: box.inkDescent
        ) { ctx, x, y in
            box.draw(ctx, x + left, y)
        }
    }

    private func hstack(_ boxes: [MathBoxLayout]) -> MathBoxLayout {
        MathBoxLayout(
            width: boxes.reduce(0) { $0 + $1.width }, ascent: boxes.map(\.ascent).max() ?? 0,
            descent: boxes.map(\.descent).max() ?? 0, tallAscent: boxes.map(\.tallAscent).max() ?? 0,
            tallDescent: boxes.map(\.tallDescent).max() ?? 0, inkAscent: boxes.map(\.inkAscent).max() ?? 0,
            inkDescent: boxes.map(\.inkDescent).max() ?? 0
        ) { ctx, x, y in
            var at = x
            for box in boxes {
                box.draw(ctx, at, y)
                at += box.width
            }
        }
    }

    func layout(_ node: MathNode, scale: CGFloat = 1, place: MathPlace = MathPlace()) -> MathBoxLayout {
        switch node {
        case let .leaf(kind, t):
            switch kind {
            case "id": return leaf(t, italic: !t.contains(where: greek.contains), scale: scale)
            case "num": return leaf(numberText(t), italic: false, scale: scale)
            // \text{…} с переводом строки рисуется одной строкой, как на вебе: иначе вторая строка пропала бы.
            case "text": return leaf(t.replacing(#/\s+/#, with: " "), italic: false, scale: scale)
            default: return leaf(t, italic: false, scale: scale)
            }
        case let .box(kind, c):
            switch kind {
            case "row": return row(c, scale: scale, place: place)
            case "frac": return fraction(c[0], c[1], scale: scale, place: place)
            case "sqrt": return radical(layout(c[0], scale: scale, place: place), scale: scale)
            case "root": return root(c[0], c[1], scale: scale, place: place)
            case "sup": return scripted(c[0], sup: c[1], sub: nil, scale: scale, place: place)
            case "sub": return scripted(c[0], sup: nil, sub: c[1], scale: scale, place: place)
            case "subsup": return scripted(c[0], sup: c[2], sub: c[1], scale: scale, place: place)
            case "over": return overline(layout(c[0], scale: scale, place: place), scale: scale)
            case "abs": return absolute(layout(c[0], scale: scale, place: place), scale: scale)
            default: preconditionFailure("unknown node \(kind)")
            }
        }
    }

    /// Строка; перенос внутри формулы делает MathText, разбивая верхнюю строку на куски после знаков. breaks — индексы
    /// членов строки, после которых кончается строка внутри растянутых скобок (#62): группа шире колонки переносится
    /// внутри скобок, как .fenced на вебе. align — где строки группы короче самой длинной, как text-align у ячейки на
    /// вебе: 0 — с начала, 0,5 — по центру (величины QC).
    func row(
        _ items: [MathNode], scale: CGFloat, place: MathPlace = MathPlace(), breaks: Set<Int> = [], align: CGFloat = 0
    ) -> MathBoxLayout {
        // В показателе, индексе и показателе корня знаки теснее, как в печатном наборе.
        let binaryPad = em(scale) * (place.script ? Ratio.binaryPadScript : Ratio.binaryPad)
        var boxes: [MathBoxLayout] = []
        var index = 0
        while index < items.count {
            if let end = mathStretchedEnd(items, index), case let .leaf("op", opening) = items[index] {
                // Скобки вокруг дроби — во всю её высоту; степень после «)» — над всей группой, как над дробью. Строки
                // группы — между переносами; каждая верстается отдельно, но знак в начале строки и так стоит после
                // знака операции — он остаётся знаком числа, и ширины строк в сумме равны ширине группы в одну строку.
                var lines: [MathBoxLayout] = []
                var start = index + 1
                for cut in ((index + 1)..<(end - 1)).filter(breaks.contains) + [end - 1] {
                    lines.append(row(Array(items[start...cut]), scale: scale, place: place))
                    start = cut + 1
                }
                let group = fence(opening, closingBracket[opening]!, lines: lines, align: align, scale: scale)
                let last = items[end]
                boxes.append(last.kind == "op" ? group : scriptedOn(group, last, scale: scale, place: place))
                index = end + 1
                continue
            }
            let box = layout(items[index], scale: scale, place: place)
            if case let .leaf("op", op) = items[index] {
                if mathBinary.contains(op) && !mathIsUnarySign(items, index) {
                    boxes.append(padded(box, left: binaryPad, right: binaryPad))
                } else {
                    boxes.append(op == "," ? padded(box, left: 0, right: Ratio.commaPad * em(scale)) : box)
                }
            } else {
                boxes.append(box)
            }
            index += 1
        }
        return hstack(boxes)
    }

    // Скобки на высоту содержимого (#54): бокс скобок — высокая часть, от его верха считается степень. Группа шире
    // колонки — несколько строк (#62, как .fenced на вебе): скобки тянутся на все, базовая линия группы — у первой
    // строки, как у строчного flex-элемента на вебе, и степень после «)» встаёт над всей группой.
    private func fence(_ opening: String, _ closing: String, lines: [MathBoxLayout], align: CGFloat, scale: CGFloat)
        -> MathBoxLayout
    {
        let em = em(scale)
        let bracket = Ratio.bracket * em
        let pad = Ratio.fencedPad * em
        // Шаг строк — как у .fence на вебе (line-height 1,15): у каждой строки распорка в 1,15 кегля вокруг базовой
        // линии, а дальше её строки раздвигают только краска и рамки. Показатель над буквой в распорку помещается и
        // шаг не растит, дробь — растит на свою высоту, и ничто не налезает на соседнюю строку.
        let font = fontLine(scale)
        let halfLeading = (Ratio.fenceLineHeight * em - font.ascent - font.descent) / 2
        var baselines: [CGFloat] = [0]
        for k in lines.indices.dropFirst() {
            baselines.append(
                baselines[k - 1] + max(font.descent + halfLeading, lines[k - 1].inkDescent)
                    + max(font.ascent + halfLeading, lines[k].inkAscent))
        }
        let body = lines.map(\.width).max() ?? 0
        let width = 2 * bracket + 2 * pad + body
        // Края группы — по боксам крайних строк, как у группы в одну строку: она верстается ровно как прежде.
        let ascent = lines[0].ascent
        let descent = baselines[baselines.count - 1] + lines[lines.count - 1].descent
        return MathBoxLayout(width: width, ascent: ascent, descent: descent, tallAscent: ascent, tallDescent: descent) {
            ctx, x, baseline in
            let top = baseline - ascent
            let height = ascent + descent
            for (sign, left) in [(opening, x), (closing, x + width - bracket)] {
                ctx.addPath(bracketPath(sign) { CGPoint(x: left + $0 * bracket / 10, y: top + $1 * height / 40) })
                ctx.fillPath()
            }
            for (line, shift) in zip(lines, baselines) {
                line.draw(ctx, x + bracket + pad + (body - line.width) * align, baseline + shift)
            }
        }
    }

    private func fraction(_ numerator: MathNode, _ denominator: MathNode, scale: CGFloat, place: MathPlace)
        -> MathBoxLayout
    {
        let inner = scale * (place.fraction ? Ratio.nestedFractionScale : Ratio.fractionScale)
        var nested = place
        nested.fraction = true
        let num = layout(numerator, scale: inner, place: nested)
        let den = layout(denominator, scale: inner, place: nested)
        let em = em(scale)
        let rule = rule(scale)
        let pad = Ratio.fractionPad * self.em(inner)
        let gap = Ratio.fractionGap * em
        let margin = Ratio.fractionMargin * em
        let axis = Ratio.axis * em
        let barWidth = max(num.width, den.width) + 2 * pad
        let ascent = axis + rule / 2 + gap + num.descent + num.ascent
        let descent = -axis + rule / 2 + gap + den.ascent + den.descent
        return MathBoxLayout(
            width: barWidth + 2 * margin, ascent: ascent, descent: descent, tallAscent: ascent, tallDescent: descent
        ) { ctx, x, baseline in
            let left = x + margin
            let bar = baseline - axis
            num.draw(ctx, left + (barWidth - num.width) / 2, bar - rule / 2 - gap - num.descent)
            ctx.fill(CGRect(x: left, y: bar - rule / 2, width: barWidth, height: rule))
            den.draw(ctx, left + (barWidth - den.width) / 2, bar + rule / 2 + gap + den.ascent)
        }
    }

    private func radical(_ body: MathBoxLayout, scale: CGFloat) -> MathBoxLayout {
        let em = em(scale)
        let rule = rule(scale)
        let sign = Ratio.radicalSign * em
        let padTop = Ratio.radicandPadTop * em
        let padLeft = Ratio.radicandPadLeft * em
        let padRight = Ratio.radicandPadRight * em
        // Черта — над строкой подкоренного выражения (#61, вариант «А», решение Даши 07.12.2026, как на вебе): над
        // распоркой (подъём шрифта, как у \sqrt{x+y}) или над краской и рамками выше неё. Показатель над буквой (x²)
        // в распорку помещается и черту не поднимает — строки текста с корнем идут ровно; рамка — дробь, корень,
        // модуль, черта, скобки, и в показателе тоже — поднимает её целиком; показатель над рамкой — своей краской.
        // Краска подкоренного выражения так всегда под чертой, и бокс по черте ничего не обрезает в картинке.
        let ascent = max(fontLine(scale).ascent, body.inkAscent) + padTop + rule
        let width = sign + padLeft + body.width + padRight
        // Знак корня тянется на всю высоту бокса, вниз — до низа выражения.
        return MathBoxLayout(
            width: width, ascent: ascent, descent: body.descent, tallAscent: ascent, tallDescent: body.descent
        ) { ctx, x, baseline in
            let top = baseline - ascent
            let height = ascent + body.descent
            // Тот же знак, что на вебе (viewBox 10 × 20), растянутый на высоту выражения.
            func point(_ px: CGFloat, _ py: CGFloat) -> CGPoint {
                CGPoint(x: x + px * sign / 10, y: top + py * height / 20)
            }
            let path = CGMutablePath()
            path.move(to: point(0.5, 11.5))
            path.addLine(to: point(2.6, 10.4))
            path.addLine(to: point(5, 18.6))
            path.addLine(to: point(9.6, 0.6))
            path.addLine(to: point(10, 0.6))
            ctx.addPath(path)
            ctx.setLineWidth(rule * Ratio.radicalStroke)
            ctx.strokePath()
            ctx.fill(CGRect(x: x + sign, y: top, width: width - sign, height: rule))
            body.draw(ctx, x + sign + padLeft, baseline)
        }
    }

    private func root(_ indexNode: MathNode, _ bodyNode: MathNode, scale: CGFloat, place: MathPlace) -> MathBoxLayout {
        var script = place
        script.script = true
        let index = layout(indexNode, scale: scale * Ratio.indexScale, place: script)
        let radical = radical(layout(bodyNode, scale: scale, place: place), scale: scale)
        let shift = max(0, index.width - Ratio.indexTuck * em(scale))
        // Низ показателя — чуть выше середины знака, как в печатном наборе.
        let indexBaseline = radical.descent - Ratio.indexHeight * (radical.ascent + radical.descent) - index.descent
        let ascent = max(radical.ascent, -indexBaseline + index.ascent)
        return MathBoxLayout(
            width: shift + radical.width, ascent: ascent, descent: radical.descent, tallAscent: ascent,
            tallDescent: radical.tallDescent
        ) { ctx, x, baseline in
            index.draw(ctx, x, baseline + indexBaseline)
            radical.draw(ctx, x + shift, baseline)
        }
    }

    // Основание из нескольких членов или со своим индексом — в скобках, как на вебе: иначе x²³ читается степенью 23.
    private func base(_ node: MathNode, scale: CGFloat, place: MathPlace) -> MathBoxLayout {
        let c = node.children
        if node.kind == "row" && (c.count > 1 || ["sup", "sub", "subsup"].contains(c[0].kind)) {
            return row([.leaf("op", "(")] + c + [.leaf("op", ")")], scale: scale, place: place)
        }
        return layout(node, scale: scale, place: place)
    }

    // Показатель и индекс считаются от бокса основания: над дробью или корнем степень поднимается выше (#54).
    private func scripted(_ baseNode: MathNode, sup: MathNode?, sub: MathNode?, scale: CGFloat, place: MathPlace)
        -> MathBoxLayout
    {
        scriptedBox(base(baseNode, scale: scale, place: place), sup: sup, sub: sub, scale: scale, place: place)
    }

    /// Показатели «\right)^3»: основание — уже свёрстанные растянутые скобки.
    private func scriptedOn(_ base: MathBoxLayout, _ node: MathNode, scale: CGFloat, place: MathPlace) -> MathBoxLayout
    {
        let c = node.children
        switch node.kind {
        case "sup": return scriptedBox(base, sup: c[1], sub: nil, scale: scale, place: place)
        case "sub": return scriptedBox(base, sup: nil, sub: c[1], scale: scale, place: place)
        default: return scriptedBox(base, sup: c[2], sub: c[1], scale: scale, place: place)
        }
    }

    private func scriptedBox(
        _ base: MathBoxLayout, sup: MathNode?, sub: MathNode?, scale: CGFloat, place: MathPlace
    ) -> MathBoxLayout {
        var script = place
        script.script = true
        let em = em(scale)
        let up = sup.map { layout($0, scale: scale * Ratio.scriptScale, place: script) }
        let down = sub.map { layout($0, scale: scale * Ratio.scriptScale, place: script) }
        var raise = up.map { supRaise(base: base, up: $0, em: em) } ?? 0
        let lower = down.map { _ in max(Ratio.subLowerMin * em, base.descent - Ratio.subLowerBottom * em) } ?? 0
        if let up, let down {
            // Степень и индекс не наползают друг на друга.
            let clash = (-raise + up.descent) - (lower - down.ascent) + Ratio.scriptsClearance * em
            if clash > 0 { raise += clash }
        }
        let gapX = Ratio.scriptGap * em
        let scriptsWidth = max(up?.width ?? 0, down?.width ?? 0)
        // Высокий индекс (дробь в индексе) может подняться выше основания — бокс включает и его.
        let ascent = max(base.ascent, up.map { raise + $0.ascent } ?? 0, down.map { $0.ascent - lower } ?? 0)
        let descent = max(base.descent, down.map { lower + $0.descent } ?? 0)
        // Показатель и индекс — высокие части целиком: внешний показатель (x²)³ встаёт над внутренним. Основание —
        // только своими высокими частями: у (x₁)² показатель стоит как над буквой.
        let tallAscent = max(
            base.tallAscent, up.map { raise + $0.ascent } ?? 0, down.map { $0.ascent - lower } ?? 0)
        let tallDescent = max(base.tallDescent, down.map { lower + $0.descent } ?? 0)
        // Краска показателя и индекса — от их подъёма и опускания: у «2» в x² она ниже поля шрифта основания, и черта
        // корня над x² стоит как над x (#61).
        let inkAscent = max(
            base.inkAscent, up.map { raise + $0.inkAscent } ?? base.inkAscent,
            down.map { $0.inkAscent - lower } ?? base.inkAscent)
        let inkDescent = max(
            base.inkDescent, down.map { lower + $0.inkDescent } ?? base.inkDescent,
            up.map { $0.inkDescent - raise } ?? base.inkDescent)
        let shift = raise
        return MathBoxLayout(
            width: base.width + gapX + scriptsWidth, ascent: ascent, descent: descent, tallAscent: tallAscent,
            tallDescent: tallDescent, inkAscent: inkAscent, inkDescent: inkDescent
        ) { ctx, x, baseline in
            base.draw(ctx, x, baseline)
            up?.draw(ctx, x + base.width + gapX, baseline - shift)
            down?.draw(ctx, x + base.width + gapX, baseline + lower)
        }
    }

    private func overline(_ body: MathBoxLayout, scale: CGFloat) -> MathBoxLayout {
        let rule = rule(scale)
        let gap = Ratio.overlineGap * em(scale)
        let ascent = body.ascent + gap + rule
        return MathBoxLayout(
            width: body.width, ascent: ascent, descent: body.descent, tallAscent: ascent, tallDescent: body.tallDescent
        ) { ctx, x, baseline in
            ctx.fill(CGRect(x: x, y: baseline - ascent, width: body.width, height: rule))
            body.draw(ctx, x, baseline)
        }
    }

    private func absolute(_ body: MathBoxLayout, scale: CGFloat) -> MathBoxLayout {
        let em = em(scale)
        let rule = rule(scale)
        let pad = Ratio.absPad * em
        let margin = Ratio.absMargin * em
        let width = 2 * margin + 2 * rule + 2 * pad + body.width
        // Черты модуля — на всю высоту и глубину выражения.
        return MathBoxLayout(
            width: width, ascent: body.ascent, descent: body.descent, tallAscent: body.ascent,
            tallDescent: body.descent
        ) { ctx, x, baseline in
            let top = baseline - body.ascent
            let height = body.ascent + body.descent
            ctx.fill(CGRect(x: x + margin, y: top, width: rule, height: height))
            body.draw(ctx, x + margin + rule + pad, baseline)
            ctx.fill(CGRect(x: x + width - margin - rule, y: top, width: rule, height: height))
        }
    }
}

/// Нарисованная формула для строки текста: картинка-маска (цвет даёт текст вокруг) и сколько её под базовой линией.
struct MathPicture {
    let image: CGImage
    /// Масштаб пикселей картинки к точкам.
    let scale: CGFloat
    /// Часть картинки ниже базовой линии, pt; отрицательная — картинка целиком выше неё.
    let descent: CGFloat
    /// Картинка, разрезанная по базовой линии (по ряду пикселей у неё): верх — над линией, низ — под ней. nil — под
    /// линией меньше полпикселя или вся картинка под ней: резать нечего. Режется один раз, при создании: новые CGImage
    /// при каждом body сбивали бы сравнение SwiftUI, и текст раскладывался бы заново.
    let halves: (top: CGImage, below: CGImage)?
    /// Ширина в тексте, pt.
    var width: CGFloat { CGFloat(image.width) / scale }
    var height: CGFloat { CGFloat(image.height) / scale }

    init(image: CGImage, scale: CGFloat, descent: CGFloat) {
        self.image = image
        self.scale = scale
        self.descent = descent
        let rows = image.height - Int((descent * scale).rounded())
        if rows > 0, rows < image.height,
            let top = image.cropping(to: CGRect(x: 0, y: 0, width: image.width, height: rows)),
            let below = image.cropping(to: CGRect(x: 0, y: rows, width: image.width, height: image.height - rows))
        {
            halves = (top, below)
        } else {
            halves = nil
        }
    }
}

extension MathBoxLayout {
    /// Картинка бокса: по высоте — ровно по нарисованному, чтобы строка с простой формулой не росла от пустых
    /// полей шрифта; по ширине — бокс и выступы курсива за ним (хвост «f»), чтобы ничего не обрезалось.
    func picture(displayScale s: CGFloat, em: CGFloat) -> MathPicture? {
        let margin = (em * 0.5).rounded(.up)
        let w = Int(((width + 2 * margin) * s).rounded(.up))
        let h = Int(((ascent + descent + 2 * margin) * s).rounded(.up))
        guard w > 0, h > 0, let space = CGColorSpace(name: CGColorSpace.sRGB),
            let ctx = CGContext(
                data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        // y вниз в точках; текст CoreText — тоже перевёрнут, иначе буквы встали бы вверх ногами.
        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: s, y: -s)
        ctx.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        ctx.setFillColor(CGColor(gray: 0, alpha: 1))
        ctx.setStrokeColor(CGColor(gray: 0, alpha: 1))
        let baseline = margin + ascent
        draw(ctx, margin, baseline)
        guard let data = ctx.data, let full = ctx.makeImage() else { return nil }
        let pixels = data.bindMemory(to: UInt8.self, capacity: w * h * 4)
        var top = h
        var bottom = -1
        var left = w
        var right = -1
        for y in 0..<h {
            for x in 0..<w where pixels[(y * w + x) * 4 + 3] > 0 {
                top = min(top, y)
                bottom = max(bottom, y)
                left = min(left, x)
                right = max(right, x)
            }
        }
        guard bottom >= top else { return nil }
        let boxLeft = Int((margin * s).rounded(.down))
        let boxRight = Int(((margin + width) * s).rounded(.up))
        let crop = CGRect(
            x: min(left, boxLeft), y: top, width: max(right + 1, boxRight) - min(left, boxLeft),
            height: bottom + 1 - top)
        guard let image = full.cropping(to: crop) else { return nil }
        return MathPicture(image: image, scale: s, descent: (CGFloat(bottom + 1) - baseline * s) / s)
    }
}
