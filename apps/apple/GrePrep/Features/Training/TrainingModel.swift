import Foundation
import Observation

/// Снимок actor для SwiftUI. Действия принадлежат приложению: уход со страницы не отменяет запись.
@MainActor
@Observable
final class TrainingModel {
    private(set) var trainings: [String: StoredTraining] = [:]
    @ObservationIgnored let access = TrainingAccess()
    @ObservationIgnored private let store: TrainingStore
    @ObservationIgnored private let report: TrainingRepository.Report
    @ObservationIgnored var onUnauthorized: @MainActor @Sendable () -> Void
    @ObservationIgnored private let now: @Sendable () -> Date
    @ObservationIgnored private var connection: Task<Void, Never>?
    @ObservationIgnored private var edits: Task<Void, Never>?
    @ObservationIgnored private var needsClear = false
    private(set) var revision = 0
    /// Статьи теории этого входа — копия для чтения без сети; минуты строки темы приходят с заданием.
    private(set) var theoryArticles: [String: TheoryArticle] = [:]
    @ObservationIgnored private var theoryRequests: [String: Task<Result<TheoryArticle, APIFailure>, Never>] = [:]
    /// Последняя поставленная в очередь запись или удаление копии теории на диске.
    @ObservationIgnored private var theoryWrites: Task<Void, Never>?
    var reviewClosed = false
    var exam: Exam? = .gre

    /// Калькуляторы сессий Quant (R13) — создаются при первом открытии и уходят вместе с тренировкой.
    @ObservationIgnored private var calculators: [String: SessionCalculator] = [:]

    @ObservationIgnored lazy var repository = TrainingRepository(
        store: store, access: access, now: now, report: report,
        publish: { [weak self] all, epoch in
            guard let self, self.revision == epoch else { return }
            self.trainings = all
            self.calculators = self.calculators.filter { all[$0.key] != nil }
        },
        unauthorized: { [weak self] epoch in
            guard let self, self.revision == epoch else { return }
            self.onUnauthorized()
        })

    init(
        store: TrainingStore, now: @escaping @Sendable () -> Date = { Date() },
        report: @escaping TrainingRepository.Report, unauthorized: @escaping @MainActor @Sendable () -> Void
    ) {
        self.store = store
        self.now = now
        self.report = report
        self.onUnauthorized = unauthorized
    }

    var active: StoredTraining? {
        trainings.values.filter {
            !$0.isFinished
                && TrainingRules.remainingSeconds(
                    $0,
                    nowMillis: Int64(now().timeIntervalSince1970 * 1000)) != 0
        }.max { $0.startedAtMillis < $1.startedAtMillis }
    }

    var currentDate: Date { now() }

    func connect(api: API, ownerID: String?, credentialID: String? = nil) {
        revision = access.renew()
        forgetTheory()
        let epoch = revision
        let repository = repository
        let clearPrevious = needsClear
        needsClear = false
        connection = Task {
            await repository.connect(
                api: api, ownerID: ownerID, credentialID: credentialID,
                clearPrevious: clearPrevious, revision: epoch)
        }
    }

    /// Калькулятор сессии: тот же при каждом открытии, пока тренировка не закончена и есть на устройстве.
    func calculator(_ id: String) -> SessionCalculator {
        if let calculator = calculators[id] { return calculator }
        let calculator = SessionCalculator()
        calculators[id] = calculator
        return calculator
    }

    /// Тренировка закончена — калькулятор ей больше не нужен.
    func clearCalculator(_ id: String) { calculators[id] = nil }

    func disconnect(clear: Bool) {
        if clear { needsClear = true }
        revision = access.renew()
        if clear {
            do { try store.markClear() } catch {
                report("training clear marker failed: \(TrainingStore.reason(error))", nil)
            }
        }
        trainings = [:]
        calculators = [:]
        forgetTheory()
        let repository = repository
        let epoch = revision
        connection = Task { await repository.disconnect(clear: clear, revision: epoch) }
    }

    private func forgetTheory() {
        theoryArticles = [:]
        // Запросы прежнего входа не отменяются, но их ответ отбрасывает проверка поколения.
        theoryRequests = [:]
    }

    /// Один запрос на тему: повторное открытие страницы ждёт уже идущий ответ. Статья всегда с сервера; копия в
    /// памяти — для чтения без сети, не вместо ответа сервера.
    func fetchTheory(_ topicID: String) async -> Result<TheoryArticle, APIFailure> {
        let epoch = revision
        let task: Task<Result<TheoryArticle, APIFailure>, Never>
        if let running = theoryRequests[topicID] {
            task = running
        } else {
            let repository = repository
            let connection = connection
            task = Task {
                await connection?.value
                do { return .success(try await repository.theory(topicID, epoch: epoch)) } catch {
                    return .failure(APIFailure(error))
                }
            }
            theoryRequests[topicID] = task
        }
        let result = await task.value
        guard revision == epoch else { return .failure(.cancelled) }
        if theoryRequests[topicID] == task { theoryRequests[topicID] = nil }
        switch result {
        case let .success(article):
            theoryArticles[topicID] = article
        case let .failure(.server(status, _, _)) where status == 404:
            // Статью сняли: копия этой темы не переживает ответ — ни в памяти, ни на диске.
            theoryArticles[topicID] = nil
            let repository = repository
            theoryWrites = enqueue { await repository.forgetTheory(topicID, epoch: epoch) }
        case let .failure(.server(status, _, _)) where status == 403:
            // 403 приходит из проверки роли аккаунта (`trainee` на сервере), а не статьи: прав нет на всю теорию.
            // Копия любой темы уходит из памяти и с диска — иначе без сети открылась бы другая платная статья.
            theoryArticles = [:]
            let repository = repository
            theoryWrites = enqueue { await repository.forgetTheory(epoch: epoch) }
        case .failure:
            break
        }
        return result
    }

    /// Статья для страницы и откуда она: `saved` — копия без сверки с сервером (сети не было).
    struct OpenedTheory: Equatable, Sendable {
        let article: TheoryArticle
        let saved: Bool
    }

    /// Страница теории: свежая статья запоминается на диске; без сети — копия из памяти этого входа или последняя
    /// открытая с диска, если это она.
    func openTheory(_ topicID: String) async throws(APIFailure) -> OpenedTheory {
        let epoch = revision
        switch await fetchTheory(topicID) {
        case let .success(article):
            let repository = repository
            theoryWrites = enqueue { await repository.rememberTheory(article, epoch: epoch) }
            return OpenedTheory(article: article, saved: false)
        case .failure(.offline):
            if let cached = theoryArticles[topicID] { return OpenedTheory(article: cached, saved: true) }
            // Диск читается после уже поставленных записей теории: удаление после 403 или 404 могло ещё не дойти.
            await theoryWrites?.value
            await connection?.value
            guard revision == epoch,
                let saved = await repository.rememberedTheory(topicID, epoch: epoch), revision == epoch
            else { throw .offline }
            theoryArticles[topicID] = saved
            return OpenedTheory(article: saved, saved: true)
        case let .failure(failure):
            throw failure
        }
    }

    func sync() {
        let connection = connection
        let repository = repository
        Task {
            await connection?.value
            await repository.sync()
        }
    }

    func options() async throws(APIFailure) -> TrainingOptions {
        let epoch = revision
        await connection?.value
        guard revision == epoch else { throw .cancelled }
        return try await repository.options(exam: exam ?? .gre, epoch: epoch)
    }

    func start(_ request: TrainingRequest) async throws(APIFailure) -> String {
        let epoch = revision
        await connection?.value
        guard revision == epoch else { throw .cancelled }
        return try await repository.start(request, epoch: epoch)
    }

    func recordAnswer(
        _ id: String, position: Int, optionIDs: [String], numericAnswer: NumericAnswer? = nil,
        sentenceID: String? = nil, draft: [String]? = nil, dontKnow: Bool = false, flagged: Bool = false,
        elapsedMs: Int = 0
    ) {
        let epoch = revision
        let repository = repository
        enqueue {
            await repository.answer(
                id, position: position, optionIDs: optionIDs, numericAnswer: numericAnswer, sentenceID: sentenceID,
                draft: draft, dontKnow: dontKnow, flagged: flagged, elapsedMs: elapsedMs, epoch: epoch)
        }
    }

    func recordPosition(_ id: String, position: Int, returnPosition: Int? = nil) {
        let epoch = revision
        let repository = repository
        enqueue { await repository.move(id, position: position, returnPosition: returnPosition, epoch: epoch) }
    }

    func recordDraft(_ id: String, position: Int, value: [String]) {
        let epoch = revision
        let repository = repository
        enqueue { await repository.draft(id, position: position, value: value, epoch: epoch) }
    }

    func acknowledgeTimeout(_ id: String) {
        let epoch = revision
        let repository = repository
        enqueue { await repository.acknowledgeTimeout(id, epoch: epoch) }
    }

    func recordFinish(_ id: String, timedOut: Bool) {
        let epoch = revision
        let repository = repository
        enqueue { await repository.finish(id, timedOut: timedOut, epoch: epoch) }
    }

    func saveReportDraft(
        _ id: String, position: Int, draft: QuestionReportDraft?, epoch: Int
    ) throws(APIFailure) {
        guard epoch == revision, let t = trainings[id], (0..<t.total).contains(position) else { throw .cancelled }
        do {
            let saved = try access.withCurrentDraft(epoch) {
                try store.saveReportDraft(id, position: position, draft: draft, ownerID: t.ownerID)
                return true
            }
            guard saved == true else { throw APIFailure.cancelled }
        } catch {
            if (error as? APIFailure) == .cancelled || (error as? TrainingStorageError) == .missingTraining {
                throw .cancelled
            }
            report("question report draft storage failed: \(TrainingStore.reason(error))", nil)
            throw .unexpected("question report draft storage failed")
        }
    }

    func recordReport(
        _ id: String, position: Int, draft: QuestionReportDraft,
        completion: @escaping @MainActor @Sendable (APIFailure?) -> Void
    ) {
        let epoch = revision
        let repository = repository
        enqueue {
            do {
                try await repository.recordReport(id, position: position, draft: draft, epoch: epoch)
                await completion(nil)
            } catch { await completion(APIFailure(error)) }
        }
    }
    func reportDraft(_ id: String, position: Int) -> QuestionReportDraft {
        guard let t = trainings[id], (0..<t.total).contains(position) else { return .init() }
        do {
            return try access.withCurrentDraft(revision) {
                return try store.reportDraft(
                    id, position: position, ownerID: t.ownerID, consumed: t.reportDraftClearances?[position]) ?? .init()
            } ?? .init()
        } catch {
            report("question report draft unreadable: \(TrainingStore.reason(error))", nil)
            return .init()
        }
    }

    func closeMissingReview(_ id: String, epoch: Int) -> Bool {
        guard revision == epoch, trainings[id] == nil else { return false }
        reviewClosed = true
        return true
    }

    /// Правки — по очереди; задача правки — тем, кому нужно дождаться именно её (`theoryWrites`).
    @discardableResult
    private func enqueue(_ action: @escaping @Sendable () async -> Void) -> Task<Void, Never> {
        let previous = edits
        let connection = connection
        let task = Task {
            await connection?.value
            await previous?.value
            await action()
        }
        edits = task
        return task
    }
}
