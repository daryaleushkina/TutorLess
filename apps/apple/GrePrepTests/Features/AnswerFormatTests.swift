import Foundation
import GPAPI
import Synchronization
import Testing

@testable import GrePrep

/// Проверка ответа новых типов — общие примеры сервера, веба, Android и Apple (`api/conformance/question-types.json`),
/// включая примеры только для правил (`ruleOnly`): округление половины от нуля, записи числа, «Несколько ответов» с N.
@Suite("Форма ответа: число, текст, несколько ответов")
struct AnswerFormatTests {
    @Test func gradesFollowTheSharedExamples() throws {
        let cases = try TrainingFixture.newTypeCases()
        #expect(cases.count >= 70)
        for c in cases {
            let grade = AnswerFormat.grade(c.question, c.answer)
            #expect(grade == .init(correct: c.correct, badAnswer: c.badAnswer), "\(c.name)")
            // Значение компонента туда и обратно не меняет годный ответ: так его хранят черновики и сессия.
            if !c.badAnswer, !c.answer.dontKnow {
                let value = AnswerFormat.decode(c.answer)
                let again = AnswerFormat.draftAnswer(c.question, value)
                #expect(AnswerFormat.grade(c.question, again).correct == c.correct, "\(c.name)")
            }
        }
    }

    @Test func completeAnswerNeedsAValidValue() throws {
        let number = try TrainingFixture.newType("number_exact")
        #expect(AnswerFormat.isComplete(number, AnswerFormat.draftAnswer(number, ["3,5"])))
        for unfinished in ["", "-", "3,5,", ".", "1e1"] {
            #expect(!AnswerFormat.isComplete(number, AnswerFormat.draftAnswer(number, [unfinished])), "\(unfinished)")
        }
        let fraction = try TrainingFixture.newType("fraction_reduced")
        #expect(AnswerFormat.isComplete(fraction, AnswerFormat.draftAnswer(fraction, ["-3", "6"])))
        #expect(!AnswerFormat.isComplete(fraction, AnswerFormat.draftAnswer(fraction, ["1", "0"])))
        #expect(!AnswerFormat.isComplete(fraction, AnswerFormat.draftAnswer(fraction, ["1", ""])))
        #expect(!AnswerFormat.isComplete(fraction, AnswerFormat.draftAnswer(fraction, ["1.5", "2"])))
        let sentence = try TrainingFixture.newType("sentence_correct")
        #expect(AnswerFormat.isComplete(sentence, AnswerFormat.draftAnswer(sentence, ["s1"])))
        #expect(!AnswerFormat.isComplete(sentence, AnswerFormat.draftAnswer(sentence, ["unknown"])))
        let all = try TrainingFixture.newType("multi_exact_set_in_any_order")
        #expect(!AnswerFormat.isComplete(all, AnswerFormat.draftAnswer(all, [])))
        #expect(AnswerFormat.isComplete(all, AnswerFormat.draftAnswer(all, ["A"])))
        let count = try TrainingFixture.newType("multi_count_exact_set_in_any_order")
        #expect(!AnswerFormat.isComplete(count, AnswerFormat.draftAnswer(count, ["A"])))
        #expect(AnswerFormat.isComplete(count, AnswerFormat.draftAnswer(count, ["B", "D"])))
        var dontKnow = AnswerFormat.draftAnswer(number, ["3.5"])
        dontKnow.dontKnow = true
        #expect(!AnswerFormat.isComplete(number, dontKnow))
        #expect(!AnswerFormat.isComplete(number, nil))
    }

    /// «Дальше» в «Проверке»: частичный выбор вариантов идёт дальше, неполные «Несколько ответов» и незаконченное
    /// число — «Пропустить», как `canAdvance` веба.
    @Test func checkModeAdvancesOnlyWithAnAnswerThatCounts() throws {
        let blanks = TrainingFixture.question("tc_three_blanks_correct_reordered")
        let partial = AnswerFormat.draftAnswer(blanks, [blanks.groups[0].options[0].id])
        #expect(AnswerFormat.canAdvance(blanks, partial, complete: false))
        #expect(!AnswerFormat.canAdvance(blanks, AnswerFormat.draftAnswer(blanks, []), complete: false))
        let count = try TrainingFixture.newType("multi_count_exact_set_in_any_order")
        #expect(!AnswerFormat.canAdvance(count, AnswerFormat.draftAnswer(count, ["A"]), complete: false))
        let number = try TrainingFixture.newType("number_exact")
        #expect(!AnswerFormat.canAdvance(number, AnswerFormat.draftAnswer(number, ["-"]), complete: false))
        #expect(AnswerFormat.canAdvance(number, AnswerFormat.draftAnswer(number, ["-"]), complete: true))
    }

    /// Лишний выбор при заданном числе ответов не принимается (решение Даши 15.12.2026), «все подходящие» — без
    /// предела; предложение заменяет прежнее; число вариантами не меняется.
    @Test func selectionRefusesAChoiceOverTheCount() throws {
        let count = try TrainingFixture.newType("multi_count_exact_set_in_any_order")
        #expect(AnswerFormat.select(count, ["A", "C"], "D") == (["A", "C"], true))
        #expect(AnswerFormat.select(count, ["A", "C"], "C") == (["A"], false))
        #expect(AnswerFormat.select(count, ["A"], "B") == (["A", "B"], false))
        var one = count
        one.selectCount = 1
        #expect(AnswerFormat.select(one, ["A"], "C") == (["C"], false))
        let all = try TrainingFixture.newType("multi_exact_set_in_any_order")
        let many = ["A", "B", "C", "D", "E", "F"]
        #expect(AnswerFormat.select(all, many, "G") == (many + ["G"], false))
        #expect(AnswerFormat.select(all, many, "A") == (Array(many.dropFirst()), false))
        let se = TrainingFixture.question("se_correct_reordered")
        #expect(AnswerFormat.select(se, ["A", "B"], "C").limit)
        #expect(!AnswerFormat.select(se, ["A", "B"], "Z").limit)
        let sentence = try TrainingFixture.newType("sentence_correct")
        #expect(AnswerFormat.select(sentence, ["s1"], "s2") == (["s2"], false))
        let number = try TrainingFixture.newType("number_exact")
        #expect(AnswerFormat.select(number, ["3"], "A") == (["3"], false))
    }

    /// Ошибки под полем (`numericInputError` веба): пустое поле и одинокий минус — ещё не ошибка.
    @Test func inputErrorsWhileTyping() {
        #expect(AnswerFormat.inputError(["-"], fraction: false) == nil)
        #expect(AnswerFormat.inputError(["-3,5"], fraction: false) == nil)
        #expect(AnswerFormat.inputError([".5"], fraction: false) == nil)
        #expect(AnswerFormat.inputError(["3,5."], fraction: false) == .invalid)
        #expect(AnswerFormat.inputError(["3-"], fraction: false) == .invalid)
        #expect(AnswerFormat.inputError(["٣"], fraction: false) == .invalid)
        #expect(AnswerFormat.inputError([String(repeating: "1", count: 129)], fraction: false) == .tooLong)
        #expect(AnswerFormat.inputError([String(repeating: "1", count: 128)], fraction: false) == nil)
        #expect(AnswerFormat.inputError(["1", "-00"], fraction: true) == .zero)
        #expect(AnswerFormat.inputError(["1,5", "2"], fraction: true) == .invalid)
        #expect(AnswerFormat.inputError(["", ""], fraction: true) == nil)
    }

    /// Ключ разбора — с тем же округлением, что при проверке; без годного ключа строки «Верный ответ» нет (#47).
    @Test func keyIsShownRoundedAndMissingKeyIsNotChecked() throws {
        let rounded = try TrainingFixture.newType("round_key_to_required_places")
        #expect(AnswerFormat.numericKey(rounded) == NumericAnswer(number: "0.88"))
        var negative = rounded
        negative.numericAnswer = NumericAnswer(number: "-0.004")
        #expect(AnswerFormat.numericKey(negative) == NumericAnswer(number: "0.00"))
        negative.numericEntry?.decimalPlaces = 0
        negative.numericAnswer = NumericAnswer(number: "-2.5")
        #expect(AnswerFormat.numericKey(negative) == NumericAnswer(number: "-3"))
        var fraction = try TrainingFixture.newType("fraction_reduced")
        #expect(AnswerFormat.numericKey(fraction) == NumericAnswer(numerator: "1", denominator: "2"))
        fraction.numericEntry?.decimalPlaces = 1
        #expect(AnswerFormat.numericKey(fraction) == NumericAnswer(numerator: "5", denominator: "10"))
        #expect(!AnswerFormat.keyMissing(fraction))
        fraction.numericAnswer = NumericAnswer(numerator: "1", denominator: "0")
        #expect(AnswerFormat.keyMissing(fraction))
        var broken = try TrainingFixture.newType("number_exact")
        broken.numericAnswer = nil
        #expect(AnswerFormat.keyMissing(broken))
        // Без ключа проверять нечем — как сервер и веб, верным такой ответ не засчитать; записать его всё равно можно.
        #expect(AnswerFormat.grade(broken, AnswerFormat.draftAnswer(broken, ["3.5"])) == .bad)
        #expect(AnswerFormat.isComplete(broken, AnswerFormat.draftAnswer(broken, ["3.5"])))
        // В мини-проверке теории ничего не сохраняется: вердикт называет только причину.
        #expect(
            TrainingText.verdict(broken, chosen: ["3.5"], english: false)
                == "Проверить не удалось: у\u{00A0}задания нет ключа")
        #expect(
            TrainingText.verdict(broken, chosen: ["3.5"], english: true)
                == "Couldn’t check: the question has no answer key")
        let keyed = try TrainingFixture.newType("number_exact")
        #expect(TrainingText.verdict(keyed, chosen: ["4"], english: false) == "Неверно.")
        #expect(TrainingText.verdict(keyed, chosen: ["3,5"], english: true) == "Correct.")
        #expect(!AnswerFormat.keyMissing(TrainingFixture.question("tc_one_blank_correct")))
    }

    /// Прокрутка к предложению, выбранному стрелкой: видно целиком — не трогать; иначе поле у края, сколько позволяет
    /// место (помещающееся предложение видно полностью); выше окна — началом; рамки другого вопроса не годятся, а запрос
    /// без рамок ждёт их.
    @Test func sentenceFramesScrollOnlyWhenNeeded() async {
        let frames = SentenceFrames()
        frames.place(paragraph: 0, at: CGPoint(x: 20, y: 100), question: "q")
        frames.record(
            [
                "top": CGRect(x: 0, y: 0, width: 300, height: 20), "low": CGRect(x: 0, y: 900, width: 300, height: 40),
                "tall": CGRect(x: 0, y: 300, width: 300, height: 900),
                "fits": CGRect(x: 0, y: 10, width: 300, height: 590),
            ], paragraph: 0, question: "q")
        frames.record(["lost": CGRect(x: 0, y: 0, width: 300, height: 20)], paragraph: 1, question: "q")
        #expect(frames.need("top", question: "q", margin: 24) == .unknown)
        frames.resize(600)
        #expect(frames.need("top", question: "q", margin: 24) == .visible)
        // Рамки считаются с отметкой выбранного (`markOutset` сверху и снизу).
        let outset = SentenceFrames.markOutset
        #expect(frames.need("low", question: "q", margin: 24) == .scroll(1040 + outset + 24 - 600))
        #expect(frames.need("tall", question: "q", margin: 24) == .scroll(400 - outset - 24))
        // 110…700 с отметкой в окне 600: поле сжимается до свободного места — предложение видно целиком.
        let room = (600 - (590 + 2 * outset)) / 2
        #expect(frames.need("fits", question: "q", margin: 24) == .scroll(110 - outset - room))
        #expect(frames.need("lost", question: "q", margin: 24) == .unknown)
        #expect(frames.need("top", question: "other", margin: 24) == .unknown)
        frames.scroll(to: 500)
        #expect(frames.need("top", question: "q", margin: 24) == .scroll(100 - outset - 24))
        // Строка в одном пункте от края: текст виден, но обводка отметки обрезалась бы — докрутить.
        frames.record(["edge": CGRect(x: 0, y: 401, width: 300, height: 20)], paragraph: 0, question: "q")
        #expect(frames.need("edge", question: "q", margin: 24) != .visible)
        #expect(frames.need("low", question: "q", margin: 24) == .visible)
        // Новый вопрос: рамки прошлого забыты; запрос до первых рамок ждёт их и прокручивает, когда они придут.
        let arrived = Mutex<CGFloat?>(nil)
        frames.whenReady { offset in arrived.withLock { $0 = offset } }
        #expect(frames.request("far", question: "next", margin: 24) == nil)
        #expect(frames.need("top", question: "next", margin: 24) == .unknown)
        frames.record(["far": CGRect(x: 0, y: 2000, width: 300, height: 20)], paragraph: 0, question: "next")
        frames.place(paragraph: 0, at: CGPoint(x: 0, y: 0), question: "next")
        await eventually { arrived.withLock { $0 } == 2020 + outset + 24 - 600 }
        // Смена вопроса: смещение прежней прокрутки к новому вопросу не относится — он открывается сверху.
        frames.scroll(to: 1800)
        #expect(frames.request("deep", question: "third", margin: 24) == nil)
        frames.place(paragraph: 0, at: .zero, question: "third")
        #expect(frames.need("deep", question: "third", margin: 24) == .unknown)
        arrived.withLock { $0 = nil }
        frames.record(["deep": CGRect(x: 0, y: 1900, width: 300, height: 20)], paragraph: 0, question: "third")
        await eventually { arrived.withLock { $0 } == 1920 + outset + 24 - 600 }
        // Выбор сменился, пока прокрутка ждала главного актора, — она не выполняется.
        arrived.withLock { $0 = nil }
        #expect(frames.request("late", question: "fourth", margin: 24) == nil)
        frames.place(paragraph: 0, at: .zero, question: "fourth")
        frames.record(["late": CGRect(x: 0, y: 3000, width: 300, height: 20)], paragraph: 0, question: "fourth")
        frames.cancel(unless: "another")
        await MainActor.run {}
        #expect(arrived.withLock { $0 } == nil)
    }

    @Test func decodeAndHasValue() throws {
        let fraction = try TrainingFixture.newType("fraction_reduced")
        let answer = AnswerFormat.draftAnswer(fraction, ["1", "2"])
        #expect(AnswerFormat.decode(answer) == ["1", "2"])
        #expect(AnswerFormat.hasValue(answer))
        #expect(!AnswerFormat.hasValue(AnswerFormat.draftAnswer(fraction, ["", ""])))
        #expect(!AnswerFormat.hasValue(nil))
        let sentence = try TrainingFixture.newType("sentence_correct")
        #expect(AnswerFormat.decode(AnswerFormat.draftAnswer(sentence, ["s2"])) == ["s2"])
    }
}

@Suite("Точное целое")
struct ExactIntegerTests {
    private func value(_ text: String) throws -> ExactInteger { try #require(ExactInteger(text)) }

    @Test func parsesAndPrintsAcrossLimbs() throws {
        for text in [
            "0", "7", "-7", "999999999", "1000000000", "-123456789012345678901234567890",
            "1" + String(repeating: "0", count: 130),
        ] {
            #expect(try value(text).description == text)
        }
        #expect(try value("-0").description == "0")
        #expect(try value("000123").description == "123")
        for bad in ["", "-", "+1", " 1", "1.0", "1e3", "٣", "--1"] { #expect(ExactInteger(bad) == nil, "\(bad)") }
        #expect(ExactInteger(-42).description == "-42")
        #expect(ExactInteger(Int.min).description == "-9223372036854775808")
        #expect(ExactInteger.tenToThe(0).description == "1")
        #expect(ExactInteger.tenToThe(20).description == "100000000000000000000")
    }

    @Test func arithmeticMatchesSchoolRules() throws {
        let big = try value("123456789123456789123456789")
        let other = try value("-987654321987654321")
        #expect((big + other).description == "123456788135802467135802468")
        #expect((other + big).description == "123456788135802467135802468")
        #expect((big - big).isZero)
        #expect((other - big).description == "-123456790111111111111111110")
        #expect((big * other).description == "-121932631356500531469135800347203169112635269")
        #expect((big * .zero).isZero)
        #expect((big * other * ExactInteger(-1)).description == "121932631356500531469135800347203169112635269")
        let divisor = other.magnitude
        let (q, r) = (big * divisor + ExactInteger(12345)).quotientAndRemainder(dividingBy: divisor)
        #expect(q == big && r.description == "12345")
        let (qn, rn) = (-(big * divisor) - ExactInteger(12345)).quotientAndRemainder(dividingBy: divisor)
        #expect(qn == -big && rn.description == "-12345")
        let (q2, r2) = try value("-7").quotientAndRemainder(dividingBy: try value("2"))
        #expect(q2.description == "-3" && r2.description == "-1")
        let (q3, r3) = try value("5").quotientAndRemainder(dividingBy: try value("123456789123"))
        #expect(q3.isZero && r3.description == "5")
        let (q4, r4) = try value("1000000000000000000").quotientAndRemainder(dividingBy: try value("1000000000"))
        #expect(q4.description == "1000000000" && r4.isZero)
    }

    @Test func orderIsSigned() throws {
        #expect(try value("-10") < value("-9"))
        #expect(try value("-1") < value("0"))
        #expect(try value("999999999") < value("1000000000"))
        #expect(!(try value("5") < value("5")))
        #expect(try value("-5").magnitude == value("5"))
        #expect(try value("-5").isNegative && !(try value("0").isNegative))
    }
}
