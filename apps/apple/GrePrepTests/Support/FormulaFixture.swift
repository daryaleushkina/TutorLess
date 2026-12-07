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

    /// Длинная группа в растянутых скобках в узкой ячейке величины QC (#62): переносится внутри скобок и не мельчает;
    /// рядом — корень с показателем под чертой (#61). Та же фикстура, что formulaLongGroup в снимках Android.
    static var formulaLongGroup: Question {
        var q = formulaComparison
        q.id = "00000000-0000-4000-8000-0000000000f4"
        q.quantityA = "\\(\\left(1+\\frac{1}{2}+\\frac{1}{3}+\\frac{1}{4}\\right)^2\\)"
        q.quantityB = "\\(\\sqrt{x^2-4}\\)"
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
