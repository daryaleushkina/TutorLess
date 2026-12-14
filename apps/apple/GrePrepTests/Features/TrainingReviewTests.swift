import Foundation
import Observation
import Testing

@testable import GrePrep

#if os(iOS)
    import UIKit
#endif

@MainActor
@Suite("Разбор и форма жалобы")
struct TrainingReviewTests {
    let server = StubServer()
    let store = temporaryTrainingStore()
    let reports = Reports()

    #if os(iOS)
        /// ←/→ страницы вопроса разбора на iPad — только у видимой включённой страницы.
        @Test func ipadArrowsBelongOnlyToVisibleReviewPage() throws {
            let controller = ArrowKeyResponder()
            var steps: [Int] = []
            controller.configure(enabled: true, left: { steps.append(-1) }, right: { steps.append(1) })
            #expect(controller.keyCommands == nil)
            controller.beginAppearanceTransition(true, animated: false)
            controller.endAppearanceTransition()
            let commands = try #require(controller.keyCommands)
            #expect(commands.count == 2 && commands.allSatisfy(\.wantsPriorityOverSystemBehavior))
            for command in commands {
                let action = try #require(command.action)
                #expect(UIApplication.shared.sendAction(action, to: controller, from: command, for: nil))
            }
            #expect(steps == [-1, 1])
            controller.configure(enabled: false, left: { steps.append(-1) }, right: { steps.append(1) })
            #expect(controller.keyCommands == nil)
            for command in commands {
                let action = try #require(command.action)
                #expect(UIApplication.shared.sendAction(action, to: controller, from: command, for: nil))
            }
            #expect(steps == [-1, 1])
            controller.beginAppearanceTransition(false, animated: false)
            controller.endAppearanceTransition()
            controller.configure(enabled: true, left: { steps.append(-1) }, right: { steps.append(1) })
            #expect(controller.keyCommands == nil)
        }

        @Test func ipadCommandsBelongOnlyToVisibleReview() throws {
            let controller = ReviewKeyResponder()
            var moves: [Int] = []
            var opens = 0
            controller.configure(enabled: true, move: { moves.append($0) }, open: { opens += 1 })
            #expect(controller.keyCommands == nil)
            controller.beginAppearanceTransition(true, animated: false)
            controller.endAppearanceTransition()
            let commands = try #require(controller.keyCommands)
            #expect(commands.count == 3 && commands.allSatisfy(\.wantsPriorityOverSystemBehavior))
            for command in commands {
                let action = try #require(command.action)
                #expect(UIApplication.shared.sendAction(action, to: controller, from: command, for: nil))
            }
            #expect(moves == [-1, 1] && opens == 1)
            controller.configure(enabled: false, move: { moves.append($0) }, open: { opens += 1 })
            #expect(controller.keyCommands == nil)
            for command in commands {
                let action = try #require(command.action)
                #expect(UIApplication.shared.sendAction(action, to: controller, from: command, for: nil))
            }
            #expect(moves == [-1, 1] && opens == 1)
            controller.beginAppearanceTransition(false, animated: false)
            controller.endAppearanceTransition()
            controller.beginAppearanceTransition(true, animated: false)
            controller.endAppearanceTransition()
            #expect(controller.keyCommands == nil)
            controller.configure(enabled: true, move: { moves.append($0) }, open: { opens += 1 })
            controller.beginAppearanceTransition(false, animated: false)
            controller.endAppearanceTransition()
            #expect(controller.keyCommands == nil)
        }
    #endif
    private func ready(
        finished: Bool = true, awaitingReport: Bool = false, storage: TrainingStore? = nil,
        adjust: (inout StoredTraining) -> Void = { _ in }
    ) async throws
        -> (TrainingModel, String)
    {
        let store = storage ?? self.store
        var t = TrainingFixture.stored(finished: finished)
        let q = TrainingFixture.sample(.textCompletion)
        t.session.items = (0..<3).map { .init(position: $0, question: q) }
        t.session.mode = .check
        t.finishSent = finished
        t.answers[0] = .init(
            position: 0, optionIds: q.answer, dontKnow: false, flagged: false, answeredAt: Date(), elapsedMs: 0)
        t.answers[1] = .init(
            position: 1, optionIds: ["C"], dontKnow: false, flagged: false, answeredAt: Date(), elapsedMs: 0)
        try store.saveOwner("person")
        if awaitingReport {
            t.reports = [.init(id: UUID(), position: 0, body: .init(kind: .other, trainingId: t.id))]
            server.on("POST /api/questions/\(q.id)/reports", .failure(.notConnectedToInternet))
            for index in 1...3 {
                var newer = t
                newer.session.id = UUID().uuidString
                newer.startedAtMillis += Int64(index * 1000)
                newer.reports = nil
                try store.save(newer)
            }
        }
        adjust(&t)
        try store.save(t)
        let model = TrainingModel(
            store: store, now: { Date(timeIntervalSince1970: 1_800_000_000) },
            report: { message, _ in reports.add(message) }, unauthorized: {})
        model.connect(
            api: API(config: server.config(), session: server.session, tokens: MemoryTokenStore("t")), ownerID: "person"
        )
        await eventually { model.trainings[t.id] != nil }
        return (model, t.id)
    }
    @Test func reviewFiltersAndRevealsCheckWithoutChangingPosition() async throws {
        let (trainings, id) = try await ready()
        let review = ReviewModel(id: id, trainings: trainings)
        #expect(review.positions == [0, 1, 2] && review.mistakes == [1, 2])
        #expect(ReviewModel.outcome(review.training!, position: 0) == .correct)
        #expect(ReviewModel.outcome(review.training!, position: 1) == .wrong)
        #expect(ReviewModel.outcome(review.training!, position: 2) == .unanswered)
        review.moveSelection(1)
        #expect(review.selectedPosition == 1)
        review.filter = .mistakes
        review.moveSelection(10)
        #expect(review.selectedPosition == 2)
        review.moveSelection(-10)
        #expect(review.selectedPosition == 1)
        #expect(review.screen(1)?.revealed == true)
        #expect(review.screen(-1) == nil)
        #expect(review.outcome(-1) == nil && review.correctCount == 1)
        #expect(trainings.trainings[id]?.position == 0)
        trainings.disconnect(clear: false)
        #expect(review.training == nil && review.positions.isEmpty && review.screen(0) == nil)
        review.moveSelection(1)
    }
    /// «Отмеченные», соседи по фильтру для ‹ › и «дольше среднего» (R16, R19, как у веба).
    @Test func flaggedFilterNeighborsAndSlowQuestions() async throws {
        let (trainings, id) = try await ready { t in
            t.answers[0]?.elapsedMs = 30_000
            t.answers[1]?.elapsedMs = 90_000
            t.answers[1]?.flagged = true
            t.answers[2] = .init(
                position: 2, optionIds: [], dontKnow: false, flagged: true, answeredAt: Date(), elapsedMs: 0)
        }
        let review = ReviewModel(id: id, trainings: trainings)
        #expect(review.flagged == [1, 2])
        #expect(review.neighbors(of: 1) == (0, 2) && review.neighbors(of: 0) == (nil, 1))
        #expect(review.isSlow(1) && !review.isSlow(0) && !review.isSlow(2))
        review.filter = .flagged
        #expect(
            review.positions == [1, 2] && review.neighbors(of: 1) == (nil, 2) && review.neighbors(of: 2) == (1, nil))
        #expect(review.neighbors(of: 0) == (nil, nil), "вопрос вне фильтра — без соседей")
        review.filter = .mistakes
        #expect(review.neighbors(of: 2) == (1, nil))
        review.showAll()
        #expect(review.filter == .all)
    }

    @Test func unfinishedCheckHasNoReview() async throws {
        let (trainings, id) = try await ready(finished: false)
        let review = ReviewModel(id: id, trainings: trainings)
        #expect(review.training == nil && review.mistakes.isEmpty && review.selectedPosition == nil)
        #expect(review.outcome(0) == nil && review.correctCount == 0)
        await trainings.repository.finish(id, timedOut: false, epoch: trainings.revision)
        #expect(review.positions == [0, 1, 2] && review.correctCount == 1)
    }
    @Test func finishedReviewKeepsOneSnapshot() async throws {
        let (trainings, id) = try await ready()
        let review = ReviewModel(id: id, trainings: trainings)
        #expect(review.training?.position == 0)
        await trainings.repository.move(id, position: 1, epoch: trainings.revision)
        #expect(trainings.trainings[id]?.position == 1)
        #expect(review.training?.position == 0)
        #expect(review.mistakes == [1, 2])
    }
    @Test func prunedTrainingRevokesReviewSnapshot() async throws {
        let (trainings, id) = try await ready(awaitingReport: true)
        let review = ReviewModel(id: id, trainings: trainings)
        #expect(review.training != nil)
        server.on("POST /api/questions/\(TrainingFixture.sample(.textCompletion).id)/reports", .status(204))
        await trainings.repository.sync()
        await eventually { trainings.trainings[id] == nil }
        #expect(review.training == nil && review.positions.isEmpty && review.screen(0) == nil)
        #expect(trainings.closeMissingReview(id, epoch: review.epoch))
        #expect(trainings.reviewClosed)
        #expect(!trainings.closeMissingReview(id, epoch: review.epoch - 1))
    }
    @Test func reviewViewInitializationDoesNotReadTrainingModel() async throws {
        let (trainings, id) = try await ready()
        let screen = try #require(ReviewModel(id: id, trainings: trainings).screen(0))
        let changes = Reports()
        withObservationTracking {
            for _ in 0..<300 { _ = ReviewQuestionView(screen: screen, trainings: trainings) }
        } onChange: {
            changes.add("changed")
        }
        await trainings.repository.move(id, position: 1, epoch: trainings.revision)
        #expect(changes.messages.isEmpty)
    }
    @Test func firstBodyAlreadyIncludesExplanation() async throws {
        let (trainings, id) = try await ready()
        let screen = try #require(ReviewModel(id: id, trainings: trainings).screen(0))
        func containsExplanation(_ value: Any) -> Bool {
            if value is SessionExplanation<SessionModel> { return true }
            if value is SessionQuestion { return false }
            let mirror = Mirror(reflecting: value)
            if mirror.displayStyle == .class { return false }
            return mirror.children.contains { containsExplanation($0.value) }
        }
        #expect(containsExplanation(ReviewQuestionView(screen: screen, trainings: trainings).body))
    }
    @Test func cancelAlwaysClosesAfterEpochOrAccessChanges() async throws {
        for disconnect in [false, true] {
            let (trainings, id) = try await ready()
            let form = QuestionReportModel(id: id, position: 0, trainings: trainings)
            if disconnect { trainings.disconnect(clear: false) } else { _ = trainings.access.renew() }
            var closed = false
            form.cancel { closed = true }
            await eventually { closed && !form.saving }
        }
    }
    @Test func cancelDoesNotCloseWhileSendIsPending() async throws {
        let (trainings, id) = try await ready()
        let form = QuestionReportModel(id: id, position: 0, trainings: trainings)
        form.setKind(.question)
        form.send()
        var closed = false
        form.cancel { closed = true }
        #expect(!closed && form.saving)
        await eventually { !form.saving }
    }

    @Test func revokedAccessDoesNotReadCachedDraft() async throws {
        let (trainings, id) = try await ready()
        let form = QuestionReportModel(id: id, position: 0, trainings: trainings)
        form.setKind(.other)
        _ = trainings.access.renew()
        #expect(trainings.reportDraft(id, position: 0).isEmpty)
    }

    @Test func eachEditIsOnDiskBeforeReturning() async throws {
        let (trainings, id) = try await ready()
        let form = QuestionReportModel(id: id, position: 0, trainings: trainings)
        for count in 1...300 { form.setText(String(repeating: "x", count: count)) }
        #expect(
            try TrainingStore(directory: store.directory).reportDraft(id, position: 0, ownerID: "person")?.length == 300
        )
        #expect(QuestionReportModel(id: id, position: 0, trainings: trainings).draft.length == 300)
    }

    @Test func draftSaveDoesNotWaitForRepositoryTrainingWrite() async throws {
        let barrier = TrainingWriteBarrier()
        let storage = TrainingStore(
            directory: temporaryTrainingStore().directory, onTrainingWrite: { barrier.blockIfArmed() })
        let (trainings, id) = try await ready(storage: storage)
        barrier.arm()
        defer { barrier.release() }
        trainings.recordPosition(id, position: 1)
        await eventually { barrier.started }
        // Сторож освобождает зависшую запись только по таймауту ожидания; красный тест не подвесит MainActor.
        let watchdog = Task.detached {
            await withCheckedContinuation { continuation in
                DispatchQueue.global().async {
                    if barrier.draftFinished.wait(timeout: .now() + 5) == .timedOut { barrier.release() }
                    continuation.resume()
                }
            }
        }
        try trainings.saveReportDraft(id, position: 0, draft: .init(kind: .other, text: "x"), epoch: trainings.revision)
        barrier.draftFinished.signal()
        #expect(!barrier.released)
        #expect(
            try TrainingStore(directory: storage.directory).reportDraft(id, position: 0, ownerID: "person")?.length == 1
        )
        barrier.release()
        await watchdog.value
        await eventually { trainings.trainings[id]?.position == 1 }
    }

    @Test func everyChangedDraftIsWrittenSynchronously() async throws {
        let writes = Reports()
        let directory = temporaryTrainingStore().directory
        let storage = TrainingStore(directory: directory, onDraftWrite: { writes.add("written") })
        let (trainings, id) = try await ready(storage: storage)
        let form = QuestionReportModel(id: id, position: 0, trainings: trainings)
        for count in 1...300 { form.setText(String(repeating: "x", count: count)) }
        #expect(writes.messages.count == 300)
        #expect(try TrainingStore(directory: directory).reportDraft(id, position: 0, ownerID: "person")?.length == 300)
        form.setText(String(repeating: "x", count: 300))
        #expect(writes.messages.count == 300)
        form.setText("")
        #expect(writes.messages.count == 301)
        #expect(try TrainingStore(directory: directory).reportDraft(id, position: 0, ownerID: "person") == nil)
    }

    @Test func acceptedReportDoesNotReopenItsDraftAfterCleanupFailure() async throws {
        let (trainings, id) = try await ready()
        let draft = QuestionReportDraft(kind: .other, text: "x")
        try store.saveReportDraft(id, position: 0, draft: draft, ownerID: "person")
        try store.saveReportDraft(id, position: 1, draft: .init(kind: .answer), ownerID: "person")
        let file = store.directory.appending(path: "report-drafts.json")
        let backup = file.appendingPathExtension("backup")
        try FileManager.default.moveItem(at: file, to: backup)
        try FileManager.default.createDirectory(at: file, withIntermediateDirectories: false)
        try await trainings.repository.recordReport(id, position: 0, draft: draft, epoch: trainings.revision)
        #expect(QuestionReportModel(id: id, position: 0, trainings: trainings).draft.isEmpty)
        try FileManager.default.removeItem(at: file)
        try FileManager.default.moveItem(at: backup, to: file)
        let cold = TrainingStore(directory: store.directory)
        let all = try cold.load { _ in }
        try cold.reconcileReportDrafts(ownerID: "person", trainings: all) { _ in }
        #expect(try cold.reportDraft(id, position: 0, ownerID: "person") == nil)
        #expect(try cold.reportDraft(id, position: 1, ownerID: "person")?.kind == .answer)
    }
    @Test func sendStopsSavingAfterEpochChange() async throws {
        let (trainings, id) = try await ready()
        let form = QuestionReportModel(id: id, position: 0, trainings: trainings)
        form.setKind(.question)
        form.send()
        trainings.disconnect(clear: false)
        await eventually { !form.saving }
        #expect(!form.sent)
    }
    @Test func typingUpdatesMemoryImmediatelyAndDoesNotPublishTraining() async throws {
        let (trainings, id) = try await ready()
        let form = QuestionReportModel(id: id, position: 0, trainings: trainings)
        let changes = Reports()
        withObservationTracking {
            _ = trainings.trainings
        } onChange: {
            changes.add("changed")
        }
        for count in 1...300 { form.setText(String(repeating: "x", count: count)) }
        let reopened = QuestionReportModel(id: id, position: 0, trainings: trainings)
        #expect(reopened.draft.length == 300 && changes.messages.isEmpty)
        form.setText("")
        #expect(trainings.reportDraft(id, position: 0).isEmpty)
        #expect(trainings.reportDraft(id, position: -1).isEmpty)
    }
    @Test func staleVisibleTrainingCannotCreateOrphanDraft() async throws {
        let (trainings, id) = try await ready()
        try store.remove(id)
        let form = QuestionReportModel(id: id, position: 0, trainings: trainings)
        form.setText("x")
        #expect(!FileManager.default.fileExists(atPath: store.directory.appending(path: "report-drafts.json").path))
    }
    @Test func formPreservesDraftAndSendsOnce() async throws {
        let (trainings, id) = try await ready()
        let form = QuestionReportModel(id: id, position: 1, trainings: trainings)
        form.send()
        #expect(!form.sent)
        form.setText(String(repeating: "x", count: 2001))
        form.setKind(.translation)
        #expect(!form.canSend)
        form.setText("  \n")
        #expect(form.canSend)
        await eventually { trainings.reportDraft(id, position: 1).text == "  \n" }
        let again = QuestionReportModel(id: id, position: 1, trainings: trainings)
        #expect(again.draft == form.draft)
        let q = try #require(form.question)
        server.on("POST /api/questions/\(q.id)/reports", .failure(.notConnectedToInternet))
        form.send()
        form.send()
        form.setText("ignored")
        await eventually { form.sent }
        #expect(trainings.trainings[id]?.reports?.count == 1)
        #expect(trainings.trainings[id]?.reports?.first?.body.text == nil)
        #expect(!form.canSend && form.draft.text.isEmpty)
        again.cancel {}
        await eventually { !again.saving }
        #expect(trainings.reportDraft(id, position: 1).isEmpty)
        trainings.disconnect(clear: true)
        form.setKind(.other)
        #expect(form.question == nil)
    }
    @Test func formStorageFailureIsVisibleAndRetrySucceeds() async throws {
        let (trainings, id) = try await ready()
        let form = QuestionReportModel(id: id, position: 0, trainings: trainings)
        form.setKind(.question)
        await eventually { trainings.reportDraft(id, position: 0).kind == .question }
        let backup = store.directory.appendingPathExtension("backup")
        try FileManager.default.moveItem(at: store.directory, to: backup)
        try Data().write(to: store.directory)
        form.send()
        await eventually { form.problem && !form.saving }
        #expect(!form.sent && form.draft.kind == .question)
        form.setText("private-test-marker")
        var closed = false
        form.cancel { closed = true }
        await eventually { closed && !form.saving }
        try FileManager.default.removeItem(at: store.directory)
        try FileManager.default.moveItem(at: backup, to: store.directory)
        #expect(reports.messages.contains { $0.contains("draft storage failed") })
        #expect(reports.messages.allSatisfy { !$0.contains("private-test-marker") })
        let reopened = QuestionReportModel(id: id, position: 0, trainings: trainings)
        reopened.setKind(.question)
        reopened.send()
        await eventually { reopened.sent }
    }

    @Test("недоступная «Отправить» объясняет себя: где ошибка; у «Другое» — текст (#98)")
    func reportExplainsMissingInput() async throws {
        let (trainings, id) = try await ready()
        let form = QuestionReportModel(id: id, position: 0, trainings: trainings)
        #expect(!form.canSend)
        #expect(form.missing.map { String(localized: $0) } == "Выберите, где ошибка, — тогда сообщение можно отправить")
        form.setKind(.other)
        #expect(!form.canSend, "у «Другое» без текста не понять, что не так — как на вебе и Android")
        #expect(form.missing.map { String(localized: $0) } == "Напишите, что не так, — тогда сообщение можно отправить")
        form.setText("  \n ")
        #expect(!form.canSend && form.draft.needsText, "пробелы — не текст")
        form.setText("The key is B")
        #expect(form.canSend && form.missing == nil)
        form.setText("")
        form.setKind(.explanation)
        #expect(form.canSend && form.missing == nil, "у остальных мест ошибки текст необязателен")
        form.send()
        #expect(form.saving && form.missing == nil, "пока жалоба записывается, объяснять нечего")
        await eventually { form.sent }
        #expect(form.missing == nil)
        trainings.disconnect(clear: true)
        #expect(QuestionReportModel(id: id, position: 0, trainings: trainings).missing == nil)
    }

    @Test("«Ошибки · 0»: фильтр пуст, «Показать все» возвращает полный список (#96)")
    func emptyMistakesFilterShowsAll() async throws {
        // Вторая законченная тренировка — без ошибок: оба ответа верные.
        let q = TrainingFixture.sample(.textCompletion)
        var perfect = TrainingFixture.stored(
            id: "00000000-0000-4000-8000-000000000101", start: 1_799_999_000_000, finished: true)
        perfect.session.items = (0..<2).map { .init(position: $0, question: q) }
        perfect.finishSent = true
        for position in 0..<2 {
            perfect.answers[position] = .init(
                position: position, optionIds: q.answer, dontKnow: false, flagged: false, answeredAt: Date(),
                elapsedMs: 0)
        }
        try store.saveOwner("person")
        try store.save(perfect)
        let (trainings, id) = try await ready()
        await eventually { trainings.trainings[perfect.id] != nil }
        let review = ReviewModel(id: id, trainings: trainings)
        #expect(!review.filterIsEmpty)
        review.filter = .mistakes
        #expect(!review.filterIsEmpty, "ошибки есть — фильтр не пуст")
        let clean = ReviewModel(id: perfect.id, trainings: trainings)
        clean.filter = .mistakes
        #expect(clean.filterIsEmpty && clean.selectedPosition == nil)
        clean.showAll()
        #expect(clean.filter == .all && !clean.filterIsEmpty && clean.selectedPosition == 0)
        trainings.disconnect(clear: false)
        clean.filter = .mistakes
        #expect(!clean.filterIsEmpty, "тренировки нет — показывать «Ошибок нет» не о чем")
    }
}
