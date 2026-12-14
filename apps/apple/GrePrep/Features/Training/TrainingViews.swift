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
        }
    }
}
extension Components.Schemas.TrainingMode {
    var label: LocalizedStringResource { self == .practice ? "Практика" : "Проверка" }
    var hint: LocalizedStringResource {
        self == .practice ? "Разбор после каждого вопроса, без таймера" : "Таймер как на экзамене, разбор в конце"
    }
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
    @Environment(\.textScale) private var textScale
    @ScaledMetric(relativeTo: .body) private var countSize = GPSize.tapTarget
    @State private var countText: String
    @FocusState private var countFocused: Bool

    init(
        model: BuilderModel, onTopics: @escaping () -> Void = {},
        onStarted: @escaping (String) -> Void = { _ in }
    ) {
        self.model = model
        self.onTopics = onTopics
        self.onStarted = onStarted
        _countText = State(initialValue: model.form.countText)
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
            .navigationTitle(wide ? Text("") : Text("Новая тренировка"))
        }
        #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
        #endif
        .onChange(of: countText) { _, text in
            guard text != model.form.countText else { return }
            model.setCount(text)
            // Прямая Binding с нормализацией оставляла третью цифру в нативном поле: модель уже равна
            // нормализованному значению, поэтому SwiftUI не обновляет его. Состояние поля меняется отдельно.
            countText = model.form.countText
        }
        .onChange(of: model.form.countText) { _, text in
            if countText != text { countText = text }
        }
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
        ScrollViewReader { proxy in
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: GPSpace.s24) {
                        if wide {
                            Text("Новая тренировка").gpText(\.startTitleWide)
                            HStack(alignment: .top, spacing: GPSpace.s24) {
                                if !model.presets.isEmpty { presets.frame(maxWidth: .infinity) }
                                custom.frame(maxWidth: .infinity)
                            }
                        } else {
                            if !model.presets.isEmpty { presets }
                            custom
                        }
                        if wide { wideStart }
                    }
                    .frame(maxWidth: wide ? GPLayout.sessionMax : GPLayout.contentMax)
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
            #if os(iOS)
                .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                    // Прокрутка после раскладки клавиатуры не спорит с её автоматическим сдвигом поля.
                    if countFocused { proxy.scrollTo("builder.count-row", anchor: .top) }
                }
                .toolbar {
                    ToolbarItemGroup(placement: .keyboard) {
                        Spacer()
                        Button("Готово") { countFocused = false }
                        .accessibilityIdentifier("builder.keyboardDone")
                    }
                }
            #else
                .onChange(of: countFocused) { _, focused in
                    if focused { proxy.scrollTo("builder.count-row", anchor: .top) }
                }
            #endif
        }
    }

    private var presets: some View {
        VStack(spacing: 0) {
            ForEach(Array(model.presets.enumerated()), id: \.offset) { index, preset in
                if index > 0 { Divider().overlay(Color(.line)).padding(.horizontal, GPSpace.s16) }
                Button {
                    model.selectPreset(index)
                } label: {
                    HStack(spacing: GPSpace.s16) {
                        VStack(alignment: .leading, spacing: GPSpace.s4) {
                            if let kind = TrainingPresetKind(rawValue: preset.kind) {
                                Text(kind.label).gpText(\.sectionName)
                            }
                            Text(verbatim: presetSubtitle(preset)).gpText(\.meta).foregroundStyle(
                                Color(.text2)
                            )
                            .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 0)
                        Image(systemName: model.preset == index ? "checkmark.circle.fill" : "circle")
                            .foregroundStyle(model.preset == index ? Color(.text) : Color(.text2))
                    }.frame(minHeight: GPSize.tapTarget).padding(GPSpace.s16).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityAddTraits(model.preset == index ? .isSelected : [])
                .accessibilityIdentifier("builder.preset.\(preset.kind)")
            }
        }.background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.l))
    }

    private func presetSubtitle(_ preset: Components.Schemas.TrainingPreset) -> String {
        let r = preset.request
        let section = TrainingText.sectionLabel(r.section)
        if preset.kind == TrainingPresetKind.timed.rawValue {
            return String(
                localized:
                    "\(section) · \(TrainingCopy.questions(r.count)) · \(model.minutes(r)) мин, как секция экзамена")
        }
        return
            "\(section) · \(r.questionTypes.map(\.label).joined(separator: ", ")) · \(r.count) · \(String(interface: r.mode.label))"
    }

    private var custom: some View {
        VStack(spacing: 0) {
            field {
                Text("Раздел")
                Spacer()
                Picker("Раздел", selection: Binding(get: { model.form.section }, set: model.setSection)) {
                    Text("Verbal").tag(Components.Schemas.Section.verbal)
                    Text("Quant").tag(Components.Schemas.Section.quant)
                }.pickerStyle(.segmented).labelsHidden().fixedSize().accessibilityIdentifier("builder.section")
            }
            line
            field {
                Text("Тип")
                Spacer()
                Picker("Тип", selection: Binding(get: { model.form.type }, set: model.setType)) {
                    // Тип без заданий — неактивный пункт без приписки: «скоро» DESIGN.md запрещает (#98).
                    ForEach(model.types, id: \.questionType) { type in
                        Text(verbatim: type.questionType.label).tag(type.questionType).disabled(type.topics.isEmpty)
                    }
                }.labelsHidden().pickerStyle(.menu).fixedSize(horizontal: true, vertical: false)
                    .accessibilityIdentifier("builder.type")
            }
            line
            field {
                Text("Вопросов")
                Spacer()
                // Подпись — слева в строке; в очищенном поле — число по умолчанию серым (#98): оно помещается в
                // кружок, в отличие от прежней подписи, которую поле обрезало. Своим слоем, а не prompt: подсказку
                // NSTextField Mac ставит к левому краю, мимо центра кружка. Диктору она не нужна — пустоту и что
                // делать говорит кнопка «Укажите число вопросов».
                TextField("", text: $countText)
                    .focused($countFocused)
                    .textFieldStyle(.plain).multilineTextAlignment(.center).monospacedDigit()
                    .frame(width: countSize * textScale, height: countSize * textScale)
                    .overlay {
                        if countText.isEmpty {
                            Text(verbatim: "10").monospacedDigit().foregroundStyle(Color(.text3))
                                .allowsHitTesting(false).accessibilityHidden(true)
                        }
                    }
                    .background(Color(.surface2), in: Capsule()).accessibilityIdentifier("builder.count")
                    .accessibilityLabel("Вопросов")
                    #if os(iOS)
                        .keyboardType(.numberPad)
                    #endif
            }.id("builder.count-row")
            line
            VStack(alignment: .leading, spacing: GPSpace.s8) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: GPSpace.s12) {
                        Text("Режим")
                        Spacer()
                        modes
                    }
                    VStack(alignment: .leading, spacing: GPSpace.s8) {
                        Text("Режим")
                        modes
                    }
                }
                Text(model.form.mode.hint).gpText(\.meta).foregroundStyle(Color(.text2))
                    .fixedSize(horizontal: false, vertical: true)
            }.padding(GPSpace.s16)
            line
            Button {
                // Фокус не возвращает цифровую клавиатуру поверх главной кнопки после выбора тем.
                countFocused = false
                onTopics()
            } label: {
                HStack(spacing: GPSpace.s12) {
                    Text("Темы и сложность")
                    Spacer()
                    Text(verbatim: topicSummary).foregroundStyle(Color(.text2))
                    Image(systemName: "chevron.forward").foregroundStyle(Color(.text3))
                }.frame(minHeight: GPSize.sectionRow).contentShape(Rectangle())
            }.buttonStyle(.plain).padding(.horizontal, GPSpace.s16).accessibilityIdentifier("builder.topics")
        }
        .gpText(\.body)
        .foregroundStyle(Color(.text))
        .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.l))
    }

    private var modes: some View {
        Picker("Режим", selection: Binding(get: { model.form.mode }, set: model.setMode)) {
            Text("Практика").tag(Components.Schemas.TrainingMode.practice)
            Text("Проверка").tag(Components.Schemas.TrainingMode.check)
        }.pickerStyle(.segmented).labelsHidden().fixedSize().accessibilityIdentifier("builder.mode")
    }
    private var topicSummary: String {
        let topics =
            model.form.topicIDs.map { String(interface: "\($0.count) из \(model.topics.count)") }
            ?? String(interface: "все")
        return model.form.difficulty.map { "\(topics) · \(String(interface: $0.label))" } ?? topics
    }
    private var line: some View { Divider().overlay(Color(.line)).padding(.horizontal, GPSpace.s16) }
    private func field(@ViewBuilder content: () -> some View) -> some View {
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
                } else if model.countMissing {
                    // Пустое поле «Вопросов»: задания есть, не хватает числа (#98).
                    Text("Укажите число вопросов")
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

struct TrainingTopicsView: View {
    let model: BuilderModel
    var onDone: () -> Void = {}
    var body: some View {
        GeometryReader { geometry in
            let wide = geometry.size.width >= GPLayout.breakpointWide
            ScrollView {
                VStack(alignment: .leading, spacing: GPSpace.s24) {
                    if wide { Text("Темы и сложность").gpText(\.h1Wide) }
                    Text(
                        verbatim:
                            "\(TrainingText.sectionLabel(model.form.section)) · \(model.form.type.label)"
                    )
                    .gpText(\.meta).foregroundStyle(StudySection(model.form.section).ink)
                    topics
                    difficulty
                    if wide {
                        done.fixedSize(horizontal: true, vertical: false).frame(
                            maxWidth: .infinity, alignment: .trailing)
                    }
                }.frame(maxWidth: GPLayout.contentMax)
                    .padding(GPLayout.gutter).frame(maxWidth: .infinity)
            }.scrollBounceBehavior(.basedOnSize)
                .safeAreaInset(edge: .bottom) {
                    if !wide {
                        done.padding(.horizontal, GPLayout.gutter).padding(.vertical, GPSpace.s12)
                            .frame(maxWidth: GPLayout.contentMax + GPLayout.gutter * 2).frame(maxWidth: .infinity)
                            .background(Color(.bg))
                    }
                }
                .background(Color(.bg).ignoresSafeArea())
                .navigationTitle(wide ? Text("") : Text("Темы и сложность"))
        }
        #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
        #endif
    }
    private var topics: some View {
        VStack(spacing: 0) {
            ForEach(Array(model.topics.enumerated()), id: \.element.id) { index, topic in
                if index > 0 { Divider().overlay(Color(.line)) }
                Toggle(
                    isOn: Binding(
                        get: { model.form.topicIDs?.contains(topic.id) ?? true },
                        set: { _ in model.toggleTopic(topic.id) })
                ) {
                    HStack(spacing: GPSpace.s12) {
                        Text(verbatim: topic.title.localized).gpText(\.body).fixedSize(
                            horizontal: false, vertical: true)
                        Spacer(minLength: GPSpace.s8)
                        Text(model.available(in: topic), format: .number).gpText(\.meta).monospacedDigit()
                            .foregroundStyle(Color(.text2))
                    }
                }.tint(StudySection(model.form.section).ink).frame(minHeight: GPSize.tapTarget)
                    .padding(.vertical, GPSpace.s8).accessibilityIdentifier("builder.topic.\(topic.id)")
            }
        }.padding(.horizontal, GPSpace.s16).background(
            Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.l))
    }
    private var difficulty: some View {
        VStack(alignment: .leading, spacing: GPSpace.s12) {
            Text("Сложность").gpText(\.body)
            Picker("Сложность", selection: Binding(get: { model.form.difficulty }, set: model.setDifficulty)) {
                Text("Любая").tag(Optional<Components.Schemas.Difficulty>.none)
                ForEach(Components.Schemas.Difficulty.allCases, id: \.self) { Text($0.label).tag(Optional($0)) }
            }.pickerStyle(.segmented).labelsHidden().accessibilityIdentifier("builder.difficulty")
        }
    }
    private var done: some View {
        Button(action: onDone) { Text("Готово · \(TrainingCopy.tasks(model.available))") }
            .buttonStyle(PrimaryCapsuleStyle())
            .disabled(model.available == 0).accessibilityIdentifier("builder.topics.done")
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
    static func mistakes(_ count: Int) -> String { String(interface: "\(count) ошибок") }
    static func continuation(_ training: StoredTraining) -> String {
        let section = TrainingText.sectionLabel(training.session.section)
        let types = training.session.questionTypes.map(\.label).joined(separator: " · ")
        let position = String(interface: "вопрос \(training.position + 1) из \(training.total)")
            .replacingOccurrences(of: " ", with: "\u{00A0}")
        return "\(section) · \(types) · \(position)"
    }
}
