import Foundation
import GPAPI
import Observation

/// Страница теории по теме (R18): статья, язык страницы и ответы мини-проверок. Статья — с сервера или из памяти
/// этого входа; без сети — последняя открытая с диска (`TrainingModel.openTheory`).
@MainActor
@Observable
final class TheoryModel {
    enum Problem: Equatable {
        /// Нет сети, и на устройстве нет этой статьи.
        case offline
        /// Статью сняли или тема пропала (404): ссылка была, а теории уже нет.
        case missing
        case failed
    }
    enum Content {
        case loading
        case ready(TheoryArticle)
        case unavailable(Problem)
    }

    let topicID: String
    let trainings: TrainingModel
    private(set) var content: Content
    /// nil — язык интерфейса; переключатель страницы и разборы проверок меняют одно и то же значение.
    var english: Bool?
    @ObservationIgnored private var checks: [String: TheoryCheckModel] = [:]
    @ObservationIgnored private var diagrams: [String: TheoryDiagram?] = [:]
    @ObservationIgnored private var loading = false
    /// Сеть вернулась посреди запроса: сверить статью ещё раз, когда он закончится.
    @ObservationIgnored private var recheckAfterLoad = false

    init(topicID: String, trainings: TrainingModel) {
        self.topicID = topicID
        self.trainings = trainings
        // Копия в памяти не показывается вместо ответа сервера: статью могли снять или закрыть (решение по обзору
        // безопасности 07.12.2026). Без сети `load` откроет копию сам.
        content = .loading
    }

    var article: TheoryArticle? {
        if case let .ready(article) = content { return article }
        return nil
    }

    /// Статья на экране — копия, которую сервер не подтвердил: не было сети. Как у экранов-разделов (PRODUCT.md,
    /// «без сети»), страница показывает тихую строку «Нет сети — это сохранённая копия» и сверяет статью, когда сеть
    /// вернётся.
    private(set) var offlineCopy = false

    /// Схема, открытая во весь экран (лист страницы). Закрывается и сама, когда статью сняли или закрыли.
    var viewer: TheoryDiagramItem?

    /// Появление страницы (`.task`): первая загрузка и каждый возврат на неё (например, из «Потренировать»). Пока
    /// страница была под другим экраном, статью могли снять или закрыть (403 на другой теме стирает всю теорию) —
    /// возврат сверяет её с сервером, а держит уже показанную только при сбое сети.
    /// Возврат перезапрашивает тихо: «Нет сети» или ошибка не сменяются загрузкой на время запроса, как на вебе.
    func appear() async {
        if case .loading = content {
            await load()
        } else {
            await load(quietly: true)
        }
    }

    /// Сеть вернулась или приложение снова активно: «Нет сети» и копия без сверки загружаются заново. Пока идёт
    /// запрос, сигнал не теряется: страница сверится ещё раз, когда он закончится (запрос мог оборваться ещё без сети).
    func online() async {
        guard !loading else {
            recheckAfterLoad = true
            return
        }
        switch content {
        case .unavailable: await load()
        case .ready where offlineCopy: await load()
        case .ready, .loading: break
        }
    }

    func load(quietly: Bool = false) async {
        guard !loading else { return }
        loading = true
        if article == nil, !quietly { content = .loading }
        do {
            let opened = try await trainings.openTheory(topicID)
            content = .ready(opened.article)
            offlineCopy = opened.saved
        } catch {
            switch error {
            // Снятую или закрытую статью экран больше не показывает, даже если она уже открыта.
            case let .server(status, _, _) where status == 404: close(.missing)
            case let .server(status, _, _) where status == 403: close(.failed)
            // Без сети `openTheory` отдаёт копию из памяти или с диска; ошибка значит — копии нет нигде (её стёр 403
            // на другой теме): держать статью не на чем, как и на вебе.
            case .offline: close(.offline)
            default:
                // Сервер ответил ошибкой: уже показанную статью сбой не убирает — её только не удалось освежить; сеть
                // есть, и строка «нет сети» не нужна.
                if article == nil { close(.failed) } else { offlineCopy = false }
            }
        }
        loading = false
        if recheckAfterLoad {
            recheckAfterLoad = false
            await online()
        }
    }

    /// Страница без статьи: вместе со статьёй уходит и открытая во весь экран схема — веб рисует окно только при ней.
    private func close(_ problem: Problem) {
        content = .unavailable(problem)
        offlineCopy = false
        viewer = nil
    }

    /// Модель проверки живёт со страницей: ответ не сбрасывается при перерисовке и прокрутке. Пришло задание с тем
    /// же id, но другим (статья загрузилась заново, а ключ или разбор на сервере исправили) — проверка новая: старая
    /// сверяла бы ответ со старым ключом.
    func check(_ question: Question) -> TheoryCheckModel {
        if let existing = checks[question.id], existing.question == question { return existing }
        let model = TheoryCheckModel(question: question, page: self)
        checks[question.id] = model
        return model
    }

    /// Разбор схемы — раз на страницу, а не на каждый кадр.
    func diagram(_ svg: String) -> TheoryDiagram? {
        if let cached = diagrams[svg] { return cached }
        let parsed = TheoryDiagram.parse(svg)
        diagrams[svg] = parsed
        return parsed
    }

    /// «Потренировать» — конструктор «Практики» с фильтром темы, как у слабого места.
    var practice: BuilderPrefill? {
        article.map { BuilderPrefill(section: $0.section, topicID: $0.topicId) }
    }
}

/// Мини-проверка (блок `check`): то же задание, что в тренировке, но ответ проверяется на устройстве и никуда не
/// отправляется — ни в статистику, ни на сервер (решение Даши 07.12.2026).
@MainActor
@Observable
final class TheoryCheckModel: ExplanationControls {
    let question: Question
    /// Значение ответа: варианты, предложение или набранные строки числа (`AnswerFormat`).
    private(set) var selection: [String] = []
    private(set) var checked = false
    /// Лишний выбор не принят — подсказка повторяется диктору, как в тренировке.
    private(set) var selectionLimit = false
    /// Счёт отказов: каждый подсвечивает подсказку и повторяет её диктору.
    private(set) var limitHits = 0
    var whyNotOpen = false
    @ObservationIgnored private weak var page: TheoryModel?
    @ObservationIgnored private let training: StoredTraining

    init(question: Question, page: TheoryModel?) {
        self.question = question
        self.page = page
        // Компоненты задания и разбора рисуют экран тренировки; проверка — тренировка из одного задания «Практики».
        training = StoredTraining(
            ownerID: "",
            session: TrainingSession(
                id: "theory-check-\(question.id)", mode: .practice, section: question.section,
                questionTypes: [question.questionType], startedAt: Date(timeIntervalSince1970: 0),
                items: [.init(position: 0, question: question)]),
            startedAtMillis: 0)
    }

    /// Язык разбора — язык страницы: переключатель в разборе и наверху страницы — один.
    var english: Bool? {
        get { page?.english }
        set { page?.english = newValue }
    }

    var canCheck: Bool { AnswerFormat.isComplete(question, AnswerFormat.draftAnswer(question, selection)) }

    /// Подсказка над условием, как у веба (`answerFormats.ts`, `instruction`) и в тренировке: что и сколько выбрать —
    /// на языке статьи. «Проверить» доступна только с полным ответом, поэтому отдельной строки «осталось выбрать» нет.
    static func instruction(_ question: Question, english: Bool) -> String {
        String(TrainingText.instruction(question), locale: Locale(identifier: english ? "en" : "ru"))
    }

    var screen: SessionModel.Screen {
        var t = training
        if checked { t.answers[0] = AnswerFormat.draftAnswer(question, selection) }
        return SessionModel.Screen(training: t, position: 0, selection: selection, remaining: nil)
    }

    /// Нажатие на вариант или предложение — по правилам тренировки: лишний выбор не принимается.
    func select(_ input: String) {
        guard !checked else { return }
        let next = AnswerFormat.select(question, selection, input)
        selectionLimit = next.limit
        if next.limit { limitHits += 1 } else { selection = next.value }
    }

    /// Набор числа.
    func change(_ value: [String]) {
        guard !checked, AnswerFormat.of(question) == .numeric else { return }
        selection = value
    }

    func check() {
        guard !checked, canCheck else { return }
        whyNotOpen = false
        selectionLimit = false
        checked = true
    }
}
