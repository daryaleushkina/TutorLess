import GPAPI
import SwiftUI
import Testing

@testable import GrePrep

/// Эссе (X8–X10): раздел вкладки «Экзамен», выбор темы, письмо, ожидание, оценка вариантом Б, правка и «было —
/// стало». Эталоны — новые, в __Snapshots__/EssaySnapshotTests; вкладка «Экзамен» целиком — в ShellSnapshotTests.
extension ScreenSnapshotTests {
    /// Таймер 18:41 из 30 минут — как на макете X9.
    private static let writingNow = EssayFixture.started.addingTimeInterval(11 * 60 + 19)

    private func essays(now: Date = writingNow, quota: EssayQuota? = EssayFixture.quota()) -> EssayModel {
        let model = essayModel(server, now: now, sleep: { _ in try await Task.sleep(for: .seconds(3600)) })
        if let quota { model.update(quota) }
        return model
    }

    private func flow(_ session: EssaySession, app: AppModel) -> some View {
        EssayFlowView(session: session, onClose: {}).environment(app)
    }

    @Test("Мои эссе: пусто и сбой загрузки")
    func essayHomeStates() async throws {
        let app = try signedInApp()
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON([], quota: EssayFixture.quota(remaining: 20))))
        let empty = essays(quota: nil)
        await empty.load()
        await assertScreens(
            NavigationStack { EssayHomeView(model: empty) }.environment(app), named: "essay-home-empty",
            devices: [.phone])
        // Крупный текст системы: карточка складывается в столбик и переносит название, а не вылезает за край.
        await assertScreens(
            NavigationStack { EssayHomeView(model: empty) }.environment(app)
                .environment(\.dynamicTypeSize, .accessibility3),
            named: "essay-home-accessibility", devices: [.phone], themes: [.light])
        // Оценка ещё идёт на сервере — «Оценивается» вместо полосы.
        var items = EssayFixture.summaries
        items[0].evaluating = true
        items[0].band = nil
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON(items)))
        let evaluating = essays(quota: nil)
        await evaluating.load()
        await assertScreens(
            NavigationStack { EssayHomeView(model: evaluating) }.environment(app), named: "essay-home-evaluating",
            devices: [.phone], themes: [.dark])
        server.on("GET /api/essays", .failure(.notConnectedToInternet))
        let failed = essays(quota: nil)
        await failed.load()
        await assertScreens(
            NavigationStack { EssayHomeView(model: failed) }.environment(app), named: "essay-home-offline",
            devices: [.phone], themes: [.light])
    }

    @Test("X8: три темы, случайная, своя тема со ссылкой на пул ETS и таймер")
    func essayTopics() async throws {
        let app = try signedInApp()
        server.on("GET /api/essays/topics", .json(200, EssayFixture.topicsJSON()))
        let model = EssayTopicsModel(essays: essays())
        await model.load()
        await assertScreens(NavigationStack { EssayTopicsView(model: model) }.environment(app), named: "essay-topics")
        await assertScreens(
            NavigationStack { EssayTopicsView(model: model) }.environment(app), named: "essay-topics-bottom",
            devices: [.phone], presentation: .homeBottom)
    }

    @Test("X8: тем нет, отказ старта и сбой загрузки")
    func essayTopicsProblems() async throws {
        let app = try signedInApp()
        server.on("GET /api/essays/topics", .json(200, EssayFixture.topicsJSON([])))
        let empty = EssayTopicsModel(essays: essays())
        await empty.load()
        empty.claim = "Technology makes people less creative."
        await assertScreens(
            NavigationStack { EssayTopicsView(model: empty) }.environment(app), named: "essay-topics-empty",
            devices: [.phone], themes: [.light])
        // Своя тема у предела договора: счётчик «1000 из 1000», лишнее поле не принимает.
        let long = EssayTopicsModel(essays: essays())
        await long.load()
        long.claim = String(repeating: "Technology makes people less creative. ", count: 30)
        await assertScreens(
            NavigationStack { EssayTopicsView(model: long) }.environment(app), named: "essay-topics-own-limit",
            devices: [.phone], themes: [.light], presentation: .homeBottom)
        // Темы были, а к нажатию «Случайной темы» их сняли: отказ — под кнопкой.
        server.on("GET /api/essays/topics", .json(200, EssayFixture.topicsJSON()))
        server.on("POST /api/essays", .json(409, Fixture.error("no_essay_topics")))
        let gone = EssayTopicsModel(essays: essays())
        await gone.load()
        _ = await gone.start(.random)
        await assertScreens(
            NavigationStack { EssayTopicsView(model: gone) }.environment(app), named: "essay-topics-start-failed",
            devices: [.phone], themes: [.light], presentation: .homeBottom)
        server.on("GET /api/essays/topics", .json(500, Fixture.error("internal")))
        let failed = EssayTopicsModel(essays: essays(quota: nil))
        await failed.load()
        await assertScreens(
            NavigationStack { EssayTopicsView(model: failed) }.environment(app), named: "essay-topics-failed",
            devices: [.phone], themes: [.dark])
    }

    @Test("X9: тема, поле, таймер и остаток под кнопкой")
    func essayWriting() async throws {
        let app = try signedInApp()
        let body = EssayFixture.paragraphs.prefix(2).joined(separator: "\n\n")
        let session = EssaySession(essay: EssayFixture.essay(body: body), essays: essays())
        await assertScreens(flow(session, app: app), named: "essay-writing")
        let empty = EssaySession(essay: EssayFixture.essay(body: ""), essays: essays())
        await assertScreens(flow(empty, app: app), named: "essay-writing-empty", devices: [.phone], themes: [.dark])
    }

    @Test("X9: время вышло, мало слов, сервер не получил текст; лимит исчерпан")
    func essayWritingProblems() async throws {
        let app = try signedInApp()
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .failure(.notConnectedToInternet))
        let late = EssaySession(
            essay: EssayFixture.essay(body: ""),
            essays: essays(now: EssayFixture.started.addingTimeInterval(41 * 60)))
        late.body = "Too short to score."
        #expect(!(await late.flush()))
        await late.submit()
        #expect(late.problem == .tooShort)
        #expect(late.saveProblem == .offline)
        await assertScreens(flow(late, app: app), named: "essay-writing-problems", devices: [.phone], themes: [.light])
        let spent = EssaySession(
            essay: EssayFixture.essay(timed: false), essays: essays(quota: EssayFixture.quota(remaining: 0)))
        await assertScreens(flow(spent, app: app), named: "essay-writing-limit", devices: [.phone], themes: [.dark])
    }

    @Test("удалить эссе не вышло (#78): причина под шапкой — на письме и на оценке")
    func essayDeleteProblems() async throws {
        let app = try signedInApp()
        server.on("DELETE /api/essays/\(EssayFixture.id)", .failure(.notConnectedToInternet))
        let body = EssayFixture.paragraphs.prefix(2).joined(separator: "\n\n")
        let writing = EssaySession(essay: EssayFixture.essay(body: body), essays: essays())
        #expect(!(await writing.delete()))
        #expect(writing.deleteProblem == .offline)
        await assertScreens(flow(writing, app: app), named: "essay-delete-offline")
        server.on("DELETE /api/essays/\(EssayFixture.id)", .json(409, Fixture.error("essay_evaluation_pending")))
        let review = EssaySession(
            essay: EssayFixture.essay(evaluation: EssayFixture.evaluation()), essays: essays())
        #expect(!(await review.delete()))
        #expect(review.deleteProblem == .evaluating)
        await assertScreens(flow(review, app: app), named: "essay-delete-evaluating", themes: [.dark])
    }

    @Test("эссе пробника — только чтение; загрузка не удалась")
    func essayReadOnlyAndUnavailable() async throws {
        let app = try signedInApp()
        // С таймером: у эссе пробника он не должен идти («Время вышло» здесь было бы ошибкой).
        let mock = EssaySession(essay: EssayFixture.essay(timed: true, kind: .mock), essays: essays())
        await assertScreens(flow(mock, app: app), named: "essay-readonly", devices: [.phone], themes: [.light])
        server.on("GET /api/essays/\(EssayFixture.id)", .json(500, Fixture.error("internal")))
        let missing = EssaySession(id: EssayFixture.id, essays: essays())
        await missing.load()
        await assertScreens(flow(missing, app: app), named: "essay-unavailable", devices: [.phone], themes: [.light])
    }

    @Test("ожидание оценки: «Читаем эссе…» на том же экране")
    func essayEvaluating() async throws {
        let app = try signedInApp()
        let gate = StubServer.Gate()
        server.on(
            "POST /api/essays/\(EssayFixture.id)/evaluate",
            .gated(
                gate, 200,
                ShellFixture.json(EssayEvaluated(evaluation: EssayFixture.evaluation(), quota: EssayFixture.quota()))))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let session = EssaySession(essay: EssayFixture.essay(), essays: essays())
        let submit = Task { await session.submit() }
        await eventually { session.phase == .evaluating }
        await assertScreens(flow(session, app: app), named: "essay-evaluating")
        gate.open()
        await submit.value
    }

    @Test("X10 Б: советы с номерами, полоса, текст с теми же номерами; пометка о времени и остаток")
    func essayReview() async throws {
        let app = try signedInApp()
        let session = EssaySession(
            essay: EssayFixture.essay(evaluation: EssayFixture.evaluation()), essays: essays())
        await assertScreens(flow(session, app: app), named: "essay-review")
        await assertScreens(
            flow(session, app: app), named: "essay-review-bottom", devices: [.phone], presentation: .homeBottom)
        #if os(iOS)
            await assertScreens(
                flow(session, app: app), named: "essay-review-wide", devices: [.pad], padLandscape: true)
        #endif
        let english = EssaySession(
            essay: EssayFixture.essay(evaluation: EssayFixture.evaluation(minutes: 25)), essays: essays())
        await assertScreens(
            flow(english, app: app).environment(\.locale, Locale(identifier: "en")), named: "essay-review-en",
            devices: [.phone], themes: [.light])
    }

    @Test("X10 Б: переписанные абзацы под оценкой; эссе пробника без «Переписать абзац»")
    func essayReviewWithRewrites() async throws {
        let app = try signedInApp()
        let session = EssaySession(
            essay: EssayFixture.essay(evaluation: EssayFixture.evaluation(), rewrites: [EssayFixture.rewrite]),
            essays: essays())
        await assertScreens(
            flow(session, app: app), named: "essay-review-rewrites", devices: [.phone], themes: [.dark],
            presentation: .homeBottom)
        let mock = EssaySession(
            essay: EssayFixture.essay(kind: .mock, evaluation: EssayFixture.evaluation(minutes: nil)),
            essays: essays())
        await assertScreens(
            flow(mock, app: app), named: "essay-review-mock", devices: [.phone], themes: [.light],
            presentation: .homeBottom)
    }

    @Test("X10 Б, правка: абзац первого совета раскрыт в тексте, остальные свёрнуты; предупреждение об оценке")
    func essayRewrite() async throws {
        let app = try signedInApp()
        let session = EssaySession(
            essay: EssayFixture.essay(evaluation: EssayFixture.evaluation()), essays: essays())
        session.startRewrite()
        await assertScreens(flow(session, app: app), named: "essay-rewrite")
        // Абзац без совета и исчерпанный лимит: проверка не уходит, причина — под полем.
        let spent = EssaySession(
            essay: EssayFixture.essay(evaluation: EssayFixture.evaluation()),
            essays: essays(quota: EssayFixture.quota(remaining: 0)))
        spent.startRewrite()
        spent.select(2)
        // Тот же абзац проверка не отправляет: правка нужна, чтобы дойти до отказа лимита.
        spent.draft = EssayFixture.paragraphs[2] + " Night buses stop at midnight."
        server.on("POST /api/essays/\(EssayFixture.id)/rewrites", .json(403, Fixture.error("essay_limit_reached")))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON(quota: EssayFixture.quota(remaining: 0))))
        await spent.checkRewrite()
        // Отказ лимита сверяет остаток с сервером; снимок — после ответа.
        await eventually { server.requests("GET /api/essays").count == 1 && !spent.essays.loading }
        await assertScreens(flow(spent, app: app), named: "essay-rewrite-limit", devices: [.phone], themes: [.light])
    }

    @Test("X10 Б, «было — стало»: правка в самом абзаце, вердикт и комментарий, нового балла нет")
    func essayRewritten() async throws {
        let app = try signedInApp()
        var essay = EssayFixture.essay(evaluation: EssayFixture.evaluation(), rewrites: [EssayFixture.rewrite])
        var paragraphs = EssayFixture.paragraphs
        paragraphs[3] = EssayFixture.rewrite.after
        essay.body = paragraphs.joined(separator: "\n\n")
        let session = EssaySession(essay: essay, essays: essays(quota: EssayFixture.quota(remaining: 16)))
        session.show(EssayFixture.rewrite)
        await assertScreens(flow(session, app: app), named: "essay-rewritten")
        var partly = EssayFixture.rewrite
        partly.applied = .partly
        session.show(partly)
        await assertScreens(
            flow(session, app: app), named: "essay-rewritten-partly", devices: [.phone], themes: [.light])
        var no = EssayFixture.rewrite
        no.applied = .no
        session.show(no)
        await assertScreens(flow(session, app: app), named: "essay-rewritten-no", devices: [.phone], themes: [.dark])
    }
}
