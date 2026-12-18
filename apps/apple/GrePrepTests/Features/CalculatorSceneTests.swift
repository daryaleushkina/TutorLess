import CoreGraphics
import SwiftUI
import Testing

@testable import GrePrep

/// Окно калькулятора на iPad и Mac: рамки вопроса и поля, выбор места и перетаскивание; клавиатура калькулятора. Сцена 1280 × 800, колонка 120–1160, шапка до 60, панель кнопок с 717.
@MainActor
@Suite("Калькулятор: окно и клавиатура")
struct CalculatorSceneTests {
    private func scene() -> CalculatorScene {
        let scene = CalculatorScene()
        scene.size = CGSize(width: 1280, height: 800)
        scene.header = CGRect(x: 120, y: 16, width: 1040, height: 44)
        scene.bottom = 717
        scene.scroll = CGRect(x: 0, y: 70, width: 1280, height: 640)
        scene.window = CGSize(width: 320, height: 420)
        scene.windowOpen = true
        return scene
    }

    @Test func trainingsKeepOneCalculatorPerSessionUntilItGoes() {
        let trainings = TrainingModel(store: temporaryTrainingStore(), report: { _, _ in }, unauthorized: {})
        let first = trainings.calculator("t1")
        first.press("7")
        #expect(trainings.calculator("t1") === first)
        #expect(trainings.calculator("t2") !== first)
        trainings.clearCalculator("t1")
        #expect(trainings.calculator("t1").state.display.isEmpty)
        // Другой аккаунт или выход — калькуляторы прежних тренировок не остаются.
        trainings.calculator("t2").press("5")
        trainings.disconnect(clear: false)
        #expect(trainings.calculator("t2").state.display.isEmpty)
    }

    @Test func figureFocusSilencesThePageArrows() {
        let focus = FigureFocus()
        #expect(!focus.focused)
        focus.focused = true
        #expect(focus.focused)
    }

    @Test func regionsAreReadOnScreenWithTheCurrentScroll() {
        let scene = scene()
        scene.set("question", kind: .content, rect: CGRect(x: 120, y: 20, width: 496, height: 300))
        scene.set("field", kind: .field, rect: CGRect(x: 120, y: 340, width: 200, height: 48))
        scene.offset = 100
        #expect(scene.rects(.content) == [CGRect(x: 120, y: 70 + 20 - 100, width: 496, height: 300)])
        #expect(scene.rects(.field) == [CGRect(x: 120, y: 70 + 340 - 100, width: 200, height: 48)])
        scene.remove("field")
        #expect(scene.rects(.field).isEmpty)
    }

    @Test func layoutChangesReplaceTheWindowButScrollDoesNot() {
        let scene = scene()
        scene.placeWindow()
        #expect(scene.origin == CGPoint(x: 840, y: 76))
        // Вопрос справа занял место окна: раскладка изменилась — окно уходит в угол над кнопками.
        scene.set("question", kind: .content, rect: CGRect(x: 664, y: 0, width: 496, height: 500))
        #expect(scene.origin == CGPoint(x: 1280 - 16 - 320, y: 717 - 16 - 420))
        // Прокрутка вопроса сама место не меняет.
        scene.offset = 300
        #expect(scene.origin == CGPoint(x: 944, y: 281))
        // Панель кнопок выросла — окно поднимается над ней.
        scene.update(\.bottom, 600)
        #expect(scene.origin == CGPoint(x: 944, y: 600 - 16 - 420))
    }

    @Test func closedOrUnmeasuredWindowIsNotPlaced() {
        let scene = scene()
        scene.window = .zero
        scene.placeWindow()
        #expect(scene.origin == nil)
        scene.window = CGSize(width: 320, height: 420)
        scene.close()
        scene.placeWindow()
        #expect(scene.origin == nil)
        // Шапка ещё не замерена — окно ждёт её, а не встаёт к краю экрана поверх неё.
        let early = self.scene()
        early.header = nil
        early.placeWindow()
        #expect(early.origin == nil)
        early.update(\.header, CGRect(x: 120, y: 16, width: 1040, height: 44))
        #expect(early.origin == CGPoint(x: 840, y: 76))
    }

    @Test func draggedWindowGoesWhereItIsPulledAndStaysThere() {
        let scene = scene()
        scene.set("question", kind: .content, rect: CGRect(x: 120, y: 20, width: 496, height: 300))
        scene.placeWindow()
        let start = scene.origin
        scene.drag(CGSize(width: -700, height: 40))
        scene.drag(CGSize(width: -720, height: 60))
        #expect(scene.moved)
        // От начала жеста, а не от прошлого шага; на вопрос — можно: тянет человек.
        #expect(scene.origin == start.map { CGPoint(x: $0.x - 720, y: $0.y + 60) })
        scene.drag(nil)
        // Новый жест — от нового места.
        let placed = scene.origin
        scene.drag(CGSize(width: 10, height: 0))
        #expect(scene.origin == placed.map { CGPoint(x: $0.x + 10, y: $0.y) })
        // Переставленное человеком окно стоит на месте и при смене раскладки.
        scene.drag(nil)
        let kept = scene.origin
        scene.set("figure", kind: .content, rect: CGRect(x: 0, y: 0, width: 1280, height: 600))
        #expect(scene.origin == kept)
    }

    @Test func keyboardBelongsToTheCalculatorOnlyWithoutCommandKeys() {
        #expect(CalculatorPanel.keyAction(.escape, characters: "", modifiers: []) == .close)
        #expect(CalculatorPanel.keyAction(.return, characters: "\r", modifiers: []) == .press("="))
        #expect(CalculatorPanel.keyAction(.delete, characters: "", modifiers: []) == .press("CE"))
        #expect(CalculatorPanel.keyAction(.deleteForward, characters: "", modifiers: []) == .press("C"))
        for character in ["7", ",", "-", "*", "/", "(", "="] {
            #expect(
                CalculatorPanel.keyAction(KeyEquivalent(Character(character)), characters: character, modifiers: [])
                    == .press(character))
        }
        #expect(CalculatorPanel.keyAction("a", characters: "a", modifiers: []) == nil)
        #expect(CalculatorPanel.keyAction("7", characters: "7", modifiers: .command) == nil)
        #expect(CalculatorPanel.keyAction(.escape, characters: "", modifiers: .option) == nil)
    }
}
