import Foundation
import Observation

/// Разбор не меняет ни ответы, ни позицию продолжаемой тренировки.
@MainActor
@Observable
final class ReviewModel {
    let id: String
    let trainings: TrainingModel
    let epoch: Int
    @ObservationIgnored private var snapshot: Snapshot?
    @MainActor private struct Snapshot {
        let training: StoredTraining
        let outcomes: [Outcome]
        let positions: [Int]
        let mistakes: [Int]
        let flagged: [Int]
        let correct: Int
        /// Среднее время на вопрос по всем ответам — граница «дольше среднего» (R16, как на вебе).
        let averageElapsedMs: Double
        init(_ t: StoredTraining) {
            training = t
            let positions = t.session.items.map(\.position)
            let outcomes = positions.map { ReviewModel.outcome(t, position: $0) }
            self.positions = positions
            self.outcomes = outcomes
            mistakes = positions.filter { outcomes[$0] != .correct }
            flagged = positions.filter { t.answers[$0]?.flagged == true }
            correct = outcomes.filter { $0 == .correct }.count
            averageElapsedMs =
                Double(t.answers.values.reduce(0) { $0 + $1.elapsedMs }) / Double(max(1, t.answers.count))
        }
    }
    /// Фильтр списка: все, ошибки (неверные и без ответа) или отмеченные в «Проверке» флажком.
    enum Filter: Hashable { case all, mistakes, flagged }
    var filter = Filter.all
    var selected: Int?

    init(id: String, trainings: TrainingModel) {
        self.id = id
        self.trainings = trainings
        epoch = trainings.revision
    }

    var training: StoredTraining? {
        guard epoch == trainings.revision, let t = trainings.trainings[id], t.isFinished else { return nil }
        if snapshot == nil { snapshot = Snapshot(t) }
        return snapshot?.training
    }
    enum Outcome { case correct, wrong, unanswered }
    static func outcome(_ t: StoredTraining, position: Int) -> Outcome {
        let answer = t.answers[position]
        if !AnswerFormat.hasValue(answer) { return .unanswered }
        return AnswerFormat.isCorrect(t.session.items[position].question, answer) ? .correct : .wrong
    }
    var mistakes: [Int] { training == nil ? [] : snapshot?.mistakes ?? [] }
    var flagged: [Int] { training == nil ? [] : snapshot?.flagged ?? [] }
    var correctCount: Int { training == nil ? 0 : snapshot?.correct ?? 0 }
    var positions: [Int] {
        guard training != nil, let snapshot else { return [] }
        switch filter {
        case .all: return snapshot.positions
        case .mistakes: return snapshot.mistakes
        case .flagged: return snapshot.flagged
        }
    }
    /// Соседи вопроса в порядке фильтра — стрелки и свайп разбора (R19).
    func neighbors(of position: Int) -> (previous: Int?, next: Int?) {
        let list = positions
        guard let index = list.firstIndex(of: position) else { return (nil, nil) }
        return (index > 0 ? list[index - 1] : nil, index + 1 < list.count ? list[index + 1] : nil)
    }
    /// Вопрос «Проверки» занял больше среднего по тренировке.
    func isSlow(_ position: Int) -> Bool {
        guard let t = training, let snapshot, let answer = t.answers[position] else { return false }
        return Double(answer.elapsedMs) > snapshot.averageElapsedMs
    }
    func outcome(_ position: Int) -> Outcome? {
        guard training != nil, let snapshot, snapshot.outcomes.indices.contains(position) else { return nil }
        return snapshot.outcomes[position]
    }
    /// Фильтр пуст — «Ошибки · 0» у тренировки без ошибок: показать нечего, а выход — к полному списку (#96).
    var filterIsEmpty: Bool { training != nil && positions.isEmpty }
    /// «Показать все» пустого фильтра.
    func showAll() { filter = .all }
    var selectedPosition: Int? {
        if let selected, positions.contains(selected) { return selected }
        return positions.first
    }
    func moveSelection(_ step: Int) {
        guard let position = selectedPosition, let index = positions.firstIndex(of: position) else { return }
        selected = positions[min(positions.count - 1, max(0, index + step))]
    }
    func screen(_ position: Int) -> SessionModel.Screen? {
        guard let t = training, (0..<t.total).contains(position) else { return nil }
        return .init(
            training: t, position: position, selection: t.answers[position].map(AnswerFormat.decode) ?? [],
            remaining: nil,
            reviewing: true)
    }
}

@MainActor
@Observable
final class QuestionReportModel {
    let id: String
    let position: Int
    let trainings: TrainingModel
    private let epoch: Int
    private(set) var draft: QuestionReportDraft
    private(set) var saving = false
    private(set) var sent = false
    private(set) var problem = false

    init(id: String, position: Int, trainings: TrainingModel) {
        self.id = id
        self.position = position
        self.trainings = trainings
        epoch = trainings.revision
        draft = trainings.reportDraft(id, position: position)
    }
    var question: Question? {
        guard epoch == trainings.revision, let t = trainings.trainings[id], t.session.items.indices.contains(position)
        else { return nil }
        return t.session.items[position].question
    }
    var canSend: Bool { draft.canSend && question != nil && !saving && !sent }
    /// Почему «Отправить» недоступна: не выбрано, где ошибка, или у «Другое» нет текста (#98). Пока жалоба
    /// записывается или уже отправлена, объяснять нечего.
    var missing: LocalizedStringResource? {
        guard question != nil, !saving, !sent else { return nil }
        if draft.kind == nil { return "Выберите, где ошибка, — тогда сообщение можно отправить" }
        return draft.needsText ? "Напишите, что не так, — тогда сообщение можно отправить" : nil
    }
    func setKind(_ kind: ReportKind) { edit(.init(kind: kind, text: draft.text)) }
    func setText(_ text: String) { edit(.init(kind: draft.kind, text: text)) }
    private func edit(_ value: QuestionReportDraft) {
        guard !saving, !sent, question != nil else { return }
        draft = value
        do {
            try trainings.saveReportDraft(id, position: position, draft: value, epoch: epoch)
            problem = false
        } catch { problem = error != .cancelled }
    }
    func send() {
        guard canSend else { return }
        saving = true
        problem = false
        trainings.recordReport(id, position: position, draft: draft) { [weak self] failure in
            guard let self else { return }
            self.saving = false
            guard self.epoch == self.trainings.revision else { return }
            self.problem = failure != nil && failure != .cancelled
            if failure == nil {
                self.sent = true
                self.draft = .init()
            }
        }
    }
    func cancel(completion: @escaping @MainActor @Sendable () -> Void) {
        guard !saving else { return }
        // Отмена закрывает лист даже при смене входа или отказе диска; сбой записи уже обезличен в TrainingModel.
        defer {
            saving = false
            draft = .init()
            completion()
        }
        guard epoch == trainings.revision else { return }
        do {
            try trainings.saveReportDraft(id, position: position, draft: nil, epoch: epoch)
        } catch {
            // TrainingModel уже сообщает о сбое диска; отмена эпохи ожидаема и не требует второго отчёта.
            problem = error != .cancelled
        }
    }
}
