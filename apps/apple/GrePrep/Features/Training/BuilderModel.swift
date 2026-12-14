import Foundation
import GPAPI
import Observation

/// Наборы сервера, которые понимает конструктор: `last` заполняет форму, `timed` задаёт длину «Проверки».
enum TrainingPresetKind: String, CaseIterable {
    case last, timed
}

struct BuilderPrefill: Hashable, Sendable {
    let section: Components.Schemas.Section
    var type: Components.Schemas.QuestionType?
    /// «Потренировать» со страницы теории (R18): «Практика» только по этой теме.
    var topicID: String?
}

struct BuilderForm: Equatable {
    var section: Components.Schemas.Section
    var type: Components.Schemas.QuestionType
    var countText = "10"
    var mode: Components.Schemas.TrainingMode = .practice
    var topicIDs: Set<String>?
    var difficulty: Components.Schemas.Difficulty?
    /// «Все типы вперемешку» — только в «Проверке» (R1, как `mixed` веба): все типы раздела, без тем и сложности.
    var mixed = false
    var count: Int? { Int(countText).flatMap { $0 > 0 ? $0 : nil } }
    var isMixed: Bool { mode == .check && mixed }
}

@MainActor
@Observable
final class BuilderModel {
    enum Problem: CaseIterable {
        case offline, failed, noQuestions

        /// Ошибка старта тренировки (#97): строкой над «Начать» и объявлением диктору.
        var startMessage: LocalizedStringResource {
            switch self {
            case .noQuestions: "Под этот выбор заданий пока нет — попробуйте другие темы или сложность."
            case .offline: "Нет сети — тренировку не начать. Попробуйте, когда она появится."
            case .failed: "Не получилось начать тренировку. Попробуйте ещё раз."
            }
        }

        var startSymbol: String { self == .offline ? "wifi.slash" : "exclamationmark.circle" }
    }
    enum Content {
        case loading
        case unavailable(Problem)
        case ready
    }
    private(set) var content: Content = .loading
    private(set) var options: TrainingOptions?
    private(set) var form = BuilderForm(section: .verbal, type: .textCompletion)
    private(set) var preset: Int?
    private(set) var starting = false
    private(set) var problem: Problem?
    @ObservationIgnored private let trainings: TrainingModel
    @ObservationIgnored private let prefill: BuilderPrefill?
    @ObservationIgnored private var loadRevision = 0

    init(trainings: TrainingModel, prefill: BuilderPrefill? = nil, loadsOnInit: Bool = true) {
        self.trainings = trainings
        self.prefill = prefill
        if loadsOnInit { Task { await load() } }
    }

    var presets: [Components.Schemas.TrainingPreset] {
        options?.presets.filter { TrainingPresetKind(rawValue: $0.kind) != nil } ?? []
    }
    /// Темы выбранного типа своего раздела: Multiple Choice есть и в Verbal (RC), и в Quant.
    var topics: [Components.Schemas.TrainingTopic] {
        options?.types.first { $0.section == form.section && $0.questionType == form.type }?.topics ?? []
    }
    /// Число вопросов «Проверки» — как у серверного набора «на время» этого раздела (длина секции экзамена).
    private var timedCount: Int? {
        let timed = presets.filter { $0.kind == TrainingPresetKind.timed.rawValue }
        return (timed.first { $0.request.section == form.section } ?? timed.first)?.request.count
    }
    var types: [Components.Schemas.TrainingType] { options?.types.filter { $0.section == form.section } ?? [] }
    func available(in topic: Components.Schemas.TrainingTopic) -> Int {
        switch form.difficulty {
        case nil: topic.available.easy + topic.available.medium + topic.available.hard
        case .easy: topic.available.easy
        case .medium: topic.available.medium
        case .hard: topic.available.hard
        }
    }
    var available: Int {
        if form.isMixed {
            return types.flatMap(\.topics).reduce(0) { $0 + total($1) }
        }
        return topics.filter { form.topicIDs == nil || form.topicIDs?.contains($0.id) == true }
            .reduce(0) { $0 + available(in: $1) }
    }
    var request: TrainingRequest? {
        guard let options else { return nil }
        if let preset {
            guard presets.indices.contains(preset) else { return nil }
            var request = presets[preset].request
            if request.questionTypes.count > 1 { request.difficulty = nil }
            return request
        }
        guard available > 0 else { return nil }
        let questions: Int
        if form.mode == .check, let timedCount {
            questions = min(timedCount, options.maxQuestions)
        } else {
            guard let count = form.count else { return nil }
            questions = min(count, available, options.maxQuestions)
        }
        guard questions > 0 else { return nil }
        let mixed = form.isMixed
        return .init(
            exam: trainings.exam ?? .gre, section: form.section,
            questionTypes: mixed ? types.filter { !$0.topics.isEmpty }.map(\.questionType) : [form.type],
            topicIds: mixed ? nil : form.topicIDs.map { $0.sorted() },
            difficulty: mixed ? nil : form.difficulty, count: questions, mode: form.mode)
    }

    func minutes(_ request: TrainingRequest) -> Int {
        let pace =
            options?.types.first { $0.section == request.section && request.questionTypes.contains($0.questionType) }?
            .paceSeconds ?? 0
        return Int(ceil(Double(request.count * pace) / 60))
    }

    func load() async {
        loadRevision += 1
        let revision = loadRevision
        content = .loading
        do {
            let options = try await trainings.options()
            guard revision == loadRevision else { return }
            use(options)
        } catch {
            guard revision == loadRevision, error != .cancelled else { return }
            content = .unavailable(error == .offline ? .offline : .failed)
        }
    }

    /// Снимки и тесты используют тот же путь выбора формы, что ответ сервера.
    func use(_ options: TrainingOptions) {
        let firstLoad = self.options == nil
        let selectedKind = preset.flatMap { presets.indices.contains($0) ? presets[$0].kind : nil }
        self.options = options
        if firstLoad {
            preset = prefill == nil ? presets.firstIndex { $0.kind == TrainingPresetKind.last.rawValue } : nil
            if let prefill, let topicID = prefill.topicID {
                form = topicForm(section: prefill.section, topicID: topicID)
            } else if let prefill {
                form = defaultForm(section: prefill.section, type: prefill.type)
            } else if let preset {
                form = formOf(presets[preset].request)
            } else {
                form = defaultForm(section: .verbal, type: nil)
            }
        } else {
            preset = selectedKind.flatMap { kind in presets.firstIndex { $0.kind == kind } }
            if let preset { form = formOf(presets[preset].request) }
            // Ответ сервера обновляет варианты, а не выбор человека. Пропавшие варианты отбрасываются.
            if !types.contains(where: { $0.questionType == form.type }) {
                form.type = defaultForm(section: form.section, type: nil).type
                form.topicIDs = nil
                preset = nil
            } else if let selected = form.topicIDs {
                form.topicIDs = selected.intersection(topics.map(\.id))
            }
        }
        problem = nil
        content = .ready
    }

    private func edit(_ action: (inout BuilderForm) -> Void) {
        guard options != nil else { return }
        action(&form)
        preset = nil
        problem = nil
    }
    func setSection(_ section: Components.Schemas.Section) {
        let next = defaultForm(section: section, type: nil)
        edit {
            if $0.section != section {
                let old = $0
                $0 = next
                $0.countText = old.countText
                $0.mode = old.mode
            }
        }
    }
    func setType(_ type: Components.Schemas.QuestionType) {
        edit {
            if $0.type != type || $0.mixed {
                $0.type = type
                $0.topicIDs = nil
                $0.mixed = false
            }
        }
    }
    func setMixed() {
        guard form.mode == .check else { return }
        edit {
            $0.mixed = true
            $0.topicIDs = nil
            $0.difficulty = nil
        }
    }
    func setCount(_ text: String) { edit { $0.countText = String(text.filter(\.isNumber).prefix(2)) } }
    func setMode(_ mode: Components.Schemas.TrainingMode) {
        edit {
            $0.mode = mode
            if mode == .practice { $0.mixed = false }
        }
    }
    func setDifficulty(_ difficulty: Components.Schemas.Difficulty?) { edit { $0.difficulty = difficulty } }
    /// «Снять все» и «Выбрать все» экрана тем (R2).
    func setAllTopics(_ selected: Bool) { edit { $0.topicIDs = selected ? nil : [] } }
    func toggleTopic(_ id: String) {
        let all = Set(topics.map(\.id))
        guard all.contains(id) else { return }
        edit {
            var selected = $0.topicIDs ?? all
            if !selected.insert(id).inserted { selected.remove(id) }
            $0.topicIDs = selected == all ? nil : selected
        }
    }

    func start() async -> String? {
        guard !starting, let request else { return nil }
        starting = true
        problem = nil
        defer { starting = false }
        do { return try await trainings.start(request) } catch {
            if case let .server(_, code, _) = error, code == "no_questions" {
                problem = .noQuestions
            } else if error != .cancelled {
                problem = error == .offline ? .offline : .failed
            }
            return nil
        }
    }

    private func defaultForm(section: Components.Schemas.Section, type: Components.Schemas.QuestionType?) -> BuilderForm
    {
        let types = options?.types.filter { $0.section == section } ?? []
        let chosen =
            type.flatMap { t in types.contains { $0.questionType == t } ? t : nil }
            ?? types.first { !$0.topics.isEmpty }?.questionType ?? types.first?.questionType
            ?? (section == .quant ? .quantitativeComparison : .textCompletion)
        return BuilderForm(section: section, type: chosen)
    }
    /// Тип — тот, где у темы больше всего заданий (макет R18); темы нет ни в одном типе — обычная форма раздела.
    private func topicForm(section: Components.Schemas.Section, topicID: String) -> BuilderForm {
        let best = (options?.types ?? []).filter { $0.section == section }.compactMap { type in
            type.topics.first { $0.id == topicID }.map { (type: type.questionType, count: total($0)) }
        }.enumerated().max { lhs, rhs in
            // Равные — по порядку каталога: первый тип раздела побеждает.
            lhs.element.count == rhs.element.count ? lhs.offset > rhs.offset : lhs.element.count < rhs.element.count
        }?.element
        guard let best else { return defaultForm(section: section, type: nil) }
        var form = defaultForm(section: section, type: best.type)
        form.topicIDs = [topicID]
        form.mode = .practice
        return form
    }
    private func total(_ topic: Components.Schemas.TrainingTopic) -> Int {
        topic.available.easy + topic.available.medium + topic.available.hard
    }

    private func formOf(_ request: TrainingRequest) -> BuilderForm {
        var f = defaultForm(section: request.section, type: request.questionTypes.first)
        f.countText = String(request.count)
        f.mode = request.mode
        f.mixed = request.questionTypes.count > 1
        f.topicIDs = request.topicIds.flatMap { $0.isEmpty ? nil : Set($0) }
        f.difficulty = request.questionTypes.count > 1 ? nil : request.difficulty
        return f
    }
}
