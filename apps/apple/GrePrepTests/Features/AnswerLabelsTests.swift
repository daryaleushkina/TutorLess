import Foundation
import Testing

@testable import GrePrep

/// Общие примеры трёх клиентов (#46): `api/conformance/answer-labels.json`. Единицы у числа Apple проверит
/// вместе с вводом числа (часть 3б).
@Suite("Подпись вариантов в разборе")
struct AnswerLabelsTests {
    private struct Label: Decodable { let name, text, ru, en: String }
    private struct Items: Decodable {
        let name: String
        let items: [String]
        let ru, en: String
    }
    private struct Examples: Decodable {
        let labels: [Label]
        let lists: [Items]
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
}

private final class LabelsBundle: NSObject {}
