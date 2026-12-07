import CoreText
import Foundation
import SwiftUI
import Testing

@testable import GrePrep

/// Вёрстка формул (#23): те же правила, что на вебе и Android, — кусков для переноса, ширины колонки, подъёма
/// показателя; картинка формулы — по чернилам, VoiceOver слышит слова.
@Suite("Формулы: вёрстка и текст")
struct MathTextTests {
    private let layouter = MathLayouter(em: 32, minRule: 1.0 / 3)

    @Test func formulasUseTheBundledSourceSerif() {
        Fonts.register()
        for name in [MathLayouter.romanFont, MathLayouter.italicFont] {
            // Незарегистрированное имя CoreText молча заменяет системным шрифтом.
            #expect(CTFontCopyPostScriptName(CTFontCreateWithName(name as CFString, 20, nil)) as String == name)
        }
    }

    @Test func shortFormulasStayWholeAndUnarySignsStayWithTheirArgument() throws {
        #expect(MathPieces.boxes(try Math.parse("AB = 1"), layouter: layouter, maxWidth: 1000).count == 1)
        // x = −(a+b)/(c+d): перенос — после «=», но не после минуса числа.
        let pieces = MathPieces.split(try Math.parse("x=-\\frac{a+b}{c+d}"))
        #expect(pieces.count == 2)
        #expect(pieces[1].first == .leaf("op", "−"))
    }

    @Test func formulasFitTheColumn() throws {
        // Ячейка величины QC на телефоне при «Крупнее»: формула шире колонки делится по знакам и не вылезает.
        let narrow = MathPieces.boxes(try Math.parse("m+m+m+m"), layouter: layouter, maxWidth: 120)
        #expect(narrow.count > 1)
        #expect(narrow.allSatisfy { $0.width <= 120.01 })
        // Шестнадцать модулей подряд — ни одного знака для переноса: часть уменьшается ровно до колонки.
        let bars = MathPieces.boxes(
            try Math.parse(String(repeating: "|x|", count: 16)), layouter: layouter, maxWidth: 120)
        #expect(bars.count == 1)
        // Доля — в тысячных (решение кэшируется): часть ровно в колонку или на долю процента уже.
        #expect(bars[0].width <= 120 && bars[0].width > 119)
    }

    @Test func columnWidthChangesRedrawOnlyWhenTheLayoutDecisionChanges() throws {
        // Окно Mac тянут за край: пока части помещаются, решение то же — картинки берутся из кэша.
        let parts = MathPieces.Parts(try Math.parse("a+b+c+d+e+f+g+h+i+j+k+l+m+n+p"), layouter: layouter)
        #expect(parts.plan(maxWidth: 300) == parts.plan(maxWidth: 301))
        let short = MathPieces.Parts(try Math.parse("AB = 1"), layouter: layouter)
        #expect(short.plan(maxWidth: 1000) == short.plan(maxWidth: 999))
        // Нулевая ширина в переходе или у свёрнутого окна — ширина ещё не известна, а не колонка в точку.
        #expect(parts.plan(maxWidth: 0) == parts.plan(maxWidth: .infinity))
    }

    @Test func narrowColumnsAndItalicTailsStillFit() throws {
        // Крупный Dynamic Type в узком окне iPad: колонка уже двух кеглей, и формула уменьшается до неё самой.
        let large = MathPieces.Parts(
            try Math.parse(String(repeating: "|x|", count: 16)), layouter: MathLayouter(em: 64, minRule: 1.0 / 3))
        #expect(large.plan(maxWidth: 120).allSatisfy { large.box($0).width <= 120 })
        // Хвосты курсивных «f» выходят за бокс: подгоняется сама картинка, с выступами и пикселями экрана.
        let tails = MathPieces.Parts(try Math.parse("ffffffffffffffff"), layouter: layouter)
        let pictures = try #require(tails.pictures(maxWidth: 120) { tails.box($0).picture(displayScale: 3, em: 32) })
        #expect(pictures.allSatisfy { $0.width <= 120 })
    }

    @Test func signsAreTightOnlyInScriptsAndNestedFractionsShrinkLikeTheWeb() throws {
        // \frac{\frac{\frac{a+b}{2}}{1}}{1}: третий уровень — 0,92 · 0,86 · 0,86 кегля (.frac .frac на вебе), а «+»
        // в нём с обычными отступами: тесные — только в показателе и индексе.
        func width(_ inner: String) throws -> CGFloat {
            layouter.layout(try Math.parse("\\frac{\\frac{\\frac{\(inner)}{2}}{1}}{1}")).width
        }
        let scale: CGFloat = 0.92 * 0.86 * 0.86
        let plus = layouter.layout(.leaf("op", "+"), scale: scale).width
        #expect(abs(try width("a+b") - width("ab") - (plus + 2 * 0.22 * 32 * scale)) < 0.01)
        // В показателе — тесные.
        let tight = layouter.layout(try Math.parse("x^{a+b}")).width - layouter.layout(try Math.parse("x^{ab}")).width
        #expect(abs(tight - (layouter.layout(.leaf("op", "+"), scale: 0.7).width + 2 * 0.08 * 32 * 0.7)) < 0.01)
    }

    /// Показатель в кегле показателя (.sup на вебе: font-size 0.7em).
    private func exponent(_ source: String) throws -> MathBoxLayout {
        layouter.layout(try Math.parse(source), scale: 0.7, place: MathPlace(script: true))
    }

    /// Подъём показателя в готовом боксе: верх бокса — верх показателя (он выше основания), значит подъём — это верх
    /// бокса минус высота показателя над его базовой линией.
    private func raise(_ source: String, exponent up: String) throws -> CGFloat {
        let box = layouter.layout(try Math.parse(source))
        let caret = try #require(source.lastIndex(of: "^"))
        let base = layouter.layout(try Math.parse(String(source[..<caret])))
        // Иначе верх бокса — верх основания, и разность ниже была бы не подъёмом.
        #expect(box.ascent > base.ascent, "\(source): the exponent must top the box")
        return box.ascent - (try exponent(up)).ascent
    }

    @Test func exponentOverALetterOrABracketSitsAtTheWebHeight() throws {
        // На вебе .sup поднят на 0,62 своего кегля (0,7) ≈ 0,43 кегля основания над любой буквой, цифрой и скобкой
        // (решение Даши 06.12.2026: веб — образец). Поля шрифта над строчной «x» и над «)» показатель не поднимают.
        for source in ["x^2", "7^2", "(x+1)^2", "{x_1}^2"] {
            let raise = try raise(source, exponent: "2")
            #expect(abs(raise - 0.42 * 32) < 0.01 * 32, "\(source): raise \(raise / 32) em")
        }
    }

    @Test func exponentOverAFractionRootOrPowerRisesFromItsTop() throws {
        // Дробь, корень и вложенная степень выше букв: показатель встаёт от их верха (#54), а не на высоту буквенного.
        let three = try exponent("3")
        for (source, base) in [("\\frac{1}{2}^3", "\\frac{1}{2}"), ("\\sqrt{x}^3", "\\sqrt{x}")] {
            let expected = layouter.layout(try Math.parse(base)).ascent - 0.55 * three.ascent
            #expect(abs(try raise(source, exponent: "3") - expected) < 0.01, "\(source)")
        }
        for source in ["\\frac{1}{2}^3", "\\sqrt{x}^3", "{x^2}^3"] {
            let raise = try raise(source, exponent: "3")
            #expect(raise > 0.5 * 32, "\(source): raise \(raise / 32) em")
        }
    }

    @Test func bracketsAroundAFractionStretchAndCarryTheExponentAboveThem() throws {
        // \left(\frac{1}{2}\right)^3: скобки во всю высоту дроби, показатель — от их верха, как над самой дробью, а
        // не на высоте буквенного над «)» (#54, как на вебе).
        let three = try exponent("3")
        let fraction = layouter.layout(try Math.parse("\\frac{1}{2}"))
        let expected = fraction.ascent - 0.55 * three.ascent
        for source in ["\\left(\\frac{1}{2}\\right)^3", "\\left[\\frac{1}{2}\\right]^3", "{\\frac{1}{2}+1}^3"] {
            #expect(abs(try raise(source, exponent: "3") - expected) < 0.01, "\(source)")
        }
        // Две скобки по 0,34 кегля и поля по 0,05 — как на вебе.
        let group = layouter.layout(try Math.parse("\\left(\\frac{1}{2}\\right)"))
        #expect(abs(group.width - fraction.width - 2 * (0.34 + 0.05) * 32) < 0.01)
    }

    @Test func formulaDoesNotWrapInsideBracketsStretchedOverAFraction() throws {
        // Перенос после «−» внутри скобок оторвал бы «1)» от «(x/3» — группа переносится только целиком.
        let parts = MathPieces.split(try Math.parse("2\\left(\\frac{x}{3} - 1\\right) = 5 - x"))
        #expect(parts.map(\.count) == [7, 2, 1])
        // Без дроби внутри скобки — обычные знаки, и перенос внутри них возможен, как раньше.
        #expect(MathPieces.split(try Math.parse("2(x - 1) = 5")).count == 3)
        // Полуоткрытые промежутки: «(» первого не пара «)» второго — скобки не растягиваются, перенос после запятых возможен.
        #expect(MathPieces.split(try Math.parse("(\\frac{1}{2}, 1] \\text{ or } [2, 3)")).count == 3)
    }

    @Test func rootBarIgnoresAPlainExponentUnderItLikeTheWeb() throws {
        // #61, вариант «А» (решение Даши 07.12.2026): на вебе показатель из букв и цифр строку подкоренного выражения
        // не раздвигает (у .sup line-height 0) — черта \sqrt{x^2+y^2} на той же высоте, что у \sqrt{x+y}, и строки
        // текста с корнем идут ровно.
        func barTop(_ source: String) throws -> CGFloat {
            // Картинка режется по краске, а у корня выше всего черта: верх картинки над базовой линией — её верх.
            let picture = try #require(layouter.layout(try Math.parse(source)).picture(displayScale: 2, em: 32))
            return picture.height - picture.descent
        }
        let plain = try barTop("\\sqrt{x+y}")
        let squares = try barTop("\\sqrt{x^2+y^2}")
        // Допуск — пиксель экрана и округление краёв.
        #expect(squares <= plain + 0.03 * 32, "bar \(squares / 32) em, plain \(plain / 32) em")
        // «2» — под чертой, а не сквозь неё: между чертой и показателем пусто хотя бы на отступ подкоренного (0,1).
        let picture = try #require(
            layouter.layout(try Math.parse("\\sqrt{x^2+y^2}")).picture(displayScale: 2, em: 32))
        let ink = Ink(picture)
        // Правее знака корня (0,62 кегля и толщина штриха): там только черта и подкоренное выражение.
        let rows = ink.rows(Int(0.8 * 32 * 2)..<ink.width)
        var bar = try #require(rows.first)
        while rows.contains(bar + 1) { bar += 1 }
        let under = try #require(rows.first { $0 > bar })
        #expect(CGFloat(under - bar - 1) / 2 >= 0.1 * 32, "gap \(CGFloat(under - bar - 1) / 2 / 32) em")
    }

    @Test func exponentOverARootRisesFromItsBarAboveTheInnerOne() throws {
        // \sqrt{x^2}^3: внешняя степень — от верха корня, то есть от черты (#54), а черта не выше, чем у \sqrt{x}
        // (#61). «3» встаёт выше внутренней «2».
        let three = try exponent("3")
        let bar = layouter.layout(try Math.parse("\\sqrt{x}")).ascent
        let outer = try raise("\\sqrt{x^2}^3", exponent: "3")
        #expect(abs(outer - (bar - 0.55 * three.ascent)) < 0.01, "raise \(outer / 32) em")
        #expect(outer > (try raise("x^2", exponent: "2")) + 0.2 * 32)
    }

    @Test func longGroupInStretchedBracketsWrapsInsideThemLikeTheWeb() throws {
        // #62 (решение Даши 07.12.2026, «как на вебе»): группа в скобках, растянутых на высоту дроби, шире ячейки QC
        // (136 pt при «Крупнее», кегль 32) переносится внутри скобок после знаков, а не уменьшается целиком.
        let tree = try Math.parse("\\left(1+\\frac{1}{2}+\\frac{1}{3}+\\frac{1}{4}\\right)^2")
        let parts = MathPieces.Parts(tree, layouter: layouter)
        let plan = parts.plan(maxWidth: 136)
        #expect(plan.count == 1)
        #expect(plan.allSatisfy { $0.permille == 1000 }, "the type size must stay: \(plan.map(\.permille))")
        let box = parts.box(try #require(plan.first))
        #expect(box.width <= 136)
        // Несколько строк внутри: группа растёт вниз хотя бы на строку (1,15 кегля, как .fence на вебе), а базовая
        // линия остаётся у первой строки — верх не выше, чем у той же формулы в одну строку.
        let line = layouter.layout(tree)
        #expect(box.descent > line.descent + 1.15 * 32, "descent \(box.descent / 32) em")
        #expect(box.ascent <= line.ascent + 0.01)
        let picture = try #require(
            parts.pictures(maxWidth: 136) { parts.box($0).picture(displayScale: 2, em: 32) }?.first)
        #expect(picture.width <= 136)
        let ink = Ink(picture)
        // Скобки — на высоту всех строк: левая скобка от верха картинки до низа (выше неё — только хвост показателя).
        let bracket = ink.rows(0..<Int(0.34 * 32 * 2))
        #expect(CGFloat(try #require(bracket.last) - (try #require(bracket.first)) + 1) >= 0.9 * CGFloat(ink.height))
        // Показатель — у верха группы, а не у последней строки: правые столбцы — только он, и он целиком выше базовой
        // линии первой строки.
        let exponent = ink.rows((ink.width - Int(0.25 * 32 * 2))..<ink.width)
        #expect(exponent.first == 0)
        #expect(CGFloat(try #require(exponent.last)) < (picture.height - picture.descent) * 2)
    }

    @Test func stretchedGroupKeepsShrinkingWhenItsLineStillDoesNotFit() throws {
        // Длинная дробь — одна строка внутри скобок, и она шире колонки: остаётся уменьшение до колонки.
        let wide = MathPieces.Parts(try Math.parse("\\left(\\frac{123456789}{2}+1\\right)^2"), layouter: layouter)
        let step = try #require(wide.plan(maxWidth: 136).first)
        #expect(step.permille < 1000)
        #expect(wide.box(step).width <= 136)
        // Группа, что помещается, — одной строкой, как раньше.
        let source = "\\left(1+\\frac{1}{2}\\right)^2"
        let fits = MathPieces.Parts(try Math.parse(source), layouter: layouter)
        let one = fits.box(try #require(fits.plan(maxWidth: 136).first))
        #expect(abs(one.descent - layouter.layout(try Math.parse(source)).descent) < 0.01)
        // Группа уже колонки, а не помещаются её соседи «2» и «=»: часть уменьшается, как раньше, а не рвёт «(x/3 −»
        // от «1)» — как на вебе, где скобки переносят строки, только когда сами шире колонки.
        let product = try Math.parse("2\\left(\\frac{x}{3} - 1\\right) = 5 - x")
        let piece = layouter.row(MathPieces.split(product)[0], scale: 1)
        let first = try #require(MathPieces.Parts(product, layouter: layouter).plan(maxWidth: 136).first)
        #expect(first.permille == Int((136 / piece.width * 1000).rounded(.down)))
    }

    @Test func wrappedGroupLinesFollowTheCellAlignment() throws {
        // В величине QC (текст по центру) строки группы короче самой длинной — по центру между скобками, как
        // text-align ячейки на вебе; в задании и вариантах — с начала.
        let tree = try Math.parse("\\left(1+\\frac{1}{2}+\\frac{1}{3}+\\frac{1}{4}\\right)^2")
        func firstLineStart(_ align: CGFloat) throws -> Int {
            let parts = MathPieces.Parts(tree, layouter: layouter, align: align)
            let picture = try #require(
                parts.pictures(maxWidth: 136) { parts.box($0).picture(displayScale: 2, em: 32) }?.first)
            let ink = Ink(picture)
            // Первая строка «1 +» — самая короткая; полоса над её базовой линией ниже показателя, других строк там нет.
            let baseline = Int(((picture.height - picture.descent) * 2).rounded())
            // Левее 0,4 кегля — скобка с полем.
            return try #require(
                ink.columns((baseline - Int(0.5 * 32 * 2))..<(baseline - 2)).first { $0 >= Int(0.4 * 32 * 2) })
        }
        #expect(try firstLineStart(0.5) > (try firstLineStart(0)) + Int(0.5 * 32 * 2))
    }

    @Test func fractionalExponentSitsAboveTheBase() throws {
        let up = try exponent("\\frac{2}{3}")
        // Низ дробного показателя — над серединой строчных букв основания (27^{2/3}).
        #expect(try raise("27^{\\frac{2}{3}}", exponent: "\\frac{2}{3}") - up.descent >= 0.3 * 32 - 0.01)
        // Над дробью показатель поднимается выше, чем над буквой.
        let x = layouter.layout(try Math.parse("x"))
        let xCubed = layouter.layout(try Math.parse("x^3"))
        let fraction = layouter.layout(try Math.parse("\\frac{1}{2}"))
        let fractionCubed = layouter.layout(try Math.parse("\\frac{1}{2}^3"))
        #expect(xCubed.ascent > x.ascent)
        #expect(fractionCubed.ascent - fraction.ascent > xCubed.ascent - x.ascent)
    }

    @Test func letterInkIsMeasuredByGlyphOutlinesWithinTheFontLine() {
        // Черта корня (#61) и шаг строк в скобках (#62) стоят на краске букв. Не измерься она — запасной путь вернул бы
        // строку шрифта, и черта молча поднялась бы над показателем, как до #61: краска — строго внутри строки шрифта.
        for (name, leaf) in [
            ("2", MathNode.leaf("num", "2")), ("italic x", .leaf("id", "x")), ("italic f", .leaf("id", "f")),
        ] {
            let box = layouter.layout(leaf)
            #expect(box.inkAscent > 0 && box.inkAscent < box.ascent, "\(name): ink \(box.inkAscent / 32) em")
        }
        // Хвост курсивной «f» уходит под базовую линию, но не ниже строки шрифта.
        let f = layouter.layout(.leaf("id", "f"))
        #expect(f.inkDescent > 0 && f.inkDescent < f.descent, "f: ink below \(f.inkDescent / 32) em")
    }

    @MainActor @Test func deepFormulaLeavesNoEmptyBandAboveItsLine() throws {
        // Дробь и перенесённая группа в скобках уходят под базовую линию. Опущенная через baselineOffset картинка
        // оставляла над строкой всю свою высоту: в ячейке QC над группой стояла пустая полоса на её глубину (#62). Над
        // краской формулы — не больше пары точек, и ничего не рисуется над рамкой текста: строка держит верх формулы.
        // Снизу так же: место под линией держит знак резерва, а низ формулы дорисовывает MathTailRenderer — потеряйся
        // он, под краской осталась бы пустота на глубину формулы. Оба шрифта — Onest текста и Source Serif величин QC:
        // знак резерва под линией по-разному склеивается с ними.
        Fonts.register()
        let pad: CGFloat = 10
        for source in ["\\(\\frac{1}{2}\\)", "\\(\\left(1+\\frac{1}{2}+\\frac{1}{3}+\\frac{1}{4}\\right)^2\\)"] {
            for serif in [false, true] {
                let view = MathAwareText(text: source, role: \.opt, serif: serif).foregroundStyle(Color.black)
                    .gpDesignTokens().fixedSize().padding(pad)
                let renderer = ImageRenderer(content: view)
                renderer.scale = 2
                let image = try #require(renderer.cgImage)
                let ink = Ink(MathPicture(image: image, scale: 2, descent: 0))
                let rows = ink.rows(0..<ink.width)
                let top = CGFloat(try #require(rows.first)) / 2 - pad
                let bottom = CGFloat(ink.height - 1 - (try #require(rows.last))) / 2 - pad
                #expect(top >= 0 && top <= 3, "\(source), serif \(serif): ink starts \(top) pt below the text top")
                #expect(bottom >= 0 && bottom <= 3, "\(source), serif \(serif): ink ends \(bottom) pt above the bottom")
            }
        }
    }

    @Test func pictureIsCutToTheInkAndKeepsTheBaseline() throws {
        let em: CGFloat = 20 * 1.08
        let small = MathLayouter(em: em, minRule: 0.5)
        // Простая формула ниже строки текста роли qText (20 pt × 1,275): строка с ней не растёт.
        let flat = try #require(small.layout(try Math.parse("x = 3")).picture(displayScale: 2, em: em))
        #expect(flat.height < 20 * 1.275)
        #expect(abs(flat.descent) < em * 0.1)
        // Дробь уходит под базовую линию знаменателем и выше простой формулы.
        let fraction = try #require(
            small.layout(try Math.parse("\\frac{a+b}{c+d}")).picture(displayScale: 2, em: em))
        #expect(fraction.descent > em * 0.3)
        #expect(fraction.height > flat.height * 1.5)
        // Хвост курсивной «f» выходит за ширину буквы — картинка его не обрезает.
        let f = small.layout(try Math.parse("f"))
        #expect(try #require(f.picture(displayScale: 2, em: em)).width >= f.width)
    }

    @Test func textWithALineBreakKeepsEveryWordAndTallSubscriptsStayInsideTheBox() throws {
        let broken = layouter.layout(try Math.parse("\\text{is\nprime}"))
        let spaced = layouter.layout(try Math.parse("\\text{is prime}"))
        #expect(abs(broken.width - spaced.width) < 0.5)
        let x = layouter.layout(try Math.parse("x"))
        #expect(layouter.layout(try Math.parse("x_{\\frac{\\frac{\\frac{1}{2}}{3}}{4}}")).ascent > x.ascent)
    }

    @Test func voiceOverHearsWordsAndBrokenMarkupStaysAsTyped() {
        #expect(
            Math.spokenText("If \\(x^2 = 9\\) and \\(\\frac{x+1}{2} > 0\\), what is \\(x\\)?", english: true)
                == "If x squared equals 9 and fraction, numerator x plus 1, denominator 2, end fraction, "
                + "is greater than 0, what is x?")
        #expect(
            Math.spokenText("Корень: \\(\\sqrt[3]{8} = 2\\).", english: false)
                == "Корень: кубический корень из 8 равно 2.")
        #expect(Math.spokenText("If \\(x > 1, then", english: true) == "If \\(x > 1, then")
    }

    @Test func emphasisMayWrapAFormula() {
        let pieces = TrainingText.emphasisPieces("Корень: *\\(\\sqrt[3]{8} = 2\\)*, а *x*y — нет.")
        #expect(pieces.map(\.0) == ["Корень: ", "\\(\\sqrt[3]{8} = 2\\)", ", а *x*y — нет."])
        #expect(pieces.map(\.1) == [false, true, false])
    }

    @Test func verdictAndWhyNotShowFormulasAsThePlainLine() {
        let q = TrainingFixture.formulaChoice
        #expect(TrainingText.verdict(q, chosen: ["A"], english: true) == "Incorrect. The answer is B, 2√2.")
    }
}

/// Краска картинки формулы по пикселям: где что нарисовано — черта корня, скобка, показатель.
private struct Ink {
    let width: Int
    let height: Int
    private let alpha: [UInt8]

    init(_ picture: MathPicture) {
        let w = picture.image.width
        let h = picture.image.height
        // Перерисовка в свой буфер известного формата: у вырезанной картинки строки — с шагом исходной.
        var rgba = [UInt8](repeating: 0, count: w * h * 4)
        rgba.withUnsafeMutableBytes { bytes in
            let ctx = CGContext(
                data: bytes.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            ctx?.draw(picture.image, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
        width = w
        height = h
        alpha = stride(from: 3, to: rgba.count, by: 4).map { rgba[$0] }
    }

    /// Строки пикселей сверху вниз, где в этих столбцах есть краска.
    func rows(_ columns: Range<Int>) -> [Int] {
        (0..<height).filter { y in columns.contains { alpha[y * width + $0] > 0 } }
    }

    /// Столбцы слева направо, где в этих строках есть краска.
    func columns(_ rows: Range<Int>) -> [Int] {
        (0..<width).filter { x in rows.contains { alpha[$0 * width + x] > 0 } }
    }
}
