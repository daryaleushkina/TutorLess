import SwiftUI

/// Рисунок повторяется над каждым вопросом своей группы; на широком экране рисунок и вопрос рядом (`FigureQuestion`
/// веба): рисунок слева (1,1 : 1, как текст Reading), вопрос и разбор справа одной колонкой; узко — рисунок над вопросом.
struct FigureQuestionLayout<Content: View>: View {
    let figure: DataFigure
    let wide: Bool
    @ViewBuilder let content: () -> Content

    var body: some View {
        if wide {
            SplitColumns(leading: 1.1, trailing: 1, spacing: GPSpace.s48) {
                DataFigureView(figure: figure).calculatorRegion()
                content()
            }
        } else {
            VStack(alignment: .leading, spacing: GPSpace.s24) {
                DataFigureView(figure: figure).calculatorRegion()
                content()
            }
        }
    }
}

/// Две колонки в долях ширины (`grid-template-columns: 1.1fr 1fr` у веба), обе по верху; высота — по высокой. Доли
/// держатся, даже когда одна колонка пуста: в «Проверке» вопрос стоит слева на том же месте, что и в «Практике».
struct SplitColumns: Layout {
    var leading: CGFloat = 1
    var trailing: CGFloat = 1
    var spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? idealWidth(subviews)
        let columns = widths(width)
        let height =
            zip(subviews, columns).map { $0.sizeThatFits(ProposedViewSize(width: $1, height: nil)).height }
            .max() ?? 0
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let columns = widths(bounds.width)
        var x = bounds.minX
        for (subview, width) in zip(subviews, columns) {
            subview.place(
                at: CGPoint(x: x, y: bounds.minY), anchor: .topLeading,
                proposal: ProposedViewSize(width: width, height: nil))
            x += width + spacing
        }
    }

    private func widths(_ total: CGFloat) -> [CGFloat] {
        let room = max(0, total - spacing)
        return [room * leading / (leading + trailing), room * trailing / (leading + trailing)]
    }

    private func idealWidth(_ subviews: Subviews) -> CGFloat {
        subviews.map { $0.sizeThatFits(.unspecified).width }.reduce(spacing, +)
    }
}

/// Рамки, где горизонтальный жест — прокрутка рисунка, а не листание вопросов разбора (обзор: свайп по широкой таблице
/// менял вопрос). Обычный класс, а не состояние SwiftUI: рамки меняются при прокрутке, а экран от этого не перерисовывается.
@MainActor
final class SwipeExclusions {
    nonisolated static let space = "swipePage"
    private var rects: [String: CGRect] = [:]

    func set(_ id: String, _ rect: CGRect) { rects[id] = rect }
    func remove(_ id: String) { rects[id] = nil }
    func contains(_ point: CGPoint) -> Bool { rects.values.contains { $0.contains(point) } }
}

/// Рисунок с клавиатурным фокусом листается стрелками сам: команды ← → страницы разбора iPad (UIKeyCommand, они
/// перехватывают клавиши раньше SwiftUI) на это время выключаются (обзор).
@MainActor
@Observable
final class FigureFocus {
    var focused = false
}

extension EnvironmentValues {
    /// Рамки рисунков страницы разбора; вне разбора — nil, и рамки никто не пишет.
    @Entry var swipeExclusions: SwipeExclusions?
    /// Фокус рисунка страницы разбора; вне разбора — nil.
    @Entry var figureFocus: FigureFocus?
}

private struct SwipeExclusion: ViewModifier {
    @Environment(\.swipeExclusions) private var exclusions
    @State private var id = UUID().uuidString

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .named(SwipeExclusions.space))
            } action: {
                exclusions?.set(id, $0)
            }
            .onDisappear { exclusions?.remove(id) }
    }
}

extension View {
    /// Горизонтальный жест по этой рамке листает её саму, а не вопросы разбора.
    func excludedFromSwipe() -> some View { modifier(SwipeExclusion()) }
}
