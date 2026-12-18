import GPAPI
import SwiftUI

/// Ввод числа и дроби (R11, R11-bad, R11b; `NumericAnswer` веба). До проверки — поле (у дроби — два, над и под чертой)
/// с единицами задания по бокам (#45) и ошибкой формы под полем; после — строки «Ваш ответ» и «Верный ответ». Без годного
/// ключа (#47) строки «Верный ответ» нет, а свой ответ не красится как ошибка.
struct NumericAnswerView: View {
    let question: Question
    let selection: [String]
    let revealed: Bool
    let onChange: ([String]) -> Void
    let onSubmit: () -> Void
    let onFocus: (Bool) -> Void
    /// Язык ошибок и записи числа: nil — язык интерфейса; в мини-проверке теории — язык статьи.
    let language: Locale?
    /// Растёт, когда фокус нужно вернуть в поле: число перенесено из калькулятора (как `input.focus()` у веба).
    let focusRequest: Int
    /// Строки полей как набраны: поле держит их само, чтобы отклонённый знак сразу исчезал с экрана.
    @State private var texts: [String]
    @FocusState private var focused: Int?

    init(
        question: Question, selection: [String], revealed: Bool, onChange: @escaping ([String]) -> Void,
        onSubmit: @escaping () -> Void, onFocus: @escaping (Bool) -> Void = { _ in }, language: Locale? = nil,
        focusRequest: Int = 0
    ) {
        self.focusRequest = focusRequest
        self.onFocus = onFocus
        self.language = language
        self.question = question
        self.selection = selection
        self.revealed = revealed
        self.onChange = onChange
        self.onSubmit = onSubmit
        _texts = State(initialValue: Self.fields(selection, fraction: question.numericEntry?.format == .fraction))
    }

    private var fraction: Bool { question.numericEntry?.format == .fraction }
    private var chrome: Locale { language ?? InterfaceLocale.current }
    private var error: AnswerFormat.InputError? { AnswerFormat.inputError(texts, fraction: fraction) }
    private var complete: Bool { AnswerFormat.isComplete(question, AnswerFormat.draftAnswer(question, texts)) }

    private static func fields(_ value: [String], fraction: Bool) -> [String] {
        fraction ? [value.first ?? "", value.dropFirst().first ?? ""] : [value.first ?? ""]
    }

    var body: some View {
        if revealed { answers } else { entry }
    }

    // MARK: До проверки.

    private var entry: some View {
        VStack(alignment: .leading, spacing: GPSpace.s12) {
            if fraction { fractionEntry } else { numberEntry }
            if let error {
                Text(verbatim: message(error)).gpText(\.meta).foregroundStyle(Color(.wrong))
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("numeric.error")
            }
        }
        .padding(.top, GPSpace.s8)
        .onChange(of: texts) { old, new in accept(old: old, new: new) }
        .onChange(of: selection) { _, value in
            let synced = Self.fields(value, fraction: fraction)
            if synced != texts { texts = synced }
        }
        .onChange(of: focused) { _, field in onFocus(field != nil) }
        .onChange(of: focusRequest) { _, _ in focused = 0 }
        .onDisappear { onFocus(false) }
        .onChange(of: error) { _, error in
            // Ошибка появилась под полем — диктор её слышит, как `role="alert"` у веба.
            if let error { AccessibilityNotification.Announcement(message(error)).post() }
        }
    }

    /// Набранный знак, который делает запись неверной (вторая запятая, буква, минус в середине), не принимается — как
    /// `beforeinput` у веба. Вставка целиком проходит, и под полем объясняется, что не так.
    private func accept(old: [String], new: [String]) {
        guard old.count == new.count else { return }
        for index in new.indices where new[index].count == old[index].count + 1 {
            if AnswerFormat.inputError([new[index]], fraction: fraction) == .invalid {
                texts = old
                return
            }
        }
        if new != Self.fields(selection, fraction: fraction) { onChange(new) }
    }

    private var numberEntry: some View {
        let before = question.numericEntry?.unitBefore
        let after = question.numericEntry?.unitAfter
        // Единицы и поле — в строку, а при крупном тексте переносятся, как `flex-wrap` у веба.
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: GPSpace.s12) {
                unit(before)
                field(0, label: "Ответ", width: Self.width)
                unit(after)
            }
            VStack(alignment: .leading, spacing: GPSpace.s8) {
                unit(before)
                field(0, label: "Ответ", width: nil)
                unit(after)
            }
        }
    }

    private var fractionEntry: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: GPSpace.s14) {
                fractionFields
                hint.frame(maxWidth: GPSpace.s40 * 3, alignment: .leading)
            }
            VStack(alignment: .leading, spacing: GPSpace.s12) {
                fractionFields
                hint
            }
        }
    }

    private var fractionFields: some View {
        VStack(spacing: GPSpace.s8) {
            field(0, label: "Числитель", width: nil)
            Capsule().fill(Color(.text)).frame(height: GPSize.hairline * 2).accessibilityHidden(true)
            field(1, label: "Знаменатель", width: nil)
        }
        .frame(width: Self.width)
    }

    private var hint: some View {
        Text("Сверху\u{00A0}— числитель, снизу\u{00A0}— знаменатель").gpText(\.meta).foregroundStyle(Color(.text3))
            .fixedSize(horizontal: false, vertical: true)
    }

    /// Ширина поля — три шага по 64 и 8, как `.numericInput` веба: помещается число из десятка знаков крупным шрифтом.
    private static let width = GPSpace.s64 * 3 + GPSpace.s8

    @ViewBuilder private func unit(_ text: String?) -> some View {
        if let text {
            Text(verbatim: text).gpText(\.opt).foregroundStyle(Color(.text3)).fixedSize(
                horizontal: false, vertical: true)
        }
    }

    private func field(_ index: Int, label: LocalizedStringKey, width: CGFloat?) -> some View {
        let invalid = error != nil
        let units = [question.numericEntry?.unitBefore, question.numericEntry?.unitAfter].compactMap(\.self)
        // Пустая подсказка: подпись поля («Ответ», «Числитель») слышит диктор, а глазами поле пустое, как на вебе.
        return TextField(text: $texts[index], prompt: Text(verbatim: "")) { Text(label) }
            .labelsHidden()
            .textFieldStyle(.plain)
            .gpText(\.h2).fontWeight(.semibold).monospacedDigit()
            .multilineTextAlignment(fraction ? .center : .leading)
            .autocorrectionDisabled()
            #if os(iOS)
                // Минус есть только в полной клавиатуре: в цифровой (decimalPad) его нет (решение Даши 13.10.2026).
                .keyboardType(.numbersAndPunctuation)
                .textInputAutocapitalization(.never)
            #endif
            .submitLabel(fraction && index == 0 ? .next : .done)
            .onSubmit {
                if fraction && index == 0 {
                    focused = 1
                } else if complete {
                    onSubmit()
                }
            }
            .focused($focused, equals: index)
            .padding(.horizontal, GPSpace.s16).padding(.vertical, GPSpace.s12)
            .frame(width: width).frame(minHeight: GPSize.opt + GPSpace.s4)
            .frame(maxWidth: width == nil ? .infinity : nil)
            .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m))
            .overlay {
                RoundedRectangle(cornerRadius: GPRadius.m).strokeBorder(
                    invalid ? Color(.wrong) : focused == index ? Color(.text) : Color(.lineStrong),
                    lineWidth: GPSize.hairline * 2)
            }
            .contentShape(RoundedRectangle(cornerRadius: GPRadius.m))
            .calculatorRegion(.field)
            .accessibilityLabel(Text(label))
            // Ошибка — у самого поля (как `aria-describedby` веба): вернувшись к полю, диктор слышит её снова.
            .accessibilityHint(
                Text(verbatim: ([error.map(message)].compactMap(\.self) + units).joined(separator: ", "))
            )
            .accessibilityIdentifier("numeric.field.\(index)")
    }

    private func message(_ error: AnswerFormat.InputError) -> String {
        switch error {
        case .tooLong: String("Не больше 128 символов в\u{00A0}поле. Сократите запись числа.", locale: chrome)
        case .zero: String("Знаменатель не может быть нулём", locale: chrome)
        case .invalid:
            fraction
                ? String("Введите целое число: минус\u{00A0}— только впереди.", locale: chrome)
                : String(
                    "Так число не записать: одна запятая или точка, минус\u{00A0}— только впереди.", locale: chrome)
        }
    }

    // MARK: После проверки.

    private var answers: some View {
        let key = AnswerFormat.numericKey(question)
        let correct = AnswerFormat.isCorrect(question, AnswerFormat.draftAnswer(question, selection))
        return VStack(alignment: .leading, spacing: GPSpace.s12) {
            if selection.contains(where: { !$0.isEmpty }) {
                row("Ваш ответ", value: display(selection), result: key == nil ? nil : correct)
                    .accessibilityIdentifier("numeric.yours")
            }
            if let key, !correct {
                let expected = key.number.map { [$0] } ?? [key.numerator ?? "", key.denominator ?? ""]
                row("Верный ответ", value: display(expected), result: true).accessibilityIdentifier("numeric.key")
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("question.answers")
    }

    /// Запись по языку подписей: «3,5» по-русски и «3.5» по-английски, с единицами; дробь — «1 / 2».
    private func display(_ value: [String]) -> String {
        if value.count == 2 { return "\(value[0]) / \(value[1])" }
        let english = chrome.language.languageCode?.identifier == "en"
        let number = (value.first ?? "")
            .replacingOccurrences(of: english ? "," : ".", with: english ? "." : ",")
        return AnswerLabels.withUnits(number, entry: question.numericEntry, english: english)
    }

    /// Строка «подпись — значение»; result nil — без оценки (ключа нет, #47).
    private func row(_ title: LocalizedStringKey, value: String, result: Bool?) -> some View {
        let tint: Color = result.map { $0 ? Color(.right) : Color(.wrong) } ?? Color(.text)
        let fill: Color = result.map { $0 ? Color(.rightSoft) : Color(.wrongSoft) } ?? Color(.surface2)
        let pill = Text(verbatim: value).gpText(\.answer).monospacedDigit().foregroundStyle(tint)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, GPSpace.s12).padding(.vertical, GPSpace.s6)
            .background(fill, in: Capsule())
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: GPSpace.s12) {
                Text(title).gpText(\.meta).foregroundStyle(Color(.text3))
                Spacer(minLength: 0)
                pill
            }
            VStack(alignment: .leading, spacing: GPSpace.s6) {
                Text(title).gpText(\.meta).foregroundStyle(Color(.text3))
                pill
            }
        }
        .accessibilityElement(children: .combine)
    }
}
