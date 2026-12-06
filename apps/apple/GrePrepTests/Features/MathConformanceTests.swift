import Foundation
import Testing

@testable import GrePrep

/// Общие примеры формул (#23): сервер, веб, Android и Apple разбирают, пишут строкой и озвучивают одинаково —
/// `api/conformance/math.json`.
@Suite("Формулы: общие примеры")
struct MathConformanceTests {
    private struct Node: Decodable {
        let k: String
        let t: String?
        let c: [Node]?
        var math: MathNode { c.map { .box(k, $0.map(\.math)) } ?? .leaf(k, t ?? "") }
    }
    private struct Speech: Decodable { let en, ru: String }
    private struct Formula: Decodable {
        let name, source, plain: String
        let tree: Node
        let speech: Speech
    }
    private struct Invalid: Decodable { let name, source: String }
    private struct Piece: Decodable {
        let text: String?
        let math: String?
        var segment: MathSegment { math.map(MathSegment.math) ?? .text(text ?? "") }
    }
    private struct Sample: Decodable {
        let name, text: String
        let segments: [Piece]
        let plain: String
    }
    private struct InvalidText: Decodable { let name, text: String }
    private struct Examples: Decodable {
        let formulas: [Formula]
        let invalidFormulas: [Invalid]
        let texts: [Sample]
        let invalidTexts: [InvalidText]
    }

    private func examples() throws -> Examples {
        let url = try #require(Bundle(for: MathBundle.self).url(forResource: "math", withExtension: "json"))
        return try JSONDecoder().decode(Examples.self, from: Data(contentsOf: url))
    }

    @Test func formulasMatchTheSharedExamples() throws {
        let formulas = try examples().formulas
        #expect(formulas.count > 50)
        for c in formulas {
            let parsed = try Math.parse(c.source)
            #expect(parsed == c.tree.math, "\(c.name): tree")
            #expect(mathPlainOf(parsed) == c.plain, "\(c.name): plain")
            #expect(Math.treeSpeech(parsed, english: true) == c.speech.en, "\(c.name): speech en")
            #expect(Math.treeSpeech(parsed, english: false) == c.speech.ru, "\(c.name): speech ru")
        }
    }

    @Test func invalidFormulasAreRejected() throws {
        for c in try examples().invalidFormulas {
            #expect(throws: MathError.self, "\(c.name)") { try Math.parse(c.source) }
        }
    }

    @Test func textsSplitIntoSegments() throws {
        let examples = try examples()
        for c in examples.texts {
            #expect(try Math.segments(c.text) == c.segments.map(\.segment), "\(c.name)")
            #expect(Math.plainText(c.text) == c.plain, "\(c.name)")
        }
        for c in examples.invalidTexts {
            #expect(throws: MathError.self, "\(c.name)") { try Math.segments(c.text) }
        }
        #expect(Math.plainText("If \\(x > 1, then") == "If \\(x > 1, then")
    }
}

private final class MathBundle: NSObject {}
