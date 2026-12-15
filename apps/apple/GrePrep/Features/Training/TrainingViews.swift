import GPAPI
import SwiftUI

#if os(iOS)
    import UIKit
#endif

/// Названия GRE не переводятся; тексты режима и сложности совпадают с Android.
extension Components.Schemas.QuestionType {
    var label: String {
        switch self {
        case .textCompletion: "Text Completion"
        case .sentenceEquivalence: "Sentence Equivalence"
        case .quantitativeComparison: "Quantitative Comparison"
        case .multipleChoice: "Multiple Choice"
        case .multipleChoiceMulti: "Multiple Answer"
        case .numericEntry: "Numeric Entry"
        case .selectInPassage: "Select in Passage"
        }
    }
}
extension Components.Schemas.TrainingMode {
    var label: LocalizedStringResource { self == .practice ? "Практика" : "Проверка" }
}
extension Components.Schemas.Difficulty {
    var label: LocalizedStringResource {
        switch self {
        case .easy: "Лёгкая"
        case .medium: "Средняя"
        case .hard: "Трудная"
        }
    }
}
extension Components.Schemas.LocalizedText {
    var localized: String { InterfaceLocale.current.language.languageCode?.identifier == "en" ? en : ru }
}

enum TrainingEntry: Hashable, Identifiable {
    case builder(BuilderPrefill?)
    case session(String)
    var id: Self { self }
}

/// Тренировки поверх вкладок: системный стек ведёт внутрь задачи и возвращает к сохранённым разделам.
struct TrainingFlow: View {
    let trainings: TrainingModel
    let onClose: () -> Void
    @State private var builder: BuilderModel?
    @State private var sessionID: String?
    @State private var topics = false
    private let prefill: BuilderPrefill?

    init(entry: TrainingEntry, trainings: TrainingModel, onClose: @escaping () -> Void) {
        self.trainings = trainings
        self.onClose = onClose
        let prefill: BuilderPrefill?
        switch entry {
        case let .builder(value):
            prefill = value
            _sessionID = State(initialValue: nil)
        case let .session(id):
            prefill = nil
            _sessionID = State(initialValue: id)
        }
        self.prefill = prefill
    }

    var body: some View {
        NavigationStack {
            Group {
                if let sessionID {
                    TrainingSessionView(
                        id: sessionID, trainings: trainings, onClose: onClose, onRepeat: { self.sessionID = $0 }
                    )
                    .id(sessionID)
                } else if let builder {
                    TrainingBuilderView(model: builder, onTopics: { topics = true }, onStarted: { sessionID = $0 })
                        .navigationDestination(isPresented: $topics) {
                            TrainingTopicsView(model: builder) { topics = false }
                        }
                }
            }
            .toolbar {
                // У сессии выход — ✕ в её шапке (стиль B, решение Даши 15.12.2026); у конструктора — пока здесь (#104).
                if sessionID == nil {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(action: onClose) { Label("Тренировка", systemImage: "chevron.backward") }
                            .accessibilityIdentifier("training.close")
                    }
                }
            }
        }
        // Новая сессия — новый стек: страницы, открытые поверх прошлой (теория, её конструктор), SwiftUI иначе
        // оставляет над сменившимся корнем.
        .id(sessionID)
        // «Потренировать» со страницы теории: новая сессия заменяет весь стек, как «Повторить» в итоге.
        .environment(\.trainingStarted, TrainingStartedAction { sessionID = $0 })
        .tint(Color(.text))
        .onAppear {
            // State(initialValue:) вычислялся при каждом пересчёте родителя, даже если SwiftUI сохранял State.
            if sessionID == nil, builder == nil { builder = BuilderModel(trainings: trainings, prefill: prefill) }
        }
    }
}

struct TrainingBuilderView: View {
    let model: BuilderModel
    var onTopics: () -> Void = {}
    var onStarted: (String) -> Void = { _ in }
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase
    @State private var typesOpen = false

    init(
        model: BuilderModel, onTopics: @escaping () -> Void = {},
        onStarted: @escaping (String) -> Void = { _ in }
    ) {
        self.model = model
        self.onTopics = onTopics
        self.onStarted = onStarted
    }

    var body: some View {
        GeometryReader { geometry in
            let wide = geometry.size.width >= GPLayout.breakpointWide
            Group {
                switch model.content {
                case .loading:
                    VStack(spacing: GPSpace.s12) {
                        ProgressView()
                        Text("Загружаем темы").gpText(\.meta)
                    }.frame(maxWidth: .infinity, maxHeight: .infinity).accessibilityIdentifier("builder.loading")
                case let .unavailable(problem): unavailable(problem)
                case .ready: ready(wide: wide)
                }
            }
            .background(Color(.bg).ignoresSafeArea())
            // Заголовок — крупный в начале экрана (R1); в полосе остаётся только выход.
            .navigationTitle(Text(verbatim: ""))
        }
        #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
        #endif
        .onChange(of: app.network.isOnline) { _, online in
            if online, case .unavailable = model.content { Task { await model.load() } }
        }
        // Ошибка старта встаёт над «Начать», пока диктор на самой кнопке: он объявляет её, как role="alert" веба (#97).
        .onChange(of: model.problem) { _, problem in
            if let problem { AccessibilityNotification.Announcement.alert(problem.startMessage).post() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, case .unavailable = model.content { Task { await model.load() } }
        }
        .sheet(isPresented: $typesOpen) { TrainingTypeSheet(model: model) { typesOpen = false } }
    }

    private func unavailable(_ problem: BuilderModel.Problem) -> some View {
        ContentUnavailableView {
            Label {
                Text(LocalizedStringKey(problem == .offline ? "Нет сети" : "Не получилось загрузить темы"))
            } icon: {
                Image(systemName: problem == .offline ? "wifi.slash" : "exclamationmark.triangle")
            }
            .gpText(\.h2)
        } description: {
            Text(
                LocalizedStringKey(
                    problem == .offline
                        ? "Чтобы начать тренировку, нужна сеть: задания скачаются целиком, и дальше можно без неё."
                        : "Мы уже знаем об ошибке. Попробуйте ещё раз чуть позже."))
        } actions: {
            Button("Повторить") { Task { await model.load() } }.buttonStyle(PrimaryCapsuleStyle()).fixedSize()
                .accessibilityIdentifier("builder.retry")
        }.accessibilityIdentifier("builder.unavailable")
    }

    private func ready(wide: Bool) -> some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: GPSpace.s20) {
                    Text("Новая тренировка").gpText(wide ? \.startTitleWide : \.startTitle)
                        .accessibilityAddTraits(.isHeader)
                    card
                    if wide { wideStart }
                }
                .frame(maxWidth: GPLayout.contentMax, alignment: .leading)
                .padding(GPLayout.gutter)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            if !wide {
                // Кнопка закреплена снизу: ошибка старта встаёт над ней и растит полосу вверх — кнопка на месте.
                VStack(alignment: .leading, spacing: GPSpace.s8) {
                    if let problem = model.problem { startProblem(problem) }
                    startButton
                }
                .padding(.horizontal, GPLayout.gutter).padding(.vertical, GPSpace.s12)
                .frame(maxWidth: GPLayout.contentMax + GPLayout.gutter * 2).frame(maxWidth: .infinity)
                .background(Color(.bg))
            }
        }
    }

    /// Карточка R1: раздел, тип (лист со списком), число вопросов «Практики», режим с подсказкой, темы и сложность.
    private var card: some View {
        VStack(spacing: 0) {
            row {
                Text("Раздел")
                Spacer(minLength: GPSpace.s12)
                ChoiceSegments(
                    label: "Раздел",
                    options: [(Components.Schemas.Section.verbal, "Verbal"), (.quant, "Quant")],
                    selected: model.form.section, id: "builder.section", onSelect: model.setSection)
            }
            line
            Button {
                typesOpen = true
            } label: {
                row {
                    Text("Тип")
                    Spacer(minLength: GPSpace.s12)
                    Group {
                        if model.form.isMixed {
                            Text("Все типы вперемешку")
                        } else {
                            Text(verbatim: model.form.type.label)
                        }
                    }
                    .foregroundStyle(Color(.text2)).multilineTextAlignment(.trailing)
                    Image(systemName: "chevron.forward").foregroundStyle(Color(.text3)).accessibilityHidden(true)
                }.contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityIdentifier("builder.type")
            if model.form.mode == .practice {
                line
                row {
                    Text("Вопросов")
                    Spacer(minLength: GPSpace.s12)
                    ChoiceSegments(
                        label: "Вопросов", options: [5, 10, 15, 20].map { ($0, String($0)) },
                        selected: model.form.count, id: "builder.count"
                    ) { model.setCount(String($0)) }
                }
            }
            line
            VStack(alignment: .leading, spacing: GPSpace.s8) {
                Text("Режим")
                ChoiceSegments(
                    label: "Режим",
                    options: [
                        (Components.Schemas.TrainingMode.practice, String(interface: "Практика")),
                        (.check, String(interface: "Проверка")),
                    ],
                    selected: model.form.mode, fills: true, id: "builder.mode", onSelect: model.setMode)
                Text(verbatim: modeHint).gpText(\.meta).foregroundStyle(Color(.text3))
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("builder.modeHint")
            }.padding(GPSpace.s16)
            line
            Button {
                onTopics()
            } label: {
                row {
                    Text("Темы и сложность")
                    Spacer(minLength: GPSpace.s12)
                    Text(verbatim: topicSummary).foregroundStyle(Color(.text2))
                    Image(systemName: "chevron.forward").foregroundStyle(Color(.text3)).accessibilityHidden(true)
                }.contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(model.form.isMixed || model.topics.isEmpty)
            .opacity(model.form.isMixed ? GPOpacity.disabled : 1)
            .accessibilityIdentifier("builder.topics")
        }
        .gpText(\.body)
        .foregroundStyle(Color(.text))
        .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.l))
        .overlay(RoundedRectangle(cornerRadius: GPRadius.l).stroke(Color(.line), lineWidth: GPSize.hairline))
    }

    /// «Практика» — разбор сразу; «Проверка» — темп экзамена с числом вопросов и минутами (`check_hint` веба).
    private var modeHint: String {
        guard model.form.mode == .check, let r = model.request else {
            return String(interface: "Разбор сразу после каждого ответа, без таймера.")
        }
        return String(
            interface:
                "На время, как на экзамене: \(model.minutes(r))\u{00A0}мин на\u{00A0}\(TrainingCopy.questions(r.count)), разбор — в конце."
        )
    }

    private var topicSummary: String {
        let topics =
            model.form.topicIDs.map { String(interface: "\($0.count) из \(model.topics.count)") }
            ?? String(interface: "все")
        let difficulty = model.form.difficulty.map { String(interface: $0.label) } ?? String(interface: "Любая")
        return "\(topics) · \(difficulty.lowercased())"
    }
    private var line: some View {
        Rectangle().fill(Color(.line)).frame(height: GPSize.hairline).padding(.leading, GPSpace.s16)
    }
    private func row(@ViewBuilder content: () -> some View) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: GPSpace.s12, content: content)
            VStack(alignment: .leading, spacing: GPSpace.s8, content: content)
        }.frame(minHeight: GPSize.sectionRow).padding(.horizontal, GPSpace.s16).padding(.vertical, GPSpace.s4)
    }
    private var startButton: some View {
        Button {
            // Задача приложения переживает исчезновение конструктора после нажатия.
            Task { if let id = await model.start() { onStarted(id) } }
        } label: {
            Group {
                if let r = model.request {
                    Text("Начать · \(TrainingCopy.questions(r.count)) · ~\(model.minutes(r)) мин")
                } else {
                    Text("Заданий пока нет")
                }
            }.opacity(model.starting ? 0 : 1).overlay { if model.starting { BusyIndicator() } }
        }
        .buttonStyle(PrimaryCapsuleStyle(isBusy: model.starting))
        .disabled(model.starting || model.request == nil).keyboardShortcut(.defaultAction)
        .accessibilityIdentifier("builder.start")
    }
    /// Широкое окно: «Начать» у правого края, ошибка старта — прямо над ней, по тому же краю (#97). Место держится
    /// всегда — под самую длинную из ошибок при этом размере текста и этой ширине, — и строка встаёт в него снизу:
    /// когда она появляется, кнопка не уезжает из-под указателя, а крупный текст в несколько строк не ложится на
    /// карточку «Темы и сложность» над ней и не перехватывает её нажатия.
    private var wideStart: some View {
        VStack(alignment: .trailing, spacing: GPSpace.s8) {
            ZStack(alignment: .bottomTrailing) {
                ForEach(BuilderModel.Problem.allCases, id: \.self) { problem in
                    startProblem(problem).hidden().accessibilityHidden(true)
                }
                if let problem = model.problem { startProblem(problem) }
            }
            .frame(maxWidth: GPLayout.contentMax, alignment: .trailing)
            startButton.fixedSize(horizontal: true, vertical: false)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    /// Ошибка старта — тем же видом, что остальные плашки приложения: значок и текст (#97).
    private func startProblem(_ problem: BuilderModel.Problem) -> some View {
        ShellNotice(symbol: problem.startSymbol, resource: problem.startMessage)
            .accessibilityIdentifier("builder.problem")
    }
}

/// Лист «Тип» (R1, `typesOpen` веба): типы раздела овалами одного выбора, тип без заданий недоступен; в «Проверке» —
/// ещё «Все типы вперемешку».
struct TrainingTypeSheet: View {
    let model: BuilderModel
    let onClose: () -> Void

    var body: some View {
        TrainingSheetContent(title: String(interface: "Тип"), onClose: onClose) {
            VStack(spacing: GPSpace.s8) {
                ForEach(model.types, id: \.questionType) { type in
                    option(
                        Text(verbatim: type.questionType.label),
                        selected: !model.form.isMixed && model.form.type == type.questionType,
                        id: "builder.type.\(type.questionType.rawValue)"
                    ) {
                        model.setType(type.questionType)
                        onClose()
                    }
                    // Тип без заданий — неактивный пункт без приписки: «скоро» DESIGN.md запрещает (#98).
                    .disabled(type.topics.isEmpty)
                }
                if model.form.mode == .check {
                    option(Text("Все типы вперемешку"), selected: model.form.isMixed, id: "builder.type.mixed") {
                        model.setMixed()
                        onClose()
                    }
                }
            }
        }
        .accessibilityIdentifier("builder.types")
    }

    private func option(_ title: Text, selected: Bool, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: GPSpace.s14) {
                ChoiceIndicator(many: false, checked: selected, tint: selected ? Color(.text) : Color(.text3))
                title.gpText(\.opt).frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, GPSpace.s16).padding(.vertical, GPSpace.s12).frame(minHeight: GPSize.opt)
            .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m))
            .overlay(
                RoundedRectangle(cornerRadius: GPRadius.m).strokeBorder(
                    selected ? Color(.text) : Color(.line), lineWidth: selected ? GPSize.hairline * 2 : GPSize.hairline)
            )
            .contentShape(RoundedRectangle(cornerRadius: GPRadius.m))
        }
        .buttonStyle(PressScaleStyle()).foregroundStyle(Color(.text))
        .accessibilityValue(selected ? Text("Выбран") : Text("Не выбран")).accessibilityIdentifier(id)
    }
}

/// «Темы и сложность» (R2, экран тем веба): крупный заголовок, «Раздел · тип · Подходит N заданий», темы квадратами со
/// «Снять все / Выбрать все», сложность сегментами и «Готово · N тем из M».
struct TrainingTopicsView: View {
    let model: BuilderModel
    var onDone: () -> Void = {}
    var body: some View {
        GeometryReader { geometry in
            let wide = geometry.size.width >= GPLayout.breakpointWide
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: GPSpace.s20) {
                        VStack(alignment: .leading, spacing: GPSpace.s8) {
                            Text("Темы и сложность").gpText(wide ? \.startTitleWide : \.startTitle)
                                .accessibilityAddTraits(.isHeader)
                            Text(verbatim: subtitle).gpText(\.meta).foregroundStyle(Color(.text3))
                                .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(
                                    "topics.available")
                        }
                        HStack {
                            Text("Темы").gpText(\.h3).accessibilityAddTraits(.isHeader)
                            Spacer(minLength: GPSpace.s12)
                            let none = model.form.topicIDs?.isEmpty == true
                            Button(none ? "Выбрать все" : "Снять все") { model.setAllTopics(none) }
                                .buttonStyle(TextActionStyle()).accessibilityIdentifier("builder.topics.all")
                        }
                        topics
                        VStack(alignment: .leading, spacing: GPSpace.s12) {
                            Text("Сложность").gpText(\.h3).accessibilityAddTraits(.isHeader)
                            ChoiceSegments(
                                label: "Сложность",
                                options: [(Components.Schemas.Difficulty?.none, String(interface: "Любая"))]
                                    + Components.Schemas.Difficulty.allCases.map {
                                        (Optional($0), String(interface: $0.label))
                                    },
                                selected: model.form.difficulty, fills: true, id: "builder.difficulty",
                                onSelect: model.setDifficulty)
                        }
                        if selectedCount == 0 {
                            Text("Выберите хотя бы одну тему").gpText(\.meta).foregroundStyle(Color(.text3))
                                .accessibilityIdentifier("topics.empty")
                        }
                        if wide {
                            done.fixedSize(horizontal: true, vertical: false).frame(
                                maxWidth: .infinity, alignment: .trailing)
                        }
                    }
                    .frame(maxWidth: GPLayout.contentMax, alignment: .leading)
                    .padding(GPLayout.gutter).frame(maxWidth: .infinity)
                }
                .scrollBounceBehavior(.basedOnSize)
                if !wide {
                    done.padding(.horizontal, GPLayout.gutter).padding(.vertical, GPSpace.s12)
                        .frame(maxWidth: GPLayout.contentMax + GPLayout.gutter * 2).frame(maxWidth: .infinity)
                        .background(Color(.bg))
                }
            }
            .background(Color(.bg).ignoresSafeArea())
            .navigationTitle(Text(verbatim: ""))
        }
        #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
        #endif
        // Сняли все темы — подсказка объявляется, как `role="status"` веба.
        .onChange(of: selectedCount == 0) { _, empty in
            if empty {
                AccessibilityNotification.Announcement(String(interface: "Выберите хотя бы одну тему")).post()
            }
        }
    }

    private var selectedCount: Int { model.form.topicIDs?.count ?? model.topics.count }

    private var subtitle: String {
        let head = "\(TrainingText.sectionLabel(model.form.section)) · \(model.form.type.label)"
        let available = model.available
        if let count = model.form.count, model.form.mode == .practice, available > 0, available < count {
            return head + " · "
                + String(
                    interface:
                        "Подходит \(TrainingCopy.tasks(available)) — тренировка будет из \(TrainingCopy.questions(available))"
                )
        }
        return head + " · " + String(interface: "Подходит \(TrainingCopy.tasks(available))")
    }

    private var topics: some View {
        VStack(spacing: 0) {
            ForEach(Array(model.topics.enumerated()), id: \.element.id) { index, topic in
                if index > 0 {
                    Rectangle().fill(Color(.line)).frame(height: GPSize.hairline).padding(.leading, GPSpace.s16)
                }
                let selected = model.form.topicIDs?.contains(topic.id) ?? true
                Button {
                    model.toggleTopic(topic.id)
                } label: {
                    HStack(spacing: GPSpace.s14) {
                        ChoiceIndicator(many: true, checked: selected, tint: selected ? Color(.text) : Color(.text3))
                        Text(verbatim: topic.title.localized).gpText(\.body)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text(model.available(in: topic), format: .number).gpText(\.meta).monospacedDigit()
                            .foregroundStyle(Color(.text3))
                    }
                    .padding(.horizontal, GPSpace.s16).padding(.vertical, GPSpace.s12)
                    .frame(minHeight: GPSize.opt).contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(Color(.text))
                // Флажок, как `role="checkbox"` веба: диктор слышит и выбранную, и снятую тему.
                // Состояние флажка — значением (как `aria-checked` веба), без второго признака «выбрано».
                .accessibilityValue(selected ? Text("Выбрана") : Text("Не выбрана"))
                .accessibilityIdentifier("builder.topic.\(topic.id)")
            }
        }
        .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.l))
        .overlay(RoundedRectangle(cornerRadius: GPRadius.l).stroke(Color(.line), lineWidth: GPSize.hairline))
    }

    private var done: some View {
        Button(action: onDone) { Text("Готово · \(TrainingCopy.topics(selectedCount)) из \(model.topics.count)") }
            .buttonStyle(PrimaryCapsuleStyle())
            .disabled(selectedCount == 0 || model.available == 0).accessibilityIdentifier("builder.topics.done")
    }
}

enum TrainingCopy {
    static func correctOf(_ total: Int, locale: Locale = .current) -> String {
        String(localized: LocalizedStringResource("из \(total) верно", locale: locale))
    }
    static func positions(_ positions: [Int], locale: Locale = .current) -> String {
        let numbers = positions.map { String($0 + 1) }
        guard numbers.count > 1, let last = numbers.last else { return numbers.joined() }
        let and = String(localized: LocalizedStringResource("и", locale: locale))
        return numbers.dropLast().joined(separator: ", ") + " \(and) " + last
    }
    static func questions(_ count: Int) -> String { String(interface: "\(count) вопросов") }
    static func tasks(_ count: Int) -> String { String(interface: "\(count) заданий") }
    static func topics(_ count: Int) -> String { String(interface: "\(count) тем") }
    static func mistakes(_ count: Int) -> String { String(interface: "\(count) ошибок") }
    static func continuation(_ training: StoredTraining) -> String {
        let section = TrainingText.sectionLabel(training.session.section)
        let types = training.session.questionTypes.map(\.label).joined(separator: " · ")
        let position = String(interface: "вопрос \(training.position + 1) из \(training.total)")
            .replacingOccurrences(of: " ", with: "\u{00A0}")
        return "\(section) · \(types) · \(position)"
    }
}
