import Foundation
import Testing

@testable import GrePrep

/// Общие примеры трёх клиентов (`api/conformance/figure-geometry.json`): веб, Android и Apple строят шкалу, подписи и
/// переносы рисунка Data Interpretation одинаково.
@Suite("Рисунки DI: общие примеры геометрии")
struct FigureGeometryTests {
    private struct ScaleCase: Decodable {
        let name: String
        let series: [[Double]]
        let ticks: [Double]
        let ratios: [[Double]]
    }
    private struct Bounds: Decodable {
        let name: String
        let values: [Double]
    }
    private struct Value: Decodable {
        let value: Double
        let text: String
    }
    private struct Units: Decodable {
        let text: String
        let units: Double
    }
    private struct Label: Decodable {
        let name, text: String
        let limit: Double?
        let lines: [String]
    }
    private struct Keep: Decodable {
        let text: String
        let `repeat`: Int
        let limit: Double?
    }
    private struct Positions: Decodable {
        let name: String
        let positions: [Double]
        let top, bottom, gap: Double
        let placed: [Double]
    }
    private struct Metrics: Decodable {
        let above, below, ascent, descent, marker, top, bottom, gap: Double
    }
    private struct LineCase: Decodable {
        let name: String
        let points, placed: [Double]
        let own: [[[Double]]]?
        let above, below, ascent, descent, marker, top, bottom, gap: Double?
    }
    private struct LineLabels: Decodable {
        let metrics: Metrics
        let cases: [LineCase]
    }
    private struct Valid: Decodable {
        let name: String
        let categories: [String]
        let series: [[Double]]
        let valid: Bool
    }
    private struct Examples: Decodable {
        let scale: [ScaleCase]
        let bounds: [Bounds]
        let values: [Value]
        let units: [Units]
        let labels: [Label]
        let keep: [Keep]
        let positions: [Positions]
        let lineLabels: LineLabels
        let valid: [Valid]
    }

    private let examples: Examples

    init() throws {
        let url = try #require(
            Bundle(for: FigureBundle.self).url(forResource: "figure-geometry", withExtension: "json"))
        examples = try JSONDecoder().decode(Examples.self, from: Data(contentsOf: url))
    }

    @Test func scalesMatchTheSharedExamples() {
        #expect(!examples.scale.isEmpty)
        for c in examples.scale {
            let scale = FigureGeometry.scale(c.series)
            #expect(scale.ticks.map(\.value) == c.ticks, "\(c.name): ticks")
            for pair in c.ratios {
                #expect(abs(scale.ratio(pair[0]) - pair[1]) < 1e-12, "\(c.name): ratio of \(pair[0])")
            }
            // Деление стоит там же, где значение его подписи.
            for tick in scale.ticks {
                let shown = Double(FigureGeometry.value(tick.value).replacingOccurrences(of: "−", with: "-"))
                #expect(shown.map(scale.ratio) == tick.ratio, "\(c.name): tick \(tick.value)")
            }
        }
    }

    @Test func scalesAreFiniteAndHoldZero() throws {
        for c in examples.bounds {
            let scale = FigureGeometry.scale([c.values])
            for value in c.values + [0] {
                #expect((0...1).contains(scale.ratio(value)), "\(c.name): \(value) on the axis")
            }
            #expect(scale.ticks.allSatisfy { $0.value.isFinite && $0.ratio.isFinite }, "\(c.name): finite ticks")
            let high = try #require(c.values.max())
            let low = try #require(c.values.min())
            #expect(scale.ratio(high) <= scale.ratio(low), "\(c.name): larger is higher")
        }
    }

    @Test func valuesAreWrittenAsInJavaScript() {
        for c in examples.values { #expect(FigureGeometry.value(c.value) == c.text, "\(c.value)") }
    }

    @Test func labelWidthsMatch() {
        for c in examples.units { #expect(FigureGeometry.labelUnits(c.text) == c.units, "\(c.text)") }
    }

    @Test func labelsWrapLikeTheWeb() {
        for c in examples.labels {
            let lines = FigureGeometry.label(c.text, limit: c.limit ?? FigureGeometry.labelLimit)
            #expect(lines == c.lines, "\(c.name)")
        }
    }

    @Test func wrappingKeepsTheWholeLabel() {
        for c in examples.keep {
            let label = String(repeating: c.text, count: c.repeat)
            let limit = c.limit ?? FigureGeometry.labelLimit
            let lines = FigureGeometry.label(label, limit: limit)
            #expect(lines.joined() == label, "\(c.text) × \(c.repeat)")
            #expect(lines.allSatisfy { FigureGeometry.labelUnits($0) <= limit }, "\(c.text) × \(c.repeat): width")
        }
    }

    @Test func pointLabelsSpreadApart() {
        for c in examples.positions {
            let placed = FigureGeometry.labelPositions(c.positions, top: c.top, bottom: c.bottom, gap: c.gap)
            #expect(placed == c.placed, "\(c.name)")
        }
    }

    @Test func lineLabelsKeepClearOfMarkers() {
        let base = examples.lineLabels.metrics
        for c in examples.lineLabels.cases {
            let metrics = FigureGeometry.LineLabelMetrics(
                above: c.above ?? base.above, below: c.below ?? base.below, ascent: c.ascent ?? base.ascent,
                descent: c.descent ?? base.descent, marker: c.marker ?? base.marker, top: c.top ?? base.top,
                bottom: c.bottom ?? base.bottom, gap: c.gap ?? base.gap)
            let own = (c.own ?? []).map { spans in spans.map { (start: $0[0], end: $0[1]) } }
            #expect(FigureGeometry.lineLabels(c.points, metrics, own: own) == c.placed, "\(c.name)")
        }
    }

    @Test func onlySaneDataIsDrawn() {
        for c in examples.valid {
            #expect(FigureGeometry.valid(categories: c.categories, series: c.series) == c.valid, "\(c.name)")
        }
        // NaN и бесконечность в JSON не записать: этот случай — только здесь.
        #expect(!FigureGeometry.valid(categories: ["A", "B", "C"], series: [[.nan, 0, .infinity]]))
    }
}

private final class FigureBundle: NSObject {}
