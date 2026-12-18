import CoreText
import GPAPI
import SwiftUI

// Рисунок Data Interpretation (R12): столбцы, линии, таблица — как у веба (`apps/web/src/training/DataFigure.tsx`) и Android
// (`DataFigure.kt`), без библиотеки графиков. Геометрия и подписи — общие для трёх клиентов (`FigureGeometry`,
// `api/conformance/figure-geometry.json`). Ряды различаются не только цветом, но и формой маркера и пунктиром: цвет не
// единственный признак. Данные задания — на английском (язык задания), подписи интерфейса — на языке приложения. Описание
// задания — доступное имя графика: сам рисунок диктору не виден. Шире рамки — листается в своей рамке.

typealias DataFigure = Components.Schemas.DataFigure

/// Цвета, пунктир и маркеры рядов: цвета графики имеют ≥ 3 : 1 к поверхности в обеих темах; Quant остаётся первым (R12).
enum FigureSeriesStyle {
    private static let colors: [Color] = [Color(.quant), Color(.verbal), Color(.exam), Color(.words), Color(.essayInk)]
    /// Пунктир — в единицах рисунка, как у веба в px: сплошной, затем четыре вида для рядов 5–20.
    private static let dashes: [[CGFloat]] = [[], [6, 3], [2, 3], [8, 3, 2, 3], [1, 2]]
    static let markerShapes = 4
    /// Координаты символов рисунка, а не отступы интерфейса; треугольник и ромб на четверть крупнее круга той же
    /// площади, иначе выглядят мельче.
    static let markerRadius: CGFloat = 4
    static let markerPoint = markerRadius * 1.25
    /// Контур маркера — две толщины линии: половина его выходит за фигуру.
    static let markerExtent = markerPoint + GPSize.hairline
    static let lineWidth = GPSize.hairline * 2

    static func color(_ index: Int) -> Color { colors[index % colors.count] }

    static func stroke(_ index: Int) -> StrokeStyle {
        StrokeStyle(
            lineWidth: lineWidth, lineCap: .butt, lineJoin: .round,
            dash: dashes[min(index / markerShapes, dashes.count - 1)])
    }

    static func marker(_ index: Int, at center: CGPoint) -> Path {
        let (r, p) = (markerRadius, markerPoint)
        switch index % markerShapes {
        case 0: return Path(ellipseIn: CGRect(x: center.x - r, y: center.y - r, width: r * 2, height: r * 2))
        case 1: return Path(CGRect(x: center.x - r, y: center.y - r, width: r * 2, height: r * 2))
        case 2:
            return Path { path in
                path.move(to: CGPoint(x: center.x, y: center.y - p))
                path.addLine(to: CGPoint(x: center.x + p, y: center.y + r))
                path.addLine(to: CGPoint(x: center.x - p, y: center.y + r))
                path.closeSubpath()
            }
        default:
            return Path { path in
                path.move(to: CGPoint(x: center.x, y: center.y - p))
                path.addLine(to: CGPoint(x: center.x + p, y: center.y))
                path.addLine(to: CGPoint(x: center.x, y: center.y + p))
                path.addLine(to: CGPoint(x: center.x - p, y: center.y))
                path.closeSubpath()
            }
        }
    }

    /// Маркер: заливка цветом поверхности (линия под ним не видна), контур — сплошной цветом ряда.
    static func drawMarker(_ index: Int, at center: CGPoint, in context: inout GraphicsContext) {
        let path = marker(index, at: center)
        context.fill(path, with: .color(Color(.surface)))
        context.stroke(path, with: .color(color(index)), style: StrokeStyle(lineWidth: lineWidth, lineJoin: .round))
    }
}

/// Карточка рисунка: заголовок, подпись оси, легенда, сам рисунок и подпись оси X. Кривые данные — описание вместо
/// рисунка.
struct DataFigureView: View {
    let figure: DataFigure

    private var xLabel: String { FigureGeometry.jsTrim(figure.xLabel) }

    /// «Подпись оси · единица» без повторов (веб сравнивает без учёта регистра).
    private var axisLabel: String {
        var seen: [String] = []
        for label in [FigureGeometry.jsTrim(figure.yLabel), FigureGeometry.jsTrim(figure.unit)]
        where !label.isEmpty && !seen.contains(where: { $0.lowercased() == label.lowercased() }) {
            seen.append(label)
        }
        return seen.joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: GPSpace.s8) {
            Text(verbatim: figure.title).gpText(\.meta).fontWeight(.semibold).foregroundStyle(Color(.text2))
                .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            if FigureGeometry.valid(figure) {
                if !axisLabel.isEmpty {
                    Text(verbatim: axisLabel).gpText(\.caption).foregroundStyle(Color(.text3))
                        .fixedSize(horizontal: false, vertical: true)
                }
                if figure.kind != .table { FigureLegend(series: figure.series) }
                if figure.kind == .table {
                    FigureTable(figure: figure)
                } else {
                    FigureChartFrame(figure: figure)
                }
                if figure.kind != .table && !xLabel.isEmpty {
                    Text(verbatim: xLabel).gpText(\.caption).foregroundStyle(Color(.text3))
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity)
                }
            } else {
                Text("Не удалось построить рисунок. Данные приведены в описании ниже.").gpText(\.body)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("figure.unavailable")
                Text(verbatim: figure.description).gpText(\.body).fixedSize(horizontal: false, vertical: true)
            }
        }
        .foregroundStyle(Color(.text))
        .padding(.top, GPSpace.s16).padding(.horizontal, GPSpace.s14).padding(.bottom, GPSpace.s10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m))
        .overlay {
            RoundedRectangle(cornerRadius: GPRadius.m).strokeBorder(Color(.line), lineWidth: GPSize.hairline)
                .accessibilityHidden(true)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("figure")
    }
}

/// Легенда рядов: образец линии с маркером и название ряда.
private struct FigureLegend: View {
    let series: [Components.Schemas.DataSeries]

    var body: some View {
        FlowLayout(spacing: GPSpace.s16, lineSpacing: GPSpace.s8) {
            ForEach(Array(series.enumerated()), id: \.offset) { index, item in
                HStack(spacing: GPSpace.s6) {
                    Canvas { context, size in
                        var line = Path()
                        line.move(to: CGPoint(x: 0, y: size.height / 2))
                        line.addLine(to: CGPoint(x: size.width, y: size.height / 2))
                        context.stroke(
                            line, with: .color(FigureSeriesStyle.color(index)), style: FigureSeriesStyle.stroke(index))
                        FigureSeriesStyle.drawMarker(
                            index, at: CGPoint(x: size.width / 2, y: size.height / 2), in: &context)
                    }
                    .frame(width: GPSpace.s32, height: GPSpace.s16).accessibilityHidden(true)
                    Text(verbatim: item.label).gpText(\.caption).foregroundStyle(Color(.text2))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .accessibilityIdentifier("figure.legend")
    }
}

// MARK: Рамка.

/// Края рамки, за которыми ещё есть данные (#116), и сколько целых столбцов таблицы за каждым краем (#133).
struct FigureEdges: Equatable {
    var start = false
    var end = false
    var left = 0
    var right = 0

    /// Дробная прокрутка на экранах с масштабом не дотягивает до края на доли точки.
    static let slack: CGFloat = 1

    init() {}

    init(offset: CGFloat, content: CGFloat, container: CGFloat, column: CGFloat = 0, hidden: Int = 0) {
        start = offset > Self.slack
        end = content - container - offset > Self.slack
        guard column > 0, hidden > 0 else { return }
        left = min(hidden, max(0, Int((offset / column).rounded())))
        right = hidden - left
    }
}

/// Знак у края, за которым есть данные: полосы прокрутки на iPhone почти не видно, и столбец за краем легко не заметить
/// (#116). У графика — затухание к фону карточки (решение Даши 15.12.2026, без подписи «листается»), у таблицы — тень у
/// края (её решение после обзора интерфейса: край часто приходится на пустое поле ячейки, где затухание не видно, а
/// числа под ним бледнеют и читаются неверно). Знак лежит поверх окна рамки, а не листается с содержимым.
private struct EdgeCue: View {
    let shown: Bool
    let leading: Bool
    let table: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let color = table ? Color(.lineStrong) : Color(.surface)
        LinearGradient(
            colors: [color, color.opacity(0)], startPoint: leading ? .leading : .trailing,
            endPoint: leading ? .trailing : .leading
        )
        .frame(width: table ? GPSpace.s12 : GPSpace.s24)
        .opacity(shown ? 1 : 0)
        .animation(reduceMotion ? nil : GPMotion.easeOut(duration: GPMotion.press), value: shown)
        .allowsHitTesting(false).accessibilityHidden(true)
    }
}

/// Рамка, листающаяся с клавиатуры (iPad и Mac): с фокусом ← и → двигают её, а не листают вопросы; рамка фокуса —
/// видимая, как у веба (role=region, tabindex). Без переполнения рамка в фокус не попадает.
private struct FigureKeyboardScroll: ViewModifier {
    let enabled: Bool
    let move: (Int) -> Void
    @FocusState private var focused: Bool
    @Environment(\.figureFocus) private var figureFocus

    func body(content: Content) -> some View {
        content
            .focusable(enabled).focused($focused).focusEffectDisabled()
            .onChange(of: focused) { _, focused in figureFocus?.focused = focused }
            .onDisappear { if focused { figureFocus?.focused = false } }
            .overlay {
                RoundedRectangle(cornerRadius: GPRadius.s / 2)
                    .strokeBorder(focused ? Color(.focus) : .clear, lineWidth: GPSize.hairline * 2)
                    .allowsHitTesting(false).accessibilityHidden(true)
            }
            .onKeyPress(keys: [.leftArrow, .rightArrow], phases: [.down, .repeat]) { press in
                guard enabled, press.modifiers.isEmpty else { return .ignored }
                move(press.key == .leftArrow ? -1 : 1)
                return .handled
            }
    }
}

// MARK: График.

/// Геометрия графика в точках: та же, что у веба (DataFigure.tsx, Chart), с размером шрифта подписи.
struct ChartGeometry {
    // Множители — в размере шрифта подписи (роль caption, с «Крупнее» и Dynamic Type), как у веба: это геометрия
    // рисунка, а не новые размеры интерфейса.
    static let glyphEm: CGFloat = 0.62
    /// Подписи значений — полужирные моноширинные цифры Onest: 0,673 em на знак (замер веба), шире обычной буквы.
    static let valueGlyphEm: CGFloat = 0.68
    static let cellPaddingEm: CGFloat = 1.25
    static let minCellEm: CGFloat = 3.1
    static let rightPaddingEm: CGFloat = 1.25
    static let plotHeightEm: CGFloat = 14
    static let seriesHeightEm: CGFloat = 1.7
    static let topPaddingEm: CGFloat = 2.15
    static let categoryOffsetEm: CGFloat = 3.2
    static let labelLineEm: CGFloat = 1.45
    static let valueAboveEm: CGFloat = 0.8
    static let valueBelowEm: CGFloat = 1.4
    static let textBaselineEm: CGFloat = 0.3
    static let tickGapEm: CGFloat = 0.62
    static let labelTopEm: CGFloat = 1.1
    /// Подпись значения от базовой линии: цифры Onest 600 поднимаются на 0,716 em и опускаются на 0,01 em (замер веба);
    /// ореол учитывается отдельно.
    static let valueAscentEm: CGFloat = 0.72
    static let valueDescentEm: CGFloat = 0.02
    /// Подпись под точкой линии — зеркально подписи над ней: от маркера до цифр тот же просвет.
    static let lineBelowEm = valueAboveEm + valueAscentEm
    /// Ореол цвета фона под подписью значения выходит за глиф на три толщины линии; линия ряда — две толщины.
    static let valueHalo = GPSize.hairline * 3
    static let lineHalf = GPSize.hairline
    /// Своя линия заметно доходит до маркера: за его краем видны хотя бы 4 pt; дальше она может пройти под уголком
    /// подписи, как любая чужая линия.
    static let ownLineReach = FigureSeriesStyle.markerExtent + GPSpace.s4

    struct Point {
        let x, y, label: CGFloat
    }

    let fontSize: CGFloat
    let scale: FigureGeometry.Scale
    let labels: [[String]]
    let tickTexts: [String]
    let valueTexts: [[String]]
    let valueWidth, left, right, width, plotHeight, top, categoryY, labelGap, height: CGFloat
    let stride: CGFloat
    let points: [[Point]]

    init(figure: DataFigure, frameWidth: CGFloat, fontSize: CGFloat) {
        self.fontSize = fontSize
        let scale = FigureGeometry.scale(figure.series.map(\.values))
        self.scale = scale
        let labels = figure.categories.map { FigureGeometry.label($0) }
        self.labels = labels
        tickTexts = scale.ticks.map { FigureGeometry.value($0.value) }
        let valueTexts = figure.series.map { $0.values.map(FigureGeometry.value) }
        self.valueTexts = valueTexts
        func textWidth(_ text: String) -> CGFloat { CGFloat(FigureGeometry.labelUnits(text)) * fontSize * Self.glyphEm }
        func valueText(_ text: String) -> CGFloat {
            CGFloat(FigureGeometry.labelUnits(text)) * fontSize * Self.valueGlyphEm
        }
        let padding = fontSize * Self.cellPaddingEm
        let valueWidth = max(
            fontSize * Self.minCellEm, valueTexts.flatMap { $0 }.map { valueText($0) + padding }.max() ?? 0)
        self.valueWidth = valueWidth
        let labelWidth = labels.flatMap { $0 }.map { textWidth($0) + padding }.max() ?? 0
        let values = figure.kind == .bar ? valueWidth * CGFloat(figure.series.count) : valueWidth
        let step = max(labelWidth, values)
        let left = max(fontSize * Self.minCellEm, tickTexts.map { textWidth($0) + padding }.max() ?? 0)
        self.left = left
        let count = CGFloat(figure.categories.count)
        // Рисунок листается, только когда за краем данные: если хватает ужать правое поле и половину воздуха вокруг
        // подписей категорий (их ширина и так с запасом), он встаёт в рамку — иначе листался бы ради пустоты, с
        // затуханием поверх последнего столбца (обзор интерфейса веба). Место под числа не ужимается: длинные числа с
        // ореолом сошлись бы.
        let content = left + count * step
        let fits = left + count * max(labelWidth - padding / 2, values) <= frameWidth
        let right =
            fits
            ? max(0, min(fontSize * Self.rightPaddingEm, frameWidth - content)) : fontSize * Self.rightPaddingEm
        self.right = right
        let width = fits ? frameWidth : content + right
        self.width = width
        let stride = (width - left - right) / count
        self.stride = stride
        let plotHeight = fontSize * max(Self.plotHeightEm, CGFloat(figure.series.count) * Self.seriesHeightEm)
        self.plotHeight = plotHeight
        let top = fontSize * Self.topPaddingEm
        self.top = top
        let categoryY = top + plotHeight + fontSize * Self.categoryOffsetEm
        self.categoryY = categoryY
        let labelGap = fontSize * Self.labelLineEm
        self.labelGap = labelGap
        height = categoryY + CGFloat(labels.map(\.count).max() ?? 0) * labelGap
        func y(_ value: Double) -> CGFloat { top + CGFloat(scale.ratio(value)) * plotHeight }
        func x(_ category: Int) -> CGFloat { left + stride * (CGFloat(category) + 0.5) }
        let metrics = FigureGeometry.LineLabelMetrics(
            above: Double(fontSize * Self.valueAboveEm), below: Double(fontSize * Self.lineBelowEm),
            ascent: Double(fontSize * Self.valueAscentEm + Self.valueHalo),
            descent: Double(fontSize * Self.valueDescentEm + Self.valueHalo),
            marker: Double(FigureSeriesStyle.markerExtent), top: Double(fontSize * Self.labelTopEm),
            bottom: Double(top + plotHeight - fontSize * Self.tickGapEm), gap: Double(labelGap))
        // Своя линия у маркера: по вертикали — куда отрезки к соседним категориям доходят у точки (не дальше полуширины
        // подписи с ореолом), чтобы ореол не оторвал линию от маркера (решение Даши 15.12.2026).
        func ownLine(_ values: [Double], _ texts: [String], _ category: Int) -> [FigureSpan] {
            let reach = min(stride, Self.ownLineReach, valueText(texts[category]) / 2 + Self.valueHalo) / stride
            let from = y(values[category])
            return [category - 1, category + 1].filter { values.indices.contains($0) }.map { neighbour in
                let to = from + (y(values[neighbour]) - from) * reach
                return (Double(min(from, to) - Self.lineHalf), Double(max(from, to) + Self.lineHalf))
            }
        }
        let lineLabels: [[Double]] =
            figure.kind == .line
            ? figure.categories.indices.map { category in
                FigureGeometry.lineLabels(
                    figure.series.map { Double(y($0.values[category])) }, metrics,
                    own: figure.series.indices.map { ownLine(figure.series[$0].values, valueTexts[$0], category) })
            } : []
        // Точка значения: у линии — центр категории, у столбцов — свой столбец в группе; подпись — над точкой или под ней.
        let seriesCount = CGFloat(figure.series.count)
        points = figure.series.enumerated().map { index, series in
            series.values.enumerated().map { category, value in
                let pointX =
                    figure.kind == .line
                    ? x(category) : x(category) + (CGFloat(index) - (seriesCount - 1) / 2) * valueWidth
                let pointY = y(value)
                let label =
                    figure.kind == .line
                    ? CGFloat(lineLabels[category][index])
                    : pointY + fontSize * (value < 0 ? Self.valueBelowEm : -Self.valueAboveEm)
                return Point(x: pointX, y: pointY, label: label)
            }
        }
    }

    func x(_ category: Int) -> CGFloat { left + stride * (CGFloat(category) + 0.5) }
    func y(_ value: Double) -> CGFloat { top + CGFloat(scale.ratio(value)) * plotHeight }
}

/// Рамка графика: шире рамки — листается сама; описание задания — доступное имя графика. Геометрия зависит от данных,
/// ширины и шрифта и считается здесь — один раз на замер; сдвиг прокрутки живёт ниже (`FigureChartScroll`) и её не
/// пересчитывает (обзор: точная арифметика шкалы на каждом шаге прокрутки).
private struct FigureChartFrame: View {
    let figure: DataFigure
    @Environment(\.gpType) private var type
    @Environment(\.textScale) private var textScale
    @ScaledMetric(relativeTo: .caption) private var captionScale: CGFloat = 1
    @State private var frameWidth: CGFloat = 0

    private var fontSize: CGFloat { type.caption.size * textScale * captionScale }

    var body: some View {
        FigureChartScroll(
            figure: figure,
            geometry: frameWidth > 0 ? ChartGeometry(figure: figure, frameWidth: frameWidth, fontSize: fontSize) : nil,
            frameWidth: frameWidth
        )
        .onGeometryChange(for: CGFloat.self, of: \.size.width) { frameWidth = $0 }
    }
}

/// Прокрутка графика: сдвиг, края с данными и стрелки с клавиатуры. Сам рисунок при прокрутке не перерисовывается.
private struct FigureChartScroll: View {
    let figure: DataFigure
    let geometry: ChartGeometry?
    let frameWidth: CGFloat
    @State private var position = ScrollPosition(edge: .leading)
    @State private var offset: CGFloat = 0

    var body: some View {
        let overflow = (geometry?.width ?? 0) > frameWidth + FigureEdges.slack
        // Края — из сдвига и замеров, с первого кадра, а не после первой прокрутки.
        let edges = FigureEdges(offset: offset, content: geometry?.width ?? 0, container: frameWidth)
        ScrollView(.horizontal) {
            if let geometry {
                FigureChartCanvas(figure: figure, geometry: geometry).equatable()
                    .frame(width: geometry.width, height: geometry.height)
            }
        }
        .scrollIndicators(.never).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .scrollPosition($position)
        .onScrollGeometryChange(for: CGFloat.self, of: \.contentOffset.x) { _, x in offset = x }
        .overlay(alignment: .leading) { EdgeCue(shown: edges.start, leading: true, table: false) }
        .overlay(alignment: .trailing) { EdgeCue(shown: edges.end, leading: false, table: false) }
        .clipShape(RoundedRectangle(cornerRadius: GPRadius.s / 2))
        .modifier(
            FigureKeyboardScroll(enabled: overflow) { direction in
                let limit = max(0, (geometry?.width ?? 0) - frameWidth)
                position.scrollTo(x: min(limit, max(0, offset + CGFloat(direction) * GPSpace.s40)))
            }
        )
        .excludedFromSwipe()
        // Сам график диктору не виден: данные задания — в его описании (доступное имя), как aria-label у веба. Подсказки
        // «можно листать» нет: изображение диктор не листает, всё и так в описании (обзор интерфейса).
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: figure.description))
        .accessibilityAddTraits(.isImage)
        .accessibilityIdentifier("figure.scroll")
    }
}

/// Сам график: сетка, ряды, маркеры, подписи значений с ореолом и подписи категорий. Сравнивается по данным и размерам:
/// геометрия однозначно следует из них, а её замыкание шкалы сравнить нельзя.
private struct FigureChartCanvas: View, Equatable {
    let figure: DataFigure
    let geometry: ChartGeometry

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.figure == rhs.figure && lhs.geometry.width == rhs.geometry.width
            && lhs.geometry.height == rhs.geometry.height && lhs.geometry.fontSize == rhs.geometry.fontSize
    }

    @Environment(\.gpType) private var type
    @Environment(\.textScale) private var textScale

    var body: some View {
        // Значения окружения — до отрисовки: замыкание Canvas не на главном акторе.
        let g = geometry
        let style = type.caption
        let scale = textScale
        let kind = figure.kind
        return Canvas { context, _ in
            let tracking = style.tracking * style.size * scale
            func text(_ string: String, semibold: Bool = false, color: Color) -> GraphicsContext.ResolvedText {
                var view = Text(verbatim: string).font(.gp(style, scale: scale)).tracking(tracking)
                if semibold { view = view.fontWeight(.semibold).monospacedDigit() }
                return context.resolve(view.foregroundStyle(color))
            }
            /// Текст по базовой линии: x — по anchor (0 — начало, 0,5 — середина, 1 — конец).
            func draw(_ resolved: GraphicsContext.ResolvedText, x: CGFloat, baseline: CGFloat, anchor: CGFloat) {
                let size = resolved.measure(in: CGSize(width: CGFloat.infinity, height: CGFloat.infinity))
                let ascent = resolved.firstBaseline(in: size)
                let origin = CGPoint(x: x - size.width * anchor, y: baseline - ascent)
                context.draw(resolved, in: CGRect(origin: origin, size: size))
            }
            let plotRight = g.width - g.right
            let hairline = StrokeStyle(lineWidth: GPSize.hairline)
            for (index, tick) in g.scale.ticks.enumerated() {
                let y = g.top + CGFloat(tick.ratio) * g.plotHeight
                var line = Path()
                line.move(to: CGPoint(x: g.left, y: y))
                line.addLine(to: CGPoint(x: plotRight, y: y))
                context.stroke(line, with: .color(Color(.line)), style: hairline)
                draw(
                    text(g.tickTexts[index], color: Color(.text3)), x: g.left - g.fontSize * ChartGeometry.tickGapEm,
                    baseline: y + g.fontSize * ChartGeometry.textBaselineEm, anchor: 1)
            }
            let zero = g.y(0)
            var zeroLine = Path()
            zeroLine.move(to: CGPoint(x: g.left, y: zero))
            zeroLine.addLine(to: CGPoint(x: plotRight, y: zero))
            context.stroke(zeroLine, with: .color(Color(.lineStrong)), style: hairline)
            for (index, points) in g.points.enumerated() {
                let color = FigureSeriesStyle.color(index)
                if kind == .line {
                    var line = Path()
                    line.addLines(points.map { CGPoint(x: $0.x, y: $0.y) })
                    context.stroke(line, with: .color(color), style: FigureSeriesStyle.stroke(index))
                }
                for point in points {
                    if kind == .bar {
                        let rect = CGRect(
                            x: point.x - g.valueWidth / 3, y: min(zero, point.y), width: g.valueWidth * 2 / 3,
                            height: abs(zero - point.y))
                        context.fill(Path(roundedRect: rect, cornerRadius: GPRadius.s / 3), with: .color(color))
                    } else {
                        // Выносная линия кончается у края подписи: над точкой — под текстом, под точкой — над ним, на том
                        // же расстоянии от точки, что у подписи сверху.
                        let end =
                            point.label < point.y
                            ? point.label + g.fontSize * ChartGeometry.textBaselineEm
                            : point.label - g.fontSize * (ChartGeometry.valueAscentEm + ChartGeometry.textBaselineEm)
                        var connector = Path()
                        connector.move(to: CGPoint(x: point.x, y: point.y))
                        connector.addLine(to: CGPoint(x: point.x, y: end))
                        context.stroke(connector, with: .color(Color(.lineStrong)), style: hairline)
                    }
                    FigureSeriesStyle.drawMarker(index, at: CGPoint(x: point.x, y: point.y), in: &context)
                }
            }
            // Подписи значений — поверх всех рядов и с ореолом цвета фона: чужая линия, проходящая под числом, его не режет.
            let halo = ChartGeometry.valueHalo
            let around = (0..<12).map { step -> CGSize in
                let angle = Double(step) * .pi / 6
                return CGSize(width: cos(angle) * halo, height: sin(angle) * halo)
            }
            for (index, points) in g.points.enumerated() {
                for (category, point) in points.enumerated() {
                    let value = g.valueTexts[index][category]
                    let back = text(value, semibold: true, color: Color(.surface))
                    for shift in around + around.map({ CGSize(width: $0.width / 2, height: $0.height / 2) }) {
                        draw(back, x: point.x + shift.width, baseline: point.label + shift.height, anchor: 0.5)
                    }
                    let front = text(value, semibold: true, color: Color(.text2))
                    draw(front, x: point.x, baseline: point.label, anchor: 0.5)
                }
            }
            for (category, lines) in g.labels.enumerated() {
                for (line, label) in lines.enumerated() {
                    draw(
                        text(label, color: Color(.text3)), x: g.x(category),
                        baseline: g.categoryY + CGFloat(line) * g.labelGap, anchor: 0.5)
                }
            }
        }
        .environment(\.layoutDirection, .leftToRight)
        .accessibilityHidden(true)
    }
}

// MARK: Таблица.

/// Ширины таблицы по варианту C (#133, решение Даши 16.12.2026, как GOV.UK и ONS): закреплённый первый столбец и
/// столбцы данных; не помещается — все столбцы данных одной ширины, при которой рядом с закреплённым входят только целые
/// столбцы: наименьшая допустимая ширина (самое длинное слово заголовка, число одной строкой, не меньше 96) растянута
/// поровну на всё место рядом с закреплённым. У края никогда нет обрезанного числа и нет пустой полосы.
struct FigureTableColumns: Equatable {
    let pinned: CGFloat
    let widths: [CGFloat]
    /// Сколько столбцов данных видно рядом с закреплённым; равно числу столбцов — таблица не листается.
    let visible: Int
    /// Ширина столбца данных при прокрутке (0 — таблица помещается).
    let column: CGFloat

    /// Ещё не замерено: одно положение прокрутки — начало.
    static let empty = Self(pinned: 0, widths: [], visible: 0, column: 0)

    var total: Int { widths.count }
    var hidden: Int { max(0, total - visible) }
    /// Положения прокрутки, где следующий столбец встаёт ровно за закреплённым (прилипание — решение Даши 15.12.2026).
    var snaps: [CGFloat] { column > 0 ? (0...hidden).map { CGFloat($0) * column } : [0] }

    /// Ближайшее к месту остановки начало столбца.
    func nearestSnap(to x: CGFloat) -> CGFloat {
        snaps.min { abs($0 - x) < abs($1 - x) } ?? 0
    }

    /// Стрелка с клавиатуры листает по столбцу: следующее начало столбца в сторону `direction` (−1 — влево, 1 —
    /// вправо); на краю — край.
    func step(from offset: CGFloat, direction: Int) -> CGFloat {
        let next =
            direction > 0
            ? snaps.first { $0 > offset + FigureEdges.slack } ?? snaps.last
            : snaps.last { $0 < offset - FigureEdges.slack } ?? snaps.first
        return next ?? 0
    }

    /// Ширина столбца в рамке: не уже двух --space-48 и не шире трёх --space-72, как у веба.
    static let cellMin = GPSpace.s48 * 2
    static let cellMax = GPSpace.s72 * 3
    static let padding = GPSpace.s14 * 2

    /// - Parameters:
    ///   - pinnedNatural: ширина первого столбца одной строкой (самая длинная из его ячеек), без полей.
    ///   - natural: то же для каждого столбца данных (заголовок одной строкой или самое широкое число).
    ///   - narrowest: наименьшая ширина каждого столбца данных: самое длинное слово заголовка или самое широкое число.
    ///   - numbers: самое широкое число каждого столбца данных одной строкой.
    static func fit(
        pinnedNatural: CGFloat, natural: [CGFloat], narrowest: [CGFloat], numbers: [CGFloat], frame: CGFloat
    ) -> Self {
        let pinned = clamp(pinnedNatural + padding, max: min(cellMax, frame / 2))
        let room = frame - pinned
        let widths = natural.map { clamp($0 + padding, max: min(cellMax, room)) }
        // Полточки запаса: дробные ширины не должны отнимать целый столбец.
        if widths.reduce(0, +) <= room + 0.5 {
            // Помещается: таблица во всю рамку, как `min-width: 100%` у веба — запас делится по естественным ширинам.
            let all = [pinned] + widths
            let total = all.reduce(0, +)
            let grow = total > 0 ? max(0, frame - total) / total : 0
            let stretched = all.map { $0 * (1 + grow) }
            return Self(pinned: stretched[0], widths: Array(stretched.dropFirst()), visible: widths.count, column: 0)
        }
        var least = narrowest.map { max(cellMin, $0 + padding) }.max() ?? cellMin
        if least > room {
            // Длинное слово заголовка не входит рядом с закреплённым: столбец один и целый, слово переносится внутри, как
            // у веба. Не входит само число — окно из целых столбцов невозможно: своя раскладка, без прилипания.
            guard (numbers.max() ?? 0) + padding <= room else {
                return Self(pinned: pinned, widths: widths, visible: widths.count, column: 0)
            }
            least = room
        }
        let visible = min(widths.count, max(1, Int(((room + 0.5) / least).rounded(.down))))
        let column = room / CGFloat(visible)
        return Self(
            pinned: pinned, widths: Array(repeating: column, count: widths.count), visible: visible, column: column)
    }

    private static func clamp(_ value: CGFloat, max upper: CGFloat) -> CGFloat {
        min(max(cellMin, value), max(cellMin, upper))
    }
}

/// Замер строк шрифтом таблицы (роль meta): ширины считаются до раскладки, чтобы раздать столбцам одну ширину.
private struct FigureTableFonts {
    let regular: CTFont
    let semibold: CTFont
    let tracking: CGFloat

    /// Ось насыщенности переменного Onest — 'wght'.
    private static let weightAxis = 0x7767_6874
    private static let slack = GPSize.hairline * 2

    init(style: GPTextStyle, size: CGFloat) {
        func font(_ weight: CGFloat) -> CTFont {
            let attributes: [CFString: Any] = [
                kCTFontFamilyNameAttribute: style.fontFamily,
                kCTFontVariationAttribute: [Self.weightAxis: weight],
                kCTFontFeatureSettingsAttribute: [
                    [kCTFontOpenTypeFeatureTag: "tnum", kCTFontOpenTypeFeatureValue: 1]
                ],
            ]
            let descriptor = CTFontDescriptorCreateWithAttributes(attributes as CFDictionary)
            return CTFontCreateWithFontDescriptor(descriptor, size, nil)
        }
        regular = font(400)
        semibold = font(600)
        tracking = style.tracking * size
    }

    func width(_ text: String, semibold bold: Bool) -> CGFloat {
        let attributes: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): bold ? semibold : regular,
            NSAttributedString.Key(kCTKernAttributeName as String): tracking,
        ]
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
        // Запас: SwiftUI рисует строку чуть шире замера CoreText, и без него «Wednesday» рвался бы посреди слова
        // (обзор интерфейса, «Крупнее»).
        return ceil(CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))) + Self.slack
    }

    /// Самое длинное слово: заголовок числа переносится только по словам.
    func longestWord(_ text: String, semibold bold: Bool) -> CGFloat {
        text.split(whereSeparator: \.isWhitespace).map { width(String($0), semibold: bold) }.max() ?? 0
    }
}

/// Таблица: первый столбец закреплён (#116), прокрутка прилипает к началам столбцов, окно — только целые столбцы (#133);
/// под таблицей — сколько столбцов за краями. Ячейки читаются диктором по одной. Ширины столбцов меряются здесь — один
/// раз на замер рамки и шрифта; сдвиг прокрутки живёт ниже (`FigureTableScroll`) и замеры не повторяет (обзор: тысячи
/// замеров CoreText на каждом шаге прокрутки).
private struct FigureTable: View {
    let figure: DataFigure
    @Environment(\.gpType) private var type
    @Environment(\.textScale) private var textScale
    @ScaledMetric(relativeTo: .footnote) private var metaScale: CGFloat = 1
    @State private var frameWidth: CGFloat = 0

    private var firstHeader: String {
        let x = FigureGeometry.jsTrim(figure.xLabel)
        return x.isEmpty ? String(interface: "Категория") : x
    }

    private var columns: FigureTableColumns? {
        guard frameWidth > 0 else { return nil }
        let fonts = FigureTableFonts(style: type.meta, size: type.meta.size * textScale * metaScale)
        let values = figure.series.map { $0.values.map(FigureGeometry.value) }
        let pinned =
            ([fonts.width(firstHeader, semibold: true)] + figure.categories.map { fonts.width($0, semibold: true) })
            .max() ?? 0
        let numbers = values.map { column in column.map { fonts.width($0, semibold: false) }.max() ?? 0 }
        let natural = figure.series.indices.map {
            max(fonts.width(figure.series[$0].label, semibold: true), numbers[$0])
        }
        let narrowest = figure.series.indices.map {
            max(fonts.longestWord(figure.series[$0].label, semibold: true), numbers[$0])
        }
        return FigureTableColumns.fit(
            pinnedNatural: pinned, natural: natural, narrowest: narrowest, numbers: numbers, frame: frameWidth)
    }

    var body: some View {
        FigureTableScroll(figure: figure, firstHeader: firstHeader, columns: columns, frameWidth: frameWidth)
            // Ширина — у контейнера во всю рамку, а не у окна таблицы: окно уже рамки, и замер по нему не узнал бы, что
            // рамка стала шире (обзор).
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self, of: \.size.width) { frameWidth = $0 }
            .environment(\.layoutDirection, .leftToRight)
    }
}

/// Прокрутка таблицы: сдвиг, края, подпись столбцов за краями и стрелки. Сетка при прокрутке не перестраивается.
private struct FigureTableScroll: View {
    let figure: DataFigure
    let firstHeader: String
    let columns: FigureTableColumns?
    let frameWidth: CGFloat
    private var scrollHint: Text { Text("Данные рисунка «\(figure.title)»: можно листать по горизонтали") }
    @State private var position = ScrollPosition(edge: .leading)
    @State private var offset: CGFloat = 0

    var body: some View {
        // Окно из целых столбцов — только при одной ширине столбцов; своя раскладка (число шире места) листается
        // свободно, во всю рамку, без прилипания (обзор).
        let window = columns.flatMap { $0.column > 0 ? $0.pinned + CGFloat($0.visible) * $0.column : nil }
        let content = columns.map { $0.pinned + $0.widths.reduce(0, +) } ?? 0
        // Края и счёт столбцов за ними — из сдвига и ширин, с первого кадра, а не после первой прокрутки.
        let edges = FigureEdges(
            offset: offset, content: content, container: window ?? frameWidth, column: columns?.column ?? 0,
            hidden: columns?.hidden ?? 0)
        let overflow = content > (window ?? frameWidth) + FigureEdges.slack
        VStack(alignment: .leading, spacing: GPSpace.s8) {
            ScrollView(.horizontal) {
                if let columns {
                    FigureTableGrid(figure: figure, firstHeader: firstHeader, columns: columns, scrolled: edges.start)
                        .equatable()
                }
            }
            .scrollIndicators(.never).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .scrollTargetBehavior(ColumnSnap(columns: columns ?? .empty))
            .scrollPosition($position)
            .onScrollGeometryChange(for: CGFloat.self, of: \.contentOffset.x) { _, x in offset = x }
            .overlay(alignment: .trailing) { EdgeCue(shown: edges.end, leading: false, table: true) }
            .clipShape(RoundedRectangle(cornerRadius: GPRadius.s / 2))
            .modifier(
                FigureKeyboardScroll(enabled: overflow) { direction in
                    guard let columns else { return }
                    if columns.column > 0 {
                        position.scrollTo(x: columns.step(from: offset, direction: direction))
                    } else {
                        let limit = max(0, content - frameWidth)
                        position.scrollTo(x: min(limit, max(0, offset + CGFloat(direction) * GPSpace.s40)))
                    }
                }
            )
            .frame(maxWidth: window ?? .infinity, alignment: .leading)
            .excludedFromSwipe()
            .accessibilityElement(children: .contain)
            .accessibilityLabel(Text(verbatim: figure.title))
            .accessibilityHint(overflow ? scrollHint : Text(""))
            .accessibilityIdentifier("figure.scroll")
            if edges.left > 0 || edges.right > 0 {
                // Сколько целых столбцов за краями окна (#133): числа у края не обрезаются, а скрытое названо словами.
                // Диктор читает всю таблицу и так — подпись ему скрыта, как у веба.
                HStack(spacing: GPSpace.s8) {
                    if edges.left > 0 { Text("← \(edges.left) слева") }
                    Spacer(minLength: 0)
                    if edges.right > 0 { Text("ещё \(edges.right) столбцов →") }
                }
                .gpText(\.caption).foregroundStyle(Color(.text3))
                .frame(maxWidth: window ?? .infinity)
                .accessibilityHidden(true).accessibilityIdentifier("figure.more")
            }
        }
    }
}

/// Сетка таблицы. Перестраивается только при новых данных, ширинах или появлении тени у закреплённого столбца.
private struct FigureTableGrid: View, Equatable {
    let figure: DataFigure
    let firstHeader: String
    let columns: FigureTableColumns
    let scrolled: Bool

    var body: some View {
        Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
            GridRow {
                pinnedCell(firstHeader, header: true, last: false)
                ForEach(Array(figure.series.enumerated()), id: \.offset) { index, series in
                    cell(series.label, width: columns.widths[index], header: true, last: false)
                }
            }
            ForEach(Array(figure.categories.enumerated()), id: \.offset) { row, category in
                GridRow {
                    pinnedCell(category, header: false, last: row == figure.categories.count - 1)
                    ForEach(Array(figure.series.enumerated()), id: \.offset) { index, series in
                        let value = FigureGeometry.value(series.values[row])
                        cell(
                            value, width: columns.widths[index], header: false,
                            last: row == figure.categories.count - 1
                        )
                        // Диктор слышит у числа его столбец и строку, как `th scope` у веба: держать в голове порядок
                        // десяти столбцов не нужно (обзор интерфейса).
                        .accessibilityLabel(Text(verbatim: "\(series.label), \(category): \(value)"))
                    }
                }
            }
        }
        .gpText(\.meta).foregroundStyle(Color(.text2))
        // Высота строки — по высокой ячейке; без этого горизонтальная прокрутка предложила бы сетке свою высоту, и
        // ячейки, растянутые на строку, отняли бы место у нижних строк.
        .fixedSize(horizontal: false, vertical: true)
    }

    /// Ячейка данных: числа и их заголовки — вправо, заголовок — по низу, над числами.
    private func cell(_ text: String, width: CGFloat, header: Bool, last: Bool) -> some View {
        Text(verbatim: text).fontWeight(header ? .semibold : .regular).monospacedDigit()
            .multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, GPSpace.s10).padding(.horizontal, GPSpace.s14)
            .frame(width: width, alignment: .trailing).frame(maxHeight: .infinity, alignment: header ? .bottom : .top)
            .overlay(alignment: .bottom) { rule(last) }
            .accessibilityAddTraits(header ? .isHeader : [])
    }

    /// Ячейка первого столбца стоит на месте при прокрутке (#116): сдвиг — в фазе рисования, раскладку прокрутка не
    /// трогает. Тень справа от неё — знак, что слева есть ещё столбцы. Заголовок — по низу строки, вровень с заголовками
    /// чисел; заголовок для диктора — только он, подписи строк ротор «Заголовки» не засоряют.
    private func pinnedCell(_ text: String, header: Bool, last: Bool) -> some View {
        Text(verbatim: text).fontWeight(.semibold).fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, GPSpace.s10).padding(.horizontal, GPSpace.s14)
            .frame(width: columns.pinned, alignment: .leading)
            .frame(maxHeight: .infinity, alignment: header ? .bottomLeading : .topLeading)
            .background(Color(.surface))
            .overlay(alignment: .bottom) { rule(last) }
            .overlay(alignment: .trailing) {
                EdgeCue(shown: scrolled, leading: true, table: true).offset(x: GPSpace.s12)
            }
            .accessibilityAddTraits(header ? .isHeader : [])
            .visualEffect { content, proxy in
                content.offset(x: max(0, -proxy.frame(in: .scrollView(axis: .horizontal)).minX))
            }
            .zIndex(1)
    }

    @ViewBuilder private func rule(_ last: Bool) -> some View {
        if !last { Rectangle().fill(Color(.line)).frame(height: GPSize.hairline).accessibilityHidden(true) }
    }
}

/// Прокрутка таблицы встаёт на ближайшее к месту остановки начало столбца.
private struct ColumnSnap: ScrollTargetBehavior {
    let columns: FigureTableColumns

    func updateTarget(_ target: inout ScrollTarget, context: TargetContext) {
        // Своя раскладка (столбцы разной ширины) не прилипает: листается свободно.
        guard columns.column > 0 else { return }
        target.rect.origin.x = columns.nearestSnap(to: target.rect.minX)
    }
}
