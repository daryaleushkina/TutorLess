import CoreGraphics

/// Масштаб схемы во весь экран (`DESIGN.md`, «Схема теории (R18)», решение Даши 07.12.2026): от «вся схема на экране»
/// до ×4, увеличенная схема двигается, но не уходит с экрана. Перенос `apps/web/src/theory/diagramZoom.ts` — та же
/// математика и те же случаи в тесте. Координаты — точки сцены от её левого верхнего угла; при scale = 1 слой схемы
/// занимает сцену целиком и сдвигается преобразованием «масштаб, затем сдвиг (x, y)» с началом в левом верхнем углу.
/// Сам рисунок вписан в слой с полями и сохранением пропорций (`DiagramStage.content`), поэтому пределы сдвига
/// считаются по рисунку, а не по слою: иначе широкую схему на высоком телефоне можно было увести так, что на экране
/// оставались одни поля.
struct DiagramStage: Equatable, Sendable {
    var size: CGSize
    /// Прямоугольник рисунка в сцене при «вся схема».
    var content: CGRect

    init(size: CGSize, content: CGRect) {
        self.size = size
        self.content = content
    }

    /// Сцена с рисунком viewBox, вписанным с полями `pad` (как `fitBox` веба и `TheoryDiagramCanvas.placement`).
    init(size: CGSize, view: CGSize, pad: CGFloat) {
        self.init(size: size, content: Self.fitBox(size, view: view, pad: pad))
    }

    /// Прямоугольник рисунка viewBox, вписанного в сцену с полями с сохранением пропорций, по центру.
    static func fitBox(_ size: CGSize, view: CGSize, pad: CGFloat) -> CGRect {
        let k = max(0, min((size.width - 2 * pad) / view.width, (size.height - 2 * pad) / view.height))
        let width = view.width * k
        let height = view.height * k
        return CGRect(x: (size.width - width) / 2, y: (size.height - height) / 2, width: width, height: height)
    }
}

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

    /// Сдвиг по одной оси: рисунок в масштабе уже сцены — стоит по её середине; шире — его края не отходят от краёв
    /// сцены. `start` и `length` — положение и размер рисунка при «вся схема», `view` — размер сцены.
    private static func axis(_ offset: CGFloat, scale: CGFloat, start: CGFloat, length: CGFloat, view: CGFloat)
        -> CGFloat
    {
        // «+ 0» — без минус нуля: у края сцены он ничем не отличается, но ломает сравнение состояний.
        if length * scale <= view { return view / 2 - (start + length / 2) * scale + 0 }
        return within(offset, view - (start + length) * scale, -start * scale) + 0
    }

    /// Масштаб в пределах и сдвиг, при котором рисунок не уходит с экрана (пределы — по рисунку, а не по сцене).
    func clamped(to stage: DiagramStage) -> DiagramZoom {
        let scale = Self.within(scale, Self.minScale, Self.maxScale)
        let content = stage.content
        return DiagramZoom(
            scale: scale,
            x: Self.axis(x, scale: scale, start: content.minX, length: content.width, view: stage.size.width),
            y: Self.axis(y, scale: scale, start: content.minY, length: content.height, view: stage.size.height))
    }

    /// Масштаб в factor раз вокруг точки сцены: точка под пальцами или курсором остаётся на месте.
    func zoomed(by factor: CGFloat, at point: CGPoint, in stage: DiagramStage) -> DiagramZoom {
        let next = Self.within(scale * factor, Self.minScale, Self.maxScale)
        let k = next / scale
        return DiagramZoom(scale: next, x: point.x - (point.x - x) * k, y: point.y - (point.y - y) * k)
            .clamped(to: stage)
    }

    /// Сдвиг увеличенной схемы пальцем или трекпадом.
    func panned(by delta: CGSize, in stage: DiagramStage) -> DiagramZoom {
        DiagramZoom(scale: scale, x: x + delta.width, y: y + delta.height).clamped(to: stage)
    }

    /// Двойное нажатие: увеличенную — обратно целиком, целую — до ×2,5 вокруг точки нажатия.
    func toggled(at point: CGPoint, in stage: DiagramStage) -> DiagramZoom {
        isZoomed ? .fit : zoomed(by: Self.tapScale / scale, at: point, in: stage)
    }

    /// Щипок, как `pinch` веба: середина между пальцами переехала из `start` в `anchor`, расстояние между ними
    /// изменилось в `magnification` раз. Точка картинки под прежней серединой переезжает под новую одним
    /// преобразованием, и ограничивается только итог: ограничь сдвиг до масштаба — у целой схемы картинка уплывала бы
    /// из-под пальцев. iPhone и iPad присылают шаг от прошлого кадра (UIKit), Mac — щипок трекпада, где середина —
    /// неподвижный курсор: там это просто `zoomed(by:at:)` от масштаба в начале щипка.
    func pinched(from start: CGPoint, to anchor: CGPoint, magnification: CGFloat, in stage: DiagramStage) -> DiagramZoom
    {
        let next = Self.within(scale * (magnification > 0 ? magnification : 1), Self.minScale, Self.maxScale)
        let k = next / scale
        return DiagramZoom(scale: next, x: anchor.x - (start.x - x) * k, y: anchor.y - (start.y - y) * k)
            .clamped(to: stage)
    }
}
