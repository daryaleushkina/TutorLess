import CoreGraphics
import Testing

@testable import GrePrep

/// Те же случаи, что у веба (`apps/web/src/theory/diagramZoom.test.ts`): сцена 400 × 300, при scale = 1 схема занимает
/// её целиком.
@Suite("Схема во весь экран: масштаб")
struct DiagramZoomTests {
    private let size = CGSize(width: 400, height: 300)

    private func near(_ a: CGFloat, _ b: CGFloat) -> Bool { abs(a - b) < 0.0001 }

    @Test("точка под пальцами остаётся на месте")
    func zoomKeepsPoint() {
        let zoom = DiagramZoom.fit.zoomed(by: 2, at: CGPoint(x: 100, y: 50), in: size)
        #expect(zoom == DiagramZoom(scale: 2, x: -100, y: -50))
        // Точка схемы (100, 50) после масштаба: x + scale · 100 = 100.
        #expect(zoom.x + zoom.scale * 100 == 100)
    }

    @Test("не меньше «вся схема» и не больше ×4; у целой схемы сдвига нет")
    func limits() {
        #expect(DiagramZoom.fit.zoomed(by: 0.5, at: CGPoint(x: 200, y: 150), in: size) == .fit)
        #expect(DiagramZoom.fit.zoomed(by: 10, at: .zero, in: size).scale == DiagramZoom.maxScale)
        #expect(DiagramZoom(scale: 1, x: 30, y: -30).clamped(to: size) == .fit)
        #expect(!DiagramZoom.fit.isZoomed)
    }

    @Test("увеличенная двигается, но край схемы не отходит от края сцены")
    func pan() {
        let zoom = DiagramZoom(scale: 2, x: -100, y: -50)
        #expect(zoom.panned(by: CGSize(width: 40, height: -20), in: size) == DiagramZoom(scale: 2, x: -60, y: -70))
        #expect(zoom.panned(by: CGSize(width: 500, height: 500), in: size) == DiagramZoom(scale: 2, x: 0, y: 0))
        #expect(zoom.panned(by: CGSize(width: -999, height: -999), in: size) == DiagramZoom(scale: 2, x: -400, y: -300))
    }

    @Test("двойное нажатие: целую — до ×2,5 вокруг точки, увеличенную — обратно целиком")
    func doubleTap() {
        let zoomed = DiagramZoom.fit.toggled(at: CGPoint(x: 200, y: 150), in: size)
        #expect(zoomed.scale == DiagramZoom.tapScale)
        #expect(near(zoomed.x + 2.5 * 200, 200))
        #expect(zoomed.toggled(at: CGPoint(x: 10, y: 10), in: size) == .fit)
        #expect(DiagramZoom(scale: 1.1, x: -5, y: -5).toggled(at: CGPoint(x: 10, y: 10), in: size) == .fit)
    }

    @Test("щипок: пальцы разошлись в полтора раза — в полтора раза крупнее вокруг новой середины")
    func pinch() {
        // Было 100 между пальцами (150 и 250), стало 150 (100 и 250): середина уехала с 200 на 175.
        let zoom = DiagramZoom.fit.pinched(
            from: CGPoint(x: 200, y: 150), to: CGPoint(x: 175, y: 150), magnification: 1.5, in: size)
        #expect(near(zoom.scale, 1.5))
        #expect(near(zoom.x + 1.5 * 175, 175))
        #expect(
            DiagramZoom.fit.pinched(from: CGPoint(x: 1, y: 1), to: CGPoint(x: 3, y: 3), magnification: 0, in: size)
                .scale == 1)
    }

    @Test("схема вписана в кадр с полями и по центру, масштаб — поверх")
    func placement() {
        let box = CGRect(x: 0, y: 0, width: 200, height: 100)
        let fit = TheoryDiagramCanvas.placement(box, in: CGSize(width: 432, height: 432), inset: 16, zoom: .fit)
        // 400 × 400 под схему: ×2, по высоте 200 — по центру сцены 432.
        #expect(CGPoint(x: 0, y: 0).applying(fit) == CGPoint(x: 16, y: 116))
        #expect(CGPoint(x: 200, y: 100).applying(fit) == CGPoint(x: 416, y: 316))
        let zoomed = TheoryDiagramCanvas.placement(
            box, in: CGSize(width: 432, height: 432), inset: 16, zoom: DiagramZoom(scale: 2, x: -10, y: -20))
        #expect(CGPoint(x: 0, y: 0).applying(zoomed) == CGPoint(x: 22, y: 212))
    }
}
