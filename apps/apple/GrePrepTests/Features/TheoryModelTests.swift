import Foundation
import GPAPI
import Testing

@testable import GrePrep

@MainActor
@Suite("Теория по темам: загрузка, офлайн и мини-проверка")
struct TheoryModelTests {
    let server = StubServer()

    private func trainings(
        store: TrainingStore = temporaryTrainingStore(), owner: String = "person", reports: Reports = Reports()
    ) -> TrainingModel {
        let trainings = TrainingModel(store: store, report: { message, _ in reports.add(message) }, unauthorized: {})
        trainings.connect(
            api: API(config: server.config(), session: server.session, tokens: MemoryTokenStore("t")), ownerID: owner)
        return trainings
    }

    private var contrast: TheoryArticle { TheoryFixture.article("contrast-signals") }

    /// Лежит ли на диске копия темы. Запись и удаление идут в фоне: чтение, упавшее посреди записи, — «ещё не
    /// известно» (nil), и `eventually` спросит снова, а не примет сбой чтения за ответ.
    private func saved(_ store: TrainingStore, _ topic: String) -> Bool? {
        do { return try store.theory(topicID: topic, ownerID: "person") != nil } catch { return nil }
    }

    @Test("статья приходит, запрос несёт возможности клиента, минуты остаются для строки темы")
    func loads() async throws {
        server.on("GET /api/theory/contrast-signals", .json(200, TheoryFixture.json(contrast)))
        let trainings = trainings()
        let model = TheoryModel(topicID: "contrast-signals", trainings: trainings)
        guard case .loading = model.content else {
            Issue.record("до ответа — загрузка")
            return
        }
        await model.load()
        #expect(model.article == contrast)
        #expect(trainings.theoryArticles["contrast-signals"] == contrast)
        let request = try #require(server.requests("GET /api/theory/contrast-signals").first)
        let capabilities = request.headers.first { $0.key.lowercased() == "x-training-capabilities" }?.value
        #expect(capabilities == API.capabilities)
        #expect(model.practice == BuilderPrefill(section: .verbal, topicID: "contrast-signals"))
        // Новое открытие — снова с сервера: копия в памяти не подменяет ответ (статью могли снять).
        let again = TheoryModel(topicID: "contrast-signals", trainings: trainings)
        guard case .loading = again.content else {
            Issue.record("копия из памяти не показывается до ответа сервера")
            return
        }
        await again.load()
        #expect(again.article == contrast)
        #expect(server.requests("GET /api/theory/contrast-signals").count == 2)
    }

    @Test("два открытия одной темы ждут один запрос")
    func concurrentOpensShareRequest() async {
        let gate = StubServer.Gate()
        server.on("GET /api/theory/contrast-signals", .gated(gate, 200, TheoryFixture.json(contrast)))
        let trainings = trainings()
        let first = Task { await trainings.fetchTheory("contrast-signals") }
        await eventually { server.requests("GET /api/theory/contrast-signals").count == 1 }
        let second = Task { await trainings.fetchTheory("contrast-signals") }
        gate.open()
        #expect((try? await first.value.get()) == contrast)
        #expect((try? await second.value.get()) == contrast)
        #expect(server.requests("GET /api/theory/contrast-signals").count == 1)
        #expect(trainings.theoryArticles["contrast-signals"] == contrast)
    }

    @Test("404 — статьи нет; сбой сервера — ошибка с повтором и отчётом")
    func failures() async {
        server.on("GET /api/theory/cause-effect", .json(404, Fixture.error("not_found")))
        let reports = Reports()
        let trainings = trainings(reports: reports)
        let missing = TheoryModel(topicID: "cause-effect", trainings: trainings)
        await missing.load()
        guard case .unavailable(.missing) = missing.content else {
            Issue.record("404 — «статьи нет»: \(missing.content)")
            return
        }
        server.on("GET /api/theory/geometry", .json(500, Fixture.error("internal")))
        let broken = TheoryModel(topicID: "geometry", trainings: trainings)
        await broken.load()
        guard case .unavailable(.failed) = broken.content else {
            Issue.record("500 — ошибка: \(broken.content)")
            return
        }
        #expect(reports.messages.contains { $0.hasPrefix("training theory:") })
        // Повтор после сбоя идёт на сервер заново и показывает статью.
        server.on("GET /api/theory/geometry", .json(200, TheoryFixture.json(TheoryFixture.article("geometry"))))
        await broken.load()
        #expect(broken.article?.topicId == "geometry")
    }

    @Test("без сети открывается последняя открытая статья, другая — честное «нет сети»")
    func offlineReadsLastOpened() async throws {
        let store = temporaryTrainingStore()
        server.on("GET /api/theory/contrast-signals", .json(200, TheoryFixture.json(contrast)))
        let online = trainings(store: store)
        _ = try await online.openTheory("contrast-signals")
        await eventually { saved(store, "contrast-signals") == true }

        server.on("GET /api/theory/contrast-signals", .failure(.notConnectedToInternet))
        server.on("GET /api/theory/geometry", .failure(.notConnectedToInternet))
        let offline = trainings(store: store)
        let model = TheoryModel(topicID: "contrast-signals", trainings: offline)
        await model.load()
        #expect(model.article == contrast)
        let other = TheoryModel(topicID: "geometry", trainings: offline)
        await other.load()
        guard case .unavailable(.offline) = other.content else {
            Issue.record("другая статья без сети — «нет сети»: \(other.content)")
            return
        }
        // Чужой аккаунт на том же устройстве сохранённую статью не видит.
        #expect(try store.theory(topicID: "contrast-signals", ownerID: "someone") == nil)
    }

    @Test("без сети в том же входе — копия из памяти; сеть вернулась — снова с сервера")
    func offlineUsesMemoryCopy() async throws {
        server.on(
            "GET /api/theory/contrast-signals", .json(200, TheoryFixture.json(contrast)),
            .failure(.notConnectedToInternet), .json(200, TheoryFixture.json(contrast)))
        let trainings = trainings()
        _ = try await trainings.openTheory("contrast-signals")
        let page = TheoryModel(topicID: "contrast-signals", trainings: trainings)
        await page.load()
        #expect(page.article == contrast)
        let online = TheoryModel(topicID: "contrast-signals", trainings: trainings)
        await online.load()
        #expect(online.article == contrast)
        #expect(server.requests("GET /api/theory/contrast-signals").count == 3)
    }

    @Test("404 и 403 стирают копию — из памяти и с диска — и закрывают уже открытую страницу", arguments: [404, 403])
    func goneArticleIsForgotten(status: Int) async throws {
        let store = temporaryTrainingStore()
        let reports = Reports()
        server.on(
            "GET /api/theory/contrast-signals", .json(200, TheoryFixture.json(contrast)),
            .json(status, Fixture.error(status == 404 ? "not_found" : "forbidden")))
        let trainings = trainings(store: store, reports: reports)
        let page = TheoryModel(topicID: "contrast-signals", trainings: trainings)
        await page.load()
        #expect(page.article == contrast)
        await eventually { saved(store, "contrast-signals") == true }
        await page.load()
        switch page.content {
        case .unavailable(.missing) where status == 404, .unavailable(.failed) where status == 403: break
        default: Issue.record("\(status) — страница закрыта: \(page.content)")
        }
        #expect(trainings.theoryArticles["contrast-signals"] == nil)
        await eventually { saved(store, "contrast-signals") == false }
        // Без сети снятая статья не возвращается ни из памяти, ни с диска.
        server.on("GET /api/theory/contrast-signals", .failure(.notConnectedToInternet))
        let offline = TheoryModel(topicID: "contrast-signals", trainings: trainings)
        await offline.load()
        guard case .unavailable(.offline) = offline.content else {
            Issue.record("снятая статья без сети — «нет сети»: \(offline.content)")
            return
        }
        // 4xx — не сбой приложения: в отчёт не попадает.
        #expect(!reports.messages.contains { $0.hasPrefix("training theory:") })
    }

    @Test("403 — прав нет на весь аккаунт: копия другой темы без сети не открывается ни из памяти, ни с диска")
    func forbiddenForgetsEveryTopic() async throws {
        let store = temporaryTrainingStore()
        let geometry = TheoryFixture.article("geometry")
        server.on(
            "GET /api/theory/geometry", .json(200, TheoryFixture.json(geometry)), .failure(.notConnectedToInternet))
        server.on("GET /api/theory/contrast-signals", .json(403, Fixture.error("forbidden")))
        let trainings = trainings(store: store)
        let open = TheoryModel(topicID: "geometry", trainings: trainings)
        await open.load()
        #expect(open.article == geometry)
        await eventually { saved(store, "geometry") == true }
        // Сервер отказывает по роли (`trainee`), а не по статье: отказ на одной теме значит — прав нет ни на одну.
        let denied = TheoryModel(topicID: "contrast-signals", trainings: trainings)
        await denied.load()
        guard case .unavailable(.failed) = denied.content else {
            Issue.record("403 — «не получилось загрузить»: \(denied.content)")
            return
        }
        #expect(trainings.theoryArticles.isEmpty)
        // Сразу без сети — без ожидания: чтение с диска идёт после уже поставленного удаления.
        let offline = TheoryModel(topicID: "geometry", trainings: trainings)
        await offline.load()
        guard case .unavailable(.offline) = offline.content else {
            Issue.record("статья другой темы после 403 без сети — «нет сети»: \(offline.content)")
            return
        }
        #expect(try store.theory(topicID: "geometry", ownerID: "person") == nil)
        // И в следующем входе того же человека копии нет.
        let next = TheoryModel(topicID: "geometry", trainings: self.trainings(store: store))
        await next.load()
        guard case .unavailable(.offline) = next.content else {
            Issue.record("после 403 копии нет и в новом входе: \(next.content)")
            return
        }
    }

    @Test("401, затем вход другого человека: без сети копия прежнего не открывается")
    func expiredSessionThenOtherAccount() async throws {
        let store = temporaryTrainingStore()
        server.on(
            "GET /api/theory/contrast-signals", .json(200, TheoryFixture.json(contrast)),
            .json(401, Fixture.error("unauthorized")), .failure(.notConnectedToInternet))
        let trainings = trainings(store: store)
        // Как AppModel: истёкшая сессия выходит без стирания данных (`disconnect(clear: false)`).
        trainings.onUnauthorized = { [weak trainings] in trainings?.disconnect(clear: false) }
        let page = TheoryModel(topicID: "contrast-signals", trainings: trainings)
        await page.load()
        #expect(page.article == contrast)
        await eventually { saved(store, "contrast-signals") == true }
        await #expect(throws: APIFailure.self) { try await trainings.openTheory("contrast-signals") }
        #expect(trainings.theoryArticles.isEmpty)
        // 401 файл оставляет: тот же человек, войдя снова, прочтёт статью без сети.
        #expect(try store.theory(topicID: "contrast-signals", ownerID: "person") == contrast)
        trainings.connect(
            api: API(config: server.config(), session: server.session, tokens: MemoryTokenStore("t2")),
            ownerID: "someone")
        let other = TheoryModel(topicID: "contrast-signals", trainings: trainings)
        await other.load()
        guard case .unavailable(.offline) = other.content else {
            Issue.record("копия прежнего человека не показывается новому: \(other.content)")
            return
        }
        // Вход другого человека стёр файл вместе с тренировками.
        #expect(!FileManager.default.fileExists(atPath: store.directory.appending(path: "theory.json").path))
    }

    @Test("503 от прокси — как «нет сети»: открывается копия из памяти и с диска, без копии — «Нет сети»")
    func proxyUnavailableOpensCopy() async throws {
        let store = temporaryTrainingStore()
        let reports = Reports()
        server.on("GET /api/theory/contrast-signals", .json(200, TheoryFixture.json(contrast)), .status(503))
        server.on("GET /api/theory/geometry", .status(503))
        let trainings = trainings(store: store, reports: reports)
        _ = try await trainings.openTheory("contrast-signals")
        await eventually { saved(store, "contrast-signals") == true }
        let memory = TheoryModel(topicID: "contrast-signals", trainings: trainings)
        await memory.load()
        #expect(memory.article == contrast)
        let disk = TheoryModel(topicID: "contrast-signals", trainings: self.trainings(store: store, reports: reports))
        await disk.load()
        #expect(disk.article == contrast)
        let missing = TheoryModel(topicID: "geometry", trainings: trainings)
        await missing.load()
        guard case .unavailable(.offline) = missing.content else {
            Issue.record("503 прокси без копии — «нет сети», а не сбой: \(missing.content)")
            return
        }
        // Сервер недоступен — не ошибка приложения: в отчёт не попадает.
        #expect(!reports.messages.contains { $0.hasPrefix("training theory:") })
    }

    @Test("возврат на страницу (из «Потренировать») перезапрашивает статью: сбой сети её оставляет копией")
    func appearRechecksOnReturn() async {
        server.on(
            "GET /api/theory/contrast-signals", .json(200, TheoryFixture.json(contrast)),
            .failure(.notConnectedToInternet), .json(500, Fixture.error("internal")))
        server.on("GET /api/theory/geometry", .failure(.notConnectedToInternet))
        let trainings = trainings()
        let page = TheoryModel(topicID: "contrast-signals", trainings: trainings)
        await page.appear()
        #expect(page.article == contrast && !page.offlineCopy)
        // Сеть пропала, пока человек был в конструкторе: статья остаётся, но уже как копия без сверки.
        await page.appear()
        #expect(server.requests("GET /api/theory/contrast-signals").count == 2)
        #expect(page.article == contrast && page.offlineCopy)
        // Сервер ответил, но сбоем: статья остаётся, строки «нет сети» нет — сеть есть.
        await page.appear()
        #expect(server.requests("GET /api/theory/contrast-signals").count == 3)
        #expect(page.article == contrast && !page.offlineCopy)
        // Ошибку появление тоже повторяет: страница под конструктором могла остаться с «Нет сети».
        let offline = TheoryModel(topicID: "geometry", trainings: trainings)
        await offline.appear()
        await offline.appear()
        #expect(server.requests("GET /api/theory/geometry").count == 2)
        // Пока идёт повторный запрос возврата, «Нет сети» не сменяется загрузкой (как на вебе).
        let gate = StubServer.Gate()
        server.on("GET /api/theory/geometry", .gated(gate, 404, Fixture.error("not_found")))
        let pending = Task { await offline.appear() }
        await eventually { server.requests("GET /api/theory/geometry").count == 3 }
        guard case .unavailable(.offline) = offline.content else {
            Issue.record("на время запроса возврата — прежнее «Нет сети»: \(offline.content)")
            return
        }
        gate.open()
        await pending.value
        guard case .unavailable(.missing) = offline.content else {
            Issue.record("ответ возврата меняет страницу: \(offline.content)")
            return
        }
    }

    @Test("страница ниже в стеке пережила 403 на другой теме — при возврате она закрывается")
    func returnAfterForbiddenElsewhere() async {
        let geometry = TheoryFixture.article("geometry")
        server.on(
            "GET /api/theory/geometry", .json(200, TheoryFixture.json(geometry)),
            .json(403, Fixture.error("forbidden")))
        server.on("GET /api/theory/contrast-signals", .json(403, Fixture.error("forbidden")))
        let trainings = trainings()
        let page = TheoryModel(topicID: "geometry", trainings: trainings)
        await page.appear()
        #expect(page.article == geometry)
        // Пока страница под другим экраном, роль аккаунта сняли: отказ пришёл на другую тему.
        _ = await trainings.fetchTheory("contrast-signals")
        #expect(trainings.theoryArticles.isEmpty)
        await page.appear()
        guard case .unavailable(.failed) = page.content else {
            Issue.record("после 403 статья не держится на странице: \(page.content)")
            return
        }
    }

    @Test("после 403 на другой теме возврат без сети — «Нет сети», а не статья: копий больше нет нигде")
    func returnOfflineAfterForbiddenElsewhere() async {
        let geometry = TheoryFixture.article("geometry")
        server.on(
            "GET /api/theory/geometry", .json(200, TheoryFixture.json(geometry)), .failure(.notConnectedToInternet))
        server.on("GET /api/theory/contrast-signals", .json(403, Fixture.error("forbidden")))
        let trainings = trainings()
        let page = TheoryModel(topicID: "geometry", trainings: trainings)
        await page.appear()
        #expect(page.article == geometry)
        _ = await trainings.fetchTheory("contrast-signals")
        await page.appear()
        guard case .unavailable(.offline) = page.content else {
            Issue.record("статья, которой больше нет ни в памяти, ни на диске, не держится: \(page.content)")
            return
        }
        #expect(!page.offlineCopy)
    }

    @Test("сеть вернулась, пока запрос висел, — после его обрыва статья сверяется ещё раз")
    func onlineDuringRequestIsNotLost() async throws {
        let store = temporaryTrainingStore()
        server.on("GET /api/theory/contrast-signals", .json(200, TheoryFixture.json(contrast)))
        _ = try await trainings(store: store).openTheory("contrast-signals")
        await eventually { saved(store, "contrast-signals") == true }
        let gate = StubServer.Gate()
        server.on(
            "GET /api/theory/contrast-signals", .gated(gate, 503, ""), .json(200, TheoryFixture.json(contrast)))
        let page = TheoryModel(topicID: "contrast-signals", trainings: trainings(store: store))
        let first = Task { await page.appear() }
        await eventually { server.requests("GET /api/theory/contrast-signals").count == 2 }
        // Первая загрузка ещё висит, а сеть уже вернулась: сигнал не должен потеряться.
        await page.online()
        gate.open()
        await first.value
        #expect(server.requests("GET /api/theory/contrast-signals").count == 3)
        #expect(page.article == contrast && !page.offlineCopy)
    }

    @Test("статью сняли или закрыли — схема во весь экран закрывается вместе с ней", arguments: [404, 403])
    func viewerClosesWithArticle(status: Int) async throws {
        let geometry = TheoryFixture.article("geometry")
        server.on(
            "GET /api/theory/geometry", .json(200, TheoryFixture.json(geometry)),
            .json(200, TheoryFixture.json(geometry)),
            .json(status, Fixture.error(status == 404 ? "not_found" : "forbidden")))
        let page = TheoryModel(topicID: "geometry", trainings: trainings())
        await page.appear()
        let svg = try #require(geometry.sections.flatMap(\.blocks).first { $0.kind == "diagram" }?.svg)
        page.viewer = TheoryDiagramItem(
            id: "geometry.0", diagram: try #require(page.diagram(svg)), alt: "", caption: nil, english: false,
            section: StudySection(geometry.section))
        // Статья подтвердилась — лист остаётся открытым.
        await page.appear()
        #expect(page.viewer != nil)
        await page.appear()
        #expect(page.viewer == nil)
    }

    @Test("копия без сети помечена; сеть вернулась — статья сверяется с сервером, снятая закрывается")
    func copyIsRecheckedWhenOnline() async throws {
        let store = temporaryTrainingStore()
        server.on("GET /api/theory/contrast-signals", .json(200, TheoryFixture.json(contrast)))
        _ = try await trainings(store: store).openTheory("contrast-signals")
        await eventually { saved(store, "contrast-signals") == true }

        server.on(
            "GET /api/theory/contrast-signals", .failure(.notConnectedToInternet),
            .json(200, TheoryFixture.json(contrast)), .failure(.notConnectedToInternet),
            .json(404, Fixture.error("not_found")))
        let page = TheoryModel(topicID: "contrast-signals", trainings: trainings(store: store))
        await page.appear()
        #expect(page.article == contrast && page.offlineCopy)
        // Сеть вернулась: копию сверяют с сервером, строка «нет сети» уходит.
        await page.online()
        #expect(server.requests("GET /api/theory/contrast-signals").count == 3)
        #expect(page.article == contrast && !page.offlineCopy)
        // Свежую статью возврат сети не перезапрашивает.
        await page.online()
        #expect(server.requests("GET /api/theory/contrast-signals").count == 3)
        // Снова копия, а пока сети не было, статью сняли: страница закрывается.
        await page.load()
        #expect(page.offlineCopy)
        await page.online()
        guard case .unavailable(.missing) = page.content else {
            Issue.record("снятая статья не держится копией: \(page.content)")
            return
        }
        #expect(!page.offlineCopy)
    }

    @Test("статья перезагрузилась с исправленным ключом — проверка новая; то же задание — та же проверка")
    func checkFollowsChangedQuestion() async throws {
        let section = try #require(contrast.sections.firstIndex { $0.blocks.contains { $0.kind == "check" } })
        let block = try #require(contrast.sections[section].blocks.firstIndex { $0.kind == "check" })
        let original = try #require(contrast.sections[section].blocks[block].question)
        var fixed = contrast
        var corrected = original
        corrected.answer = ["D"]
        corrected.explanation.solution = .init(ru: "Исправленный разбор.", en: "Corrected explanation.")
        fixed.sections[section].blocks[block].question = corrected
        server.on(
            "GET /api/theory/contrast-signals", .json(200, TheoryFixture.json(contrast)),
            .json(200, TheoryFixture.json(fixed)))
        let page = TheoryModel(topicID: "contrast-signals", trainings: trainings())
        await page.load()
        let first = page.check(original)
        first.select("B")
        first.check()
        #expect(page.check(original) === first)
        // Повторная загрузка («Повторить» после сбоя) принесла задание с тем же id, но новым ключом и разбором.
        await page.load()
        let reloaded = try #require(page.article?.sections[section].blocks[block].question)
        #expect(reloaded == corrected)
        let renewed = page.check(reloaded)
        #expect(renewed !== first)
        #expect(renewed.question == corrected && !renewed.checked && renewed.selection.isEmpty)
        #expect(page.check(reloaded) === renewed)
    }

    @Test("в хранилище: убирается только копия этой темы, нечитаемый файл — тоже")
    func storeRemovesOnlyThatTopic() throws {
        let store = temporaryTrainingStore()
        try store.saveOwner("person")
        try store.saveTheory(contrast, ownerID: "person")
        try store.removeTheory(topicID: "geometry")
        #expect(try store.theory(topicID: "contrast-signals", ownerID: "person") == contrast)
        try store.removeTheory(topicID: "contrast-signals")
        #expect(try store.theory(topicID: "contrast-signals", ownerID: "person") == nil)
        try store.removeTheory(topicID: "contrast-signals")
        try Data("{".utf8).write(to: store.directory.appending(path: "theory.json"))
        try store.removeTheory(topicID: "geometry")
        #expect(!FileManager.default.fileExists(atPath: store.directory.appending(path: "theory.json").path))
    }

    @Test("в хранилище: 403 убирает копию любой темы, без файла — без ошибки")
    func storeRemovesAnyTopic() throws {
        let store = temporaryTrainingStore()
        try store.saveOwner("person")
        try store.saveTheory(contrast, ownerID: "person")
        try store.removeTheory()
        #expect(try store.theory(topicID: "contrast-signals", ownerID: "person") == nil)
        try store.removeTheory()
    }

    @Test("выход стирает сохранённую статью вместе с тренировками, а память входа — сразу")
    func signOutForgets() async throws {
        let store = temporaryTrainingStore()
        server.on("GET /api/theory/contrast-signals", .json(200, TheoryFixture.json(contrast)))
        let trainings = trainings(store: store)
        _ = try await trainings.openTheory("contrast-signals")
        await eventually { saved(store, "contrast-signals") == true }
        trainings.disconnect(clear: true)
        #expect(trainings.theoryArticles.isEmpty)
        await eventually { saved(store, "contrast-signals") == false }
    }

    @Test("поздний ответ прежнего входа не попадает в память нового")
    func lateAnswerIsDropped() async {
        let gate = StubServer.Gate()
        server.on("GET /api/theory/contrast-signals", .gated(gate, 200, TheoryFixture.json(contrast)))
        let trainings = trainings()
        let request = Task { await trainings.fetchTheory("contrast-signals") }
        await eventually { !server.requests("GET /api/theory/contrast-signals").isEmpty }
        trainings.disconnect(clear: false)
        gate.open()
        let result = await request.value
        #expect(throws: APIFailure.cancelled) { try result.get() }
        #expect(trainings.theoryArticles.isEmpty)
    }

    @Test("мини-проверка: выбор, «Проверить» только с полным ответом, разбор на языке страницы")
    func check() throws {
        let page = TheoryModel(topicID: "contrast-signals", trainings: trainings())
        let block = try #require(contrast.sections[0].blocks.first { $0.kind == "check" })
        let question = try #require(block.question)
        let check = page.check(question)
        #expect(page.check(question) === check)
        #expect(!check.canCheck && !check.screen.revealed)
        check.check()
        #expect(!check.checked)
        check.select("C")
        check.select("A")
        #expect(check.selection == ["A"])
        check.whyNotOpen = true
        check.check()
        #expect(check.checked && check.screen.revealed && !check.whyNotOpen)
        #expect(check.screen.question == question && check.screen.training.session.mode == .practice)
        #expect(!AnswerFormat.isCorrect(question, check.screen.draft))
        // После проверки ответ не меняется: разбор описывает именно его.
        check.select("B")
        #expect(check.selection == ["A"])
        #expect(TrainingText.verdict(question, chosen: check.selection, english: false).hasPrefix("Неверно."))
        check.english = true
        #expect(page.english == true)
        page.english = false
        #expect(check.english == false)
    }

    @Test("мини-проверка подсказывает, что выбрать, — как веб и на языке статьи")
    func checkInstruction() throws {
        let page = TheoryModel(topicID: "contrast-signals", trainings: trainings())
        let pair = TrainingFixture.sample(.sentenceEquivalence)
        let blanks = TrainingFixture.sample(.textCompletion, blanks: 2)
        let one = TrainingFixture.sample(.quantitativeComparison)
        #expect(TheoryCheckModel.instruction(pair, english: false) == "Выберите два слова.")
        #expect(TheoryCheckModel.instruction(pair, english: true) == "Choose two words.")
        #expect(
            TheoryCheckModel.instruction(blanks, english: false) == "Выберите по одному слову для каждого пропуска.")
        #expect(TheoryCheckModel.instruction(one, english: true) == "Choose one answer.")
        let check = page.check(pair)
        check.select(pair.answer[0])
        #expect(!check.canCheck)
        check.select(pair.answer[1])
        check.check()
        #expect(AnswerFormat.isCorrect(pair, check.screen.draft))
    }

    @Test("схема разбирается один раз на страницу; битая — nil")
    func diagramCache() throws {
        let page = TheoryModel(topicID: "geometry", trainings: trainings())
        let svg = try #require(
            TheoryFixture.article("geometry").sections[0].blocks.first { $0.kind == "diagram" }?.svg)
        #expect(page.diagram(svg) != nil)
        #expect(page.diagram(svg) == page.diagram(svg))
        #expect(page.diagram("<svg>") == nil)
        #expect(page.diagram("<svg>") == nil)
    }

    @Test("незнакомый вид блока не ломает статью: она разбирается и открывается")
    func unknownBlockKindDecodes() async throws {
        let json = TheoryFixture.json(contrast).replacingOccurrences(
            of: #""kind":"traps""#, with: #""kind":"video","url":"https:\/\/example.com""#)
        #expect(json.contains(#""kind":"video""#))
        server.on("GET /api/theory/contrast-signals", .json(200, json))
        let page = TheoryModel(topicID: "contrast-signals", trainings: trainings())
        await page.load()
        let kinds = try #require(page.article).sections.flatMap(\.blocks).map(\.kind)
        #expect(kinds.contains("video") && !kinds.contains("traps"))
    }

    /// Сервер отдаёт мини-проверки только видов из X-Training-Capabilities; с вводом числа (3б-1) проверка с числом
    /// в статье по геометрии приходит и Apple — с полями ввода и ключом.
    @Test("проверки видов из возможностей клиента приходят, в том числе ввод числа")
    func checksFollowCapabilities() throws {
        let geometry = TheoryFixture.article("geometry")
        let checks = geometry.sections.flatMap(\.blocks).compactMap(\.question)
        #expect(checks.map(\.questionType) == [.quantitativeComparison, .numericEntry])
        let number = try #require(checks.last)
        #expect(number.numericEntry?.format == .number && number.numericAnswer?.number == "45")
        #expect(checks.allSatisfy { API.trainingTypes.contains($0.questionType) })
    }
}

@MainActor
@Suite("Теория: вход из итога и «Потренировать»")
struct TheoryEntryTests {
    let server = StubServer()

    @Test("«Что повторить» несёт признак статьи и минуты чтения от задания")
    func summaryKeepsTheoryFlag() {
        var q = TrainingFixture.sample(.textCompletion)
        q.hasTheory = true
        q.theoryMinutes = 3
        var t = TrainingFixture.stored(finished: true)
        t.session.items = [.init(position: 0, question: q)]
        t.answers = [:]
        #expect(TrainingRules.result(t).review.first?.hasTheory == true)
        #expect(TrainingRules.result(t).review.first?.theoryMinutes == 3)
        q.hasTheory = nil
        q.theoryMinutes = nil
        t.session.items = [.init(position: 0, question: q)]
        #expect(TrainingRules.result(t).review.first?.hasTheory == nil)
        #expect(TrainingRules.result(t).review.first?.theoryMinutes == nil)
    }

    private func builder(_ prefill: BuilderPrefill) -> BuilderModel {
        let trainings = TrainingModel(store: temporaryTrainingStore(), report: { _, _ in }, unauthorized: {})
        return BuilderModel(trainings: trainings, prefill: prefill, loadsOnInit: false)
    }

    @Test("«Потренировать»: «Практика» по одной теме в типе, где у неё больше заданий")
    func practicePrefill() {
        var options = TrainingFixture.options
        options.types[1].topics = [
            .init(
                id: "contrast", title: .init(ru: "Противопоставление", en: "Contrast"),
                available: .init(easy: 9, medium: 9, hard: 9))
        ]
        let model = builder(BuilderPrefill(section: .verbal, topicID: "contrast"))
        model.use(options)
        #expect(model.form.type == .sentenceEquivalence)
        #expect(model.form.topicIDs == ["contrast"] && model.form.mode == .practice && model.preset == nil)
        #expect(model.request?.topicIds == ["contrast"])
        // При равном числе заданий — первый тип каталога.
        options.types[1].topics[0].available = .init(easy: 5, medium: 7, hard: 2)
        let tie = builder(BuilderPrefill(section: .verbal, topicID: "contrast"))
        tie.use(options)
        #expect(tie.form.type == .textCompletion)
    }

    @Test("темы нет в каталоге — обычная форма раздела")
    func practiceUnknownTopic() {
        let model = builder(BuilderPrefill(section: .quant, topicID: "geometry"))
        model.use(TrainingFixture.options)
        #expect(model.form.section == .quant && model.form.topicIDs == nil)
        #expect(model.form.type == .quantitativeComparison)
    }
}
