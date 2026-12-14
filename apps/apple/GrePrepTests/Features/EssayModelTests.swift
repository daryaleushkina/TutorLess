import Foundation
import GPAPI
import Testing

@testable import GrePrep

@MainActor
@Suite("Эссе: «Мои эссе», темы, письмо, оценка и переписывание абзаца")
struct EssayModelTests {
    let server = StubServer()

    private func evaluated(_ evaluation: EssayEvaluation = EssayFixture.evaluation(), remaining: Int = 16) -> String {
        ShellFixture.json(EssayEvaluated(evaluation: evaluation, quota: EssayFixture.quota(remaining: remaining)))
    }

    // MARK: - «Мои эссе»

    @Test("список и остаток приходят; сбой сети оставляет прежний список; 401 — на вход; 500 — в отчёт")
    func list() async {
        let reports = Reports()
        var signedOut = 0
        let model = essayModel(server, unauthorized: { signedOut += 1 }, reports: reports)
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        await model.load()
        #expect(model.items == EssayFixture.summaries)
        #expect(model.quota == EssayFixture.quota())
        #expect(model.problem == nil)

        server.on("GET /api/essays", .failure(.notConnectedToInternet))
        await model.load()
        #expect(model.items == EssayFixture.summaries)
        #expect(model.problem == .offline)

        server.on("GET /api/essays", .json(500, Fixture.error("internal", requestID: "req-500")))
        await model.load()
        #expect(model.problem == .failed)
        #expect(reports.messages.contains { $0.hasPrefix("essays failed") })

        server.on("GET /api/essays", .json(401, Fixture.error("unauthorized")))
        await model.load()
        #expect(signedOut == 1)
        #expect(model.problem == .failed, "401 не меняет экран: приложение возвращается на вход")
    }

    @Test("запрос посреди запроса — ещё один круг после него; после выхода ответы не трогают экран")
    func reloadAndRetire() async {
        let model = essayModel(server)
        let gate = StubServer.Gate()
        server.on("GET /api/essays", .gated(gate, 200, EssayFixture.listJSON([])), .json(200, EssayFixture.listJSON()))
        let first = Task { await model.load() }
        await eventually { model.loading }
        await model.load()
        gate.open()
        await first.value
        await eventually { server.requests("GET /api/essays").count == 2 && !model.loading }
        #expect(model.items == EssayFixture.summaries)

        model.retire()
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON([])))
        await model.load()
        model.update(EssayFixture.quota(remaining: 1))
        #expect(model.items == EssayFixture.summaries)
        #expect(model.quota == EssayFixture.quota())
        #expect(server.requests("GET /api/essays").count == 2)
    }

    @Test("ответ позже выхода ничего не пишет")
    func lateAnswerAfterRetire() async {
        let model = essayModel(server)
        let gate = StubServer.Gate()
        server.on("GET /api/essays", .gated(gate, 200, EssayFixture.listJSON()))
        let load = Task { await model.load() }
        await eventually { model.loading }
        model.retire()
        gate.open()
        await load.value
        #expect(model.items == nil)

        let failing = essayModel(server)
        let failGate = StubServer.Gate()
        server.on("GET /api/essays", .gated(failGate, 500, Fixture.error("internal")))
        let failed = Task { await failing.load() }
        await eventually { failing.loading }
        failing.retire()
        failGate.open()
        await failed.value
        #expect(failing.problem == nil)
    }

    @Test(
        "код отказа — свой текст, а не message сервера",
        arguments: [
            ("essay_too_short", 422, EssayProblem.tooShort), ("essay_meta_text", 422, .metaText),
            ("essay_limit_reached", 403, .limit(EssayFixture.resets)),
            ("essay_scoring_unavailable", 503, .unavailable), ("essay_scoring_failed", 502, .scoringFailed),
            ("essay_evaluations_busy", 409, .busy), ("no_essay_topics", 409, .noTopics),
            ("essay_read_only", 409, .readOnly),
            ("essay_not_scored", 409, .failed),
        ])
    func problems(code: String, status: Int, problem: EssayProblem) async {
        let reports = Reports()
        let model = essayModel(server, reports: reports)
        model.update(EssayFixture.quota())
        #expect(model.handle(.server(status: status, code: code, requestID: nil), route: "test") == problem)
        #expect(reports.messages.isEmpty, "отказы договора — не ошибки приложения")
        #expect(model.handle(.cancelled, route: "test") == nil)
        #expect(model.handle(.unexpected("bad body"), route: "test") == .failed)
        #expect(reports.messages == ["test failed: unexpected(\"bad body\")"])
    }

    // MARK: - X8

    @Test("темы: три темы, ссылка на пул ETS, остаток; сбой — с повтором")
    func topics() async {
        let essays = essayModel(server)
        let model = EssayTopicsModel(essays: essays)
        #expect(model.timed, "таймер по умолчанию включён (решение Даши 09.12.2026)")
        server.on("GET /api/essays/topics", .failure(.notConnectedToInternet))
        await model.load()
        #expect(!model.loaded)
        #expect(model.problem == .offline)
        server.on("GET /api/essays/topics", .json(200, EssayFixture.topicsJSON()))
        await model.load()
        #expect(model.loaded)
        #expect(model.problem == nil)
        #expect(model.topics == EssayFixture.topics)
        #expect(model.poolURL?.host() == "www.ets.org")
        #expect(essays.quota == EssayFixture.quota(remaining: 18))
    }

    @Test("начать: тема, случайная или своя — ровно одно из трёх и таймер")
    func start() async throws {
        let model = EssayTopicsModel(essays: essayModel(server))
        server.on("POST /api/essays", .json(201, ShellFixture.json(EssayFixture.essay(body: ""))))
        let essay = await model.start(.topic("car-free"))
        #expect(essay?.id == EssayFixture.id)
        model.timed = false
        _ = await model.start(.random)
        #expect(await model.start(.own) == nil, "пустая своя тема не отправляется")
        model.claim = "  Technology makes people less creative. "
        model.instructions = "   "
        #expect(model.canStartOwn)
        _ = await model.start(.own)
        model.instructions = " Discuss the claim. "
        _ = await model.start(.own)
        let bodies = try server.requests("POST /api/essays").map { try $0.json() }
        #expect(bodies.count == 4)
        #expect(bodies[0]["topicId"] as? String == "car-free")
        #expect(bodies[0]["timed"] as? Bool == true)
        #expect(bodies[1]["random"] as? Bool == true)
        #expect(bodies[1]["timed"] as? Bool == false)
        #expect(bodies[1]["topicId"] == nil)
        #expect(bodies[2]["claim"] as? String == "Technology makes people less creative.")
        #expect(bodies[2]["instructions"] == nil, "пустая инструкция — общая инструкция ETS на сервере")
        #expect(bodies[3]["instructions"] as? String == "Discuss the claim.")
    }

    @Test("начать: тем нет — «Темы скоро появятся»; второй старт, пока идёт первый, не уходит")
    func startFailures() async {
        let model = EssayTopicsModel(essays: essayModel(server))
        server.on("POST /api/essays", .json(409, Fixture.error("no_essay_topics")))
        #expect(await model.start(.random) == nil)
        #expect(model.startProblem == .noTopics)
        let gate = StubServer.Gate()
        server.on("POST /api/essays", .gated(gate, 201, ShellFixture.json(EssayFixture.essay(body: ""))))
        let first = Task { await model.start(.topic("car-free")) }
        await eventually { model.starting == .topic("car-free") }
        #expect(model.startProblem == nil)
        #expect(await model.start(.random) == nil)
        gate.open()
        #expect(await first.value != nil)
        #expect(model.starting == nil)
        #expect(server.requests("POST /api/essays").count == 2)
    }

    // MARK: - X9

    @Test("письмо: правка — на устройство и на сервер, по одному сохранению; savedAt — время правки")
    func autosave() async throws {
        let drafts = temporaryEssayDrafts()
        let now = EssayFixture.started.addingTimeInterval(300)
        let essays = essayModel(server, drafts: drafts, now: now)
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .status(204))
        let session = EssaySession(essay: EssayFixture.essay(body: ""), essays: essays)
        #expect(session.phase == .writing)
        #expect(session.remainingSeconds == 1500)
        session.body = "First words"
        await eventually { server.requests("PUT /api/essays/\(EssayFixture.id)/body").count == 1 }
        let saved = try #require(try server.requests("PUT /api/essays/\(EssayFixture.id)/body").first?.json())
        #expect(saved["body"] as? String == "First words")
        #expect((saved["savedAt"] as? String)?.hasPrefix("2026-12-10T12:05") == true)
        await eventually { essayDraftExists(drafts) }
        let draft = try await drafts.load(EssayFixture.id)
        #expect(draft?.body == "First words")
        #expect(draft?.savedAt == now)
        #expect(session.words == 2)
        // Тот же текст повторно не уходит; flush без правок — успех без запроса.
        session.body = "First words"
        #expect(await session.flush())
        #expect(server.requests("PUT /api/essays/\(EssayFixture.id)/body").count == 1)
        // Длинный текст обрезается по пределу договора.
        session.body = String(repeating: "a", count: EssayText.maximumLength + 5)
        #expect(session.body.count == EssayText.maximumLength)
    }

    @Test("письмо: без сети текст остаётся на устройстве; сеть вернулась — уходит")
    func offlineSave() async throws {
        let drafts = temporaryEssayDrafts()
        let essays = essayModel(server, drafts: drafts)
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .failure(.notConnectedToInternet))
        let session = EssaySession(essay: EssayFixture.essay(body: ""), essays: essays)
        session.body = "Offline words"
        await eventually { session.saveProblem == .offline && essayDraftExists(drafts) }
        #expect(try await drafts.load(EssayFixture.id)?.body == "Offline words")
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .json(500, Fixture.error("internal")))
        #expect(!(await session.flush()))
        #expect(session.saveProblem == .failed)
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .status(204))
        #expect(await session.flush())
        #expect(session.saveProblem == nil)
    }

    @Test("письмо: правка, вернувшая текст сервера, тоже переписывает копию на устройстве")
    func draftFollowsUndo() async throws {
        let drafts = temporaryEssayDrafts()
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .failure(.notConnectedToInternet))
        let session = EssaySession(essay: EssayFixture.essay(body: "A"), essays: essayModel(server, drafts: drafts))
        session.body = "AB"
        #expect(!(await session.flush()))
        #expect(try await drafts.load(EssayFixture.id)?.body == "AB")
        session.body = "A"
        #expect(await session.flush(), "текст сервера уже на сервере")
        #expect(try await drafts.load(EssayFixture.id)?.body == "A")
    }

    @Test("письмо: пауза автосохранения отменена — сохраняет flush, а не отложенная задача")
    func pendingSavesCancelled() async {
        // Пауза автосохранения отмечает, чем кончилась: отменённая flush-ем — «cancelled», дождавшаяся — «slept».
        let pauses = Reports()
        let essays = essayModel(
            server,
            sleep: { duration in
                do { try await Task.sleep(for: .seconds(3600)) } catch {
                    pauses.add("cancelled \(duration)")
                    throw error
                }
                pauses.add("slept \(duration)")
            })
        let gate = StubServer.Gate()
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .gated(gate, 204, ""), .status(204))
        let session = EssaySession(essay: EssayFixture.essay(body: ""), essays: essays)
        session.body = "Typed"
        let flush = Task { await session.flush() }
        await eventually { server.requests("PUT /api/essays/\(EssayFixture.id)/body").count == 1 }
        await eventually { pauses.messages.count == 2 }
        #expect(
            Set(pauses.messages) == ["cancelled \(Duration.milliseconds(400))", "cancelled \(Duration.seconds(2))"],
            "отложенные сохранения отменены, сохранил flush")
        // Второе сохранение ждёт первое, а не идёт рядом.
        session.body = "Typed more"
        let second = Task { await session.flush() }
        gate.open()
        #expect(await flush.value)
        #expect(await second.value)
        #expect(server.requests("PUT /api/essays/\(EssayFixture.id)/body").count == 2)
        let bodies = server.requests("PUT /api/essays/\(EssayFixture.id)/body").compactMap {
            try? $0.json()["body"] as? String
        }
        #expect(bodies == ["Typed", "Typed more"])
    }

    @Test("эссе из списка: текст на устройстве новее сервера — он и уходит на сервер")
    func restoresNewerDraft() async throws {
        let drafts = temporaryEssayDrafts()
        let essay = EssayFixture.essay(body: "Server text")
        try await drafts.save(EssayFixture.id, .init(body: "Device text", savedAt: essay.savedAt.addingTimeInterval(5)))
        EssayFixture.stub(server, essay: essay)
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .status(204))
        let session = EssaySession(id: EssayFixture.id, essays: essayModel(server, drafts: drafts))
        #expect(session.phase == .loading)
        await session.load()
        #expect(session.body == "Device text")
        await eventually { server.requests("PUT /api/essays/\(EssayFixture.id)/body").count == 1 }

        // Копия старше сервера — остаётся текст сервера.
        let olderDrafts = temporaryEssayDrafts()
        let older = EssaySession(id: EssayFixture.id, essays: essayModel(server, drafts: olderDrafts))
        try await olderDrafts.save(
            EssayFixture.id, .init(body: "Old device text", savedAt: essay.savedAt.addingTimeInterval(-5)))
        await older.load()
        #expect(older.body == "Server text")
        // Повторная загрузка открытого эссе ничего не запрашивает.
        await older.load()
        #expect(server.requests("GET /api/essays/\(EssayFixture.id)").count == 2)

        // Копия с той же отметкой, что у сервера: он уже хранит её текст или новее — остаётся текст сервера.
        let sameDrafts = temporaryEssayDrafts()
        try await sameDrafts.save(EssayFixture.id, .init(body: "Same-second text", savedAt: essay.savedAt))
        let same = EssaySession(id: EssayFixture.id, essays: essayModel(server, drafts: sameDrafts))
        await same.load()
        #expect(same.body == "Server text")
    }

    @Test("отметки сохранений — целые секунды; дописанное после отправки — на секунду позже, без ухода вперёд часов")
    func wholeSecondMarks() async throws {
        let bodyPath = "PUT /api/essays/\(EssayFixture.id)/body"
        let drafts = temporaryEssayDrafts()
        let minute = EssayFixture.started.addingTimeInterval(300)
        let essays = essayModel(
            server, drafts: drafts, now: minute.addingTimeInterval(0.7),
            sleep: { _ in try await Task.sleep(for: .seconds(60)) })
        server.on(bodyPath, .status(204), .failure(.notConnectedToInternet))
        let session = EssaySession(essay: EssayFixture.essay(body: ""), essays: essays)
        session.body = "Sent words"
        #expect(await session.flush())
        let saved = try #require(try server.requests(bodyPath).first?.json())
        #expect((saved["savedAt"] as? String).flatMap { try? Date($0, strategy: .iso8601) } == minute)
        #expect(try await drafts.load(EssayFixture.id)?.savedAt == minute)
        // Та же секунда: сервер хранит «Sent words» с отметкой 12:05:00, дописанное должно быть новее него.
        session.body = "Sent words, then"
        session.body = "Sent words, then more"
        #expect(!(await session.flush()))
        let draft = try #require(try await drafts.load(EssayFixture.id))
        #expect(draft.body == "Sent words, then more")
        #expect(draft.savedAt == minute.addingTimeInterval(1), "серия правок в одну секунду не уводит отметку вперёд")
        EssayFixture.stub(server, essay: EssayFixture.essay(body: "Sent words", savedAt: minute))
        let reopened = EssaySession(id: EssayFixture.id, essays: essays)
        await reopened.load()
        #expect(reopened.body == "Sent words, then more")
    }

    @Test("копия на устройство не записалась, а сервер недоступен — экран говорит, что текст пока нигде не сохранён")
    func draftSaveFailsOffline() async throws {
        let bodyPath = "PUT /api/essays/\(EssayFixture.id)/body"
        // Каталог копий — внутри файла: запись на устройство не удаётся, как при полном диске.
        let blocker = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try Data().write(to: blocker)
        let reports = Reports()
        let essays = essayModel(
            server, drafts: EssayDrafts(directory: blocker.appending(path: "essays")),
            sleep: { _ in try await Task.sleep(for: .seconds(60)) }, reports: reports)
        server.on(bodyPath, .failure(.notConnectedToInternet), .status(204))
        let session = EssaySession(essay: EssayFixture.essay(body: ""), essays: essays)
        session.body = "Typed offline"
        #expect(!(await session.flush()))
        #expect(session.draftFailed)
        #expect(session.unprotected, "ни на устройстве, ни на сервере — на экране, а не только в отчёте")
        #expect(reports.messages.contains { $0.hasPrefix("essay draft save failed") })
        // Сервер получил текст: строка уходит.
        #expect(await session.flush())
        #expect(!session.unprotected)
    }

    @Test("эссе из списка: нечитаемая копия — текст сервера и отчёт без содержимого; сбой загрузки — повтор")
    func loadFailures() async throws {
        let drafts = temporaryEssayDrafts()
        let reports = Reports()
        try FileManager.default.createDirectory(at: drafts.directory, withIntermediateDirectories: true)
        try Data("{broken".utf8).write(to: drafts.directory.appending(path: EssayFixture.id + ".json"))
        server.on("GET /api/essays/\(EssayFixture.id)", .failure(.notConnectedToInternet))
        let session = EssaySession(id: EssayFixture.id, essays: essayModel(server, drafts: drafts, reports: reports))
        await session.load()
        #expect(session.phase == .unavailable(.offline))
        EssayFixture.stub(server, essay: EssayFixture.essay(body: "Server text"))
        await session.load()
        #expect(session.phase == .writing)
        #expect(session.body == "Server text")
        #expect(reports.messages.contains { $0.hasPrefix("essay draft unreadable") })
        #expect(!reports.messages.contains { $0.contains("Server text") })

        server.on("GET /api/essays/\(EssayFixture.id)", .json(401, Fixture.error("unauthorized")))
        let expired = EssaySession(id: EssayFixture.id, essays: essayModel(server))
        await expired.load()
        #expect(expired.phase == .unavailable(.failed))
    }

    @Test("эссе пробника — только чтение: правка, сохранение и оценка не идут, таймера нет")
    func mockIsReadOnly() async {
        let evaluated = EssayFixture.essay(kind: .mock, evaluation: EssayFixture.evaluation())
        let review = EssaySession(essay: evaluated, essays: essayModel(server))
        #expect(review.phase == .review)
        #expect(review.readOnly)
        #expect(!review.canRewrite)
        review.startRewrite()
        #expect(review.phase == .review)

        let draft = EssaySession(essay: EssayFixture.essay(timed: true, kind: .mock), essays: essayModel(server))
        #expect(draft.remainingSeconds == nil, "у эссе пробника таймер не идёт")
        draft.body = "changed"
        #expect(draft.body == EssayFixture.body)
        #expect(!(await draft.flush()))
        await draft.submit()
        #expect(server.requests.isEmpty)
    }

    @Test("текст на устройстве: только id эссе; нет файла — nil; удаление без файла — не ошибка")
    func drafts() async throws {
        let drafts = temporaryEssayDrafts()
        await #expect(throws: TrainingStorageError.invalidRecord) {
            try await drafts.save("../outside", .init(body: "a", savedAt: EssayFixture.started))
        }
        #expect(try await drafts.load("../outside") == nil)
        #expect(try await drafts.load(EssayFixture.id) == nil)
        try await drafts.remove("../outside")
        try await drafts.remove(EssayFixture.id)
        try await drafts.save(EssayFixture.id, .init(body: "a", savedAt: EssayFixture.started))
        #expect(try await drafts.load(EssayFixture.id.uppercased())?.body == "a")
        try await drafts.remove(EssayFixture.id)
        #expect(!essayDraftExists(drafts))
    }

    @Test("текст не записался на устройство — отчёт без текста, сервер всё равно получает правку")
    func draftSaveFailure() async throws {
        let reports = Reports()
        let blocked = FileManager.default.temporaryDirectory.appending(path: "essay-blocked-\(UUID().uuidString)")
        // На месте каталога — файл: каталог текста не создать.
        try Data().write(to: blocked)
        let essays = essayModel(
            server, drafts: EssayDrafts(directory: blocked.appending(path: "essays")), reports: reports)
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .status(204))
        let session = EssaySession(essay: EssayFixture.essay(body: ""), essays: essays)
        session.body = "Secret essay words"
        #expect(await session.flush())
        await eventually { reports.messages.contains { $0.hasPrefix("essay draft save failed") } }
        #expect(!reports.messages.contains { $0.contains("Secret") })
    }

    // MARK: - Оценка

    @Test("меньше 50 слов — ответ сразу, без запроса")
    func tooShort() async {
        let session = EssaySession(essay: EssayFixture.essay(body: "Too short."), essays: essayModel(server))
        await session.submit()
        #expect(session.problem == .tooShort)
        #expect(session.phase == .writing)
        #expect(server.requests.isEmpty)
    }

    @Test("оценка: текст — на сервер, потом оценка с минутами таймера; полоса, советы, остаток, список")
    func evaluate() async throws {
        let drafts = temporaryEssayDrafts()
        let essays = essayModel(server, drafts: drafts)
        EssayFixture.stub(server)
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .status(204))
        server.on("POST /api/essays/\(EssayFixture.id)/evaluate", .json(200, evaluated()))
        let session = EssaySession(essay: EssayFixture.essay(body: ""), essays: essays)
        session.body = EssayFixture.body
        await session.submit()
        #expect(session.phase == .review)
        #expect(session.evaluation == EssayFixture.evaluation())
        #expect(session.scoredParagraphs == EssayFixture.paragraphs)
        #expect(session.paragraphs == EssayFixture.paragraphs, "переписывать можно абзацы оценённого текста")
        session.startRewrite()
        #expect(session.draft == EssayFixture.paragraphs[3])
        session.backToReview()
        #expect(essays.quota?.remaining == 16)
        let order = server.requests.map { "\($0.method) \($0.path)" }
        let put = try #require(order.firstIndex(of: "PUT /api/essays/\(EssayFixture.id)/body"))
        let post = try #require(order.firstIndex(of: "POST /api/essays/\(EssayFixture.id)/evaluate"))
        #expect(put < post, "оценивается сохранённый текст")
        let body = try #require(try server.requests("POST /api/essays/\(EssayFixture.id)/evaluate").first?.json())
        #expect(body["minutes"] as? Int == 42, "41:18 по таймеру — начатая 42-я минута")
        await eventually { server.requests("GET /api/essays").count == 1 }
        await eventually { !essayDraftExists(drafts) }
    }

    @Test("оценка без таймера — без минут")
    func evaluateUntimed() async throws {
        server.on(
            "POST /api/essays/\(EssayFixture.id)/evaluate", .json(200, evaluated(EssayFixture.evaluation(minutes: nil)))
        )
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let session = EssaySession(essay: EssayFixture.essay(timed: false), essays: essayModel(server))
        #expect(session.remainingSeconds == nil)
        await session.submit()
        let body = try #require(try server.requests("POST /api/essays/\(EssayFixture.id)/evaluate").first?.json())
        #expect(body["minutes"] == nil)
        #expect(session.phase == .review)
    }

    @Test(
        "оценка: отказ — письмо с текстом по коду, лимит не тратится",
        arguments: [
            (422, "essay_too_short", EssayProblem.tooShort), (422, "essay_meta_text", .metaText),
            (403, "essay_limit_reached", .limit(nil)), (503, "essay_scoring_unavailable", .unavailable),
            (502, "essay_scoring_failed", .scoringFailed),
            // Две оценки других эссе (#80): эту сервер не начинал — окончательный отказ, без «Читаем эссе…».
            (409, "essay_evaluations_busy", .busy),
        ])
    func evaluateFailures(status: Int, code: String, problem: EssayProblem) async {
        server.on("POST /api/essays/\(EssayFixture.id)/evaluate", .json(status, Fixture.error(code)))
        let session = EssaySession(essay: EssayFixture.essay(), essays: essayModel(server))
        await session.submit()
        #expect(session.phase == .writing)
        #expect(session.problem == problem)
        #expect(session.body == EssayFixture.body)
        #expect(server.requests(essayPath).isEmpty, "отказ окончательный — эссе не перечитывается")
    }

    @Test("оценка: текст не дошёл до сервера — оценка не запрашивается")
    func evaluateNeedsSavedText() async {
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .failure(.notConnectedToInternet))
        let session = EssaySession(
            essay: EssayFixture.essay(body: ""),
            essays: essayModel(
                server,
                sleep: { _ in
                    try await Task.sleep(for: .seconds(60))
                }))
        session.body = EssayFixture.body
        await session.submit()
        #expect(session.phase == .writing)
        #expect(session.problem == .offline)
        #expect(server.requests("POST /api/essays/\(EssayFixture.id)/evaluate").isEmpty)
    }

    private var essayPath: String { "GET /api/essays/\(EssayFixture.id)" }
    private var evaluatePath: String { "POST /api/essays/\(EssayFixture.id)/evaluate" }

    @Test(
        "ответ оценки потерян или оценка уже идёт — «Читаем эссе…» и ожидание getEssay, без второй оценки",
        arguments: [
            StubServer.Reply.failure(.timedOut), .failure(.networkConnectionLost),
            .json(409, Fixture.error("essay_evaluation_pending")), .json(200, #"{"evaluation":"broken"}"#),
        ])
    func evaluateLostAnswerWaits(reply: StubServer.Reply) async throws {
        let reports = Reports()
        server.on(evaluatePath, reply)
        server.on(
            essayPath, .json(200, ShellFixture.json(EssayFixture.essay(evaluating: true))),
            .failure(.notConnectedToInternet),
            .json(200, ShellFixture.json(EssayFixture.essay(evaluation: EssayFixture.evaluation()))))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let session = EssaySession(essay: EssayFixture.essay(), essays: essayModel(server, reports: reports))
        await session.submit()
        #expect(session.phase == .review)
        #expect(session.evaluation == EssayFixture.evaluation())
        #expect(server.requests(evaluatePath).count == 1, "пока оценка идёт, вторая не отправляется")
        #expect(server.requests(essayPath).count == 3)
    }

    @Test("оценка на сервере не дошла до конца — письмо снова, «не удалось оценить», повтор отправляет её заново")
    func evaluateLostAnswerWithoutResult() async {
        server.on(evaluatePath, .failure(.networkConnectionLost), .json(200, evaluated()))
        server.on(essayPath, .json(200, ShellFixture.json(EssayFixture.essay())))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let session = EssaySession(essay: EssayFixture.essay(), essays: essayModel(server))
        await session.submit()
        #expect(session.phase == .writing)
        #expect(session.problem == .scoringFailed)
        #expect(session.body == EssayFixture.body)
        await session.submit()
        #expect(session.phase == .review)
        #expect(server.requests(evaluatePath).count == 2)
    }

    @Test("оценка идёт дольше 3 минут — ожидание кончается, отправить можно снова")
    func evaluateWaitGivesUp() async {
        let pauses = Reports()
        server.on(evaluatePath, .json(409, Fixture.error("essay_evaluation_pending")))
        server.on(essayPath, .json(200, ShellFixture.json(EssayFixture.essay(evaluating: true))))
        let essays = essayModel(server, sleep: { pauses.add("\($0)") })
        let session = EssaySession(essay: EssayFixture.essay(), essays: essays)
        await session.submit()
        // 3 минуты по 3 с: после 60-й паузы срок вышел — запросов 59.
        #expect(pauses.messages == Array(repeating: "\(EssaySession.pollInterval)", count: 60))
        #expect(server.requests(essayPath).count == 59)
        #expect(session.phase == .writing)
        #expect(session.problem == .scoringFailed)
        #expect(server.requests(evaluatePath).count == 1)
    }

    @Test("ожидание: срок 3 минуты считает и время запросов, а не число попыток")
    func waitDeadlineCountsRequests() async {
        let clock = EssayClock(EssayFixture.started.addingTimeInterval(600))
        let gate = StubServer.Gate()
        let pending = ShellFixture.json(EssayFixture.essay(evaluating: true))
        server.on(evaluatePath, .json(409, Fixture.error("essay_evaluation_pending")))
        server.on(essayPath, .gated(gate, 200, pending), .json(200, pending))
        let session = EssaySession(essay: EssayFixture.essay(), essays: essayModel(server, clock: clock))
        let submit = Task { await session.submit() }
        await eventually { server.requests(essayPath).count == 1 }
        // Ответ шёл 200 с: срок вышел во время запроса.
        clock.advance(by: 200)
        gate.open()
        await submit.value
        #expect(server.requests(essayPath).count == 1)
        #expect(session.phase == .writing)
        #expect(session.problem == .scoringFailed)
    }

    @Test(
        "ожидание: запрос не дольше оставшегося срока — висящий ответ не держит «Читаем эссе…»", .timeLimit(.minutes(1))
    )
    func waitRequestBoundedByDeadline() async {
        let clock = EssayClock(EssayFixture.started.addingTimeInterval(600))
        let gate = StubServer.Gate()
        server.on(evaluatePath, .json(409, Fixture.error("essay_evaluation_pending")))
        server.on(essayPath, .gated(gate, 200, ShellFixture.json(EssayFixture.essay(evaluating: true))))
        // Первая пауза съедает почти весь срок: на запрос остаётся полсекунды.
        let essays = essayModel(server, clock: clock, sleep: { _ in clock.advance(by: 176.5) })
        let session = EssaySession(essay: EssayFixture.essay(), essays: essays)
        await session.submit()
        #expect(server.requests(essayPath).count == 1)
        #expect(session.phase == .writing)
        #expect(session.problem == .offline)
        gate.open()
    }

    @Test("ожидание: без сети всё время — «нет сети»; 401 — на вход без экрана; уход с экрана — ожидание прерывается")
    func evaluateWaitFailures() async {
        server.on(evaluatePath, .failure(.timedOut))
        server.on(essayPath, .failure(.notConnectedToInternet))
        let offline = EssaySession(essay: EssayFixture.essay(), essays: essayModel(server))
        await offline.submit()
        #expect(offline.phase == .writing)
        #expect(offline.problem == .offline)

        var signedOut = 0
        server.on(essayPath, .json(401, Fixture.error("unauthorized")))
        let expired = EssaySession(
            essay: EssayFixture.essay(), essays: essayModel(server, unauthorized: { signedOut += 1 }))
        await expired.submit()
        #expect(signedOut == 1)
        #expect(expired.phase == .evaluating)

        let closed = EssaySession(
            essay: EssayFixture.essay(), essays: essayModel(server, sleep: { _ in throw CancellationError() }))
        await closed.submit()
        #expect(closed.phase == .evaluating)
        #expect(closed.problem == nil)
    }

    @Test("выход посреди ожидания — поздний ответ не открывает оценку")
    func waitAfterRetire() async {
        let gate = StubServer.Gate()
        server.on(evaluatePath, .json(409, Fixture.error("essay_evaluation_pending")))
        server.on(
            essayPath, .gated(gate, 200, ShellFixture.json(EssayFixture.essay(evaluation: EssayFixture.evaluation()))))
        let essays = essayModel(server)
        let session = EssaySession(essay: EssayFixture.essay(), essays: essays)
        let submit = Task { await session.submit() }
        await eventually { server.requests(essayPath).count == 1 }
        essays.retire()
        gate.open()
        await submit.value
        #expect(session.phase == .evaluating)
        #expect(session.evaluation == nil)
    }

    @Test("401 посреди письма: вход заканчивается, текст на устройстве остаётся до входа того же человека")
    func draftSurvivesUnauthorized() async throws {
        ShellFixture.stub(server)
        let cache = temporaryCache()
        try cache.save(ShellFixture.snapshot)
        let app = AppModel(
            config: server.config(), tokens: MemoryTokenStore("t"), cache: cache, network: NetworkMonitor(),
            session: server.session)
        let essays = try #require(app.shell?.essays)
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .json(401, Fixture.error("unauthorized")))
        let session = EssaySession(essay: EssayFixture.essay(body: ""), essays: essays)
        session.body = "Unsent words"
        #expect(!(await session.flush()))
        #expect(app.phase == .signedOut(.sessionExpired))
        let drafts = EssayDrafts.live(beside: cache)
        #expect(try await drafts.load(EssayFixture.id)?.body == "Unsent words")
        // Набранное в последние доли секунды до 401 уходит на устройство при уходе с экрана, не на сервер.
        session.body = "Unsent words and the last ones"
        #expect(!(await session.flush()))
        #expect(try await drafts.load(EssayFixture.id)?.body == "Unsent words and the last ones")
        #expect(server.requests("PUT /api/essays/\(EssayFixture.id)/body").count == 1)
        // Вход другого человека стирает очередь тренировок целиком (TrainingStore.clear) — и текст эссе с ней.
        try TrainingStore.live(beside: cache).clear()
        #expect(try await drafts.load(EssayFixture.id) == nil)
    }

    @Test("эссе открыли, пока оценка идёт: ожидание, потом оценка; без оценки — письмо с текстом с устройства")
    func reopenWhileEvaluating() async throws {
        server.on(
            essayPath, .json(200, ShellFixture.json(EssayFixture.essay(evaluating: true))),
            .json(200, ShellFixture.json(EssayFixture.essay(evaluating: true))),
            .json(200, ShellFixture.json(EssayFixture.essay(evaluation: EssayFixture.evaluation()))))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let session = EssaySession(id: EssayFixture.id, essays: essayModel(server))
        await session.load()
        #expect(session.phase == .review)
        #expect(server.requests(evaluatePath).isEmpty)

        let drafts = temporaryEssayDrafts()
        let essay = EssayFixture.essay(body: "Server text", evaluating: true)
        try await drafts.save(EssayFixture.id, .init(body: "Device text", savedAt: essay.savedAt.addingTimeInterval(5)))
        server.on(
            essayPath, .json(200, ShellFixture.json(essay)),
            .json(200, ShellFixture.json(EssayFixture.essay(body: "Server text"))))
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .status(204))
        let failed = EssaySession(id: EssayFixture.id, essays: essayModel(server, drafts: drafts))
        await failed.load()
        #expect(failed.phase == .writing)
        #expect(failed.problem == nil, "открыли сами — без строки об ошибке")
        #expect(failed.body == "Device text")
    }

    @Test("проверка абзаца: ответ потерян — ожидание, потом «было — стало»; без результата — правка остаётся")
    func rewriteLostAnswer() async throws {
        let rewritesPath = "POST /api/essays/\(EssayFixture.id)/rewrites"
        let scored = EssayFixture.essay(evaluation: EssayFixture.evaluation())
        var done = scored
        done.rewrites = [EssayFixture.rewrite]
        server.on(rewritesPath, .failure(.timedOut))
        server.on(
            essayPath,
            .json(200, ShellFixture.json(EssayFixture.essay(evaluation: EssayFixture.evaluation(), evaluating: true))),
            .json(200, ShellFixture.json(done)))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let session = EssaySession(essay: scored, essays: essayModel(server))
        session.startRewrite()
        session.draft = EssayFixture.rewrite.after
        await session.checkRewrite()
        #expect(session.phase == .rewritten(EssayFixture.rewrite))
        #expect(server.requests(rewritesPath).count == 1)
        #expect(session.essay?.rewrites == [EssayFixture.rewrite])

        server.on(rewritesPath, .json(409, Fixture.error("essay_evaluation_pending")))
        server.on(essayPath, .json(200, ShellFixture.json(scored)))
        let failed = EssaySession(essay: scored, essays: essayModel(server))
        failed.startRewrite()
        failed.draft = "Kept edit."
        await failed.checkRewrite()
        #expect(failed.phase == .rewriting)
        #expect(failed.problem == .scoringFailed)
        #expect(failed.draft == "Kept edit.")
        #expect(!failed.checking)
    }

    @Test("ответ нового балла пришёл ожиданием на уже оценённом эссе — открывается новая оценка")
    func reopenWithNewScore() async {
        var newer = EssayFixture.evaluation(low: 4, high: 5, nearest: 4.5)
        newer.id = "5d6c7b8a-9f0e-4d1c-8b2a-3e4f5a6b7c8d"
        server.on(
            essayPath,
            .json(200, ShellFixture.json(EssayFixture.essay(evaluation: EssayFixture.evaluation(), evaluating: true))),
            .json(200, ShellFixture.json(EssayFixture.essay(evaluation: newer))))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let session = EssaySession(id: EssayFixture.id, essays: essayModel(server))
        await session.load()
        #expect(session.phase == .review)
        #expect(session.evaluation == newer)
    }

    @Test("выход посреди оценки: поздний ответ не открывает оценку")
    func evaluateAfterRetire() async {
        let gate = StubServer.Gate()
        server.on("POST /api/essays/\(EssayFixture.id)/evaluate", .gated(gate, 200, evaluated()))
        let essays = essayModel(server)
        let session = EssaySession(essay: EssayFixture.essay(), essays: essays)
        let submit = Task { await session.submit() }
        await eventually { server.requests("POST /api/essays/\(EssayFixture.id)/evaluate").count == 1 }
        essays.retire()
        gate.open()
        await submit.value
        #expect(session.phase == .evaluating)
        #expect(session.evaluation == nil)
        session.body = "after sign-out"
        #expect(!(await session.flush()))
    }

    @Test("выход посреди сохранения перед оценкой: экран не меняется")
    func retireDuringSave() async {
        let gate = StubServer.Gate()
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .gated(gate, 204, ""))
        let essays = essayModel(server, sleep: { _ in try await Task.sleep(for: .seconds(60)) })
        let session = EssaySession(essay: EssayFixture.essay(body: ""), essays: essays)
        session.body = EssayFixture.body
        let submit = Task { await session.submit() }
        await eventually { server.requests("PUT /api/essays/\(EssayFixture.id)/body").count == 1 }
        essays.retire()
        gate.open()
        await submit.value
        #expect(session.phase == .evaluating)
        #expect(session.problem == nil)
        #expect(server.requests("POST /api/essays/\(EssayFixture.id)/evaluate").isEmpty)
    }

    @Test("отстающие часы: отметка правки — после отметки сервера, текст не теряется ни на сервере, ни на устройстве")
    func laggingClock() async throws {
        let drafts = temporaryEssayDrafts()
        // Часы устройства отстают на 10 минут от начала эссе по серверу.
        let essays = essayModel(server, drafts: drafts, now: EssayFixture.started.addingTimeInterval(-600))
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .failure(.notConnectedToInternet))
        let essay = EssayFixture.essay(body: "")
        let session = EssaySession(essay: essay, essays: essays)
        session.body = "Words typed on a lagging clock"
        #expect(!(await session.flush()))
        let saved = try #require(try server.requests("PUT /api/essays/\(EssayFixture.id)/body").first?.json())
        let stamp = try #require((saved["savedAt"] as? String).flatMap { try? Date($0, strategy: .iso8601) })
        #expect(stamp > essay.savedAt, "сервер оставляет самый поздний текст: отметка не раньше его собственной")
        session.body = "Words typed on a lagging clock, more"
        _ = await session.flush()
        let draft = try #require(try await drafts.load(EssayFixture.id))
        #expect(draft.savedAt > essay.savedAt)
        // Открыли снова: текст сервера пустой — берётся копия с устройства, а не пустое эссе.
        EssayFixture.stub(server, essay: essay)
        let reopened = EssaySession(id: EssayFixture.id, essays: essays)
        await reopened.load()
        #expect(reopened.body == "Words typed on a lagging clock, more")
    }

    @Test("выход (не 401): текст на устройство больше не пишется")
    func signOutStopsDrafts() async {
        let drafts = temporaryEssayDrafts()
        let essays = essayModel(server, drafts: drafts)
        let session = EssaySession(essay: EssayFixture.essay(body: ""), essays: essays)
        essays.retire()
        #expect(!essays.draftsWritable)
        session.body = "after sign-out"
        #expect(!(await session.flush()))
        #expect(!essayDraftExists(drafts))
    }

    @Test("«Писали N минут — дольше 30» — только с таймером")
    func overTimeOnlyWhenTimed() {
        let timed = EssaySession(
            essay: EssayFixture.essay(evaluation: EssayFixture.evaluation()), essays: essayModel(server))
        #expect(timed.overTimeMinutes == 34)
        let untimed = EssaySession(
            essay: EssayFixture.essay(timed: false, evaluation: EssayFixture.evaluation()), essays: essayModel(server))
        #expect(untimed.overTimeMinutes == nil)
        let inTime = EssaySession(
            essay: EssayFixture.essay(evaluation: EssayFixture.evaluation(minutes: 25)), essays: essayModel(server))
        #expect(inTime.overTimeMinutes == nil)
    }

    @Test("своя тема — не длиннее 1000 знаков договора")
    func ownTopicLimit() {
        let model = EssayTopicsModel(essays: essayModel(server))
        model.claim = String(repeating: "a", count: EssayTopicsModel.ownLimit + 20)
        model.instructions = String(repeating: "b", count: EssayTopicsModel.ownLimit + 1)
        #expect(model.claim.count == EssayTopicsModel.ownLimit)
        #expect(model.instructions.count == EssayTopicsModel.ownLimit)
    }

    @Test("пока абзац проверяется, «Назад к советам» не уводит, а ответ открывает «было — стало»")
    func backWhileChecking() async {
        let gate = StubServer.Gate()
        var after = EssayFixture.paragraphs
        after[3] = EssayFixture.rewrite.after
        server.on(
            "POST /api/essays/\(EssayFixture.id)/rewrites",
            .gated(
                gate, 200,
                ShellFixture.json(
                    EssayRewritten(
                        rewrite: EssayFixture.rewrite, body: after.joined(separator: "\n\n"),
                        quota: EssayFixture.quota(remaining: 15)))))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let session = EssaySession(
            essay: EssayFixture.essay(evaluation: EssayFixture.evaluation()), essays: essayModel(server))
        session.startRewrite()
        session.draft = EssayFixture.rewrite.after
        let check = Task { await session.checkRewrite() }
        await eventually { session.checking }
        session.backToReview()
        #expect(session.phase == .rewriting, "назад посреди проверки не уходит")
        gate.open()
        await check.value
        #expect(session.phase == .rewritten(EssayFixture.rewrite))
    }

    @Test("набранное в абзаце, пока он проверяется, не пропадает с ответом проверки")
    func typingDuringCheckSurvives() async {
        let gate = StubServer.Gate()
        var after = EssayFixture.paragraphs
        after[3] = EssayFixture.rewrite.after
        server.on(
            "POST /api/essays/\(EssayFixture.id)/rewrites",
            .gated(
                gate, 200,
                ShellFixture.json(
                    EssayRewritten(
                        rewrite: EssayFixture.rewrite, body: after.joined(separator: "\n\n"),
                        quota: EssayFixture.quota(remaining: 15)))))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let session = EssaySession(
            essay: EssayFixture.essay(evaluation: EssayFixture.evaluation()), essays: essayModel(server))
        session.startRewrite()
        session.draft = EssayFixture.rewrite.after
        let check = Task { await session.checkRewrite() }
        await eventually { session.checking }
        session.draft = EssayFixture.rewrite.after + " Typed while checking."
        gate.open()
        await check.value
        #expect(session.phase == .rewritten(EssayFixture.rewrite))
        session.anotherParagraph()
        #expect(session.draft == EssayFixture.rewrite.after + " Typed while checking.", "дописанное не теряется")
        // Без правок после отправки черновик — уже новый текст абзаца.
        session.draft = EssayFixture.rewrite.after
        #expect(session.draft == session.paragraphs[3])
    }

    @Test("проверка абзаца: ожидание кончилось без ответа — следующее «Проверить» сначала перечитывает эссе")
    func rewriteAfterGiveUp() async {
        let rewritesPath = "POST /api/essays/\(EssayFixture.id)/rewrites"
        let scored = EssayFixture.essay(evaluation: EssayFixture.evaluation())
        var done = scored
        done.rewrites = [EssayFixture.rewrite]
        let running = ShellFixture.json(EssayFixture.essay(evaluation: EssayFixture.evaluation(), evaluating: true))
        server.on(rewritesPath, .failure(.timedOut))
        server.on(essayPath, .json(200, running))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let session = EssaySession(essay: scored, essays: essayModel(server))
        session.startRewrite()
        session.draft = EssayFixture.rewrite.after
        await session.checkRewrite()
        #expect(session.phase == .rewriting)
        #expect(session.problem == .scoringFailed)

        // Без сети эссе не перечитать — и абзац не отправляется: повтор мог бы списать вторую оценку.
        server.on(essayPath, .failure(.notConnectedToInternet))
        await session.checkRewrite()
        #expect(session.phase == .rewriting)
        #expect(session.problem == .offline)
        #expect(server.requests(rewritesPath).count == 1)

        // Сервер довёл проверку после конца ожидания: повтор того же абзаца он отклонил бы 400.
        server.on(essayPath, .json(200, ShellFixture.json(done)))
        let reads = server.requests(essayPath).count
        await session.checkRewrite()
        #expect(session.phase == .rewritten(EssayFixture.rewrite))
        #expect(server.requests(rewritesPath).count == 1)
        #expect(server.requests(essayPath).count == reads + 1)
    }

    @Test("проверка абзаца: после конца ожидания проверки на сервере нет — абзац уходит снова")
    func rewriteAfterGiveUpWithoutResult() async {
        let rewritesPath = "POST /api/essays/\(EssayFixture.id)/rewrites"
        let scored = EssayFixture.essay(evaluation: EssayFixture.evaluation())
        var after = EssayFixture.paragraphs
        after[3] = EssayFixture.rewrite.after
        server.on(
            rewritesPath, .failure(.timedOut),
            .json(
                200,
                ShellFixture.json(
                    EssayRewritten(
                        rewrite: EssayFixture.rewrite, body: after.joined(separator: "\n\n"),
                        quota: EssayFixture.quota(remaining: 15)))))
        server.on(
            essayPath,
            .json(200, ShellFixture.json(EssayFixture.essay(evaluation: EssayFixture.evaluation(), evaluating: true))))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let session = EssaySession(essay: scored, essays: essayModel(server))
        session.startRewrite()
        session.select(3)
        session.draft = EssayFixture.rewrite.after
        await session.checkRewrite()
        #expect(session.problem == .scoringFailed)
        server.on(essayPath, .json(200, ShellFixture.json(scored)))
        await session.checkRewrite()
        #expect(session.phase == .rewritten(EssayFixture.rewrite))
        #expect(server.requests(rewritesPath).count == 2)
    }

    @Test(
        "5xx после отправки абзаца — не окончательный отказ: проверка могла пройти, её «было — стало» берётся из эссе")
    func rewriteServerErrorWaits() async {
        let scored = EssayFixture.essay(evaluation: EssayFixture.evaluation())
        var done = scored
        done.rewrites = [EssayFixture.rewrite]
        server.on("POST /api/essays/\(EssayFixture.id)/rewrites", .json(500, Fixture.error("internal")))
        server.on("GET /api/essays/\(EssayFixture.id)", .json(200, ShellFixture.json(done)))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let reports = Reports()
        let session = EssaySession(essay: scored, essays: essayModel(server, reports: reports))
        session.startRewrite()
        session.draft = EssayFixture.rewrite.after
        await session.checkRewrite()
        #expect(session.phase == .rewritten(EssayFixture.rewrite))
        #expect(server.requests("POST /api/essays/\(EssayFixture.id)/rewrites").count == 1)
        #expect(reports.messages.contains { $0.hasPrefix("essay-rewrite failed") }, "сбой сервера — в отчёт")
    }

    @Test(
        "проверка абзаца: 502, 503 и «две оценки других эссе» — окончательный отказ, текст правки остаётся",
        arguments: [
            (503, "essay_scoring_unavailable", EssayProblem.unavailable), (502, "essay_scoring_failed", .scoringFailed),
            // #80: проверку этого абзаца сервер не начинал — ждать нечего, «Читаем эссе…» не показывается.
            (409, "essay_evaluations_busy", .busy),
        ])
    func rewriteFailures(status: Int, code: String, problem: EssayProblem) async {
        server.on("POST /api/essays/\(EssayFixture.id)/rewrites", .json(status, Fixture.error(code)))
        let session = EssaySession(
            essay: EssayFixture.essay(evaluation: EssayFixture.evaluation()), essays: essayModel(server))
        session.startRewrite()
        session.draft = "Kept edit."
        await session.checkRewrite()
        #expect(session.phase == .rewriting)
        #expect(session.problem == problem)
        #expect(session.draft == "Kept edit.")
        #expect(server.requests(essayPath).isEmpty, "отказ окончательный — эссе не перечитывается")
    }

    @Test("5xx без кода договора после отправки эссе — оценка могла записаться: ожидание по getEssay")
    func evaluateServerErrorWaits() async {
        server.on("POST /api/essays/\(EssayFixture.id)/evaluate", .json(500, Fixture.error("internal")))
        server.on(
            "GET /api/essays/\(EssayFixture.id)",
            .json(200, ShellFixture.json(EssayFixture.essay(evaluation: EssayFixture.evaluation()))))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let session = EssaySession(essay: EssayFixture.essay(), essays: essayModel(server))
        await session.submit()
        #expect(session.phase == .review)
        #expect(server.requests("POST /api/essays/\(EssayFixture.id)/evaluate").count == 1)
    }

    // MARK: - Переписать абзац

    @Test("переписать: по умолчанию абзац первого совета, можно любой; проверка — «было — стало» без нового балла")
    func rewrite() async throws {
        let essays = essayModel(server)
        let session = EssaySession(essay: EssayFixture.essay(evaluation: EssayFixture.evaluation()), essays: essays)
        #expect(session.phase == .review)
        #expect(session.tip(for: 3)?.number == 1)
        #expect(session.tip(for: 2) == nil)
        session.startRewrite()
        #expect(session.phase == .rewriting)
        #expect(session.paragraph == 3)
        #expect(session.draft == EssayFixture.paragraphs[3])
        #expect(!session.canCheck, "тот же абзац проверка не отправляет")
        session.draft = "  " + EssayFixture.paragraphs[3].replacingOccurrences(of: " ", with: "  ") + "\n"
        #expect(!session.canCheck, "разница только в пробелах — тот же абзац")
        await session.checkRewrite()
        #expect(server.requests.isEmpty)
        session.draft = EssayFixture.paragraphs[3] + " Pontevedra is one."
        #expect(session.canCheck)
        session.draft = EssayFixture.paragraphs[3]
        session.select(1)
        session.draft = "Edited second paragraph."
        session.select(99)
        #expect(session.paragraph == 1)
        session.select(3)
        #expect(session.draft == EssayFixture.paragraphs[3], "правка другого абзаца не переносится")
        session.select(1)
        #expect(session.draft == "Edited second paragraph.")
        session.draft = "  \n "
        #expect(!session.canCheck)
        await session.checkRewrite()
        #expect(server.requests.isEmpty)
        session.draft = "A new first line\nand its continuation."
        #expect(session.draftWords == 7)

        let after = EssayFixture.paragraphs.enumerated().map {
            $0.offset == 1 ? "A new first line and its continuation." : $0.element
        }
        server.on(
            "POST /api/essays/\(EssayFixture.id)/rewrites",
            .json(
                200,
                ShellFixture.json(
                    EssayRewritten(
                        rewrite: .init(
                            id: "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f", paragraph: 1,
                            before: EssayFixture.paragraphs[1],
                            after: after[1], comment: "Абзац стал конкретнее.", applied: .partly,
                            createdAt: EssayFixture.started),
                        body: after.joined(separator: "\n\n"), quota: EssayFixture.quota(remaining: 15)))))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        await session.checkRewrite()
        let request = try #require(try server.requests("POST /api/essays/\(EssayFixture.id)/rewrites").first?.json())
        #expect(request["paragraph"] as? Int == 1)
        #expect(request["text"] as? String == "A new first line and its continuation.")
        guard case let .rewritten(rewrite) = session.phase else {
            Issue.record("после проверки — «было — стало»: \(session.phase)")
            return
        }
        #expect(rewrite.applied == .partly)
        #expect(session.paragraphs[1] == after[1])
        #expect(session.scoredParagraphs == EssayFixture.paragraphs, "оценённый текст не меняется")
        #expect(session.essay?.rewrites.count == 1)
        #expect(essays.quota?.remaining == 15)
        #expect(session.evaluation?.band == EssayFixture.evaluation().band, "нового балла нет")
        session.anotherParagraph()
        #expect(session.phase == .rewriting)
        #expect(session.draft == after[1])
        session.backToReview()
        #expect(session.phase == .review)
        session.show(rewrite)
        #expect(session.phase == .rewritten(rewrite))
    }

    @Test("переписать: лимит исчерпан — текст с датой, правка остаётся")
    func rewriteLimit() async {
        let essays = essayModel(server)
        essays.update(EssayFixture.quota(remaining: 0))
        let session = EssaySession(essay: EssayFixture.essay(evaluation: EssayFixture.evaluation()), essays: essays)
        session.startRewrite()
        session.draft = "Changed."
        server.on("POST /api/essays/\(EssayFixture.id)/rewrites", .json(403, Fixture.error("essay_limit_reached")))
        await session.checkRewrite()
        #expect(session.problem == .limit(EssayFixture.resets))
        #expect(essays.visible(session.problem) == nil, "о лимите уже говорит строка остатка")
        #expect(essays.visible(.offline) == .offline)
        essays.update(EssayFixture.quota(remaining: 3))
        #expect(essays.visible(session.problem) == session.problem)
        await eventually { server.requests("GET /api/essays").count == 1 }
        #expect(session.phase == .rewriting)
        #expect(session.draft == "Changed.")
        #expect(!session.checking)
    }

    @Test("переписать: без советов — первый абзац; совет на абзац за концом текста — тоже первый")
    func rewriteDefaults() {
        var evaluation = EssayFixture.evaluation()
        evaluation.tips = []
        let none = EssaySession(essay: EssayFixture.essay(evaluation: evaluation), essays: essayModel(server))
        none.startRewrite()
        #expect(none.paragraph == 0)
        evaluation.tips = [EssayFixture.tips[0]]
        evaluation.tips[0].paragraph = 40
        let outside = EssaySession(essay: EssayFixture.essay(evaluation: evaluation), essays: essayModel(server))
        outside.startRewrite()
        #expect(outside.paragraph == 0)
        let empty = EssaySession(
            essay: EssayFixture.essay(body: "", evaluation: evaluation), essays: essayModel(server))
        empty.startRewrite()
        #expect(empty.draft == "")
    }

    // MARK: - Часы сервера (#79)

    @Test("таймер — по часам сервера: часы устройства спешат на 10 минут, а осталось всё равно 29 минут")
    func timerFollowsServerClock() async throws {
        // Сервер начал эссе минуту назад по своим часам; устройство считает, что сейчас на 10 минут позже.
        var fromServer = EssayFixture.essay()
        fromServer.serverNow = EssayFixture.started.addingTimeInterval(60)
        let deviceNow = EssayFixture.started.addingTimeInterval(11 * 60)
        EssayFixture.stub(server, essay: fromServer)
        let opened = EssaySession(id: EssayFixture.id, essays: essayModel(server, now: deviceNow))
        await opened.load()
        #expect(opened.remainingSeconds == 29 * 60, "по часам устройства вышло бы 19 минут")
        #expect(opened.essay?.serverNow == nil)

        server.on("POST /api/essays", .json(201, ShellFixture.json(fromServer)))
        let topics = EssayTopicsModel(essays: essayModel(server, now: deviceNow))
        let started = try #require(await topics.start(.random))
        #expect(started.startedAt == deviceNow.addingTimeInterval(-60))
        #expect(EssaySession(essay: started, essays: topics.essays).remainingSeconds == 29 * 60)

        // Оценка уходит с минутами по тому же таймеру: одна минута, а не одиннадцать.
        server.on(evaluatePath, .json(200, evaluated()))
        await opened.submit()
        let body = try #require(try server.requests(evaluatePath).first?.json())
        #expect(body["minutes"] as? Int == 1)
    }

    @Test("ожидание оценки: свежее эссе с сервера тоже приводится к часам устройства")
    func waitConvertsFreshEssay() async {
        let deviceNow = EssayFixture.started.addingTimeInterval(11 * 60)
        var pending = EssayFixture.essay(evaluating: true)
        pending.serverNow = EssayFixture.started.addingTimeInterval(60)
        // Через 3 с ожидания: оценка готова, часы сервера ушли на те же 3 с.
        var settled = EssayFixture.essay(evaluation: EssayFixture.evaluation())
        settled.serverNow = EssayFixture.started.addingTimeInterval(63)
        server.on(essayPath, .json(200, ShellFixture.json(pending)), .json(200, ShellFixture.json(settled)))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let session = EssaySession(id: EssayFixture.id, essays: essayModel(server, now: deviceNow))
        await session.load()
        #expect(session.phase == .review)
        #expect(session.essay?.serverNow == nil)
        #expect(session.remainingSeconds == 29 * 60 - 3, "по часам устройства вышло бы меньше 19 минут")
    }

    // MARK: - Удаление (#78)

    private var deletePath: String { "DELETE /api/essays/\(EssayFixture.id)" }

    @Test("удалить: на сервере, затем строка «Моих эссе» и текст на устройстве; набранное после — никуда")
    func deleteEssay() async throws {
        let drafts = temporaryEssayDrafts()
        let essays = essayModel(server, drafts: drafts, sleep: { _ in try await Task.sleep(for: .seconds(60)) })
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        await essays.load()
        try await drafts.save(EssayFixture.id, .init(body: "Device text", savedAt: EssayFixture.started))
        server.on(deletePath, .status(204))
        let session = EssaySession(essay: EssayFixture.essay(body: "Server text"), essays: essays)
        #expect(session.canDelete)
        #expect(!session.deletesWithoutAsking, "текст есть — сначала окно подтверждения")
        // Правка ждёт паузы автосохранения: удаление отменяет её, текст не возвращается ни на устройство, ни на сервер.
        session.body = "Typed before delete"
        #expect(await session.delete())
        #expect(session.deleted)
        #expect(!session.canDelete)
        #expect(server.requests(deletePath).count == 1)
        #expect(!essayDraftExists(drafts))
        #expect(essays.items?.contains { $0.id == EssayFixture.id } == false)
        #expect(essays.items?.count == EssayFixture.summaries.count - 1)
        session.body = "Typed after delete"
        #expect(session.body == "Typed before delete")
        #expect(!(await session.flush()))
        #expect(server.requests("PUT /api/essays/\(EssayFixture.id)/body").isEmpty)
        #expect(!essayDraftExists(drafts))
        #expect(!(await session.delete()), "второй раз удалять нечего")
        #expect(server.requests(deletePath).count == 1)
    }

    @Test("удалить: эссе уже нет на сервере (404) — тоже удалено; оценённое эссе — с окном")
    func deleteMissing() async {
        server.on(deletePath, .json(404, Fixture.error("not_found")))
        let session = EssaySession(
            essay: EssayFixture.essay(evaluation: EssayFixture.evaluation()), essays: essayModel(server))
        #expect(session.canDelete)
        #expect(!session.deletesWithoutAsking)
        #expect(await session.delete())
        #expect(session.deleted)
        #expect(session.deleteProblem == nil)
    }

    @Test(
        "удалить не вышло — причина своя, эссе и текст на месте, повтор удаляет",
        arguments: [
            (StubServer.Reply.failure(.notConnectedToInternet), EssayDeleteProblem.offline, false),
            (.json(409, Fixture.error("essay_evaluation_pending")), .evaluating, false),
            (.json(409, Fixture.error("essay_read_only")), .failed, false),
            (.json(500, Fixture.error("internal")), .failed, true),
        ])
    func deleteFailures(reply: StubServer.Reply, problem: EssayDeleteProblem, reported: Bool) async throws {
        let drafts = temporaryEssayDrafts()
        let reports = Reports()
        let essays = essayModel(server, drafts: drafts, reports: reports)
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        await essays.load()
        server.on("PUT /api/essays/\(EssayFixture.id)/body", .status(204))
        server.on(deletePath, reply)
        let session = EssaySession(essay: EssayFixture.essay(body: "Server text"), essays: essays)
        session.body = "Device text"
        await eventually { essayDraftExists(drafts) }
        #expect(!(await session.delete()))
        #expect(session.deleteProblem == problem)
        #expect(!session.deleted && !session.deleting)
        #expect(session.phase == .writing)
        #expect(essays.items == EssayFixture.summaries)
        #expect(try await drafts.load(EssayFixture.id)?.body == "Device text")
        #expect(reports.messages.contains { $0.hasPrefix("essay-delete failed") } == reported)
        // Отказ не мешает писать дальше: правка уходит на устройство и на сервер, как раньше.
        session.body = "Device text, still here"
        #expect(await session.flush())
        server.on(deletePath, .status(204))
        #expect(await session.delete())
        #expect(session.deleteProblem == nil)
        #expect(!essayDraftExists(drafts))
    }

    @Test("удалить: сессия кончилась (401) — на вход, без строки отказа; после выхода ответ ничего не трогает")
    func deleteUnauthorizedAndRetired() async throws {
        var signedOut = 0
        let drafts = temporaryEssayDrafts()
        server.on(deletePath, .json(401, Fixture.error("unauthorized")))
        let essays = essayModel(server, drafts: drafts, unauthorized: { signedOut += 1 })
        let session = EssaySession(essay: EssayFixture.essay(), essays: essays)
        #expect(!(await session.delete()))
        #expect(signedOut == 1)
        #expect(session.deleteProblem == nil)

        let gate = StubServer.Gate()
        server.on(deletePath, .gated(gate, 204, ""))
        try await drafts.save(EssayFixture.id, .init(body: "Kept", savedAt: EssayFixture.started))
        let deleting = Task { await session.delete() }
        await eventually { session.deleting }
        essays.retire(keepingDrafts: true)
        gate.open()
        #expect(!(await deleting.value))
        #expect(!session.deleted)
        #expect(essayDraftExists(drafts), "выход сам решает, что стереть")

        let failing = EssaySession(essay: EssayFixture.essay(), essays: essayModel(server))
        let failGate = StubServer.Gate()
        server.on(deletePath, .gated(failGate, 500, Fixture.error("internal")))
        let failed = Task { await failing.delete() }
        await eventually { failing.deleting }
        failing.essays.retire()
        failGate.open()
        #expect(!(await failed.value))
        #expect(failing.deleteProblem == nil)
    }

    @Test(
        "удалить: 404 не с кодом not_found (страница прокси, чужой ответ) — не «уже удалено», эссе и текст на месте",
        arguments: [StubServer.Reply.json(404, Fixture.error("http_404")), .status(404)])
    func deleteForeign404(reply: StubServer.Reply) async throws {
        let drafts = temporaryEssayDrafts()
        let essays = essayModel(server, drafts: drafts)
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        await essays.load()
        try await drafts.save(EssayFixture.id, .init(body: "Device text", savedAt: EssayFixture.started))
        server.on(deletePath, reply)
        let session = EssaySession(essay: EssayFixture.essay(body: "Server text"), essays: essays)
        #expect(!(await session.delete()))
        #expect(!session.deleted)
        #expect(session.deleteProblem == .failed)
        #expect(essays.items == EssayFixture.summaries)
        #expect(try await drafts.load(EssayFixture.id)?.body == "Device text")
    }

    @Test("отказ удаления уходит, когда стал неправдой: правка текста, отправка на оценку, правка абзаца")
    func deleteProblemClearsOnAction() async {
        server.on(deletePath, .json(500, Fixture.error("internal")))
        let session = EssaySession(
            essay: EssayFixture.essay(body: "Server text"),
            essays: essayModel(server, sleep: { _ in try await Task.sleep(for: .seconds(60)) }))
        #expect(!(await session.delete()))
        #expect(session.deleteProblem == .failed)
        session.body = "Server text, edited"
        #expect(session.deleteProblem == nil, "человек пишет дальше — отказ удаления уже не о том")
        #expect(!(await session.delete()))
        #expect(session.deleteProblem == .failed)
        await session.submit()
        #expect(session.problem == .tooShort)
        #expect(session.deleteProblem == nil, "отправка на оценку — под шапкой больше не висит отказ удаления")

        server.on(deletePath, .json(409, Fixture.error("essay_evaluation_pending")))
        let review = EssaySession(
            essay: EssayFixture.essay(evaluation: EssayFixture.evaluation()), essays: essayModel(server))
        #expect(!(await review.delete()))
        #expect(review.deleteProblem == .evaluating)
        review.startRewrite()
        #expect(review.deleteProblem == nil)
        review.backToReview()
        #expect(review.deleteProblem == nil, "назад к советам — прежний отказ не возвращается")
    }

    @Test("отказ удаления уходит и с оценкой, пришедшей ожиданием")
    func deleteProblemClearsWhenScored() async {
        server.on(deletePath, .failure(.notConnectedToInternet))
        server.on(evaluatePath, .failure(.networkConnectionLost))
        server.on(
            essayPath, .json(200, ShellFixture.json(EssayFixture.essay(evaluation: EssayFixture.evaluation()))))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let session = EssaySession(essay: EssayFixture.essay(), essays: essayModel(server))
        #expect(!(await session.delete()))
        #expect(session.deleteProblem == .offline)
        await session.submit()
        #expect(session.phase == .review)
        #expect(session.deleteProblem == nil)
    }

    @Test("«Нет сети — удалить можно, когда сеть вернётся» уходит с возвратом сети или первым прошедшим запросом")
    func deleteOfflineClearsWhenOnline() async {
        let essays = essayModel(server, sleep: { _ in try await Task.sleep(for: .seconds(60)) })
        server.on(deletePath, .failure(.notConnectedToInternet))
        let session = EssaySession(essay: EssayFixture.essay(body: "Server text"), essays: essays)
        #expect(!(await session.delete()))
        #expect(session.deleteProblem == .offline)
        await session.networkReturned()
        #expect(session.deleteProblem == nil, "сеть вернулась — строка «нет сети» уже неправда")

        // Сеть по монитору была, а сервер не отвечал (прокси 502 — тоже «нет сети»): строку снимает ответ сервера.
        #expect(!(await session.delete()))
        #expect(session.deleteProblem == .offline)
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        await essays.load()
        #expect(session.deleteProblem == nil)

        // «Эссе сейчас оценивается» сеть не снимает: оценка от неё не кончится.
        server.on(deletePath, .json(409, Fixture.error("essay_evaluation_pending")))
        #expect(!(await session.delete()))
        await session.networkReturned()
        await essays.load()
        #expect(session.deleteProblem == .evaluating)
    }

    @Test("пока эссе удаляется, на оценку оно не уходит")
    func noSubmitWhileDeleting() async {
        let gate = StubServer.Gate()
        server.on(deletePath, .gated(gate, 204, ""))
        server.on(evaluatePath, .json(200, evaluated()))
        let session = EssaySession(essay: EssayFixture.essay(), essays: essayModel(server))
        let deleting = Task { await session.delete() }
        await eventually { session.deleting }
        await session.submit()
        #expect(session.phase == .writing)
        #expect(server.requests(evaluatePath).isEmpty)
        gate.open()
        #expect(await deleting.value)
    }

    @Test("сохранение ушло на сервер до удаления: после 204 удаления ничего не пишется ни на сервер, ни на устройство")
    func heldSaveDuringDelete() async throws {
        let bodyPath = "PUT /api/essays/\(EssayFixture.id)/body"
        let drafts = temporaryEssayDrafts()
        let essays = essayModel(server, drafts: drafts, sleep: { _ in try await Task.sleep(for: .seconds(60)) })
        let gate = StubServer.Gate()
        server.on(bodyPath, .gated(gate, 204, ""), .status(204))
        server.on(deletePath, .status(204))
        let session = EssaySession(essay: EssayFixture.essay(body: "Server text"), essays: essays)
        session.body = "Typed"
        let first = Task { await session.flush() }
        await eventually { server.requests(bodyPath).count == 1 }
        // Дописанное ждёт первое сохранение в очереди, а копия на устройстве уже записана.
        session.body = "Typed more"
        let second = Task { await session.flush() }
        await eventually { essayDraftBody(drafts) == "Typed more" }
        #expect(await session.delete())
        #expect(!essayDraftExists(drafts))
        gate.open()
        _ = await first.value
        #expect(!(await second.value), "очередь после удаления на сервер не идёт")
        #expect(server.requests(bodyPath).count == 1)
        #expect(!essayDraftExists(drafts))
        #expect(session.saveProblem == nil)
    }

    @Test("два окна с одним эссе (Mac, iPad): удалено в одном — второе больше ничего не пишет")
    func deleteInAnotherWindow() async throws {
        let bodyPath = "PUT /api/essays/\(EssayFixture.id)/body"
        let drafts = temporaryEssayDrafts()
        let essays = essayModel(server, drafts: drafts, sleep: { _ in try await Task.sleep(for: .seconds(60)) })
        EssayFixture.stub(server, essay: EssayFixture.essay(body: "Server text"))
        server.on(bodyPath, .status(204))
        server.on(deletePath, .status(204))
        let first = EssaySession(id: EssayFixture.id, essays: essays)
        let second = EssaySession(id: EssayFixture.id, essays: essays)
        await first.load()
        await second.load()
        // Во втором окне набрано, а пауза автосохранения ещё идёт.
        second.body = "Typed in the second window"
        #expect(await first.delete())
        #expect(second.deleted, "второе окно знает об удалении и закрывается")
        #expect(!second.canDelete)
        second.body = "Typed after the delete"
        #expect(second.body == "Typed in the second window")
        #expect(!(await second.flush()))
        #expect(server.requests(bodyPath).isEmpty)
        #expect(!essayDraftExists(drafts))
        #expect(server.requests(deletePath).count == 1)
    }

    @Test("эссе удалили в одном окне — экран того же эссе в другом окне закрывается, экран другого эссе — нет")
    func otherWindowCloses() async throws {
        let app = AppModel(
            config: server.config(), tokens: MemoryTokenStore(), cache: temporaryCache(), network: NetworkMonitor(),
            session: server.session)
        let essays = essayModel(server, sleep: { _ in try await Task.sleep(for: .seconds(60)) })
        server.on(deletePath, .status(204))
        let first = EssaySession(essay: EssayFixture.essay(body: "Server text"), essays: essays)
        let second = EssaySession(essay: EssayFixture.essay(body: "Server text"), essays: essays)
        let otherID = "0b6c2a43-9d1e-4f7a-8b35-2c4e6d8f0a17"
        var otherEssay = EssayFixture.essay(body: "Another essay")
        otherEssay.id = otherID
        let other = EssaySession(essay: otherEssay, essays: essays)
        let sameWindow = EssayScreenProbe(session: second, app: app)
        let otherWindow = EssayScreenProbe(session: other, app: app)
        defer {
            sameWindow.close()
            otherWindow.close()
        }
        #expect(sameWindow.closes == 0)
        #expect(await first.delete())
        await eventually {
            sameWindow.update()
            otherWindow.update()
            return sameWindow.closes == 1
        }
        otherWindow.update()
        #expect(otherWindow.closes == 0)
    }

    @Test("кнопка «Удалить эссе» — только у эссе тренировки на письме и оценке; пустой черновик — без окна")
    func deleteAvailability() async {
        let empty = EssaySession(essay: EssayFixture.essay(body: ""), essays: essayModel(server))
        #expect(empty.canDelete)
        #expect(empty.deletesWithoutAsking, "пусто и на сервере, и на устройстве")
        empty.body = "  \n "
        #expect(empty.deletesWithoutAsking, "пробелы — не текст")
        empty.body = "A word"
        #expect(!empty.deletesWithoutAsking)

        let mock = EssaySession(essay: EssayFixture.essay(kind: .mock), essays: essayModel(server))
        #expect(!mock.canDelete, "эссе пробника принадлежит попытке")
        #expect(!(await mock.delete()))

        let loading = EssaySession(id: EssayFixture.id, essays: essayModel(server))
        #expect(!loading.canDelete)

        let review = EssaySession(
            essay: EssayFixture.essay(evaluation: EssayFixture.evaluation()), essays: essayModel(server))
        #expect(review.canDelete)
        review.startRewrite()
        #expect(!review.canDelete, "на правке абзаца кнопки нет")

        let gate = StubServer.Gate()
        server.on(evaluatePath, .gated(gate, 200, evaluated()))
        server.on("GET /api/essays", .json(200, EssayFixture.listJSON()))
        let sending = EssaySession(essay: EssayFixture.essay(), essays: essayModel(server))
        let submit = Task { await sending.submit() }
        await eventually { sending.phase == .evaluating }
        #expect(!sending.canDelete, "во время отправки на оценку удалять нельзя")
        #expect(!(await sending.delete()))
        gate.open()
        await submit.value
        #expect(server.requests(deletePath).isEmpty)
    }
}
