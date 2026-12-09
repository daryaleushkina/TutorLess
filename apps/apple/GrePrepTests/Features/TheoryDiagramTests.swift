import CoreGraphics
import SwiftUI
import Testing

@testable import GrePrep

@Suite("Схемы теории: белый список SVG")
struct TheoryDiagramTests {
    private func svg(_ body: String, viewBox: String = "0 0 200 100") -> String {
        #"<svg viewBox="\#(viewBox)" xmlns="http://www.w3.org/2000/svg">\#(body)</svg>"#
    }

    private func shapes(_ diagram: TheoryDiagram?) -> [TheoryDiagram.Shape] {
        diagram?.marks.compactMap { if case let .shape(shape) = $0 { shape } else { nil } } ?? []
    }

    private func labels(_ diagram: TheoryDiagram?) -> [TheoryDiagram.Label] {
        diagram?.marks.compactMap { if case let .label(label) = $0 { label } else { nil } } ?? []
    }

    private func close(_ a: CGRect, _ b: CGRect, _ tolerance: CGFloat = 0.01) -> Bool {
        abs(a.minX - b.minX) < tolerance && abs(a.minY - b.minY) < tolerance && abs(a.width - b.width) < tolerance
            && abs(a.height - b.height) < tolerance
    }

    @Test("схема статьи стенда: треугольник, точка и подписи с нижним индексом")
    func standArticle() throws {
        let block = try #require(
            TheoryFixture.article("geometry").sections[0].blocks.first { $0.kind == "diagram" })
        let source = try #require(block.svg)
        let diagram = try #require(TheoryDiagram.parse(source))
        #expect(diagram.viewBox == CGRect(x: 0, y: 0, width: 200, height: 120))
        let figures = shapes(diagram)
        #expect(figures.count == 2)
        #expect(figures[0].style == .init(stroke: .text2, width: 2, fill: .surface3))
        #expect(figures[0].fillable)
        #expect(close(figures[0].path.cgPath.boundingBoxOfPath, CGRect(x: 20, y: 20, width: 160, height: 80)))
        #expect(figures[1].style == .init(fill: .text))
        #expect(close(figures[1].path.cgPath.boundingBoxOfPath, CGRect(x: 67, y: 17, width: 6, height: 6)))
        let texts = labels(diagram)
        #expect(texts.map { $0.runs.map(\.text).joined() } == ["50°", "60°", "x1"])
        let x = texts[2]
        #expect(x.anchor == .middle)
        #expect(x.origin == CGPoint(x: 72, y: 58))
        // Как CSS веба: индекс мельче, сдвинут вниз и цвета `label-small` (text-2), а жирность наследует от подписи.
        #expect(x.runs[1].shift == CGVector(dx: 0, dy: 4))
        #expect(x.runs[1].style == .init(ink: .text2, small: true, bold: true))
        #expect(x.runs[0].style == .init(ink: .accent, small: false, bold: true))
        #expect(texts[0].runs[0].style == .init(ink: .text2, small: true, bold: false))
    }

    /// Свод DESIGN.md, «Схема теории (R18)»: штрих по разрешённому оформлению; `muted` без `line` — толщина 2.
    @Test("штрих фигуры: цвет и толщина по классам — как свод")
    func strokeTable() {
        func stroke(_ classes: TheoryDiagram.Classes, fillable: Bool = true) -> String? {
            TheoryDiagramCanvas.stroke(TheoryDiagram.ShapeStyle().applying(classes), fillable: fillable)
                .map { "\($0.ink) \($0.width)" }
        }
        #expect(stroke(.line) == "text2 2.0")
        #expect(stroke(.muted) == "text3 2.0")
        #expect(stroke([.muted, .dashed]) == "text3 2.0")
        #expect(stroke([.muted, .thin]) == "text3 1.25")
        #expect(stroke([.line, .accent]) == "accent 2.5")
        #expect(stroke([.line, .accent, .bold]) == "accent 3.0")
        #expect(stroke([.line, .thin, .accent]) == "accent 1.25")
        #expect(stroke([.line, .muted]) == "text3 2.0")
        #expect(stroke(.area) == nil)
        #expect(stroke([.point, .accent]) == "accent 2.5")
        // Заливку линия не несёт: у неё нет площади — без штриха она рисуется основной линией, чтобы не пропасть.
        #expect(stroke(.area, fillable: false) == "text2 2.0")
        // Без штриха и заливки (договор не пропускает) — основной линией, чтобы фигура не пропала.
        #expect(stroke([]) == "text2 2.0")
    }

    @Test("незнакомое пропускается с поддеревом, лишние атрибуты не читаются")
    func whitelist() throws {
        let diagram = try #require(
            TheoryDiagram.parse(
                svg(
                    #"""
                    <script>alert(1)</script>
                    <foreignObject><text x="1" y="1">чужое</text></foreignObject>
                    <image href="https://example.com/x.png" width="10" height="10"/>
                    <rect x="10" y="10" width="20" height="20" fill="red" style="stroke:red" onclick="x()" class="line glow"/>
                    <text x="5" y="5" class="label">A<image/><b>жирный</b><tspan dx="2">B</tspan></text>
                    """#)))
        #expect(shapes(diagram).count == 1)
        #expect(shapes(diagram)[0].style == .init(stroke: .text2, width: 2))
        #expect(labels(diagram).map { $0.runs.map(\.text).joined() } == ["AB"])
    }

    @Test(
        "не схема: нет корня svg, нет viewBox, битый XML",
        arguments: [
            #"<g><line x1="0" y1="0" x2="1" y2="1"/></g>"#,
            #"<svg><line x1="0" y1="0" x2="1" y2="1"/></svg>"#,
            #"<svg viewBox="0 0 0 10"/>"#,
            #"<svg viewBox="0 0 10"/>"#,
            #"<svg viewBox="0 0 10 10"><line"#,
        ])
    func rejected(source: String) {
        #expect(TheoryDiagram.parse(source) == nil)
    }

    @Test("translate и rotate групп и фигур — по правилам SVG")
    func transforms() throws {
        let diagram = TheoryDiagram.parse(
            svg(
                #"""
                <g transform="translate(10, 5)"><g transform="translate(5)"><line x1="0" y1="0" x2="10" y2="0" class="line"/></g></g>
                <line x1="0" y1="0" x2="10" y2="0" transform="rotate(90)" class="line"/>
                <line x1="10" y1="0" x2="20" y2="0" transform="rotate(180 10 0)" class="line"/>
                <line x1="0" y1="0" x2="10" y2="0" transform="translate(50 50) rotate(90)" class="line"/>
                <line x1="0" y1="0" x2="10" y2="0" transform="scale(3) translate(1 1)" class="line"/>
                <line x1="0" y1="0" x2="10" y2="0" transform="translate(1 1) translate(1e1)" class="line"/>
                <text x="0" y="0" transform="rotate(-90 20 20)" class="label">y</text>
                """#))
        let boxes = shapes(diagram).map { $0.path.cgPath.boundingBoxOfPath }
        #expect(close(boxes[0], CGRect(x: 15, y: 5, width: 10, height: 0)))
        #expect(close(boxes[1], CGRect(x: 0, y: 0, width: 0, height: 10)))
        #expect(close(boxes[2], CGRect(x: 0, y: 0, width: 10, height: 0)))
        #expect(close(boxes[3], CGRect(x: 50, y: 50, width: 0, height: 10)))
        // transform не по грамматике сервера (scale, экспонента) не читается целиком, как на вебе: фигура — без него.
        #expect(close(boxes[4], CGRect(x: 0, y: 0, width: 10, height: 0)))
        #expect(close(boxes[5], CGRect(x: 0, y: 0, width: 10, height: 0)))
        let rotated = try #require(labels(diagram).first).transform
        let corner = CGPoint(x: 20, y: 20).applying(rotated)
        #expect(abs(corner.x - 20) < 0.01 && abs(corner.y - 20) < 0.01)
    }

    @Test("фигуры: прямоугольник со скруглением, круг, эллипс, ломаная и многоугольник")
    func primitives() {
        let diagram = TheoryDiagram.parse(
            svg(
                #"""
                <rect x="1" y="2" width="30" height="10" rx="40" class="line"/>
                <circle cx="50" cy="50" r="5" class="point"/>
                <ellipse cx="100" cy="50" rx="20" ry="10" class="area"/>
                <polyline points="0,0 10,10 20,0" class="line"/>
                <polygon points="0 0, 10 0, 5 8" class="area-accent"/>
                <circle cx="1" cy="1" r="0" class="point"/>
                <polyline points="5,5" class="line"/>
                <polyline points="0,0 10,10 20,0 30" class="line"/>
                <circle cx="1" cy="1" r="-2" class="point"/>
                <rect x="1e1" y="0" width="5" height="5" class="line"/>
                <path d="M0 0 L10 0 Z 5 5" class="line"/>
                """#))
        // Без пары, с отрицательным радиусом, с испорченным хвостом пути — не по грамматике сервера, не рисуется;
        // x="1e1" — как отсутствующий: прямоугольник от нуля.
        let figures = shapes(diagram)
        #expect(figures.count == 6)
        #expect(close(figures[0].path.cgPath.boundingBoxOfPath, CGRect(x: 1, y: 2, width: 30, height: 10)))
        #expect(close(figures[1].path.cgPath.boundingBoxOfPath, CGRect(x: 45, y: 45, width: 10, height: 10)))
        #expect(close(figures[2].path.cgPath.boundingBoxOfPath, CGRect(x: 80, y: 40, width: 40, height: 20)))
        #expect(close(figures[3].path.cgPath.boundingBoxOfPath, CGRect(x: 0, y: 0, width: 20, height: 10)))
        #expect(!figures[3].fillable)
        #expect(figures[4].fillable)
        #expect(figures[4].style == .init(fill: .accentSoft))
        #expect(close(figures[5].path.cgPath.boundingBoxOfPath, CGRect(x: 0, y: 0, width: 5, height: 5)))
    }

    @Test("путь: относительные команды, H/V, отражения S и T, неявный lineto после M")
    func pathCommands() throws {
        let path = try #require(
            PathData.path("m10 10 10 0 v10 h-10 z M0,0 C0,10 10,10 10,0 S20,-10 20,0 Q25,10 30,0 T40,0"))
        let box = path.cgPath.boundingBoxOfPath
        #expect(abs(box.minX) < 0.01 && abs(box.maxX - 40) < 0.01)
        #expect(abs(box.maxY - 20) < 0.01)
        #expect(PathData.path("") == nil)
        #expect(PathData.path("L10 10") == nil)
        // Числа после Z без команды — испорченный хвост: нарисовано то, что разобрано до него.
        let tail = try #require(PathData.path("M0 0 L10 0 Z 5 5"))
        #expect(close(tail.cgPath.boundingBoxOfPath, CGRect(x: 0, y: 0, width: 10, height: 0)))
    }

    @Test("дуги: полуокружность, слитные флаги, малые радиусы растут, нулевой радиус — прямая")
    func arcs() throws {
        let half = try #require(PathData.path("M0,50 A50,50 0 0,1 100,50"))
        #expect(close(half.cgPath.boundingBoxOfPath, CGRect(x: 0, y: 0, width: 100, height: 50), 0.5))
        let other = try #require(PathData.path("M0,50 A50,50 0 0 0 100,50"))
        #expect(close(other.cgPath.boundingBoxOfPath, CGRect(x: 0, y: 50, width: 100, height: 50), 0.5))
        // «a10 10 0 01 20 20»: флаги слитно — законная запись SVG.
        let compact = try #require(PathData.path("M0 0a10 10 0 0120 0"))
        #expect(abs(compact.cgPath.boundingBoxOfPath.width - 20) < 0.5)
        let grown = try #require(PathData.path("M0,0 A1,1 0 0,1 100,0"))
        #expect(close(grown.cgPath.boundingBoxOfPath, CGRect(x: 0, y: -50, width: 100, height: 50), 0.5))
        let flat = try #require(PathData.path("M0,0 A0,10 0 0,1 30,0"))
        #expect(close(flat.cgPath.boundingBoxOfPath, CGRect(x: 0, y: 0, width: 30, height: 0)))
        // Пересечение двух кругов — фигура из двух дуг, как на схемах Venn в статьях.
        let lens = try #require(PathData.path("M210,50 A100,100 0 0,1 210,210 A100,100 0 0,1 210,50 Z"))
        #expect(lens.cgPath.boundingBoxOfPath.minY > 49 && lens.cgPath.boundingBoxOfPath.maxY < 211)
    }

    @Test(
        "дуга с исчезающе малыми или огромными числами — отрезок, а не NaN и падение",
        arguments: [
            "M0 0 A1e-200 1e-200 0 0 1 10 10", "M0 0 A1e-200 5 0 0 1 10 10", "M0 0 A1e300 1e300 0 0 1 10 10",
            "M0 0 A5 5 1e300 0 1 10 10",
        ])
    func degenerateArcs(d: String) throws {
        let path = try #require(PathData.path(d))
        let box = path.cgPath.boundingBoxOfPath
        #expect(box.minX.isFinite && box.maxX.isFinite && box.minY.isFinite && box.maxY.isFinite)
        #expect(TheoryDiagram.parse(svg(#"<path d="\#(d)" class="line"/>"#)) != nil)
    }

    /// Сущности раскрывал бы сам XMLParser (в атрибутах — даже простые): сервер, веб и Android DOCTYPE не пропускают,
    /// и здесь он — не схема, а словесное описание. Взрыв сущностей не вешает разбор.
    @Test(
        "DOCTYPE и внутренние сущности — не схема, разбор не падает и не зависает", .timeLimit(.minutes(1)),
        arguments: ["сущность в атрибуте", "пустой DOCTYPE", "миллиард смешков", "квадратичный взрыв"])
    func doctype(kind: String) throws {
        let source = try #require(Self.doctypes[kind])
        #expect(TheoryDiagram.parse(source) == nil)
    }

    private static var doctypes: [String: String] {
        let root = #"<svg viewBox="0 0 10 10">"#
        // 10⁹ раз «lol» из полкилобайта разметки.
        let laughs = (1...9).map { level in
            let body = String(repeating: "&l\(level - 1);", count: 10)
            return #"<!ENTITY l\#(level) "\#(body)">"#
        }
        // Одна большая сущность и много ссылок на неё в атрибуте.
        let big = String(repeating: "x", count: 50_000)
        let references = String(repeating: "&a;", count: 100)
        return [
            "сущность в атрибуте":
                #"<!DOCTYPE svg [<!ENTITY a "line">]>\#(root)<rect class="&a;" width="1" height="1"/></svg>"#,
            "пустой DOCTYPE": #"<!DOCTYPE svg>\#(root)<rect class="line" width="1" height="1"/></svg>"#,
            "миллиард смешков":
                #"<!DOCTYPE svg [<!ENTITY l0 "lol">\#(laughs.joined())]>\#(root)<text x="1" y="1">&l9;</text>"#
                + #"<rect class="&l9;" width="1" height="1"/></svg>"#,
            "квадратичный взрыв":
                #"<!DOCTYPE svg [<!ENTITY a "\#(big)">]>\#(root)<rect class="\#(references)" width="1" height="1"/>"#
                + "</svg>",
        ]
    }

    /// Сервер не пропускает вложенность глубже 16 (клиенты веба и Android обходят дерево рекурсивно). Здесь разбор
    /// не рекурсивный: глубина не роняет его стеком и не вешает.
    @Test("вложенность глубже 16 — разбор не падает и не зависает", .timeLimit(.minutes(1)), arguments: [17, 100_000])
    func deepNesting(depth: Int) {
        let source = svg(
            String(repeating: "<g>", count: depth) + #"<rect class="line" width="1" height="1"/>"#
                + String(repeating: "</g>", count: depth))
        #expect(TheoryDiagram.parse(source)?.viewBox == CGRect(x: 0, y: 0, width: 200, height: 100))
    }

    @Test(
        "числа пути подряд (разбор после проверки грамматикой)",
        arguments: [
            ("-5-3", [-5, -3] as [CGFloat]), (".5.5", [0.5, 0.5]), ("1e-2,2E1", [0.01, 20]),
            ("10,20 30", [10, 20, 30]),
            ("1e", [1]), ("+4", [4]),
        ])
    func numbers(text: String, expected: [CGFloat]) {
        var scanner = NumberScanner(text)
        var numbers: [CGFloat] = []
        while let number = scanner.number() { numbers.append(number) }
        #expect(numbers.count == expected.count)
        for (value, wanted) in zip(numbers, expected) { #expect(abs(value - wanted) < 0.0001) }
    }

    @Test("подпись: пробелы как в SVG, сущности XML, якорь и базовая линия")
    func labelText() {
        let diagram = TheoryDiagram.parse(
            svg(
                #"""
                <text x="10" y="20" dx="2" dy="-1" text-anchor="end" dominant-baseline="central" class="label-small muted">
                  a  &lt;
                  b <tspan x="40" y="41" class="label">c</tspan>
                </text>
                <text x="1" y="1" text-anchor="middle" dominant-baseline="hanging">  </text>
                <text x="1" y="1" text-anchor="start" dominant-baseline="alphabetic"><tspan dy="3"></tspan>d</text>
                """#))
        let texts = labels(diagram)
        #expect(texts.count == 2)
        #expect(texts[0].runs.map(\.text) == ["a < b ", "c"])
        #expect(texts[0].origin == CGPoint(x: 12, y: 19))
        #expect(texts[0].anchor == .end)
        #expect(texts[0].baseline == .middle)
        // Вид — как CSS веба: `muted` после `label-small`; у tspan свой `label` перекрывает унаследованный цвет.
        #expect(texts[0].runs[0].style == .init(ink: .text3, small: true, bold: false))
        #expect(texts[0].runs[1].style == .init(ink: .text, small: false, bold: false))
        #expect(texts[0].runs[1].x == 40 && texts[0].runs[1].y == 41)
        #expect(texts[1].runs.map(\.text) == ["d"])
        #expect(texts[1].baseline == .alphabetic)
        #expect(
            TheoryDiagram.Classes(attribute: "line  thin\tdashed bold accent unknown") == [
                .line, .thin, .dashed, .bold, .accent,
            ])
    }
}
