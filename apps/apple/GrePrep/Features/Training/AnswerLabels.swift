import Foundation

/// Подпись варианта внутри русской или английской фразы разбора (#46, решение Даши 04.12.2026): конечный знак
/// предложения срезается, иначе «…increase.?»; несколько слов — в кавычках, чтобы было видно, где кончается
/// английский текст. Одно слово остаётся как есть. У формулы срезается только одиночная «.» или «?»: «!» там —
/// факториал («5!»), а многоточие — период или продолжение ряда («0.333…», «1, 2, 3, …»).
/// Правила общие для трёх клиентов — `api/conformance/answer-labels.json`.
enum AnswerLabels {
    static func label(_ text: String, english: Bool) -> String {
        var bare = Substring(text.trimmingCharacters(in: .whitespacesAndNewlines))
        let prose = bare.split(whereSeparator: { !$0.isLetter }).filter { $0.count >= 2 }.count >= 2
        if prose {
            while let last = bare.last, ".!?…".contains(last) || last.isWhitespace { bare.removeLast() }
        } else if !bare.hasSuffix("...") && !bare.hasSuffix("…") {
            while let last = bare.last, ".?".contains(last) { bare.removeLast() }
        }
        guard bare.contains(where: \.isWhitespace) else { return String(bare) }
        return english ? "“\(bare)”" : "«\(bare)»"
    }

    /// «equivocal», «equivocal и obdurate», «a, b и c».
    static func list(_ items: [String], english: Bool) -> String {
        let labels = items.map { label($0, english: english) }
        guard labels.count > 1, let last = labels.last else { return labels.joined() }
        return labels.dropLast().joined(separator: ", ") + (english ? " and " : " и ") + last
    }
}
