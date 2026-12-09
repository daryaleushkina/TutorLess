import CoreGraphics

/// Масштаб схемы во весь экран (`DESIGN.md`, «Схема теории (R18)», решение Даши 07.12.2026): от «вся схема на экране»
/// до ×4, увеличенная схема двигается, но не уходит с экрана. Перенос `apps/web/src/theory/diagramZoom.ts` — та же
/// математика и те же случаи в тесте. Координаты — точки сцены от её левого верхнего угла; при scale = 1 схема занимает
/// сцену целиком и сдвигается преобразованием «масштаб, затем сдвиг (x, y)» с началом в левом верхнем углу.
struct DiagramZoom: Equatable, Sendable {
    var scale: CGFloat
    var x: CGFloat
    var y: CGFloat

    static let minScale: CGFloat = 1
    static let maxScale: CGFloat = 4
    /// Двойное нажатие: «вся схема» ↔ этот масштаб — замена щипку одним пальцем (WCAG 2.5.1).
    static let tapScale: CGFloat = 2.5
    /// Шаг клавиш «+» и «−» и действий VoiceOver.
    static let stepFactor: CGFloat = 1.25

    static let fit = DiagramZoom(scale: 1, x: 0, y: 0)

    var isZoomed: Bool { scale > Self.minScale }

    private static func within(_ value: CGFloat, _ low: CGFloat, _ high: CGFloat) -> CGFloat {
        min(high, max(low, value))
    }

    /// Масштаб в пределах и сдвиг, при котором край схемы не отходит от края сцены.
    func clamped(to size: CGSize) -> DiagramZoom {
        let scale = Self.within(scale, Self.minScale, Self.maxScale)
        return DiagramZoom(
            scale: scale, x: Self.within(x, size.width - size.width * scale, 0),
            y: Self.within(y, size.height - size.height * scale, 0))
    }

    /// Масштаб в factor раз вокруг точки сцены: точка под пальцами или курсором остаётся на месте.
    func zoomed(by factor: CGFloat, at point: CGPoint, in size: CGSize) -> DiagramZoom {
        let next = Self.within(scale * factor, Self.minScale, Self.maxScale)
        let k = next / scale
        return DiagramZoom(scale: next, x: point.x - (point.x - x) * k, y: point.y - (point.y - y) * k)
            .clamped(to: size)
    }

    /// Сдвиг увеличенной схемы пальцем или трекпадом.
    func panned(by delta: CGSize, in size: CGSize) -> DiagramZoom {
        DiagramZoom(scale: scale, x: x + delta.width, y: y + delta.height).clamped(to: size)
    }

    /// Двойное нажатие: увеличенную — обратно целиком, целую — до ×2,5 вокруг точки нажатия.
    func toggled(at point: CGPoint, in size: CGSize) -> DiagramZoom {
        isZoomed ? .fit : zoomed(by: Self.tapScale / scale, at: point, in: size)
    }

    /// Щипок, как `pinch` веба: середина между пальцами переехала из `start` в `anchor`, расстояние между ними
    /// изменилось в `magnification` раз. Точка картинки под прежней серединой переезжает под новую одним
    /// преобразованием, и ограничивается только итог: ограничь сдвиг до масштаба — у целой схемы картинка уплывала бы
    /// из-под пальцев. iPhone и iPad присылают шаг от прошлого кадра (UIKit), Mac — щипок трекпада, где середина —
    /// неподвижный курсор: там это просто `zoomed(by:at:)` от масштаба в начале щипка.
    func pinched(from start: CGPoint, to anchor: CGPoint, magnification: CGFloat, in size: CGSize) -> DiagramZoom {
        let next = Self.within(scale * (magnification > 0 ? magnification : 1), Self.minScale, Self.maxScale)
        let k = next / scale
        return DiagramZoom(scale: next, x: anchor.x - (start.x - x) * k, y: anchor.y - (start.y - y) * k)
            .clamped(to: size)
    }
}
