import GPAPI
import SwiftUI

enum TrainingText {
    static func sectionLabel(_ section: Components.Schemas.Section) -> String {
        switch section {
        case .reading: "Reading"
        case .listening: "Listening"
        case .writing: "Writing"
        case .speaking: "Speaking"
        case .verbal, .quant, .words, .essay: String(interface: StudySection(section).label)
        }
    }

    static let blanks = ["(i)", "(ii)", "(iii)"]

    /// Выделения разбора и теории: в договоре они обозначены одиночными * вокруг слов, а не внутри слова; рисуются
    /// маркером (`MarkedTextRenderer`).
    private static func emphasis(_ text: String) -> [(range: Range<String.Index>, content: String)] {
        let pattern = #/\*([^\s*](?:[^*\n]*[^\s*])?)\*/#
        return text.matches(of: pattern).compactMap { match in
            let before =
                match.range.lowerBound == text.startIndex ? nil : text[text.index(before: match.range.lowerBound)]
            let after = match.range.upperBound == text.endIndex ? nil : text[match.range.upperBound]
            guard
                ![before, after].contains(where: { character in
                    character.map { $0.isLetter || $0.isNumber || $0 == "_" || $0 == "*" } ?? false
                })
            else { return nil }
            return (match.range, String(match.output.1))
        }
    }

    /// Куски разбора: (текст, выделен ли); выделение может обнимать формулу.
    static func emphasisPieces(_ text: String) -> [(String, Bool)] {
        var out: [(String, Bool)] = []
        var start = text.startIndex
        for (range, content) in emphasis(text) {
            if range.lowerBound > start { out.append((String(text[start..<range.lowerBound]), false)) }
            out.append((content, true))
            start = range.upperBound
        }
        if start < text.endIndex { out.append((String(text[start...]), false)) }
        return out
    }

    enum PromptPart: Equatable {
        case text(String)
        case blank(Int)
    }

    /// Одна непрерывная черта соответствует одной группе. Лишние черты остаются буквальным текстом.
    static func promptParts(_ question: Question) -> [PromptPart] {
        let prompt = question.prompt
        var parts: [PromptPart] = []
        var start = prompt.startIndex
        var group = 0
        for match in prompt.matches(of: #/_{3,}/#) {
            guard group < question.groups.count else { break }
            parts.append(.text(String(prompt[start..<match.range.lowerBound])))
            parts.append(.blank(group))
            start = match.range.upperBound
            group += 1
        }
        parts.append(.text(String(prompt[start...])))
        return parts
    }

    static func blankLabel(_ index: Int) -> String {
        blanks.indices.contains(index) ? blanks[index] : "(\(index + 1))"
    }

    /// Подсказка над заданием до проверки (`instruction` веба). «Выберите 2 ответа / 5 ответов» — слово «ответ» с
    /// падежами (решение Даши 15.12.2026: веб пишет «5 ответа», Android — «варианта»; оба выровнять задачами).
    static func instruction(_ q: Question) -> LocalizedStringResource {
        switch AnswerFormat.of(q) {
        case .numeric:
            return q.numericEntry?.format == .fraction
                ? "Введите ответ дробью. Сокращать не нужно." : "Введите ответ числом."
        case .passage:
            return "Нажмите на предложение в тексте."
        case .choice:
            if q.questionType == .multipleChoiceMulti {
                return q.selectCount == 0 ? "Выберите все подходящие варианты." : "Выберите \(q.selectCount) ответов."
            }
            if q.selectCount == 2 { return "Выберите два слова." }
            if q.groups.count > 1 { return "Выберите по одному слову для каждого пропуска." }
            return "Выберите один ответ."
        }
    }

    /// Название вопроса в шапке «Практики» и в разборе (`questionTitle` веба): у задания к тексту — «Reading
    /// Comprehension», у ввода и «Нескольких ответов» — своё название на языке интерфейса, у прочих — тип GRE.
    static func title(_ q: Question) -> String {
        if q.passage != nil { return "Reading Comprehension" }
        switch q.questionType {
        case .numericEntry:
            return q.numericEntry?.format == .fraction
                ? String(interface: "Ввод дробью") : String(interface: "Ввод числа")
        case .multipleChoiceMulti: return String(interface: "Несколько ответов")
        case .textCompletion, .sentenceEquivalence, .quantitativeComparison, .multipleChoice, .selectInPassage:
            return q.questionType.label
        }
    }

    static func typeLabel(_ q: Question) -> String {
        guard AnswerFormat.of(q) == .choice, q.questionType != .multipleChoiceMulti else { return title(q) }
        if q.groups.count > 1 { return q.questionType.label + " · " + String(interface: "\(q.groups.count) пропуска") }
        if q.selectCount > 1 { return q.questionType.label + " · " + String(interface: "два ответа") }
        return title(q)
    }

    static func missing(_ s: SessionModel.Screen) -> String? {
        guard !s.selection.isEmpty, !s.missing.isEmpty else { return nil }
        if s.question.groups.count > 1 {
            let numbers = s.missing.map(blankLabel).joined(separator: ", ")
            return s.missing.count == 1
                ? String(interface: "Осталось выбрать слово для пропуска \(numbers)")
                : String(interface: "Осталось выбрать слова для пропусков \(numbers)")
        }
        if s.question.questionType == .multipleChoiceMulti {
            return String(interface: "Выберите ещё \(s.question.selectCount - s.selection.count) ответов")
        }
        return s.question.selectCount > 1 ? String(interface: "Выберите ещё один ответ") : nil
    }

    static func answerList(_ q: Question, english: Bool) -> String {
        let options = q.groups.flatMap(\.options)
        // Вариант-предложение — в кавычках и без своей точки (#46); склейка «a, b и c» — как у Android и веба. Букв
        // у вариантов нет (PRODUCT.md, DESIGN.md, «Варианты ответа»): вариант назван своим текстом.
        let words = q.answer.compactMap { id in
            options.first { $0.id == id }.map { AnswerLabels.label(Math.plainText($0.text), english: english) }
        }
        guard words.count > 1 else { return words.joined() }
        return words.dropLast().joined(separator: ", ") + (english ? " and " : " и ") + (words.last ?? "")
    }

    /// Вердикт мини-проверки теории. У числа и текста ключ виден в самом задании (строка «Верный ответ», отметка
    /// «верное»), поэтому фраза короткая; без годного ключа (#47) — «проверить не удалось», как в тренировке.
    static func verdict(_ q: Question, chosen: [String], english: Bool) -> String {
        let answer = AnswerFormat.draftAnswer(q, chosen)
        if AnswerFormat.isCorrect(q, answer) { return english ? "Correct." : "Верно." }
        if AnswerFormat.of(q) != .choice {
            if AnswerFormat.keyMissing(q) {
                // В мини-проверке ничего не сохраняется («Ответ не идёт в статистику»), поэтому — только причина.
                return String(
                    "Проверить не удалось: у\u{00A0}задания нет ключа",
                    locale: Locale(identifier: english ? "en" : "ru"))
            }
            return english ? "Incorrect." : "Неверно."
        }
        let lead = chosen.isEmpty ? "" : (english ? "Incorrect. " : "Неверно. ")
        let key =
            english
            ? (q.answer.count > 1 ? "The answers are " : "The answer is ")
            : (q.answer.count > 1 ? "Верные ответы — " : "Верный ответ — ")
        return lead + key + answerList(q, english: english) + "."
    }
}

/// Условие и ответы задания в стиле B (`QuestionPrompt` и `Options` веба). До проверки — варианты для выбора; после —
/// условие с вписанным верным ответом, у Text Completion — строки «Ваш ответ / Верный ответ», у остальных — варианты с
/// отметками. compact — прошлый вопрос «Практики» и разбор: видны выбранный и верный, остальные — за «Все варианты».
/// Ввод числа и выбор предложения — свои компоненты (`NumericAnswerView`, `PassageText`).
struct SessionQuestion: View {
    let screen: SessionModel.Screen
    let onSelect: (String) -> Void
    /// Набор числа; onSubmit — Return в поле с годным ответом (главная кнопка сессии).
    var onChange: ([String]) -> Void = { _ in }
    var onSubmit: () -> Void = {}
    /// Фокус вошёл в поле числа или ушёл из него.
    var onInputFocus: (Bool) -> Void = { _ in }
    /// Рамки предложений для прокрутки сессии к выбранному с клавиатуры.
    var sentenceFrames: SentenceFrames?
    var compact = false
    /// Растёт, когда фокус нужно вернуть в поле числа (перенос из калькулятора).
    var fieldFocusRequest = 0
    /// Язык подписей вокруг задания для диктора («верный», «ваш ответ», «пропуск (i)»): nil — язык интерфейса; в
    /// мини-проверке теории — язык статьи (видимые подписи там берут его из `locale` окружения).
    var language: Locale?
    @State private var allOptions = false
    @Environment(\.textScale) private var textScale
    @Environment(\.gpType) private var type
    @Environment(\.gpWideLayout) private var wide
    private var chrome: Locale { language ?? InterfaceLocale.current }
    var question: Question { screen.question }
    private var revealed: Bool { screen.revealed }
    private var many: Bool { question.groups.count > 1 }
    private var single: Bool { question.selectCount == 1 }

    var body: some View {
        VStack(alignment: .leading, spacing: GPSpace.s20) {
            if question.questionType == .quantitativeComparison {
                quantities
            } else if Math.hasMath(question.prompt), !hasBlanks {
                MathAwareText(text: question.prompt, role: promptRole, pretty: true)
                    .foregroundStyle(revealed ? Color(.text2) : Color(.text))
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("question.prompt")
            } else {
                // «Красивый» перенос и здесь (#142, внешнее ревью): условие без формул или с пропусками.
                PrettyColumn(pair: promptPair?.words, style: type[keyPath: promptRole]) { bind in
                    Text(prompt(scale: textScale, bind: bind)).gpText(promptRole)
                        .foregroundStyle(revealed ? Color(.text2) : Color(.text))
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityLabel(Text(verbatim: spokenPrompt)).accessibilityIdentifier("question.prompt")
                }
            }
            switch screen.format {
            case .numeric:
                NumericAnswerView(
                    question: question, selection: screen.selection, revealed: revealed, onChange: onChange,
                    onSubmit: onSubmit, onFocus: onInputFocus, language: chrome, focusRequest: fieldFocusRequest
                ).id(question.id)
            case .passage:
                PassageText(
                    question: question, selection: screen.selection, revealed: revealed, onSelect: onSelect,
                    language: chrome, frames: sentenceFrames)
            case .choice:
                if revealed && question.questionType == .textCompletion && !allOptions {
                    answerTable
                } else {
                    options
                }
            }
        }
        .foregroundStyle(Color(.text)).frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: question.id) { _, _ in allOptions = false }
    }

    /// После проверки условие — второстепенный текст размером основного, как `.question[data-revealed]` веба.
    private var promptRole: KeyPath<GPType, GPTextStyle> { revealed ? \.body : wide ? \.qTextWide : \.qText }

    private var hasBlanks: Bool {
        TrainingText.promptParts(question).contains { if case .blank = $0 { true } else { false } }
    }

    /// Варианты и задание Quant — по-английски, как на экзамене: формулы VoiceOver читает английскими словами.
    private func spoken(_ text: String) -> String { Math.spokenText(text, english: true) }

    /// Пропуск — подчёркнутое место с выбранным словом (после проверки — верным, цветом `right`); пустой — шириной в
    /// несколько знаков, как `min-width` у `.blank` веба. Знак препинания после пропуска не уходит на новую строку.
    /// Пара последних слов условия (`PrettyWrap`): только когда условие кончается текстом, а не пропуском.
    private var promptPair: PrettyWrap.Pair? {
        guard case let .text(literal) = TrainingText.promptParts(question).last else { return nil }
        return PrettyWrap.lastPair(PrettyWrap.noBreakBeforeDash(Math.plainText(literal)), marks: false)
    }

    /// bind — связать два последних слова (пара входит в колонку, `PrettyColumn`); тире не начинает строку всегда.
    func prompt(scale: CGFloat, bind: Bool = false) -> AttributedString {
        let chosen = revealed ? question.answer : screen.selection
        var text = AttributedString()
        let parts = TrainingText.promptParts(question)
        for (position, part) in parts.enumerated() {
            guard case let .blank(index) = part else {
                // Формула в задании с пропусками — строкой без вёрстки, как на вебе и Android.
                if case let .text(literal) = part {
                    let plain = PrettyWrap.noBreakBeforeDash(Math.plainText(literal))
                    let last = bind && position == parts.count - 1
                    text.append(
                        AttributedString(last ? PrettyWrap.lastPair(plain, marks: false)?.bound ?? plain : plain))
                }
                continue
            }
            let options =
                question.groups.indices.contains(index)
                ? question.groups[index].options.filter { chosen.contains($0.id) } : []
            let word = options.map { Math.plainText($0.text) }.joined(separator: " / ")
            // Пробелы цифровой ширины неразрывны: пустой пропуск не теряет подчёркивание на переносе строки, а короткое
            // слово добирается до ширины в шесть знаков (`min-width` у `.blank` веба); длинное — без лишних отступов.
            let padding = String(repeating: "\u{2007}", count: max(0, (6 - word.count) / 2))
            var blank = AttributedString(
                word.isEmpty ? String(repeating: "\u{2007}", count: 6) : padding + word + padding)
            let color = revealed ? Color(.right) : Color(.text)
            blank.foregroundColor = color
            blank.underlineStyle = Text.LineStyle(pattern: .solid, color: color)
            text.append(AttributedString("\u{2060}"))
            text.append(blank)
            if many {
                var label = AttributedString("\u{00A0}" + TrainingText.blankLabel(index))
                label.foregroundColor = Color(.text3)
                label.font = .gp(type.caption, scale: scale)
                text.append(label)
            }
            text.append(AttributedString("\u{2060}"))
        }
        return text
    }

    var spokenPrompt: String {
        let chosen = revealed ? question.answer : screen.selection
        return TrainingText.promptParts(question).map { part in
            switch part {
            case let .text(literal): return spoken(literal)
            case let .blank(index):
                let word = question.groups[index].options.filter { chosen.contains($0.id) }.map { spoken($0.text) }
                let label = String("пропуск \(TrainingText.blankLabel(index))", locale: chrome)
                return " " + (word.isEmpty ? label : label + ": " + word.joined(separator: ", ")) + " "
            }
        }.joined()
    }

    private var quantities: some View {
        VStack(spacing: GPSpace.s16) {
            if let condition = question.condition {
                MathAwareText(text: condition, role: wide ? \.qTextWide : \.qText, pretty: true).multilineTextAlignment(
                    .center
                )
                .accessibilityIdentifier("question.condition")
            }
            HStack(alignment: .top, spacing: GPSpace.s12) {
                quantity("Quantity A", value: question.quantityA ?? "")
                quantity("Quantity B", value: question.quantityB ?? "")
            }
        }.frame(maxWidth: .infinity)
    }

    /// Подписи величин — по-английски, как на экзамене и на вебе («Quantity A»).
    private func quantity(_ label: String, value: String) -> some View {
        VStack(spacing: GPSpace.s8) {
            Text(verbatim: label).gpText(\.meta).foregroundStyle(Color(.text3))
            MathAwareText(text: value, role: \.h2, serif: true, pretty: true).fixedSize(
                horizontal: false, vertical: true)
        }.multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(GPSpace.s16)
            .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m))
            .overlay(RoundedRectangle(cornerRadius: GPRadius.m).stroke(Color(.line), lineWidth: GPSize.hairline))
            .accessibilityElement(children: .combine)
    }

    // MARK: Text Completion после проверки — «Ваш ответ / Верный ответ» по пропускам.

    private var answerTable: some View {
        VStack(alignment: .leading, spacing: GPSpace.s12) {
            ForEach(Array(question.groups.enumerated()), id: \.offset) { index, group in
                let yours = group.options.filter { screen.selection.contains($0.id) }
                let correct = group.options.filter { question.answer.contains($0.id) }
                let right = !yours.isEmpty && yours.allSatisfy { question.answer.contains($0.id) }
                VStack(alignment: .leading, spacing: GPSpace.s8) {
                    if many { blankNote(index) }
                    if !yours.isEmpty {
                        answerRow("Ваш ответ", words: yours, right: right)
                    }
                    if !right { answerRow("Верный ответ", words: correct, right: true) }
                }
                .accessibilityElement(children: .combine)
            }
            if compact { allOptionsToggle }
        }
        .accessibilityIdentifier("question.answers")
    }

    private func answerRow(_ title: LocalizedStringKey, words: [Components.Schemas.QuestionOption], right: Bool)
        -> some View
    {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: GPSpace.s12) {
                Text(title).gpText(\.meta).foregroundStyle(Color(.text3))
                Spacer(minLength: 0)
                pill(words, right: right)
            }
            VStack(alignment: .leading, spacing: GPSpace.s6) {
                Text(title).gpText(\.meta).foregroundStyle(Color(.text3))
                pill(words, right: right)
            }
        }
    }

    private func pill(_ words: [Components.Schemas.QuestionOption], right: Bool) -> some View {
        HStack(spacing: GPSpace.s6) {
            Image(systemName: right ? "checkmark" : "xmark").font(.system(size: GPSpace.s12, weight: .bold))
                .accessibilityHidden(true)
            Text(verbatim: words.map { Math.plainText($0.text) }.joined(separator: " / ")).gpText(\.answer)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityLabel(Text(verbatim: words.map { spoken($0.text) }.joined(separator: ", ")))
        }
        .foregroundStyle(right ? Color(.right) : Color(.wrong))
        .padding(.horizontal, GPSpace.s12).padding(.vertical, GPSpace.s6)
        .background(right ? Color(.rightSoft) : Color(.wrongSoft), in: Capsule())
    }

    private func blankNote(_ index: Int) -> some View {
        Text(verbatim: String("пропуск \(TrainingText.blankLabel(index))", locale: chrome)).gpText(\.meta)
            .foregroundStyle(Color(.text3))
    }

    private var allOptionsToggle: some View {
        Button(allOptions ? "Свернуть варианты" : "Все варианты") { allOptions.toggle() }
            .buttonStyle(TextActionStyle()).accessibilityIdentifier("question.allOptions")
    }

    // MARK: Варианты.

    private var options: some View {
        VStack(alignment: .leading, spacing: GPSpace.s16) {
            ForEach(Array(question.groups.enumerated()), id: \.offset) { index, group in
                VStack(alignment: .leading, spacing: GPSpace.s8) {
                    if many { blankNote(index) }
                    ForEach(shown(group), id: \.id) { option in
                        optionButton(option, blank: many ? index : nil)
                    }
                }
            }
            if revealed && compact { allOptionsToggle }
        }
    }

    private func shown(_ group: Components.Schemas.OptionGroup) -> [Components.Schemas.QuestionOption] {
        guard revealed, compact, !allOptions else { return group.options }
        return group.options.filter { screen.selection.contains($0.id) || question.answer.contains($0.id) }
    }

    private enum Result { case none, correct, missed, wrong }

    private func optionButton(_ option: Components.Schemas.QuestionOption, blank: Int?) -> some View {
        let checked = screen.selection.contains(option.id)
        let correct = revealed && question.answer.contains(option.id)
        let result: Result = correct ? (checked ? .correct : .missed) : revealed && checked ? .wrong : .none
        return Button {
            onSelect(option.id)
        } label: {
            optionRow(option, checked: checked, result: result)
        }
        .buttonStyle(PressScaleStyle()).disabled(revealed)
        .accessibilityLabel(
            Text(
                verbatim: (blank.map { String("пропуск \(TrainingText.blankLabel($0))", locale: chrome) + ", " } ?? "")
                    + spoken(option.text))
        )
        .accessibilityValue(Text(verbatim: state(checked: checked, result: result)))
        .accessibilityAddTraits(checked ? .isSelected : [])
        .accessibilityIdentifier("option.\(option.id)")
    }

    private func state(checked: Bool, result: Result) -> String {
        switch result {
        case .none: String(checked ? "Выбран" : "Не выбран", locale: chrome)
        case .correct: String("верный, ваш ответ", locale: chrome)
        case .missed: String("верный", locale: chrome)
        case .wrong: String("ваш ответ", locale: chrome)
        }
    }

    private func optionRow(_ option: Components.Schemas.QuestionOption, checked: Bool, result: Result) -> some View {
        let tint: Color =
            switch result {
            case .correct, .missed: Color(.right)
            case .wrong: Color(.wrong)
            case .none: checked ? Color(.text) : Color(.text3)
            }
        return HStack(spacing: GPSpace.s14) {
            ChoiceIndicator(many: !single, checked: checked, tint: tint)
            MathAwareText(text: option.text, role: \.opt, pretty: true).frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
            if result != .none {
                Text(result == .wrong ? "ваш ответ" : "верный").gpText(\.caption).fontWeight(.semibold)
                    .foregroundStyle(tint).fixedSize()
            }
        }
        .frame(minHeight: GPSize.opt - GPSpace.s24).padding(.horizontal, GPSpace.s16).padding(.vertical, GPSpace.s12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m))
        .overlay { border(checked: checked, result: result) }
        .contentShape(RoundedRectangle(cornerRadius: GPRadius.m))
    }

    /// Рамка варианта (`.option` веба): обычная — линия; выбранный — две линии `text`; после проверки верный — `right`,
    /// пропущенный верный — пунктир `right`, неверно выбранный — `wrong`.
    @ViewBuilder private func border(checked: Bool, result: Result) -> some View {
        let shape = RoundedRectangle(cornerRadius: GPRadius.m)
        switch result {
        case .correct: shape.strokeBorder(Color(.right), lineWidth: GPSize.hairline * 2)
        case .missed:
            shape.strokeBorder(Color(.right), style: StrokeStyle(lineWidth: GPSize.hairline * 2, dash: [GPSpace.s6]))
        case .wrong: shape.strokeBorder(Color(.wrong), lineWidth: GPSize.hairline * 2)
        case .none:
            shape.strokeBorder(
                checked ? Color(.text) : Color(.line), lineWidth: checked ? GPSize.hairline * 2 : GPSize.hairline)
        }
    }
}

/// Отметка варианта (DESIGN.md, «Варианты ответа»): овал — один ответ, квадрат — несколько, без букв. Выбранный — овал
/// с точкой или закрашенный квадрат с галочкой; после проверки — цветом верного или неверного, как на вебе.
struct ChoiceIndicator: View {
    let many: Bool
    let checked: Bool
    let tint: Color

    var body: some View {
        // Овал — настоящий круг: скругление прямоугольника SwiftUI по умолчанию «непрерывное» и даёт не круг.
        let shape =
            many
            ? AnyShape(RoundedRectangle(cornerRadius: GPRadius.s / 2, style: .circular)) : AnyShape(Circle())
        ZStack {
            if checked && many {
                shape.fill(tint)
                Image(systemName: "checkmark").font(.system(size: GPSpace.s10, weight: .bold)).foregroundStyle(
                    Color(.bg))
            } else {
                shape.stroke(tint, lineWidth: GPSize.hairline * 2).padding(GPSize.hairline)
                if checked { Circle().fill(tint).frame(width: GPSpace.s10, height: GPSpace.s10) }
            }
        }
        .frame(width: GPSpace.s20, height: GPSpace.s20).accessibilityHidden(true)
    }
}

/// Вердикт над заданием (`Verdict` веба): кружок со значком и «Верно.», «Неверно.», «Разберём» с пометкой о «Повторить
/// мои ошибки» или «без ответа». english — язык разбора.
struct SessionVerdict: View {
    let screen: SessionModel.Screen
    let english: Bool
    /// Фокус диктора на вердикте сразу после «Проверить» (`role="status"` у веба): кнопка под пальцем сменилась.
    var focus: AccessibilityFocusState<Bool>.Binding?

    private enum Kind { case correct, wrong, dontKnow, unanswered, unchecked }

    private var kind: Kind {
        if screen.answer?.dontKnow == true { return .dontKnow }
        if !screen.selection.contains(where: { !$0.isEmpty }) { return .unanswered }
        // Без годного ключа ответ не проверить: ни «Верно», ни «Неверно» (#47, решение Даши 04.12.2026).
        if AnswerFormat.keyMissing(screen.question) { return .unchecked }
        return AnswerFormat.isCorrect(screen.question, screen.draft) ? .correct : .wrong
    }

    var body: some View {
        let kind = kind
        let locale = Locale(identifier: english ? "en" : "ru")
        // Значок — у первой строки вердикта, а не по центру всего блока с пометкой (#134, решение Даши 15.12.2026).
        HStack(alignment: .firstLineCenter, spacing: GPSpace.s12) {
            ZStack {
                Circle().fill(
                    kind == .correct ? Color(.rightSoft) : kind == .wrong ? Color(.wrongSoft) : Color(.surface2))
                Image(systemName: icon(kind)).font(.system(size: GPSpace.s14, weight: .bold))
                    .foregroundStyle(
                        kind == .correct ? Color(.right) : kind == .wrong ? Color(.wrong) : Color(.text2))
            }
            .frame(width: GPSpace.s32, height: GPSpace.s32).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: GPSpace.s2) {
                // Вердикт — текст-заголовок со своим идентификатором: диктор и сценарии находят его как строку.
                // «Красивый» перенос (#142): «удалось» не остаётся одно на строке.
                MathAwareText(text: title(kind, locale: locale), role: \.h3, english: english, pretty: true)
                    .fixedSize(horizontal: false, vertical: true)
                    .foregroundStyle(kind == .correct ? Color(.right) : kind == .wrong ? Color(.wrong) : Color(.text))
                    .firstLineCenter(\.h3)
                    .accessibilityAddTraits(.isHeader).accessibilityIdentifier("explanation.verdict")
                    .optionalAccessibilityFocus(focus)
                if kind == .dontKnow {
                    MathAwareText(
                        text: String("Задание попадёт в\u{00A0}«Повторить мои ошибки»", locale: locale), role: \.meta,
                        english: english, pretty: true
                    )
                    .foregroundStyle(Color(.text3)).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func icon(_ kind: Kind) -> String {
        switch kind {
        case .correct: "checkmark"
        case .wrong: "xmark"
        case .dontKnow: "book"
        case .unanswered: "minus"
        case .unchecked: "info"
        }
    }

    private func title(_ kind: Kind, locale: Locale) -> String {
        switch kind {
        case .correct: String("Верно.", locale: locale)
        case .wrong: String("Неверно.", locale: locale)
        case .dontKnow: String("Разберём", locale: locale)
        case .unanswered: String(interface: "без ответа")
        case .unchecked: String("Ответ сохранён\u{00A0}— проверить не удалось", locale: locale)
        }
    }
}

/// Состояние разбора — язык и «Почему не …?»: его держит сессия тренировки и мини-проверка теории (R18).
@MainActor
protocol ExplanationControls: AnyObject, Observable {
    var english: Bool? { get set }
    var whyNotOpen: Bool { get set }
}

extension SessionModel: ExplanationControls {}

/// Разбор задания (`Explanation` веба): над ним линия, заголовок «Разбор» с RU/EN, решение с выделениями маркером,
/// «Почему не …?» и строка темы теории. nested — внутри мини-проверки теории: заголовок ниже, своего RU/EN нет (язык —
/// язык всей страницы).
struct SessionExplanation<Model: ExplanationControls>: View {
    @Bindable var model: Model
    let screen: SessionModel.Screen
    var nested = false
    @Environment(\.locale) private var locale
    private var english: Bool { model.english ?? (locale.language.languageCode?.identifier == "en") }

    var body: some View {
        let q = screen.question
        let wrong = q.explanation.options.filter {
            screen.selection.contains($0.optionId) && !q.answer.contains($0.optionId)
        }
        VStack(alignment: .leading, spacing: GPSpace.s16) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: GPSpace.s12) {
                    heading
                    Spacer(minLength: 0)
                    languageSwitch
                }
                VStack(alignment: .leading, spacing: GPSpace.s12) {
                    heading
                    languageSwitch
                }
            }
            MathAwareText(
                text: english ? q.explanation.solution.en : q.explanation.solution.ru, role: \.explainBody,
                english: english, marks: true, pretty: true
            ).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("explanation.solution")
            if !wrong.isEmpty {
                let words = AnswerLabels.list(
                    q.groups.flatMap(\.options).filter { screen.selection.contains($0.id) && !q.answer.contains($0.id) }
                        .map { Math.plainText($0.text) },
                    english: english)
                Button {
                    model.whyNotOpen.toggle()
                } label: {
                    Text(verbatim: english ? "Why not \(words)?" : "Почему не \(words)?").gpText(\.action)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, GPSpace.s16).padding(.vertical, GPSpace.s8)
                        .frame(minHeight: GPSize.tapTarget)
                        .background(Color(.surface2), in: RoundedRectangle(cornerRadius: GPRadius.m))
                }
                .buttonStyle(PressScaleStyle()).foregroundStyle(Color(.text))
                .accessibilityValue(model.whyNotOpen ? Text("Развёрнуто") : Text("Свёрнуто"))
                .accessibilityIdentifier("explanation.whyNotToggle")
                if model.whyNotOpen {
                    VStack(alignment: .leading, spacing: GPSpace.s12) {
                        ForEach(wrong, id: \.optionId) { explanation in
                            MathAwareText(
                                text: english ? explanation.text.en : explanation.text.ru, role: \.explainBody,
                                english: english, marks: true, pretty: true
                            ).fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .accessibilityIdentifier("explanation.whyNot")
                        }
                    }
                    .padding(GPSpace.s16)
                    .background(Color(.surface2), in: RoundedRectangle(cornerRadius: GPRadius.m))
                }
            }
            // Тема для повторения — последней в разборе (DESIGN.md, «Сессия и разбор»), только если есть статья.
            if q.hasTheory == true {
                TheoryTopicLink(topicID: q.topicId, title: q.topicTitle, minutes: q.theoryMinutes, english: english)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(.top, GPSpace.s24)
        .overlay(alignment: .top) {
            Rectangle().fill(Color(.line)).frame(height: GPSize.hairline).accessibilityHidden(true)
        }
        .foregroundStyle(Color(.text)).accessibilityElement(children: .contain)
        .accessibilityIdentifier("explanation")
    }

    private var heading: some View {
        Text(verbatim: english ? "Explanation" : "Разбор").gpText(nested ? \.h3 : \.h2)
            .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private var languageSwitch: some View {
        if !nested {
            LanguageSwitch(label: "Язык разбора", english: Binding(get: { english }, set: { model.english = $0 }))
                .accessibilityIdentifier("explanation.language")
        }
    }
}
