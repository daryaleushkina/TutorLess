import CoreText
import Foundation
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
