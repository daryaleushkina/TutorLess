import SwiftUI

#if os(iOS)
    import UIKit
#endif

struct TrainingReviewView: View {
    @State private var lifetime: TrainingViewModelState<ReviewModel>
    private let keyboardAvailable: Bool?
    let onClose: () -> Void
    init(id: String, trainings: TrainingModel, keyboardAvailable: Bool? = nil, onClose: @escaping () -> Void = {}) {
        _lifetime = State(wrappedValue: TrainingViewModelState { ReviewModel(id: id, trainings: trainings) })
        self.keyboardAvailable = keyboardAvailable
        self.onClose = onClose
    }
    init(model: ReviewModel, keyboardAvailable: Bool? = nil, onClose: @escaping () -> Void = {}) {
        _lifetime = State(wrappedValue: TrainingViewModelState { model })
        self.keyboardAvailable = keyboardAvailable
        self.onClose = onClose
    }
    var body: some View {
        TrainingReviewContent(model: lifetime.value, onClose: onClose).hardwareKeyboard(override: keyboardAvailable)
    }
}

private struct TrainingReviewContent: View {
    @Bindable var model: ReviewModel
    @State private var opened: Int?
    @State private var reportPosition: Int?
    @State private var theory: TheoryRoute?
    @FocusState private var keyboardFocus: Bool
    @Environment(\.hasHardwareKeyboard) private var hasKeyboard
    @State private var wideWindow = false
    let onClose: () -> Void
    private var usesSwiftUIKeyboard: Bool {
        #if os(macOS)
            hasKeyboard
        #else
            false
        #endif
    }

    var body: some View {
        GeometryReader { geometry in
            let wide = geometry.size.width >= GPLayout.breakpointWide
            Group {
                if let t = model.training {
                    ScrollView {
                        Group {
                            if wide {
                                HStack(alignment: .top, spacing: GPSpace.s32) {
                                    list(t, wide: true)
                                        // временно: роли нет, вопрос техлиду (11.10.2026)
                                        .frame(maxWidth: GPLayout.contentMax / 2)
                                    if let p = model.selectedPosition, let screen = model.screen(p) {
                                        ReviewQuestionView(
                                            screen: screen, trainings: model.trainings, onReport: { reportPosition = p }
                                        )
                                        .id(p).frame(maxWidth: GPLayout.contentMax)
                                    } else if model.filterIsEmpty {
                                        // Справа, где был бы вопрос, — причина и выход, а не пустые две трети окна.
                                        emptyFilter.frame(maxWidth: GPLayout.contentMax, alignment: .leading)
                                    }
                                }.frame(maxWidth: GPLayout.sessionMax, alignment: .leading)
                            } else {
                                list(t, wide: false).frame(maxWidth: GPLayout.contentMax)
                            }
                        }.padding(GPLayout.gutter).frame(maxWidth: .infinity, alignment: .top)
                    }.scrollBounceBehavior(.basedOnSize)
                        .background(Color(.bg).ignoresSafeArea())
                        .navigationTitle(t.isCheck ? Text("Разбор проверки") : Text("Разбор тренировки"))
                } else {
                    ContentUnavailableView("Тренировки нет на устройстве", systemImage: "tray")
                }
            }
            .environment(\.gpWideLayout, wide)
            .navigationDestination(isPresented: Binding(get: { opened != nil }, set: { if !$0 { opened = nil } })) {
                if let p = opened, let screen = model.screen(p) {
                    TrainingReviewItemView(screen: screen, trainings: model.trainings, onReport: { reportPosition = p })
                }
            }
            .onChange(of: wide, initial: true) { _, value in wideWindow = value }
        }
        .theoryNavigation(model.trainings, route: $theory)
        #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
        #endif
        .sheet(isPresented: Binding(get: { reportPosition != nil }, set: { if !$0 { reportPosition = nil } })) {
            if let p = reportPosition {
                QuestionReportView(model: QuestionReportModel(id: model.id, position: p, trainings: model.trainings))
            }
        }
        .focusable(usesSwiftUIKeyboard).focusEffectDisabled().focused($keyboardFocus)
        #if os(iOS)
            .background {
                ReviewKeyCommands(
                    enabled: hasKeyboard && reportPosition == nil && opened == nil && theory == nil
                        && model.training != nil,
                    move: model.moveSelection,
                    open: {
                        if !wideWindow, let p = model.selectedPosition { opened = p }
                    }
                ).frame(width: 0, height: 0).accessibilityHidden(true)
            }
        #endif
        .onKeyPress(.upArrow) {
            guard usesSwiftUIKeyboard, reportPosition == nil, opened == nil, theory == nil else { return .ignored }
            model.moveSelection(-1)
            return .handled
        }
        .onKeyPress(.downArrow) {
            guard usesSwiftUIKeyboard, reportPosition == nil, opened == nil, theory == nil else { return .ignored }
            model.moveSelection(1)
            return .handled
        }
        .onKeyPress(.return) {
            guard usesSwiftUIKeyboard, !wideWindow, reportPosition == nil, opened == nil, theory == nil,
                let p = model.selectedPosition
            else {
                return .ignored
            }
            opened = p
            return .handled
        }
        .onAppear { keyboardFocus = usesSwiftUIKeyboard }
        .onChange(of: hasKeyboard) { _, _ in keyboardFocus = usesSwiftUIKeyboard }
        .onChange(of: model.training == nil, initial: true) { _, missing in
            if missing, model.trainings.closeMissingReview(model.id, epoch: model.epoch) { onClose() }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("review")
    }

    /// «Ошибки · 0»: причина и выход к полному списку, как на вебе (#96).
    private var emptyFilter: some View {
        VStack(alignment: .leading, spacing: GPSpace.s4) {
            Text("Ошибок нет.").gpText(\.body).foregroundStyle(Color(.text)).accessibilityIdentifier(
                "review.noMistakes")
            Button("Показать все", action: model.showAll).buttonStyle(TextActionStyle())
                .accessibilityIdentifier("review.showAll")
        }
    }

    private func list(_ t: StoredTraining, wide: Bool) -> some View {
        VStack(alignment: .leading, spacing: GPSpace.s16) {
            let selectedPosition = model.selectedPosition
            Text("\(model.correctCount) \(TrainingCopy.correctOf(t.total))").gpText(\.meta)
                .foregroundStyle(Color(.text2))
            Picker("Показать", selection: $model.onlyMistakes) {
                Text("Все · \(t.total)").tag(false).accessibilityIdentifier("review.filter.all")
                Text("Ошибки · \(model.mistakes.count)").tag(true).accessibilityIdentifier("review.filter.mistakes")
            }.pickerStyle(.segmented).labelsHidden().accessibilityIdentifier("review.filter")
            // В двух колонках пустой фильтр объясняет правая — слева повторять нечего.
            if model.filterIsEmpty, !wide { emptyFilter }
            LazyVStack(spacing: GPSpace.s4) {
                ForEach(model.positions, id: \.self) { p in
                    let q = t.session.items[p].question
                    let outcome = model.outcome(p) ?? .unanswered
                    Button {
                        model.selected = p
                        if !wide { opened = p }
                    } label: {
                        HStack(spacing: GPSpace.s14) {
                            Text(p + 1, format: .number).gpText(\.meta).monospacedDigit()
                                .frame(minWidth: GPSize.icon, minHeight: GPSize.icon)
                                .background(
                                    outcome == .wrong
                                        ? Color(.wrongSoft)
                                        : outcome == .correct ? Color(.rightSoft) : Color(.surface2), in: Circle())
                            VStack(alignment: .leading, spacing: GPSpace.s4) {
                                Text(verbatim: TrainingText.typeLabel(q)).gpText(\.body)
                                Text(verbatim: q.topicTitle.localized).gpText(\.meta).foregroundStyle(
                                    Color(.text2))
                                Text(outcome.label).gpText(\.meta)
                                    .foregroundStyle(
                                        outcome == .wrong
                                            ? Color(.wrong) : outcome == .correct ? Color(.right) : Color(.text2))
                            }.frame(maxWidth: .infinity, alignment: .leading)
                            Image(systemName: "chevron.right").accessibilityHidden(true)
                        }.foregroundStyle(Color(.text)).padding(GPSpace.s12).frame(minHeight: GPSize.tapTarget)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(
                                wide && selectedPosition == p ? Color(.surface2) : Color.clear,
                                in: RoundedRectangle(cornerRadius: GPRadius.m))
                    }.buttonStyle(PressScaleStyle()).accessibilityElement(children: .combine)
                        .accessibilityLabel(
                            "Вопрос \(p + 1), \(String(interface: outcome.label)), \(TrainingText.typeLabel(q)), \(q.topicTitle.localized)"
                        )
                        .accessibilityAddTraits(wide && selectedPosition == p ? .isSelected : [])
                        .accessibilityIdentifier("review.item.\(p)")
                }
            }
        }.foregroundStyle(Color(.text)).accessibilityElement(children: .contain).accessibilityIdentifier("review.list")
    }
}

#if os(iOS)
    /// UIKeyCommand не зависит от фокуса SwiftUI, который NavigationStack может вернуть прошлой странице.
    private struct ReviewKeyCommands: UIViewControllerRepresentable {
        let enabled: Bool
        let move: (Int) -> Void
        let open: () -> Void
        func makeUIViewController(context: Context) -> ReviewKeyResponder { ReviewKeyResponder() }
        func updateUIViewController(_ controller: ReviewKeyResponder, context: Context) {
            controller.configure(enabled: enabled, move: move, open: open)
        }
    }

    final class ReviewKeyResponder: UIViewController {
        private var enabled = false
        private var visible = false
        private var move: (Int) -> Void = { _ in }
        private var open: () -> Void = {}
        override var canBecomeFirstResponder: Bool { enabled && visible }
        override var keyCommands: [UIKeyCommand]? {
            guard canBecomeFirstResponder else { return nil }
            return [
                UIKeyCommand(input: UIKeyCommand.inputUpArrow, modifierFlags: [], action: #selector(up(_:))),
                UIKeyCommand(input: UIKeyCommand.inputDownArrow, modifierFlags: [], action: #selector(down(_:))),
                UIKeyCommand(input: "\r", modifierFlags: [], action: #selector(enter(_:))),
            ].map { command in
                command.wantsPriorityOverSystemBehavior = true
                return command
            }
        }
        func configure(enabled: Bool, move: @escaping (Int) -> Void, open: @escaping () -> Void) {
            self.enabled = enabled
            self.move = move
            self.open = open
            if canBecomeFirstResponder { becomeFirstResponder() } else { resignFirstResponder() }
        }
        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            visible = true
            if enabled { becomeFirstResponder() }
        }
        override func viewDidDisappear(_ animated: Bool) {
            super.viewDidDisappear(animated)
            visible = false
            resignFirstResponder()
        }
        @objc private func up(_ command: UIKeyCommand) { if canBecomeFirstResponder { move(-1) } }
        @objc private func down(_ command: UIKeyCommand) { if canBecomeFirstResponder { move(1) } }
        @objc private func enter(_ command: UIKeyCommand) { if canBecomeFirstResponder { open() } }
    }
#endif

extension ReviewModel.Outcome {
    var label: LocalizedStringResource {
        switch self {
        case .correct: "верно"
        case .wrong: "неверно"
        case .unanswered: "без ответа"
        }
    }
}

struct TrainingReviewItemView: View {
    let screen: SessionModel.Screen
    let trainings: TrainingModel
    var onReport: () -> Void = {}
    @State private var theory: TheoryRoute?
    var body: some View {
        ScrollView {
            ReviewQuestionView(screen: screen, trainings: trainings, onReport: onReport)
                .frame(maxWidth: GPLayout.contentMax).padding(GPLayout.gutter).frame(maxWidth: .infinity)
        }.scrollBounceBehavior(.basedOnSize)
            .background(Color(.bg).ignoresSafeArea())
            .navigationTitle(Text("Вопрос \(screen.position + 1)"))
            #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
            #endif
            .theoryNavigation(trainings, route: $theory)
    }
}

struct ReviewQuestionView: View {
    let screen: SessionModel.Screen
    @State private var explanation: TrainingViewModelState<SessionModel>
    var onReport: () -> Void
    init(screen: SessionModel.Screen, trainings: TrainingModel, onReport: @escaping () -> Void = {}) {
        self.screen = screen
        _explanation = State(
            wrappedValue: TrainingViewModelState { SessionModel(id: screen.training.id, trainings: trainings) })
        self.onReport = onReport
    }
    var body: some View {
        VStack(alignment: .leading, spacing: GPSpace.s24) {
            Text("Вопрос \(screen.position + 1)").gpText(\.h2).accessibilityAddTraits(.isHeader)
            if screen.selection.isEmpty {
                Text("без ответа").gpText(\.meta).foregroundStyle(Color(.text2))
            }
            SessionQuestion(screen: screen, onSelect: { _ in }, onReport: onReport)
            SessionExplanation(model: explanation.value, screen: screen)
        }.accessibilityElement(children: .contain).accessibilityIdentifier("reviewItem")
    }
}

struct QuestionReportView: View {
    @State var model: QuestionReportModel
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: GPSpace.s16) {
                    if model.sent {
                        Text("Спасибо!").gpText(\.h2).accessibilityIdentifier("report.sent")
                        Text("Проверим вручную и поправим задание.").gpText(\.body)
                    } else if let q = model.question {
                        Text("Вопрос \(model.position + 1) · \(TrainingText.typeLabel(q))").gpText(\.meta)
                            .foregroundStyle(Color(.text2))
                        Text("Где ошибка").gpText(\.h3).accessibilityAddTraits(.isHeader)
                        FlowLayout {
                            ForEach(ReportKind.allCases, id: \.self) { kind in
                                Button {
                                    model.setKind(kind)
                                } label: {
                                    Text(kind.label).gpText(\.button).fixedSize(horizontal: false, vertical: true)
                                        .padding(.horizontal, GPSpace.s12).padding(.vertical, GPSpace.s8)
                                        .frame(maxWidth: .infinity, minHeight: GPSize.tapTarget)
                                        .foregroundStyle(Color(.text))
                                        .background(
                                            model.draft.kind == kind ? Color(.surface2) : Color(.surface),
                                            in: Capsule()
                                        )
                                        .overlay {
                                            if model.draft.kind == kind {
                                                Capsule().strokeBorder(Color(.text), lineWidth: GPSize.hairline)
                                            }
                                        }
                                }.buttonStyle(PressScaleStyle()).accessibilityAddTraits(
                                    model.draft.kind == kind ? .isSelected : []
                                )
                                .accessibilityIdentifier("report.kind.\(kind.rawValue)")
                            }
                        }
                        Text("Что не так").gpText(\.h3)
                        // Подпись — заголовок над полем; подсказка внутри её не повторяет (#98), а без prompt система
                        // показала бы там заголовок поля. Диктор читает поле по заголовку.
                        TextField(
                            "Что не так", text: Binding(get: { model.draft.text }, set: model.setText),
                            prompt: Text(verbatim: ""), axis: .vertical
                        )
                        .lineLimit(4...8).gpText(\.body).textFieldStyle(.plain)
                        .padding(GPSpace.s14).frame(maxWidth: .infinity, alignment: .topLeading)
                        .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.l))
                        .overlay {
                            RoundedRectangle(cornerRadius: GPRadius.l).stroke(Color(.line), lineWidth: GPSize.hairline)
                        }
                        .accessibilityIdentifier("report.text")
                        Text("\(model.draft.length) / \(QuestionReportDraft.maxLength)").gpText(\.meta)
                            .monospacedDigit()
                            .foregroundStyle(
                                model.draft.length > QuestionReportDraft.maxLength
                                    ? Color(.wrong) : Color(.text2)
                            )
                            .accessibilityLabel("\(model.draft.length) из \(QuestionReportDraft.maxLength) символов")
                            .accessibilityIdentifier("report.length")
                        if model.draft.length > QuestionReportDraft.maxLength {
                            Text("Сократите текст до \(QuestionReportDraft.maxLength) символов.").gpText(
                                \.meta
                            ).foregroundStyle(
                                Color(.wrong))
                        }
                        Text("Проверим вручную и поправим задание.").gpText(\.meta).foregroundStyle(
                            Color(.text2))
                    }
                    if model.problem {
                        Text("Не получилось сохранить жалобу. Попробуйте ещё раз.").gpText(\.meta)
                            .foregroundStyle(Color(.wrong)).accessibilityIdentifier("report.problem")
                    }
                }.frame(maxWidth: GPLayout.contentMax, alignment: .leading).padding(GPLayout.gutter).frame(
                    maxWidth: .infinity)
            }.background(Color(.bg)).scrollBounceBehavior(.basedOnSize)
                .safeAreaInset(edge: .bottom) {
                    if model.sent {
                        // После отправки поля ввода нет и фокуса в листе тоже: Escape доходит только как сочетание
                        // клавиш окна, а не до onExitCommand.
                        Button("Вернуться к вопросу") { dismiss() }.buttonStyle(
                            PrimaryCapsuleStyle()
                        )
                        .keyboardShortcut(.cancelAction)
                        .accessibilityIdentifier("report.back").frame(maxWidth: GPLayout.contentMax).padding(
                            GPLayout.gutter
                        )
                        .frame(maxWidth: .infinity).background(Color(.bg))
                    } else {
                        VStack(alignment: .leading, spacing: GPSpace.s8) {
                            // Недоступная «Отправить» говорит, чего не хватает, — рядом с ней, а не молча (#98).
                            if let missing = model.missing {
                                Text(missing).gpText(\.meta).foregroundStyle(Color(.text2))
                                    .fixedSize(horizontal: false, vertical: true)
                                    .accessibilityIdentifier("report.missing")
                            }
                            Button(action: model.send) {
                                Text("Отправить").opacity(model.saving ? 0 : 1).overlay {
                                    if model.saving { BusyIndicator() }
                                }
                            }.buttonStyle(PrimaryCapsuleStyle(isBusy: model.saving)).disabled(!model.canSend)
                                // Диктор на недоступной кнопке слышит то же, что видно над ней.
                                .accessibilityHint(model.missing.map { Text($0) } ?? Text(verbatim: ""))
                                .accessibilityIdentifier("report.send")
                        }
                        .frame(maxWidth: GPLayout.contentMax).padding(GPLayout.gutter)
                        .frame(maxWidth: .infinity).background(Color(.bg))
                    }
                }
                .navigationTitle(Text("Сообщить об ошибке"))
                .toolbar {
                    if !model.sent {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Отмена") { model.cancel { dismiss() } }.disabled(model.saving)
                                .accessibilityIdentifier("report.cancel")
                        }
                    }
                }
                #if os(iOS)
                    .navigationBarTitleDisplayMode(.inline)
                #endif
        }.tint(Color(.text))
            .interactiveDismissDisabled(model.saving)
            #if os(macOS)
                // Системный Escape иначе закрывает лист мимо «Отмены» и оставляет черновик.
                .interactiveDismissDisabled()
                .onExitCommand {
                    // После отправки Escape берёт «Вернуться к вопросу» (.cancelAction) — здесь только отмена черновика.
                    guard !model.saving, !model.sent else { return }
                    model.cancel { dismiss() }
                }
                // временно: роли нет, вопрос техлиду (11.10.2026)
                .frame(minWidth: GPLayout.contentMax, minHeight: GPSize.opt * 9)
            #endif
    }
}

/// State хранит дешёвый контейнер; модель создаётся один раз при чтении первого body, до первого кадра.
@MainActor
final class TrainingViewModelState<Value> {
    private let make: () -> Value
    private var cached: Value?
    init(_ make: @escaping () -> Value) { self.make = make }
    var value: Value {
        if let cached { return cached }
        let value = make()
        cached = value
        return value
    }
}

extension ReportKind {
    var label: LocalizedStringResource {
        switch self {
        case .question: "В задании"
        case .answer: "В ответе"
        case .explanation: "В разборе"
        case .translation: "В переводе"
        case .other: "Другое"
        }
    }
}
