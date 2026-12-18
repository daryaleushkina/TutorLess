import Foundation
import Testing

@testable import GrePrep

/// Общие примеры трёх клиентов (`api/conformance/calculator.json`): веб, Android и Apple считают одинаково.
@Suite("Калькулятор ETS: общие примеры")
struct CalculatorEngineTests {
    private struct Sequence: Decodable {
        let keys: String?
        let press: [String]?
        var pressed: [String] { press ?? CalculatorEngineTests.keys(keys ?? "") }
        var name: String { keys ?? press?.joined(separator: " ") ?? "" }
    }
    private struct Display: Decodable {
        let keys: String?
        let press: [String]?
        let display: String
        var sequence: Sequence { Sequence(keys: keys, press: press) }
    }
    private struct ErrorCase: Decodable {
        let keys, error: String
    }
    private struct Answer: Decodable {
        let keys: String
        let answer: String?
    }
    private struct Announcement: Decodable {
        let keys: String
        let count: Int
    }
    private struct Examples: Decodable {
        let displays: [Display]
        let errors: [ErrorCase]
        let errorKeys: [String]
        let answers: [Answer]
        let announcements: [Announcement]
        let overflowKey: String
        let overflowCount: Int
    }

    private let examples: Examples

    init() throws {
        let url = try #require(Bundle(for: CalculatorBundle.self).url(forResource: "calculator", withExtension: "json"))
        examples = try JSONDecoder().decode(Examples.self, from: Data(contentsOf: url))
    }

    /// Строка разбирается на клавиши; M+, MR, MC, CE и C — пробелами вокруг: «5 M+ C».
    static func keys(_ expression: String) -> [String] {
        expression.split(separator: " ", omittingEmptySubsequences: false).flatMap { part -> [String] in
            ["M+", "MR", "MC", "CE", "C"].contains(String(part)) ? [String(part)] : part.map(String.init)
        }
    }

    private func calculate(_ keys: [String]) -> CalculatorEngine.State {
        keys.reduce(CalculatorEngine.State(), CalculatorEngine.press)
    }

    @Test func displaysMatchTheSharedExamples() {
        #expect(examples.displays.count > 50)
        for c in examples.displays {
            #expect(calculate(c.sequence.pressed).display == c.display, "\(c.sequence.name)")
        }
    }

    @Test func errorsClearOnlyWithC() {
        for c in examples.errors {
            let state = calculate(Self.keys(c.keys))
            #expect(state.error?.rawValue == c.error, "\(c.keys)")
            #expect(state.display.isEmpty, "\(c.keys): display")
            for key in examples.errorKeys {
                #expect(CalculatorEngine.press(state, key) == state, "\(c.keys): \(key) after the error")
            }
            let clear = CalculatorEngine.press(state, "C")
            #expect(clear.error == nil, "\(c.keys): C")
            #expect(CalculatorEngine.press(clear, "7").display == "7", "\(c.keys): 7 after C")
        }
    }

    @Test func transfersWhatTheDisplayShows() {
        for c in examples.answers { #expect(calculate(Self.keys(c.keys)).answer == c.answer, "\(c.keys)") }
    }

    @Test func announcesResultsAndErrorsOnly() {
        for c in examples.announcements {
            #expect(calculate(Self.keys(c.keys)).announcement == c.count, "\(c.keys)")
        }
    }

    /// Повторы через память возводят дробь в квадрат: знаменатель не растёт без предела, а дисплей тот же, что у точной
    /// дроби (0,9999999 в степени 1024 = 0,99989760…).
    @Test func repeatedSquaringThroughMemoryStaysFast() {
        var state = calculate(Self.keys("0.9999999"))
        for _ in 0..<10 {
            for key in ["MC", "M+", "×", "MR", "="] { state = CalculatorEngine.press(state, key) }
        }
        #expect(state.display == "0.9998976")
        #expect(state.value.map { $0.d.digitCount <= 120 } == true)
    }

    /// x × y ÷ y − x даёт ровно ноль и после округления больших дробей: следующий √ — ноль, а не ошибка, как у точной
    /// дроби веба.
    @Test func roundingResidueIsZero() {
        let state = calculate(Self.keys("3√√√ M+ ×0.2√÷0.2√− MR =√"))
        #expect(state.error == nil)
        #expect(state.display == "0")
    }

    @Test func expressionIsBounded() {
        let state = calculate(Array(repeating: examples.overflowKey, count: examples.overflowCount))
        #expect(state.error == .overflow)
    }
}

private final class CalculatorBundle: NSObject {}
