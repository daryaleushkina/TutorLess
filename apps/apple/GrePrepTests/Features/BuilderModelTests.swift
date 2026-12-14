import Foundation
import GPAPI
import Testing

@testable import GrePrep

@MainActor
@Suite("Конструктор тренировки")
struct BuilderModelTests {
    let server = StubServer()
    func model(prefill: BuilderPrefill? = nil, loadsOnInit: Bool = false) -> BuilderModel {
        let trainings = TrainingModel(store: temporaryTrainingStore(), report: { _, _ in }, unauthorized: {})
        trainings.connect(
            api: API(config: server.config(), session: server.session, tokens: MemoryTokenStore("t")), ownerID: "person"
        )
        return BuilderModel(trainings: trainings, prefill: prefill, loadsOnInit: loadsOnInit)
    }

    @Test func loadsOptionsAtInitialization() async {
        server.on("GET /api/trainings/options", .json(200, TrainingFixture.json(TrainingFixture.options)))
        let model = model(loadsOnInit: true)
        await eventually { model.options != nil }
        #expect(server.requests("GET /api/trainings/options").count == 1)
        #expect(server.requests("GET /api/trainings/options").first?.query?.contains("exam=gre") == true)
    }

    @Test func reloadPreservesEditsAndRemovesMissingChoices() {
        let model = model()
        model.use(TrainingFixture.options)
        model.setCount("3")
        model.setMode(.check)
        model.setDifficulty(.hard)
        model.toggleTopic("contrast")
        let form = model.form
        model.use(TrainingFixture.options)
        #expect(model.form == form && model.preset == nil)
        var options = TrainingFixture.options
        options.types[0].topics.removeAll { $0.id == "clauses" }
        model.use(options)
        #expect(model.form.topicIDs == ["context"])
        #expect(model.form.countText == "3" && model.form.difficulty == .hard && model.form.mode == .check)
        options.types.removeAll { $0.questionType == .textCompletion }
        model.use(options)
        #expect(model.form.type == .sentenceEquivalence && model.form.topicIDs == nil)
        #expect(model.form.countText == "3" && model.form.mode == .check && model.form.difficulty == .hard)
    }

    @Test func presetReloadTracksKindRatherThanIndex() {
        let model = model()
        model.use(TrainingFixture.options)
        #expect(model.preset == 0)
        var options = TrainingFixture.options
        options.presets.reverse()
        model.use(options)
        #expect(model.preset == 1 && model.request == options.presets[1].request)
        options.presets.removeLast()
        model.use(options)
        #expect(model.preset == nil)
    }

    @Test func defaultLastAndKnownPresets() {
        let model = model()
        #expect(model.request == nil)
        model.setCount("7")
        model.use(TrainingFixture.options)
        #expect(model.preset == 0)
        #expect(model.request == TrainingFixture.options.presets[0].request)
        #expect(model.minutes(model.request!) == 15)
        var options = TrainingFixture.options
        options.presets.append(.init(kind: "unknown", request: options.presets[0].request))
        model.use(options)
        #expect(model.presets.count == 2)
    }

    @Test func selectedSingleTypePresetReflectsUpdatedRequest() {
        let model = model()
        var options = TrainingFixture.options
        model.use(options)
        #expect(model.preset == 0 && model.form.countText == "10" && model.form.mode == .practice)
        options.presets[0].request.count = 6
        options.presets[0].request.mode = .check
        options.presets[0].request.topicIds = ["context"]
        options.presets[0].request.difficulty = .medium
        model.use(options)
        #expect(model.form.countText == "6" && model.form.mode == .check)
        #expect(model.form.topicIDs == ["context"] && model.form.difficulty == .medium)
        #expect(model.request == options.presets[0].request)
    }

    @Test func prefillAndCustomFields() {
        let model = model(prefill: .init(section: .quant, type: .multipleChoice))
        model.use(TrainingFixture.options)
        #expect(model.preset == nil && model.form.type == .multipleChoice)
        #expect(model.request == nil)
        model.setType(.quantitativeComparison)
        model.setCount("x99x88")
        #expect(model.form.countText == "99" && model.request?.count == 12)
        model.setMode(.check)
        model.setSection(.verbal)
        #expect(model.form.type == .textCompletion && model.form.mode == .check && model.form.countText == "99")
        // «Проверка» — длина секции из набора «на время», а не поле «Вопросов» (R1, как у веба).
        #expect(model.request?.count == 12)
        model.setSection(.verbal)
        model.setType(.textCompletion)
        model.setMode(.practice)
        #expect(model.request?.count == 30)
        model.setCount("0")
        #expect(model.request == nil)
        model.setCount("5")
        #expect(model.request?.count == 5)
        model.setAllTopics(false)
        #expect(model.form.topicIDs == [] && model.request == nil, "темы сняты — заданий нет")
        model.setAllTopics(true)
        #expect(model.form.topicIDs == nil && model.request?.count == 5)
    }

    @Test func checkUsesTimedCountAndMixesAllTypesOfSection() {
        var options = TrainingFixture.options
        options.types[1].topics = options.types[0].topics
        let model = model()
        model.use(options)
        model.setDifficulty(.hard)
        model.toggleTopic("context")
        model.setMixed()
        #expect(!model.form.isMixed, "«вперемешку» — только в «Проверке»")
        model.setMode(.check)
        #expect(model.request?.count == 12 && model.request?.questionTypes == [.textCompletion])
        #expect(model.minutes(model.request!) == 18)
        model.setMixed()
        #expect(model.form.isMixed && model.form.topicIDs == nil && model.form.difficulty == nil)
        #expect(model.request?.questionTypes == [.textCompletion, .sentenceEquivalence])
        #expect(model.request?.topicIds == nil && model.request?.difficulty == nil && model.available == 90)
        model.setType(.sentenceEquivalence)
        #expect(!model.form.isMixed && model.request?.questionTypes == [.sentenceEquivalence])
        model.setMixed()
        model.setMode(.practice)
        #expect(!model.form.isMixed && model.request?.questionTypes == [.sentenceEquivalence])
        model.setMode(.check)
        model.setSection(.quant)
        // Набора «на время» для Quant нет — длина секции та же (как у веба).
        #expect(model.request?.section == .quant && model.request?.count == 12 && !model.form.isMixed)
    }

    @Test func mixedPresetStartsWithoutDifficulty() {
        var options = TrainingFixture.options
        options.presets[0].request = .init(
            exam: .gre, section: .verbal, questionTypes: [.textCompletion, .sentenceEquivalence], difficulty: .hard,
            count: 12, mode: .check)
        let model = model()
        model.use(options)
        #expect(model.preset == 0 && model.form.isMixed)
        // У набора с несколькими типами сложности нет — как requestOf веба.
        #expect(model.request?.difficulty == nil && model.request?.questionTypes.count == 2)
    }

    @Test func topicsAndPaceBelongToSectionAndType() {
        var options = TrainingFixture.options
        options.types.append(
            .init(section: .verbal, questionType: .multipleChoice, paceSeconds: 120, topics: options.types[0].topics))
        let quant = model(prefill: .init(section: .quant, type: .multipleChoice))
        quant.use(options)
        #expect(quant.form.type == .multipleChoice && quant.topics.isEmpty && quant.request == nil)
        let verbal = model(prefill: .init(section: .verbal, type: .multipleChoice))
        verbal.use(options)
        #expect(verbal.topics.count == 3 && verbal.minutes(verbal.request!) == 20)
    }

    @Test func topicsAllSomeEmptyAndDifficultyCounts() {
        let model = model()
        model.use(TrainingFixture.options)
        #expect(model.available == 45)
        model.setDifficulty(.easy)
        #expect(model.available == 15)
        model.setDifficulty(.medium)
        #expect(model.available == 22)
        model.setDifficulty(.hard)
        #expect(model.available == 8)
        model.setDifficulty(nil)
        model.toggleTopic("missing")
        #expect(model.form.topicIDs == nil)
        for topic in model.topics { model.toggleTopic(topic.id) }
        #expect(model.form.topicIDs == [] && model.available == 0 && model.request == nil)
        model.toggleTopic("context")
        #expect(model.available == 24)
        model.toggleTopic("contrast")
        model.toggleTopic("clauses")
        #expect(model.form.topicIDs == nil)
        model.setType(.sentenceEquivalence)
        #expect(model.topics.isEmpty)
    }

    @Test func noLastUsesAvailableTypeAndFallback() {
        var options = TrainingFixture.options
        options.presets = []
        let model = model()
        model.use(options)
        #expect(model.form.type == .textCompletion && model.request?.count == 10)
        options.types = []
        model.use(options)
        #expect(model.form.type == .textCompletion && model.request == nil)
        let quant = self.model(prefill: .init(section: .quant))
        quant.use(options)
        #expect(quant.form.type == .quantitativeComparison)
        options.types = [.init(section: .verbal, questionType: .sentenceEquivalence, paceSeconds: 90, topics: [])]
        model.use(options)
        #expect(model.form.type == .sentenceEquivalence)
    }

    @Test("Отказы загрузки и повтор", arguments: [true, false])
    func loadFailure(offline: Bool) async {
        server.on(
            "GET /api/trainings/options",
            offline ? .failure(.notConnectedToInternet) : .json(500, Fixture.error("internal")))
        let model = model()
        await model.load()
        guard case let .unavailable(problem) = model.content else {
            Issue.record("нет ошибки")
            return
        }
        #expect(problem == (offline ? .offline : .failed))
        server.on("GET /api/trainings/options", .json(200, TrainingFixture.json(TrainingFixture.options)))
        await model.load()
        #expect(model.options == TrainingFixture.options)
    }

    @Test("Отказы старта", arguments: [409, 500, 0])
    func startFailure(status: Int) async {
        let model = model()
        model.use(TrainingFixture.options)
        server.on(
            "POST /api/trainings",
            status == 0
                ? .failure(.notConnectedToInternet)
                : .json(status, Fixture.error(status == 409 ? "no_questions" : "internal")))
        #expect(await model.start() == nil)
        #expect(model.problem == (status == 0 ? .offline : status == 409 ? .noQuestions : .failed))
        #expect(!model.starting)
        model.setCount("5")
        #expect(model.problem == nil)
    }

    @Test func doubleStartAndSuccess() async {
        let model = model()
        model.use(TrainingFixture.options)
        let gate = StubServer.Gate()
        server.on("POST /api/trainings", .gated(gate, 201, TrainingFixture.json(TrainingFixture.session)))
        let task = Task { await model.start() }
        await eventually { model.starting }
        #expect(await model.start() == nil)
        gate.open()
        #expect(await task.value == TrainingFixture.session.id)
        #expect(!model.starting && model.problem == nil)
    }

    @Test func singleTypePresetAndFilteredTopics() {
        var options = TrainingFixture.options
        options.presets = [
            .init(
                kind: "last",
                request: .init(
                    exam: .gre, section: .quant, questionTypes: [.quantitativeComparison], topicIds: ["numbers"],
                    difficulty: .hard,
                    count: 5, mode: .check))
        ]
        let model = model()
        model.use(options)
        #expect(model.preset == 0 && model.form.topicIDs == ["numbers"] && model.form.difficulty == .hard)
        // Набора «на время» нет — «Проверка» берёт число из поля, как раньше.
        model.setCount("7")
        #expect(model.request?.count == 3 && model.request?.topicIds == ["numbers"])
        options.presets[0].request.topicIds = []
        model.use(options)
        #expect(model.form.topicIDs == ["numbers"])
        #expect(model.form.countText == "7" && model.form.difficulty == .hard)
    }
}
