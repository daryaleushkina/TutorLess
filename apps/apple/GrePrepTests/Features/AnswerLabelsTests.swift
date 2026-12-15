import Foundation
import Testing

@testable import GrePrep

/// Общие примеры трёх клиентов (#46, #45): `api/conformance/answer-labels.json` — подписи, списки и единицы у числа.
@Suite("Подпись вариантов в разборе")
struct AnswerLabelsTests {
    private struct Label: Decodable { let name, text, ru, en: String }
    private struct Items: Decodable {
        let name: String
        let items: [String]
        let ru, en: String
    }
    private struct Units: Decodable {
        let name, value, ru, en: String
        let unitBefore, unitAfter: String?
    }
    private struct Examples: Decodable {
        let labels: [Label]
        let lists: [Items]
        let units: [Units]
    }

    private func examples() throws -> Examples {
        let url = try #require(Bundle(for: LabelsBundle.self).url(forResource: "answer-labels", withExtension: "json"))
        return try JSONDecoder().decode(Examples.self, from: Data(contentsOf: url))
    }

    @Test func labelsFollowTheSharedExamples() throws {
        let examples = try examples()
        for english in [false, true] {
            for c in examples.labels {
                #expect(AnswerLabels.label(c.text, english: english) == (english ? c.en : c.ru), "\(c.name)")
            }
            for c in examples.lists {
                #expect(AnswerLabels.list(c.items, english: english) == (english ? c.en : c.ru), "\(c.name)")
            }
        }
    }

    @Test func unitsFollowTheSharedExamples() throws {
        let units = try examples().units
        #expect(!units.isEmpty)
        for english in [false, true] {
            for c in units {
                let entry = NumericEntry(format: .number, unitBefore: c.unitBefore, unitAfter: c.unitAfter)
                #expect(
                    AnswerLabels.withUnits(c.value, entry: entry, english: english) == (english ? c.en : c.ru),
                    "\(c.name)")
            }
        }
        // У дроби единиц нет: сервер их там не принимает.
        let fraction = NumericEntry(format: .fraction, unitAfter: "meters")
        #expect(AnswerLabels.withUnits("1 / 2", entry: fraction, english: false) == "1 / 2")
    }
}

private final class LabelsBundle: NSObject {}
