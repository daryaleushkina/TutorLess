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

    /// Появление страницы (`.task`): только первая загрузка — она же записывает статью как последнюю открытую.
    /// Возврат на страницу (например, из «Потренировать») статью не перезапрашивает, как веб и Android; ошибку
    /// снимают «Повторить», вернувшаяся сеть и активация приложения.
    func appear() async {
        guard case .loading = content else { return }
        await load()
    }

    func load() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        if article == nil { content = .loading }
        do {
            content = .ready(try await trainings.openTheory(topicID))
        } catch {
            switch error {
            // Снятую или закрытую статью экран больше не показывает, даже если она уже открыта.
            case let .server(status, _, _) where status == 404: content = .unavailable(.missing)
            case let .server(status, _, _) where status == 403: content = .unavailable(.failed)
            default:
                // Уже показанную статью временный сбой не убирает: её только не удалось освежить.
                guard article == nil else { return }
                content = .unavailable(error == .offline ? .offline : .failed)
            }
        }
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
    private(set) var selection: [String] = []
    private(set) var checked = false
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

    var canCheck: Bool { TrainingRules.isComplete(question, selection) }
    var missingNote: String? { TrainingText.missing(screen) }

    var screen: SessionModel.Screen {
        var t = training
        if checked {
            t.answers[0] = GivenAnswer(
                position: 0, optionIds: selection, dontKnow: false, flagged: false,
                answeredAt: Date(timeIntervalSince1970: 0), elapsedMs: 0)
        }
        return SessionModel.Screen(training: t, position: 0, selection: selection, remaining: nil)
    }

    func select(_ optionID: String) {
        guard !checked else { return }
        selection = TrainingRules.toggle(question, selection, optionID)
    }

    func check() {
        guard !checked, canCheck else { return }
        whyNotOpen = false
        checked = true
    }
}
