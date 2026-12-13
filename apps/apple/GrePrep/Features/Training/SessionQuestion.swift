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

    static func typeLabel(_ q: Question) -> String {
        if q.groups.count > 1 { return q.questionType.label + " · " + String(interface: "\(q.groups.count) пропуска") }
        if q.selectCount > 1 { return q.questionType.label + " · " + String(interface: "два ответа") }
        return q.questionType.label
    }

    static func missing(_ s: SessionModel.Screen) -> String? {
        guard !s.selection.isEmpty, !s.missing.isEmpty else { return nil }
        if s.question.groups.count > 1 {
            let numbers = s.missing.map(blankLabel).joined(separator: ", ")
            return s.missing.count == 1
                ? String(interface: "Осталось выбрать слово для пропуска \(numbers)")
                : String(interface: "Осталось выбрать слова для пропусков \(numbers)")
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

    static func verdict(_ q: Question, chosen: [String], english: Bool) -> String {
        if !chosen.isEmpty && TrainingRules.isCorrect(q, chosen) { return english ? "Correct." : "Верно." }
        let lead = chosen.isEmpty ? "" : (english ? "Incorrect. " : "Неверно. ")
        let key =
            english
            ? (q.answer.count > 1 ? "The answers are " : "The answer is ")
            : (q.answer.count > 1 ? "Верные ответы — " : "Верный ответ — ")
        return lead + key + answerList(q, english: english) + "."
    }
}

/// Условие и варианты остаются рядом после ответа: правильный и выбранный различаются цветом и словами.
struct SessionQuestion: View {
    let screen: SessionModel.Screen
    let onSelect: (String) -> Void
    var onReport: (() -> Void)?
    /// Тип задания над условием. В мини-проверке теории его нет, как на вебе: там вопрос — часть статьи.
    var showsHeading = true
    @Environment(\.textScale) private var textScale
    /// Язык подписей вокруг задания для диктора («верный», «ваш ответ», «Пропуск 1»): nil — язык интерфейса; в
    /// мини-проверке теории — язык статьи (видимые подписи там берут его из `locale` окружения).
    var language: Locale?
    private var chrome: Locale { language ?? InterfaceLocale.current }
    @Environment(\.gpType) private var type
    @Environment(\.gpWideLayout) private var wide
    var section: StudySection { StudySection(screen.training.session.section) }
    var question: Question { screen.question }

    var body: some View {
        VStack(alignment: .leading, spacing: GPSpace.s20) {
            if showsHeading {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: GPSpace.s12) {
                        typeLabel
                        Spacer(minLength: GPSpace.s12)
                        reportButton
                    }
                    VStack(alignment: .leading, spacing: GPSpace.s4) {
                        typeLabel
                        reportButton
                    }
                }
            }
            if question.questionType == .quantitativeComparison {
                quantities
            } else if Math.hasMath(question.prompt), !hasBlanks {
                MathAwareText(text: question.prompt, role: wide ? \.qTextWide : \.qText)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("question.prompt")
            } else {
                Text(prompt(scale: textScale)).gpText(wide ? \.qTextWide : \.qText).fixedSize(
                    horizontal: false, vertical: true
                )
                .accessibilityLabel(Text(verbatim: spokenPrompt)).accessibilityIdentifier("question.prompt")
            }
            ForEach(Array(question.groups.enumerated()), id: \.offset) { index, group in
                if screen.revealed {
                    revealed(group, index: index)
                } else if question.groups.count > 1 {
                    VStack(alignment: .leading, spacing: GPSpace.s8) {
                        Text(verbatim: TrainingText.blankLabel(index)).gpText(\.meta)
                            .foregroundStyle(Color(.text3)).accessibilityLabel("Пропуск \(index + 1)")
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: GPSpace.s8) { chips(group, index: index) }
                            VStack(alignment: .leading, spacing: GPSpace.s8) { chips(group, index: index) }
                        }
                    }
                } else {
                    VStack(spacing: GPSpace.s8) {
                        ForEach(group.options, id: \.id) { option in
                            Button {
                                onSelect(option.id)
                            } label: {
                                optionRow(option, mark: screen.selection.contains(option.id) ? .selected : .none)
                            }.buttonStyle(PressScaleStyle())
                                .accessibilityLabel(Text(verbatim: spoken(option.text)))
                                .accessibilityValue(
                                    screen.selection.contains(option.id) ? Text("Выбран") : Text("Не выбран")
                                )
                                .accessibilityAddTraits(screen.selection.contains(option.id) ? .isSelected : [])
                                .accessibilityIdentifier("option.\(option.id)")
                        }
                    }
                }
            }
        }.foregroundStyle(Color(.text)).frame(maxWidth: .infinity, alignment: .leading)
    }

    private var typeLabel: some View {
        Text(verbatim: TrainingText.typeLabel(question)).gpText(\.meta)
            .foregroundStyle(section.ink).accessibilityAddTraits(.isHeader)
    }

    /// «Сообщить об ошибке» — действие с флажком у края строки, как ссылка жалобы на вебе, а не серая подпись вплотную
    /// к типу задания (#98).
    @ViewBuilder private var reportButton: some View {
        if let onReport {
            Button(action: onReport) {
                Label {
                    Text("Сообщить об ошибке")
                } icon: {
                    Image(systemName: "flag").frame(width: GPSize.iconSm).accessibilityHidden(true)
                }
            }
            .buttonStyle(TextActionStyle()).accessibilityIdentifier("question.report")
        }
    }

    private var hasBlanks: Bool {
        TrainingText.promptParts(question).contains { if case .blank = $0 { true } else { false } }
    }

    /// Варианты и задание Quant — по-английски, как на экзамене: формулы VoiceOver читает английскими словами.
    private func spoken(_ text: String) -> String { Math.spokenText(text, english: true) }

    func prompt(scale: CGFloat) -> AttributedString {
        let chosen = screen.revealed ? question.answer : screen.selection
        var text = AttributedString()
        for part in TrainingText.promptParts(question) {
            guard case let .blank(index) = part else {
                // Формула в задании с пропусками — строкой без вёрстки, как на вебе и Android.
                if case let .text(literal) = part { text.append(AttributedString(Math.plainText(literal))) }
                continue
            }
            let many = question.groups.count > 1
            if many {
                var label = AttributedString(TrainingText.blankLabel(index) + " ")
                label.foregroundColor = Color(.text2)
                label.font = .gp(type.caption, scale: scale)
                text.append(label)
            }
            let option =
                question.groups.indices.contains(index)
                ? question.groups[index].options.first { chosen.contains($0.id) } : nil
            var blank = AttributedString(many ? option.map { Math.plainText($0.text) } ?? "_______" : "_______")
            blank.foregroundColor = many && option != nil ? Color(screen.revealed ? .right : .text) : Color(.text2)
            text.append(blank)
        }
        return text
    }
    var spokenPrompt: String {
        let chosen = screen.revealed ? question.answer : screen.selection
        return TrainingText.promptParts(question).map { part in
            switch part {
            case let .text(literal): return spoken(literal)
            case let .blank(index):
                let option = question.groups[index].options.first { chosen.contains($0.id) }
                return " " + (option.map { spoken($0.text) } ?? String("Пропуск \(index + 1)", locale: chrome)) + " "
            }
        }.joined()
    }

    private var quantities: some View {
        VStack(spacing: GPSpace.s16) {
            if let condition = question.condition {
                MathAwareText(text: condition, role: wide ? \.qTextWide : \.qText).multilineTextAlignment(.center)
                    .accessibilityIdentifier("question.condition")
            }
            HStack(alignment: .top, spacing: GPSpace.s12) {
                quantity("Величина A", value: question.quantityA ?? "")
                quantity("Величина B", value: question.quantityB ?? "")
            }
        }.frame(maxWidth: .infinity)
    }
    private func quantity(_ label: LocalizedStringKey, value: String) -> some View {
        VStack(spacing: GPSpace.s8) {
            Text(label).gpText(\.meta).foregroundStyle(Color(.text3))
            MathAwareText(text: value, role: \.opt, serif: true).fixedSize(horizontal: false, vertical: true)
        }.multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(GPSpace.s16)
            .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.l))
            .accessibilityElement(children: .combine)
    }

    private func chips(_ group: Components.Schemas.OptionGroup, index: Int) -> some View {
        ForEach(group.options, id: \.id) { option in
            let selected = screen.selection.contains(option.id)
            Button {
                onSelect(option.id)
            } label: {
                Text(verbatim: Math.plainText(option.text)).gpText(\.opt).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, GPSpace.s14).padding(.vertical, GPSpace.s8)
                    .frame(minHeight: GPSize.tapTarget)
                    .background(
                        selected ? Color(.surface2) : Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m)
                    )
                    .overlay {
                        if selected {
                            RoundedRectangle(cornerRadius: GPRadius.m).stroke(
                                Color(.text), lineWidth: GPSize.hairline)
                        }
                    }
            }.buttonStyle(PressScaleStyle())
                .accessibilityLabel("Пропуск \(index + 1), \(spoken(option.text))")
                .accessibilityValue(selected ? Text("Выбран") : Text("Не выбран"))
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier("option.\(option.id)")
        }
    }

    private enum Mark { case none, selected, correct, wrong }
    private func optionRow(_ option: Components.Schemas.QuestionOption, mark: Mark) -> some View {
        HStack(spacing: GPSpace.s12) {
            ChoiceIndicator(
                many: question.selectCount != 1, checked: screen.selection.contains(option.id),
                tint: mark == .correct
                    ? Color(.right)
                    : mark == .wrong
                        ? Color(.wrong)
                        : mark == .selected
                            ? Color(.text) : Color(.text3))
            MathAwareText(text: option.text, role: \.opt).frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
            if mark == .correct || mark == .wrong {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: GPSpace.s8) { markLabel(mark) }
                    VStack(spacing: GPSpace.s4) { markLabel(mark) }
                }.foregroundStyle(mark == .correct ? Color(.right) : Color(.wrong))
            }
        }.frame(minHeight: GPSize.opt).padding(.horizontal, GPSpace.s12).padding(.vertical, GPSpace.s8)
            .background(
                mark == .selected ? Color(.surface2) : mark == .correct ? Color(.rightSoft) : Color(.surface),
                in: RoundedRectangle(cornerRadius: GPRadius.m)
            )
            .overlay {
                if mark == .selected {
                    RoundedRectangle(cornerRadius: GPRadius.m).stroke(Color(.text), lineWidth: GPSize.hairline)
                }
            }
    }
    @ViewBuilder private func markLabel(_ mark: Mark) -> some View {
        Text(mark == .correct ? "верный" : "ваш ответ").gpText(\.meta)
        Image(systemName: mark == .correct ? "checkmark.circle.fill" : "xmark.circle.fill").accessibilityHidden(true)
    }

    private func revealed(_ group: Components.Schemas.OptionGroup, index: Int) -> some View {
        VStack(alignment: .leading, spacing: GPSpace.s8) {
            if question.groups.count > 1 {
                Text(verbatim: TrainingText.blankLabel(index)).gpText(\.meta).foregroundStyle(
                    Color(.text3))
            }
            ForEach(
                group.options.filter { question.answer.contains($0.id) || screen.selection.contains($0.id) }, id: \.id
            ) { option in
                VStack(alignment: .leading, spacing: GPSpace.s4) {
                    optionRow(option, mark: question.answer.contains(option.id) ? .correct : .wrong)
                    if question.answer.contains(option.id), screen.selection.contains(option.id) {
                        Text("ваш ответ").gpText(\.meta).foregroundStyle(Color(.right))
                            .padding(.horizontal, GPSpace.s12)
                    }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(verbatim: spoken(option.text)))
                .accessibilityValue(
                    Text(
                        verbatim: [
                            question.answer.contains(option.id) ? String("верный", locale: chrome) : "",
                            screen.selection.contains(option.id) ? String("ваш ответ", locale: chrome) : "",
                        ].filter { !$0.isEmpty }.joined(separator: ", ")))
            }
            let rest = group.options.filter { !question.answer.contains($0.id) && !screen.selection.contains($0.id) }
            if !rest.isEmpty {
                MathAwareText(text: rest.map(\.text).joined(separator: " · "), role: \.meta)
                    .foregroundStyle(Color(.text3)).padding(.horizontal, GPSpace.s12)
                    .accessibilityLabel("Остальные варианты: \(rest.map { spoken($0.text) }.joined(separator: ", "))")
            }
        }
    }
}

/// Отметка варианта (DESIGN.md, «Варианты ответа»): овал — один ответ, квадрат — несколько, без букв. Выбранный — овал
/// с точкой или закрашенный квадрат с галочкой; после проверки — цветом верного или неверного, как на вебе.
private struct ChoiceIndicator: View {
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

/// Состояние разбора — язык и «Почему не …?»: его держит сессия тренировки и мини-проверка теории (R18).
@MainActor
protocol ExplanationControls: AnyObject, Observable {
    var english: Bool? { get set }
    var whyNotOpen: Bool { get set }
}

extension SessionModel: ExplanationControls {}

struct SessionExplanation<Model: ExplanationControls>: View {
    @Bindable var model: Model
    let screen: SessionModel.Screen
    /// Свой переключатель RU/EN. В мини-проверке теории его нет: язык там — язык всей страницы, и у неё уже есть
    /// переключатель наверху (как на вебе и Android).
    var showsLanguage = true
    /// Вердикт с узлом и нитью — в тренировке. Мини-проверка теории показывает вердикт над условием (как веб), а разбор
    /// под заданием — отдельным блоком «Разбор» за линией.
    var showsVerdict = true
    @Environment(\.locale) private var locale
    @ScaledMetric(relativeTo: .title) private var nodeSize = GPSize.icon
    private var english: Bool { model.english ?? (locale.language.languageCode?.identifier == "en") }

    var body: some View {
        let q = screen.question
        let correct = !screen.selection.isEmpty && TrainingRules.isCorrect(q, screen.selection)
        if showsVerdict {
            HStack(alignment: .top, spacing: GPSpace.s14) {
                Image(systemName: correct ? "checkmark.circle.fill" : "xmark.circle.fill")
                    .gpText(\.h2).foregroundStyle(correct ? Color(.right) : Color(.wrong))
                    .frame(width: nodeSize, height: nodeSize)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: GPSpace.s12) {
                    Text(verbatim: TrainingText.verdict(q, chosen: screen.selection, english: english)).gpText(\.answer)
                        .fontWeight(.semibold).accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier("explanation.verdict")
                    details
                }.frame(maxWidth: .infinity, alignment: .leading)
            }.background(alignment: .leading) {
                // Нить продолжает узел до конца разбора; фон получает его готовую высоту и не растягивает текст.
                VStack(spacing: GPSpace.s4) {
                    Color.clear.frame(height: nodeSize)
                    Rectangle().fill(Color(.line)).frame(width: GPSize.hairline)
                }.frame(width: nodeSize).accessibilityHidden(true)
            }.foregroundStyle(Color(.text)).accessibilityElement(children: .contain)
                .accessibilityIdentifier("explanation")
        } else {
            VStack(alignment: .leading, spacing: GPSpace.s16) {
                Text(verbatim: english ? "Explanation" : "Разбор").gpText(\.h3).accessibilityAddTraits(.isHeader)
                details
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.top, GPSpace.s24)
            .overlay(alignment: .top) {
                Rectangle().fill(Color(.line)).frame(height: GPSize.hairline).accessibilityHidden(true)
            }
            .foregroundStyle(Color(.text)).accessibilityElement(children: .contain)
            .accessibilityIdentifier("explanation")
        }
    }

    /// Решение, «Почему не …?» и строка темы — общие для тренировки и мини-проверки.
    @ViewBuilder private var details: some View {
        let q = screen.question
        let wrong = q.explanation.options.filter {
            screen.selection.contains($0.optionId) && !q.answer.contains($0.optionId)
        }
        MathAwareText(
            text: english ? q.explanation.solution.en : q.explanation.solution.ru, role: \.explainBody,
            english: english, marks: true
        ).fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("explanation.solution")
        if !wrong.isEmpty || showsLanguage {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: GPSpace.s8) { controls(wrongAvailable: !wrong.isEmpty) }
                VStack(alignment: .leading, spacing: GPSpace.s8) { controls(wrongAvailable: !wrong.isEmpty) }
            }
        }
        if model.whyNotOpen {
            ForEach(wrong, id: \.optionId) { explanation in
                MathAwareText(
                    text: english ? explanation.text.en : explanation.text.ru, role: \.explainBody,
                    english: english, marks: true
                ).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(GPSpace.s16)
                    .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.l))
                    .accessibilityIdentifier("explanation.whyNot")
            }
        }
        // Тема для повторения — последней в разборе (DESIGN.md, «Сессия и разбор»), только если есть статья.
        if q.hasTheory == true {
            TheoryTopicLink(topicID: q.topicId, title: q.topicTitle, minutes: q.theoryMinutes, english: english)
        }
    }

    @ViewBuilder private func controls(wrongAvailable: Bool) -> some View {
        if wrongAvailable {
            let words = AnswerLabels.list(
                screen.question.groups.flatMap(\.options)
                    .filter { screen.selection.contains($0.id) && !screen.question.answer.contains($0.id) }
                    .map { Math.plainText($0.text) },
                english: english)
            Button {
                model.whyNotOpen.toggle()
            } label: {
                HStack(spacing: GPSpace.s6) {
                    Text(verbatim: english ? "Why not \(words)?" : "Почему не \(words)?").gpText(\.action)
                    Image(systemName: model.whyNotOpen ? "chevron.up" : "chevron.down").accessibilityHidden(true)
                }.padding(.horizontal, GPSpace.s16).frame(minHeight: GPSize.tapTarget)
                    .background(Color(.surface2), in: Capsule())
            }.buttonStyle(PressScaleStyle())
                .accessibilityValue(model.whyNotOpen ? Text("Развёрнуто") : Text("Свёрнуто"))
                .accessibilityIdentifier("explanation.whyNotToggle")
        }
        if showsLanguage {
            LanguageSwitch(label: "Язык разбора", english: Binding(get: { english }, set: { model.english = $0 }))
                .accessibilityIdentifier("explanation.language")
        }
    }
}
