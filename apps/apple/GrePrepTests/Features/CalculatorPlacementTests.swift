import CoreGraphics
import Testing

@testable import GrePrep

/// Место окна калькулятора на iPad и Mac — правила сайта (#141, `Calculator.test.tsx` веба) на сцене 1280 × 800:
/// колонка сессии 120–1160, шапка до 60, панель кнопок с 717.
@Suite("Калькулятор: место окна")
struct CalculatorPlacementTests {
    private let size = CGSize(width: 320, height: 420)
    private let header = CGRect(x: 120, y: 16, width: 1040, height: 44)
    private let leftColumn = CGRect(x: 120, y: 90, width: 496, height: 400)
    private let rightColumn = CGRect(x: 664, y: 90, width: 496, height: 400)

    private func scene(
        content: [CGRect] = [], fields: [CGRect] = [], width: CGFloat = 1280
    ) -> CalculatorPlacement.Scene {
        var header = header
        header.size.width = min(header.width, width - header.minX * 2)
        return CalculatorPlacement.Scene(
            size: CGSize(width: width, height: 800), header: header, bottom: 717, content: content, fields: fields,
            gutter: 16)
    }

    private func covers(_ origin: CGPoint, _ rect: CGRect) -> Bool {
        CGRect(origin: origin, size: size).intersects(rect)
    }

    @Test func questionOnTheLeftLeavesTheRightHalfForTheWindow() {
        let origin = CalculatorPlacement.place(nil, size: size, scene: scene(content: [leftColumn]), moved: false)
        #expect(origin == CGPoint(x: 1160 - 320, y: 60 + 16))
        #expect(!covers(origin, leftColumn))
    }

    @Test func noFreeRoomGoesToTheBottomRightAboveTheActions() {
        let origin = CalculatorPlacement.place(
            nil, size: size, scene: scene(content: [leftColumn, rightColumn]), moved: false)
        #expect(origin == CGPoint(x: 1280 - 16 - 320, y: 717 - 16 - 420))
    }

    @Test func freeScreenEdgeBesideTheColumnWins() {
        let wide = CGRect(x: 120, y: 90, width: 1040, height: 400)
        let screen = scene(content: [wide], width: 1600)
        let origin = CalculatorPlacement.place(nil, size: size, scene: screen, moved: false)
        // Колонка 120–1160 занята целиком, а справа от неё до края экрана 1600 — свободно.
        #expect(origin == CGPoint(x: 1600 - 16 - 320, y: 76))
        #expect(!covers(origin, wide))
    }

    @Test func windowMovedByThePersonStaysWhereItWasLeft() {
        let left = CGPoint(x: 200, y: 200)
        let origin = CalculatorPlacement.place(left, size: size, scene: scene(content: [leftColumn]), moved: true)
        #expect(origin == left)
        // Только в пределах экрана и над панелью кнопок.
        let outside = CalculatorPlacement.place(
            CGPoint(x: 2000, y: 2000), size: size, scene: scene(), moved: true, avoid: false)
        #expect(origin != outside)
        #expect(outside == CGPoint(x: 1280 - 16 - 320, y: 717 - 16 - 420))
    }

    @Test func answerFieldIsNeverHidden() {
        // Узкий широкий экран 1000: рисунок слева, поле ответа справа под углом окна.
        let field = CGRect(x: 560, y: 300, width: 300, height: 48)
        let figure = CGRect(x: 120, y: 90, width: 380, height: 400)
        let question = CGRect(x: 548, y: 90, width: 332, height: 260)
        let origin = CalculatorPlacement.place(
            nil, size: size, scene: scene(content: [figure, question], fields: [field], width: 1000), moved: false)
        #expect(!covers(origin, field))
        #expect(origin.x >= 16 && origin.x + size.width <= 1000 - 16)
    }

    @Test func fieldBelowTheWindowPushesItAboveOrBesideTheField() {
        let field = CGRect(x: 900, y: 150, width: 240, height: 48)
        let origin = CalculatorPlacement.place(nil, size: size, scene: scene(fields: [field]), moved: false)
        #expect(!covers(origin, field))
        // Слева от поля хватает места — туда, на той же высоте.
        #expect(origin == CGPoint(x: 900 - 16 - 320, y: 76))
    }

    @Test func windowLargerThanTheRoomStaysInsideFromTheTopLeft() {
        let tall = CGSize(width: 320, height: 900)
        let origin = CalculatorPlacement.place(nil, size: tall, scene: scene(), moved: false)
        #expect(origin.y == CGFloat(16))
    }
}
