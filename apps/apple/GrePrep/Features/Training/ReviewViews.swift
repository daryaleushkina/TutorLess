import GPAPI
import SwiftUI

#if os(iOS)
    import UIKit
#endif

/// Разбор тренировки (R16 и R19, `ReviewScreens` веба). Узко — список, вопрос открывается своей страницей со стрелками,
/// свайпом и «Следующий» / «К итогу»; широко (iPad, Mac) — список слева и вопрос справа, ↑/↓ меняют вопрос.
struct TrainingReviewView: View {
    @State private var lifetime: TrainingViewModelState<ReviewModel>
    private let keyboardAvailable: Bool?
    let onClose: () -> Void
    /// «К итогу» с вопроса разбора: к итогу сессии под разбором.
    let onSummary: () -> Void
    init(
        id: String, trainings: TrainingModel, keyboardAvailable: Bool? = nil, onClose: @escaping () -> Void = {},
        onSummary: @escaping () -> Void = {}
    ) {
        _lifetime = State(wrappedValue: TrainingViewModelState { ReviewModel(id: id, trainings: trainings) })
        self.keyboardAvailable = keyboardAvailable
        self.onClose = onClose
        self.onSummary = onSummary
    }
    init(
        model: ReviewModel, keyboardAvailable: Bool? = nil, onClose: @escaping () -> Void = {},
        onSummary: @escaping () -> Void = {}
    ) {
        _lifetime = State(wrappedValue: TrainingViewModelState { model })
        self.keyboardAvailable = keyboardAvailable
        self.onClose = onClose
        self.onSummary = onSummary
    }
    var body: some View {
        TrainingReviewContent(model: lifetime.value, onClose: onClose, onSummary: onSummary)
            .hardwareKeyboard(override: keyboardAvailable)
    }
}

private struct TrainingReviewContent: View {
    @Bindable var model: ReviewModel
    /// Модель объяснения на весь разбор: язык RU/EN не сбрасывается ни при ↑/↓, ни при переходе к другому вопросу.
    @State private var explanation: TrainingViewModelState<SessionModel>
    @State private var opened: Int?
    @State private var reportPosition: Int?
    @State private var theory: TheoryRoute?
    @FocusState private var keyboardFocus: Bool
    @Environment(\.hasHardwareKeyboard) private var hasKeyboard
    @State private var wideWindow = false
    let onClose: () -> Void
    let onSummary: () -> Void

    init(model: ReviewModel, onClose: @escaping () -> Void, onSummary: @escaping () -> Void) {
        self.model = model
        _explanation = State(
            wrappedValue: TrainingViewModelState { SessionModel(id: model.id, trainings: model.trainings) })
        self.onClose = onClose
        self.onSummary = onSummary
    }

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
                                HStack(alignment: .top, spacing: GPSpace.s48) {
                                    list(t, wide: true)
                                        // временно: роли нет, вопрос техлиду (11.10.2026)
                                        .frame(maxWidth: GPLayout.contentMax / 2)
                                    if let p = model.selectedPosition, let screen = model.screen(p) {
                                        ReviewQuestionView(
                                            screen: screen, explanation: explanation.value, slow: model.isSlow(p),
                                            onReport: { reportPosition = p }
                                        )
                                        .withMaterial()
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
                if let p = opened {
                    TrainingReviewItemView(
                        model: model, position: p, explanation: explanation.value, onClose: { opened = nil },
                        onSummary: onSummary)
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
        .onChange(of: model.selectedPosition) { _, _ in explanation.value.whyNotOpen = false }
        .onChange(of: model.training == nil, initial: true) { _, missing in
            if missing, model.trainings.closeMissingReview(model.id, epoch: model.epoch) { onClose() }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("review")
    }

    /// Пустой фильтр: причина и выход к полному списку, как на вебе (#96).
    private var emptyFilter: some View {
        VStack(alignment: .leading, spacing: GPSpace.s4) {
            Text(model.filter == .flagged ? "Отмеченных вопросов нет." : "Ошибок нет.").gpText(\.body)
                .foregroundStyle(Color(.text)).accessibilityIdentifier("review.noMistakes")
            Button("Показать все", action: model.showAll).buttonStyle(TextActionStyle())
                .accessibilityIdentifier("review.showAll")
        }
    }

    private func list(_ t: StoredTraining, wide: Bool) -> some View {
        VStack(alignment: .leading, spacing: GPSpace.s16) {
            Text("Все ответы и разборы").gpText(\.meta).foregroundStyle(Color(.text2))
            miniSummary(t)
            ReviewFilters(model: model, total: t.total)
            // В двух колонках пустой фильтр объясняет правая — слева повторять нечего.
            if model.filterIsEmpty {
                if !wide { emptyFilter }
            } else {
                rows(t, wide: wide)
            }
        }.foregroundStyle(Color(.text)).accessibilityElement(children: .contain).accessibilityIdentifier("review.list")
    }

    /// «Verbal · Практика · 3 минуты» и «2 из 3 верно» над списком (`miniSummary` веба).
    private func miniSummary(_ t: StoredTraining) -> some View {
        let result = TrainingRules.result(t)
        let time = TrainingRules.summaryMinutes(
            result.durationSeconds, limit: t.isCheck ? t.session.timeLimitSeconds : nil)
        let duration = String(interface: "\(time.minutes) минут").replacingOccurrences(of: " ", with: "\u{00A0}")
        let mode = String(interface: t.session.mode.label)
        let line = [
            TrainingText.sectionLabel(t.session.section), mode,
            time.limit.map { String(interface: "\(duration) из \($0)") } ?? duration,
        ].joined(separator: " · ")
        return VStack(alignment: .leading, spacing: GPSpace.s12) {
            Text(verbatim: line).gpText(\.meta).foregroundStyle(Color(.text3))
            HStack(alignment: .firstTextBaseline, spacing: GPSpace.s8) {
                Text(model.correctCount, format: .number).gpText(\.numCompact)
                    .foregroundStyle(StudySection(t.session.section).ink)
                Text(verbatim: TrainingCopy.correctOf(t.total)).gpText(\.meta).foregroundStyle(Color(.text2))
            }
            .accessibilityElement(children: .combine)
        }
        .padding(GPSpace.s20).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.l))
        .overlay(RoundedRectangle(cornerRadius: GPRadius.l).stroke(Color(.line), lineWidth: GPSize.hairline))
    }

    private func rows(_ t: StoredTraining, wide: Bool) -> some View {
        let selectedPosition = model.selectedPosition
        return LazyVStack(spacing: 0) {
            ForEach(Array(model.positions.enumerated()), id: \.element) { index, p in
                if index > 0 { Rectangle().fill(Color(.line)).frame(height: GPSize.hairline) }
                let q = t.session.items[p].question
                let outcome = model.outcome(p) ?? .unanswered
                let flagged = t.answers[p]?.flagged == true
                let selected = wide && selectedPosition == p
                // Рисунок задания — над его строкой, как у веба (`reviewMaterial`): номер и итог читаются вместе с данными.
                // Широко рисунок стоит над выбранным вопросом справа — второй копии в списке нет (обзор интерфейса).
                if !wide, let figure = q.figure { DataFigureView(figure: figure).padding(GPSpace.s16) }
                Button {
                    model.selected = p
                    if !wide { opened = p }
                } label: {
                    HStack(spacing: GPSpace.s12) {
                        Text(p + 1, format: .number).gpText(\.meta).fontWeight(.semibold).monospacedDigit()
                            .frame(width: GPSpace.s32, height: GPSpace.s32)
                            .background(Color(.surface2), in: RoundedRectangle(cornerRadius: GPRadius.s / 2))
                        VStack(alignment: .leading, spacing: GPSpace.s2) {
                            Text(verbatim: TrainingText.title(q)).gpText(\.body)
                            (Text(outcome.label)
                                + (flagged ? Text(verbatim: " · ") + Text("отмечен") : Text(verbatim: "")))
                                .gpText(\.meta).foregroundStyle(Color(.text3))
                        }.frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: outcome == .correct ? "checkmark" : outcome == .wrong ? "xmark" : "minus")
                            .font(.system(size: GPSpace.s14, weight: .bold))
                            .foregroundStyle(
                                outcome == .correct ? Color(.right) : outcome == .wrong ? Color(.wrong) : Color(.text3)
                            )
                            .frame(width: GPSpace.s28, height: GPSpace.s28).accessibilityHidden(true)
                        Text(verbatim: ReviewTime.format(t.answers[p]?.elapsedMs ?? 0)).gpText(\.meta).monospacedDigit()
                            .foregroundStyle(Color(.text3))
                        if !wide {
                            Image(systemName: "chevron.forward").font(.system(size: GPSpace.s14, weight: .semibold))
                                .foregroundStyle(Color(.text3)).accessibilityHidden(true)
                        }
                    }
                    .foregroundStyle(Color(.text)).padding(.horizontal, GPSpace.s16).padding(.vertical, GPSpace.s12)
                    .frame(minHeight: GPSize.opt).frame(maxWidth: .infinity, alignment: .leading)
                    .background(selected ? Color(.surface2) : Color.clear)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressScaleStyle()).accessibilityElement(children: .combine)
                .accessibilityLabel(
                    Text(
                        verbatim: [
                            String(interface: "Вопрос \(p + 1)"), String(interface: outcome.label),
                            flagged ? String(interface: "отмечен") : "", TrainingText.title(q), q.topicTitle.localized,
                            String(interface: "Время на вопрос: \(ReviewTime.format(t.answers[p]?.elapsedMs ?? 0))"),
                        ].filter { !$0.isEmpty }.joined(separator: ", "))
                )
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier("review.item.\(p)")
            }
        }
        .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.l))
        .clipShape(RoundedRectangle(cornerRadius: GPRadius.l))
        .overlay(RoundedRectangle(cornerRadius: GPRadius.l).stroke(Color(.line), lineWidth: GPSize.hairline))
    }
}

/// «Все · N / Ошибки · N / Отмеченные · N» — сегменты как `.segments` веба: выбранный — фон `text`.
private struct ReviewFilters: View {
    @Bindable var model: ReviewModel
    let total: Int

    var body: some View {
        ChoiceSegments(
            label: "Показать",
            options: [
                (ReviewModel.Filter.all, String(interface: "Все · \(total)")),
                (.mistakes, String(interface: "Ошибки · \(model.mistakes.count)")),
                (.flagged, String(interface: "Отмеченные · \(model.flagged.count)")),
            ],
            selected: model.filter, fills: true, id: "review.filter",
            optionIDs: ["review.filter.all", "review.filter.mistakes", "review.filter.flagged"]
        ) { model.filter = $0 }
    }
}

enum ReviewTime {
    /// «1:40» — время на вопрос в разборе, как `formatTime` веба.
    static func format(_ milliseconds: Int) -> String {
        let seconds = milliseconds / 1000
        return String(format: "%d:%02d", seconds / 60, seconds % 60)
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

#if os(iOS)
    /// ←/→ на странице вопроса разбора: UIKeyCommand не зависит от фокуса SwiftUI, который NavigationStack может
    /// вернуть прошлой странице.
    private struct ArrowKeyCommands: UIViewControllerRepresentable {
        let enabled: Bool
        let left: () -> Void
        let right: () -> Void
        func makeUIViewController(context: Context) -> ArrowKeyResponder { ArrowKeyResponder() }
        func updateUIViewController(_ controller: ArrowKeyResponder, context: Context) {
            controller.configure(enabled: enabled, left: left, right: right)
        }
    }

    final class ArrowKeyResponder: UIViewController {
        private var enabled = false
        private var visible = false
        private var left: () -> Void = {}
        private var right: () -> Void = {}
        override var canBecomeFirstResponder: Bool { enabled && visible }
        override var keyCommands: [UIKeyCommand]? {
            guard canBecomeFirstResponder else { return nil }
            return [
                UIKeyCommand(input: UIKeyCommand.inputLeftArrow, modifierFlags: [], action: #selector(previous(_:))),
                UIKeyCommand(input: UIKeyCommand.inputRightArrow, modifierFlags: [], action: #selector(next(_:))),
            ].map { command in
                command.wantsPriorityOverSystemBehavior = true
                return command
            }
        }
        func configure(enabled: Bool, left: @escaping () -> Void, right: @escaping () -> Void) {
            self.enabled = enabled
            self.left = left
            self.right = right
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
        @objc private func previous(_ command: UIKeyCommand) { if canBecomeFirstResponder { left() } }
        @objc private func next(_ command: UIKeyCommand) { if canBecomeFirstResponder { right() } }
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

/// Вопрос разбора своей страницей (R19): шапка «Разбор» со стрелками по вопросам фильтра, свайп на 60 pt и внизу
/// «К итогу» / «Следующий». Вопрос меняется на месте, без новой страницы в стеке, как `replace` у веба.
struct TrainingReviewItemView: View {
    /// Рамки рисунков страницы: свайп, начатый по ним, вопрос не листает.
    @State private var swipeExclusions = SwipeExclusions()
    /// Рисунок в фокусе листается стрелками сам — команды страницы молчат.
    @State private var figureFocus = FigureFocus()
    let model: ReviewModel
    @State private var position: Int
    let onClose: () -> Void
    let onSummary: () -> Void
    @State private var reportPosition: Int?
    @State private var theory: TheoryRoute?
    @State private var explanation: TrainingViewModelState<SessionModel>
    @FocusState private var keyboardFocus: Bool
    @AccessibilityFocusState private var headerFocused: Bool
    @Environment(\.hasHardwareKeyboard) private var hasKeyboard
    private static let swipeDistance: CGFloat = 60

    /// explanation — модель разбора всего списка (язык RU/EN общий); без неё — своя.
    init(
        model: ReviewModel, position: Int, explanation: SessionModel? = nil, onClose: @escaping () -> Void = {},
        onSummary: @escaping () -> Void = {}
    ) {
        self.model = model
        _position = State(initialValue: position)
        _explanation = State(
            wrappedValue: TrainingViewModelState {
                explanation ?? SessionModel(id: model.id, trainings: model.trainings)
            })
        self.onClose = onClose
        self.onSummary = onSummary
    }

    /// Стрелки SwiftUI — на Mac; на iPad их ведут UIKeyCommand (`ArrowKeyCommands`), иначе шаг считался бы дважды.
    private var keyboardEnabled: Bool {
        #if os(macOS)
            hasKeyboard && reportPosition == nil && theory == nil
        #else
            false
        #endif
    }

    var body: some View {
        GeometryReader { geometry in
            let wide = geometry.size.width >= GPLayout.breakpointWide
            let frame = wide ? GPLayout.sessionMax : GPLayout.contentMax
            if let t = model.training, let screen = model.screen(position) {
                let neighbors = model.neighbors(of: position)
                VStack(spacing: 0) {
                    SessionHeader(
                        section: t.session.section, label: String(interface: "Разбор"), position: position,
                        total: t.total, closeLabel: "К списку ответов", focus: $headerFocused, onClose: onClose,
                        onPrevious: neighbors.previous.map { previous in { position = previous } },
                        onNext: neighbors.next.map { next in { position = next } }
                    )
                    .padding(.horizontal, GPLayout.gutter).padding(.top, GPSpace.s8)
                    .frame(maxWidth: frame).frame(maxWidth: .infinity)
                    page(screen, wide: wide, frame: frame)
                        .coordinateSpace(.named(SwipeExclusions.space))
                        .environment(\.swipeExclusions, swipeExclusions)
                        .environment(\.figureFocus, figureFocus)
                        .simultaneousGesture(
                            DragGesture(
                                minimumDistance: Self.swipeDistance, coordinateSpace: .named(SwipeExclusions.space)
                            ).onEnded { value in
                                // Жест по рисунку листает рисунок, а не вопросы.
                                guard !swipeExclusions.contains(value.startLocation) else { return }
                                let size = value.translation
                                guard abs(size.height) <= Self.swipeDistance else { return }
                                if size.width < -Self.swipeDistance, let next = neighbors.next { position = next }
                                if size.width > Self.swipeDistance, let previous = neighbors.previous {
                                    position = previous
                                }
                            })
                    // Крупный текст: кнопки встают друг под другом, а не рвут подписи по слогам.
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: GPSpace.s12) {
                            if wide { Spacer(minLength: 0) }
                            footer(next: neighbors.next, expands: !wide)
                        }
                        VStack(spacing: GPSpace.s8) { footer(next: neighbors.next, expands: true) }
                    }
                    .padding(.horizontal, GPLayout.gutter).padding(.top, GPSpace.s12).padding(.bottom, GPSpace.s16)
                    .frame(maxWidth: frame).frame(maxWidth: .infinity)
                    .overlay(alignment: .top) {
                        if wide {
                            Rectangle().fill(Color(.line)).frame(height: GPSize.hairline).accessibilityHidden(true)
                        }
                    }
                }
                .background(Color(.bg).ignoresSafeArea())
                .environment(\.gpWideLayout, wide)
            } else {
                // Своей шапки здесь нет, а полоса скрыта — выход кнопкой.
                ContentUnavailableView {
                    Label("Тренировки нет на устройстве", systemImage: "tray")
                } actions: {
                    Button("Закрыть", action: onClose).buttonStyle(SecondaryCapsuleStyle())
                }
                .background(Color(.bg))
            }
        }
        .trainingChrome()
        .focusable(keyboardEnabled).focusEffectDisabled().focused($keyboardFocus)
        .onKeyPress(keys: [.leftArrow, .rightArrow], phases: .down) { press in
            guard keyboardEnabled, press.modifiers.isEmpty else { return .ignored }
            let neighbors = model.neighbors(of: position)
            if press.key == .leftArrow, let previous = neighbors.previous { position = previous }
            if press.key == .rightArrow, let next = neighbors.next { position = next }
            return .handled
        }
        .onAppear { keyboardFocus = keyboardEnabled }
        .onChange(of: keyboardEnabled) { _, enabled in keyboardFocus = enabled }
        .onChange(of: position) { _, _ in
            // Другой вопрос — «Почему не …?» свёрнуто, язык разбора тот же; диктор — на «Вопрос N из M».
            explanation.value.whyNotOpen = false
            headerFocused = true
        }
        #if os(iOS)
            // На iPad фокус SwiftUI после перехода NavigationStack ненадёжен — стрелки через UIKeyCommand, как у списка.
            .background {
                ArrowKeyCommands(
                    enabled: hasKeyboard && reportPosition == nil && theory == nil && !figureFocus.focused,
                    left: { if let previous = model.neighbors(of: position).previous { position = previous } },
                    right: { if let next = model.neighbors(of: position).next { position = next } }
                ).frame(width: 0, height: 0).accessibilityHidden(true)
            }
        #endif
        .theoryNavigation(model.trainings, route: $theory)
        .sheet(isPresented: Binding(get: { reportPosition != nil }, set: { if !$0 { reportPosition = nil } })) {
            if let p = reportPosition {
                QuestionReportView(model: QuestionReportModel(id: model.id, position: p, trainings: model.trainings))
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("reviewItem.page")
    }
}

extension TrainingReviewItemView {
    /// Вопрос страницы. Задание к тексту — вкладки или две колонки, как в сессии, и сразу на вкладке «Вопрос» (`first`
    /// веба — false в разборе): вердикт и ответ важнее текста.
    @ViewBuilder fileprivate func page(_ screen: SessionModel.Screen, wide: Bool, frame: CGFloat) -> some View {
        if let figure = screen.question.figure {
            // Рисунок слева, вопрос и разбор справа одной колонкой (`FigureQuestion` веба); узко — рисунок над вопросом.
            ScrollView {
                FigureQuestionLayout(figure: figure, wide: wide) {
                    ReviewQuestionView(
                        screen: screen, explanation: explanation.value, slow: model.isSlow(position),
                        onReport: { reportPosition = position })
                }
                .id(position)
                .padding(.horizontal, GPLayout.gutter).padding(.vertical, GPSpace.s20)
                .frame(maxWidth: wide ? frame : GPLayout.contentMax).frame(maxWidth: .infinity, alignment: .top)
            }
            .scrollBounceBehavior(.basedOnSize).id("review-\(position)")
        } else if let passage = screen.question.passage, screen.format != .passage {
            PassageQuestionLayout(
                question: screen.question, first: false, wide: wide, revealed: true, questionID: position
            ) {
                ReviewQuestionView(
                    screen: screen, explanation: explanation.value, slow: model.isSlow(position),
                    onReport: { reportPosition = position })
            }
            .id(passage.id)
            .padding(.top, GPSpace.s12)
            .frame(maxWidth: frame).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        } else {
            ScrollView {
                ReviewQuestionView(
                    screen: screen, explanation: explanation.value, slow: model.isSlow(position), wide: wide,
                    onReport: { reportPosition = position }
                )
                .id(position)
                .padding(.horizontal, GPLayout.gutter).padding(.vertical, GPSpace.s20)
                .frame(maxWidth: frame).frame(maxWidth: .infinity, alignment: .top)
            }
            .scrollBounceBehavior(.basedOnSize).id("review-\(position)")
        }
    }

    /// Низ страницы вопроса: «К итогу» и «Следующий», на последнем — только «К итогу».
    @ViewBuilder fileprivate func footer(next: Int?, expands: Bool) -> some View {
        if let next {
            Button(action: onSummary) { Text("К итогу").fixedSize(horizontal: false, vertical: true) }
                .buttonStyle(SecondaryCapsuleStyle()).accessibilityIdentifier("reviewItem.summary")
            Button {
                position = next
            } label: {
                Text("Следующий").fixedSize(horizontal: false, vertical: true)
            }
            .buttonStyle(PrimaryCapsuleStyle(expands: expands)).accessibilityIdentifier("reviewItem.next")
        } else {
            Button(action: onSummary) { Text("К итогу").fixedSize(horizontal: false, vertical: true) }
                .buttonStyle(PrimaryCapsuleStyle(expands: expands)).accessibilityIdentifier("reviewItem.summary")
        }
    }
}

/// Вопрос в разборе: вердикт, время на вопрос «Проверки», условие с вписанным ответом и сжатые варианты, разбор и
/// жалоба. wide — две колонки, как в сессии (#94): вопрос слева, разбор справа.
struct ReviewQuestionView: View {
    let screen: SessionModel.Screen
    @State private var explanation: TrainingViewModelState<SessionModel>
    var slow = false
    var wide = false
    var onReport: () -> Void
    /// Текст задания или рисунок над вопросом — справа от списка разбора, где вкладок и колонок нет.
    private var showsMaterial = false
    @Environment(\.locale) private var locale

    func withMaterial() -> Self {
        var copy = self
        copy.showsMaterial = true
        return copy
    }
    init(
        screen: SessionModel.Screen, trainings: TrainingModel, slow: Bool = false, wide: Bool = false,
        onReport: @escaping () -> Void = {}
    ) {
        // Модель объяснения — лениво, при первом body: создание вида не читает TrainingModel.
        self.screen = screen
        _explanation = State(
            wrappedValue: TrainingViewModelState { SessionModel(id: screen.training.id, trainings: trainings) })
        self.slow = slow
        self.wide = wide
        self.onReport = onReport
    }

    /// explanation — модель разбора страницы: язык и «Почему не …?» переживают смену вопроса.
    init(
        screen: SessionModel.Screen, explanation: SessionModel, slow: Bool = false, wide: Bool = false,
        onReport: @escaping () -> Void = {}
    ) {
        self.screen = screen
        _explanation = State(wrappedValue: TrainingViewModelState { explanation })
        self.slow = slow
        self.wide = wide
        self.onReport = onReport
    }

    private var english: Bool {
        explanation.value.english ?? (locale.language.languageCode?.identifier == "en")
    }

    var body: some View {
        Group {
            if wide {
                HStack(alignment: .top, spacing: GPSpace.s48) {
                    VStack(alignment: .leading, spacing: GPSpace.s28) {
                        question
                        report
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    SessionExplanation(model: explanation.value, screen: screen).frame(maxWidth: .infinity)
                }
            } else {
                VStack(alignment: .leading, spacing: GPSpace.s28) {
                    question
                    SessionExplanation(model: explanation.value, screen: screen)
                    report
                }
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("reviewItem")
    }

    private var question: some View {
        VStack(alignment: .leading, spacing: GPSpace.s20) {
            if showsMaterial, let figure = screen.question.figure {
                DataFigureView(figure: figure)
            } else if showsMaterial, screen.question.passage != nil, screen.format != .passage {
                PassageText(question: screen.question)
                Rectangle().fill(Color(.line)).frame(height: GPSize.hairline).accessibilityHidden(true)
            }
            SessionVerdict(screen: screen, english: english)
            if screen.training.isCheck, let answer = screen.answer {
                let time = ReviewTime.format(answer.elapsedMs)
                Text(
                    slow
                        ? "Время на вопрос: \(time) — дольше среднего" : "Время на вопрос: \(time)"
                )
                .gpText(\.meta).foregroundStyle(Color(.text3)).accessibilityIdentifier("reviewItem.time")
            }
            SessionQuestion(screen: screen, onSelect: { _ in }, compact: true)
        }
        // Номер вопроса диктор слышит названием группы; глазами он виден в шапке («2 из 3»), как aria-label у веба.
        .accessibilityElement(children: .contain).accessibilityLabel("Вопрос \(screen.position + 1)")
    }

    private var report: some View {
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
