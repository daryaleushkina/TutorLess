import Foundation
import Testing

@testable import GrePrep

/// Общие случаи схемы теории (`api/conformance/svg.json`): сервер пропускает при импорте ровно те значения, которые
/// рисуют веб, Android и Apple, а схему целиком клиент либо рисует, либо показывает её словесное описание.
@Suite("Схемы теории: общие случаи SVG")
struct SvgConformanceTests {
    private struct Cases: Decodable {
        let valid: [String]
        let invalid: [String]
    }
    private struct Values: Decodable {
        let number, size, points, path, transform, viewBox: Cases
    }
    private struct Document: Decodable {
        let name, svg: String
        let server, drawn: Bool
    }
    private struct Fixture: Decodable {
        let description: String
        let values: Values
        let documents: [Document]
    }

    private static func fixture() throws -> Fixture {
        let url = try #require(Bundle(for: SvgBundle.self).url(forResource: "svg", withExtension: "json"))
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }

    /// Вид значения → решение грамматики: рисуется ли атрибут с таким значением.
    private static var grammar: [(String, KeyPath<Values, Cases> & Sendable, (String) -> Bool)] {
        [
            ("number", \.number, { SvgValues.number($0) != nil }),
            ("size", \.size, { SvgValues.size($0) != nil }),
            ("points", \.points, { SvgValues.points($0) != nil }),
            ("path", \.path, { SvgValues.path($0) }),
            ("transform", \.transform, { SvgValues.transform($0) != nil }),
            ("viewBox", \.viewBox, { SvgValues.viewBox($0) != nil }),
        ]
    }

    @Test("каждое значение каждого вида: рисуется или нет — как решает сервер")
    func values() throws {
        let values = try Self.fixture().values
        for (kind, cases, accepts) in Self.grammar {
            let set = values[keyPath: cases]
            #expect(!set.valid.isEmpty && !set.invalid.isEmpty, "\(kind): пустой набор")
            for value in set.valid { #expect(accepts(value), "\(kind) «\(value)» — рисуется") }
            for value in set.invalid { #expect(!accepts(value), "\(kind) «\(value)» — не рисуется") }
        }
    }

    @Test("схема целиком: рисуется или вместо неё описание")
    func documents() throws {
        let documents = try Self.fixture().documents
        #expect(!documents.isEmpty)
        for document in documents {
            #expect((TheoryDiagram.parse(document.svg) != nil) == document.drawn, "\(document.name)")
        }
    }

    @Test("числа и пары — те же значения, что в записи")
    func parsedValues() throws {
        #expect(SvgValues.number("-.5") == -0.5)
        #expect(SvgValues.size("2.5") == 2.5)
        #expect(SvgValues.points("0 , 0 10 , 10") == [CGPoint(x: 0, y: 0), CGPoint(x: 10, y: 10)])
        #expect(SvgValues.viewBox("0 0 360 .5") == CGSize(width: 360, height: 0.5))
        let rotated = try #require(SvgValues.transform("rotate(-90, 8, 90)"))
        let pivot = CGPoint(x: 8, y: 90).applying(rotated)
        #expect(abs(pivot.x - 8) < 0.001 && abs(pivot.y - 90) < 0.001)
    }
}

private final class SvgBundle: NSObject {}
