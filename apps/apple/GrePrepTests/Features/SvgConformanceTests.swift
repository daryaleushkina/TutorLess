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
    /// Что от схемы рисуется: число фигур и текст каждой подписи по порядку (так же это сводят веб и Android).
    private struct Draws: Decodable, Equatable {
        let shapes: Int
        let labels: [String]
    }
    private struct Document: Decodable {
        let name, svg: String
        let server, drawn: Bool
        let draws: Draws?
    }
    private struct Expected: Decodable {
        let path: String
        let stroke, fill, color: String?
        let width, size: Double?
        let dashed, bold: Bool?
    }
    private struct StyleCase: Decodable {
        let name, svg: String
        let expect: [Expected]
    }
    private struct Styles: Decodable {
        let description: String
        let cases: [StyleCase]
    }
    private struct Fixture: Decodable {
        let description: String
        let values: Values
        let documents: [Document]
        let styles: Styles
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

    /// От враждебной разметки (script, on*, href, use, foreignObject, style) остаются только фигуры и подписи белого
    /// списка: у рисуемой схемы сверяется, что именно рисуется.
    @Test("схема целиком: рисуется или вместо неё описание, и что от неё остаётся")
    func documents() throws {
        let documents = try Self.fixture().documents
        #expect(!documents.isEmpty)
        for document in documents {
            let diagram = TheoryDiagram.parse(document.svg)
            #expect((diagram != nil) == document.drawn, "\(document.name)")
            guard let diagram else { continue }
            var drawn = Draws(shapes: 0, labels: [])
            for mark in diagram.marks {
                switch mark {
                case .shape: drawn = Draws(shapes: drawn.shapes + 1, labels: drawn.labels)
                case let .label(label):
                    drawn = Draws(shapes: drawn.shapes, labels: drawn.labels + [label.runs.map(\.text).joined()])
                }
            }
            #expect(drawn == document.draws, "\(document.name)")
        }
    }

    private static func token(_ ink: TheoryDiagram.LabelStyle.Ink?) -> String {
        switch ink {
        case .text: "text"
        case .text2: "text-2"
        case .text3: "text-3"
        case .accent: "accent"
        case nil: "none"
        }
    }

    private static func token(_ fill: TheoryDiagram.ShapeStyle.Fill?) -> String {
        switch fill {
        case .surface3: "surface-3"
        case .accentSoft: "accent-soft"
        case .text: "text"
        case .accent: "accent"
        case nil: "none"
        }
    }

    /// Каскад как CSS веба: свои классы задают свои свойства, остальное — от родителя (text для tspan, группа для text и
    /// фигур). Оформление каждого элемента, сведённое к токенам темы, — как в случае.
    @Test("оформление по классам — каскад как CSS веба")
    func styles() throws {
        let cases = try Self.fixture().styles.cases
        #expect(!cases.isEmpty)
        for c in cases {
            let resolved = try #require(TheoryDiagram.styles(c.svg), "\(c.name): не разобралась")
            for e in c.expect {
                let at = "\(c.name) \(e.path)"
                switch resolved[e.path] {
                case let .shape(style)?:
                    #expect(Self.token(style.stroke) == e.stroke, "\(at): штрих")
                    if style.stroke != nil { #expect(Double(style.width ?? 0) == e.width, "\(at): толщина") }
                    #expect(style.dashed == e.dashed, "\(at): пунктир")
                    #expect(Self.token(style.fill) == e.fill, "\(at): заливка")
                case let .label(style)?:
                    #expect(
                        Double(style.small ? DiagramStyle.labelSmall : DiagramStyle.label) == e.size, "\(at): кегль")
                    #expect(Self.token(style.ink) == e.color, "\(at): цвет")
                    #expect(style.bold == e.bold, "\(at): жирность")
                case nil:
                    Issue.record("\(at): нет элемента")
                }
            }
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
