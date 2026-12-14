import Foundation
import GPAPI
import Observation

/// Что пошло не так с эссе — в словах экрана. Текст выбирается по коду договора, а не по `message` сервера.
enum EssayProblem: Equatable, Sendable {
    case offline
    /// `essay_too_short` — меньше 50 слов; лимит не тратится.
    case tooShort
    /// `essay_meta_text` — служебные пометки об оценке в тексте; лимит не тратится.
    case metaText
    /// `essay_limit_reached` — оценки периода закончились; новые — с даты сброса.
    case limit(Date?)
    /// `essay_scoring_unavailable` — оценка выключена; текст сохранён.
    case unavailable
    /// `essay_scoring_failed` — модель не ответила; оценка не потрачена.
    case scoringFailed
    /// `essay_evaluations_busy` — у человека уже идут две оценки других эссе (#80): оценка этого не начата, ждать
    /// нечего — окончательный отказ, а не ожидание, как у `essay_evaluation_pending`.
    case busy
    /// `no_essay_topics` — одобренных тем ещё нет.
    case noTopics
    /// `essay_read_only` — эссе пробника не правится.
    case readOnly
    case failed
}

/// Раздел «Эссе» вкладки «Экзамен»: «Мои эссе» и остаток оценок. Живёт весь вход (ShellModel), поэтому список и
/// остаток не пропадают при смене вкладки; экраны тем, письма и оценки — свои модели поверх этой.
@MainActor
@Observable
final class EssayModel {
    typealias Sleep = @Sendable (Duration) async throws -> Void

    /// nil — список ещё не приходил.
    private(set) var items: [EssaySummary]?
    /// Последний известный остаток: его приносят темы, список, оценка и проверка абзаца.
    private(set) var quota: EssayQuota?
    private(set) var loading = false
    /// Список не обновился: без сети или ошибка. Уже показанный список остаётся.
    private(set) var problem: EssayProblem?
    /// Эссе, удалённые за этот вход (#78). Отметка общая для всех экранов: окно Mac или iPad с тем же эссе узнаёт об
    /// удалении в другом окне, закрывается и больше ничего не пишет ни на устройство, ни на сервер.
    private(set) var deletedIDs: Set<String> = []
    @ObservationIgnored let api: API
    @ObservationIgnored let network: NetworkMonitor
    @ObservationIgnored let drafts: EssayDrafts
    @ObservationIgnored let sleep: Sleep
    @ObservationIgnored let now: @Sendable () -> Date
    @ObservationIgnored private let unauthorized: () -> Void
    @ObservationIgnored private let reportError: (String, String?) -> Void
    /// Выход: поздние ответы и отложенные сохранения прежнего входа ничего не трогают и не уходят на сервер.
    @ObservationIgnored private(set) var retired = false
    /// Текст эссе ещё можно писать на устройство: после 401 — да (ждёт входа того же человека, как ответы тренировок,
    /// решение Даши 09.10.2026), после выхода и смены человека — нет.
    @ObservationIgnored private(set) var draftsWritable = true
    @ObservationIgnored private var reloadAgain = false

    init(
        api: API, network: NetworkMonitor, drafts: EssayDrafts,
        sleep: @escaping Sleep = { try await Task.sleep(for: $0) },
        now: @escaping @Sendable () -> Date = { Date() }, unauthorized: @escaping () -> Void,
        report: @escaping (String, String?) -> Void
    ) {
        self.api = api
        self.network = network
        self.drafts = drafts
        self.sleep = sleep
        self.now = now
        self.unauthorized = unauthorized
        reportError = report
    }

    /// Появление раздела, возврат из эссе, жест обновления. Запрос посреди запроса — ещё один круг после него: эссе
    /// могло оцениться, пока первый был в пути.
    func load() async {
        guard !retired else { return }
        guard !loading else {
            reloadAgain = true
            return
        }
        loading = true
        defer {
            loading = false
            if reloadAgain, !retired {
                reloadAgain = false
                Task { await load() }
            }
        }
        do {
            let list = try await api.essays()
            guard !retired else { return }
            // Список, ушедший до удаления, ещё помнит удалённое эссе: строка не возвращается до следующего круга.
            items = list.items.filter { !deletedIDs.contains($0.id) }
            quota = list.quota
            problem = nil
        } catch {
            guard !retired else { return }
            problem = handle(error, route: "essays") ?? problem
        }
    }

    func update(_ quota: EssayQuota) {
        guard !retired else { return }
        self.quota = quota
    }

    /// Эссе с сервера — по часам устройства в момент получения ответа (#79, `EssayText.onDevice`).
    func received(_ essay: Essay) -> Essay { EssayText.onDevice(essay, receivedAt: now()) }

    /// Эссе удалено (#78): отметка для всех экранов этого эссе — до первой паузы, чтобы ни одно отложенное сохранение не
    /// успело записать текст; строка «Моих эссе» уходит сразу, не дожидаясь списка с сервера (его сверяет закрытие
    /// эссе, `MainView.refreshEssays`), копия текста на устройстве — тоже. Сбой удаления копии — в отчёт без текста:
    /// она стирается вместе с тренировками при выходе, а открыть её больше нечем.
    func forget(_ id: String) async {
        deletedIDs.insert(id)
        items?.removeAll { $0.id == id }
        do { try await drafts.remove(id) } catch {
            report("essay draft remove failed: \(TrainingStore.reason(error))")
        }
    }

    func isDeleted(_ id: String) -> Bool { deletedIDs.contains(id) }

    func retire(keepingDrafts: Bool = false) {
        retired = true
        draftsWritable = keepingDrafts
    }

    /// Отказ под кнопкой; «оценки закончились» уже сказано строкой остатка — второй раз не повторяется.
    func visible(_ problem: EssayProblem?) -> EssayProblem? {
        if case .limit = problem, quota?.remaining == 0 { return nil }
        return problem
    }

    /// Сбой на устройстве — в client_errors, без текста эссе.
    func report(_ message: String) { reportError(message, nil) }

    /// Отказ — в слова экрана: 401 возвращает на вход, отмена ничего не показывает, сбой сервера — в client_errors.
    func handle(_ error: APIFailure, route: String) -> EssayProblem? {
        switch error {
        case .cancelled: return nil
        case .unauthorized:
            unauthorized()
            return nil
        case .offline: return .offline
        case let .server(status, code, requestID):
            switch code {
            case "essay_too_short": return .tooShort
            case "essay_meta_text": return .metaText
            case "essay_limit_reached":
                // Остаток на устройстве устарел (оценки потрачены на другом устройстве): строка под кнопкой
                // сверяется с сервером, дата сброса — из его ответа.
                Task { await load() }
                return .limit(quota?.resetsAt)
            case "essay_scoring_unavailable": return .unavailable
            case "essay_scoring_failed": return .scoringFailed
            case "essay_evaluations_busy": return .busy
            case "no_essay_topics": return .noTopics
            case "essay_read_only": return .readOnly
            default:
                if status >= 500 { reportError("\(route) failed: \(error)", requestID) }
                return .failed
            }
        case .unexpected:
            reportError("\(route) failed: \(error)", nil)
            return .failed
        }
    }
}

/// X8: три темы, случайная, своя тема и таймер. Начатое эссе уходит в письмо (X9).
@MainActor
@Observable
final class EssayTopicsModel {
    enum Choice: Equatable {
        case topic(String)
        case random
        case own
    }

    let essays: EssayModel
    private(set) var topics: [EssayTopic] = []
    private(set) var poolURL: URL?
    private(set) var loaded = false
    private(set) var problem: EssayProblem?
    /// Таймер 30 минут — по умолчанию включён (решение Даши 09.12.2026).
    var timed = true
    /// Предел своей темы и инструкции в договоре (`EssayStart.claim`, `instructions`): длиннее поле не принимает, а
    /// не отказывает уже на сервере.
    static let ownLimit = 1000
    private var ownClaim = ""
    private var ownInstructions = ""
    var claim: String {
        get { ownClaim }
        set { ownClaim = API.prefix(newValue, Self.ownLimit) }
    }
    var instructions: String {
        get { ownInstructions }
        set { ownInstructions = API.prefix(newValue, Self.ownLimit) }
    }
    private(set) var starting: Choice?
    private(set) var startProblem: EssayProblem?

    init(essays: EssayModel) {
        self.essays = essays
    }

    var canStartOwn: Bool { !claim.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && starting == nil }

    func load() async {
        do {
            let answer = try await essays.api.essayTopics()
            topics = answer.topics
            poolURL = URL(string: answer.poolUrl)
            essays.update(answer.quota)
            loaded = true
            problem = nil
        } catch {
            problem = essays.handle(error, route: "essay-topics")
        }
    }

    /// Начать эссе: тема из списка, случайная или своя (ровно одно из трёх — договор startEssay).
    func start(_ choice: Choice) async -> Essay? {
        guard starting == nil, choice != .own || canStartOwn else { return nil }
        starting = choice
        startProblem = nil
        defer { starting = nil }
        var request = EssayStart(timed: timed)
        switch choice {
        case let .topic(id): request.topicId = id
        case .random: request.random = true
        case .own:
            request.claim = claim.trimmingCharacters(in: .whitespacesAndNewlines)
            let instructions = instructions.trimmingCharacters(in: .whitespacesAndNewlines)
            request.instructions = instructions.isEmpty ? nil : instructions
        }
        do {
            return essays.received(try await essays.api.startEssay(request))
        } catch {
            startProblem = essays.handle(error, route: "essay-start")
            return nil
        }
    }
}
