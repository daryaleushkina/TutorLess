import GPAPI

@testable import GrePrep

// Формулы Quant (#23) — те же задания, что в сквозном сценарии веба (e2e/training-types.ts, formulaScreens) и в
// снимках Android (NewQuestionFixtures.kt).
extension TrainingFixture {
    static var formulaComparison: Question {
        var q = sample(.quantitativeComparison)
        q.id = "00000000-0000-4000-8000-0000000000f1"
        q.condition = "\\(0 < x < 1\\)"
        q.quantityA = "\\(x^2\\)"
        q.quantityB = "\\(\\sqrt{x}\\)"
        q.answer = ["B"]
        q.explanation.solution = .init(
            ru: "При \\(0 < x < 1\\) степень уменьшает число: \\(x^2 < x < \\sqrt{x}\\).",
            en: "For \\(0 < x < 1\\), powers shrink the number: \\(x^2 < x < \\sqrt{x}\\).")
        return q
    }

    static var formulaChoice: Question {
        var q = sample(.multipleChoice)
        q.id = "00000000-0000-4000-8000-0000000000f2"
        q.prompt =
            "If \\(\\frac{x+1}{2} = \\sqrt{x^2-4}\\) and \\(x > 0\\), which of the following is closest to \\(x\\)?"
        let texts = [
            "\\(\\frac{5}{3}\\)", "\\(2\\sqrt{2}\\)", "\\(3^{1.5}\\)", "\\(|{-2.5}|\\)", "\\(\\sqrt[3]{27}\\)",
        ]
        q.groups = [.init(options: zip("ABCDE", texts).map { .init(id: String($0), text: $1) })]
        q.selectCount = 1
        q.answer = ["B"]
        q.explanation = .init(
            solution: .init(
                ru: "Возведём в квадрат: \\(\\frac{(x+1)^2}{4} = x^2 - 4\\).",
                en: "Square both sides: \\(\\frac{(x+1)^2}{4} = x^2 - 4\\)."),
            options: [])
        return q
    }
}
