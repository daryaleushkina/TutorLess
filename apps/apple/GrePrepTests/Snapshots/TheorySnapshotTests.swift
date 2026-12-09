import GPAPI
import SwiftUI
import Testing

@testable import GrePrep

/// Теория по темам (R18): страница, схема, мини-проверка, «нет сети», строка темы в разборе и «Что повторить».
/// Эталоны — новые, в __Snapshots__/TheorySnapshotTests; прежние снимки тренировки без статьи не меняются.
extension ScreenSnapshotTests {
    private func theoryTrainings(_ articles: [TheoryArticle], store: TrainingStore = temporaryTrainingStore()) async
        -> TrainingModel
    {
        for article in articles {
            server.on("GET /api/theory/\(article.topicId)", .json(200, TheoryFixture.json(article)))
        }
        let trainings = TrainingModel(store: store, report: { _, _ in }, unauthorized: {})
        trainings.connect(
            api: API(config: server.config(), session: server.session, tokens: MemoryTokenStore("t")), ownerID: "person"
        )
        for article in articles { _ = await trainings.fetchTheory(article.topicId) }
        return trainings
    }

    private func theoryPage(_ model: TheoryModel, app: AppModel) -> some View {
        NavigationStack { TheoryView(model: model) }.environment(app)
    }

    @Test("теория: статья с таблицей, EN, крупный текст и низ страницы")
    func theoryArticle() async throws {
        let app = try signedInApp()
        let article = TheoryFixture.article("contrast-signals")
        let model = TheoryModel(topicID: article.topicId, trainings: await theoryTrainings([article]))
        await model.load()
        await assertScreens(theoryPage(model, app: app), named: "theory")
        await assertScreens(
            theoryPage(model, app: app).environment(\.textScale, GPType.textScaleLarge), named: "theory-larger",
            devices: [.phone])
        await assertScreens(
            theoryPage(model, app: app), named: "theory-bottom", devices: [.phone], presentation: .homeBottom)
        model.english = true
        await assertScreens(theoryPage(model, app: app), named: "theory-en", devices: [.phone], themes: [.light])
    }

    @Test("теория: схема по классам темы и мини-проверка с разбором")
    func theoryDiagramAndCheck() async throws {
        let app = try signedInApp()
        var article = TheoryFixture.article("geometry")
        let blocks = article.sections[0].blocks
        article.sections[0].blocks = blocks.filter { $0.kind == "diagram" || $0.kind == "check" }
        let model = TheoryModel(topicID: article.topicId, trainings: await theoryTrainings([article]))
        await model.load()
        await assertScreens(theoryPage(model, app: app), named: "theory-diagram")
        let question = try #require(article.sections[0].blocks.first { $0.kind == "check" }?.question)
        let check = model.check(question)
        check.select("C")
        check.check()
        check.whyNotOpen = true
        await assertScreens(
            theoryPage(model, app: app), named: "theory-check", devices: [.phone, .pad], presentation: .homeBottom)
    }

    @Test("теория: три колонки на телефоне складываются, битая схема — описанием, загрузка")
    func theoryFallbacks() async throws {
        let app = try signedInApp()
        typealias Text = Components.Schemas.LocalizedText
        func cell(_ ru: String, _ en: String) -> Text { Text(ru: ru, en: en) }
        var article = TheoryFixture.article("contrast-signals")
        let question = TrainingFixture.sample(.sentenceEquivalence)
        article.sections[0].blocks = [
            TheoryBlock(
                kind: "table",
                head: [cell("Сигнал", "Signal"), cell("Что делает", "What it does"), cell("Пример", "Example")],
                rows: [
                    .init(cells: [
                        cell("*although*", "although"), cell("уступка", "concession"),
                        cell("*Although* it rained…", "Although it rained…"),
                    ]),
                    .init(cells: [
                        cell("*yet*", "yet"), cell("поворот", "turn"), cell("…, *yet* it held.", "…, yet it held."),
                    ]),
                ]),
            TheoryBlock(
                kind: "diagram", svg: "<svg viewBox=\"0 0 10\">",
                alt: cell("Две стрелки: подсказка и её противоположность.", "Two arrows: a clue and its opposite.")),
            // Вид из будущей версии договора: пропускается, остальное на месте.
            TheoryBlock(kind: "video", text: cell("Видео", "Video")),
            TheoryBlock(kind: "check", question: question),
        ]
        let model = TheoryModel(topicID: article.topicId, trainings: await theoryTrainings([article]))
        await model.load()
        model.check(question).select(question.answer[0])
        await assertScreens(theoryPage(model, app: app), named: "theory-fallbacks", devices: [.phone])

        let gate = StubServer.Gate()
        server.on("GET /api/theory/geometry", .gated(gate, 404, Fixture.error("not_found")))
        let loading = TheoryModel(topicID: "geometry", trainings: await theoryTrainings([]))
        await assertScreens(theoryPage(loading, app: app), named: "theory-loading", devices: [.phone], themes: [.light])
        gate.open()
    }

    @Test("теория: без сети и не на устройстве — честное «нет сети»")
    func theoryOffline() async throws {
        let app = try signedInApp()
        server.on("GET /api/theory/geometry", .failure(.notConnectedToInternet))
        let trainings = await theoryTrainings([])
        let model = TheoryModel(topicID: "geometry", trainings: trainings)
        await model.load()
        await assertScreens(theoryPage(model, app: app), named: "theory-offline", devices: [.phone])
    }

    @Test("теория: копия без сети — тихая строка «Нет сети» под заголовком")
    func theoryOfflineCopy() async throws {
        let app = try signedInApp()
        let article = TheoryFixture.article("geometry")
        let trainings = await theoryTrainings([article])
        server.on("GET /api/theory/geometry", .failure(.notConnectedToInternet))
        let model = TheoryModel(topicID: article.topicId, trainings: trainings)
        await model.load()
        #expect(model.offlineCopy)
        await assertScreens(theoryPage(model, app: app), named: "theory-offline-copy", devices: [.phone])
    }

    @Test("схема во весь экран: лист с кнопкой «Закрыть», схема на весь лист, подпись по центру")
    func theoryDiagramViewer() async throws {
        let article = TheoryFixture.article("geometry")
        let block = try #require(article.sections.flatMap(\.blocks).first { $0.kind == "diagram" })
        let diagram = try #require(block.svg.flatMap(TheoryDiagram.parse))
        let item = TheoryDiagramItem(
            id: "geometry", diagram: diagram, alt: block.alt?.ru ?? "", caption: block.caption?.ru, english: false,
            section: StudySection(article.section))
        await assertScreens(TheoryDiagramSheet(item: item), named: "theory-viewer")
    }

    private func theorySession(_ question: Question, store: TrainingStore = temporaryTrainingStore()) async throws
        -> SessionModel
    {
        var t = TrainingFixture.stored()
        t.session.items = (0..<3).map { .init(position: $0, question: question) }
        t.session.questionTypes = [question.questionType]
        t.session.section = question.section
        try store.saveOwner("person")
        try store.save(t)
        server.on("POST /api/trainings/\(t.id)/answers", .failure(.notConnectedToInternet))
        // Минуты строки темы приходят с заданием; статья не загружается.
        let trainings = await theoryTrainings([], store: store)
        await eventually { trainings.trainings[t.id] != nil }
        return SessionModel(id: t.id, trainings: trainings)
    }

    @Test("разбор: строка темы со статьёй — последней, с минутами чтения")
    func theoryLinkInExplanation() async throws {
        var q = TrainingFixture.sample(.textCompletion)
        q.hasTheory = true
        q.theoryMinutes = 2
        let model = try await theorySession(q)
        // Верный ответ — короткий разбор: строка темы видна на экране iPhone без прокрутки.
        model.select("A")
        model.check()
        let view = NavigationStack { TrainingSessionView(model: model, keyboardAvailable: Self.snapshotHasKeyboard) }
        await assertScreens(view, named: "training-explanation-theory")
    }

    @Test("итог: «Что повторить» ведёт на теорию темы")
    func theoryLinkInSummary() async throws {
        var q = TrainingFixture.sample(.textCompletion)
        q.hasTheory = true
        q.theoryMinutes = 2
        let model = try await theorySession(q)
        model.select("A")
        model.check()
        model.next()
        model.select("C")
        model.check()
        model.next()
        model.dontKnow()
        model.next()
        let view = NavigationStack { TrainingSessionView(model: model, keyboardAvailable: Self.snapshotHasKeyboard) }
        await assertScreens(view, named: "training-summary-theory")
    }
}
