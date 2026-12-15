import Foundation
import GPAPI
import Observation

/// Выбор и переход меняются синхронно; запись принадлежит TrainingModel и переживает закрытие экрана.
@MainActor
@Observable
final class SessionModel {
    let id: String
    let trainings: TrainingModel
    private let epoch: Int
    var english: Bool?
    var whyNotOpen = false
    private(set) var overview = false
    private(set) var startingRepeat = false
    private(set) var repeatProblem: BuilderModel.Problem?
    /// Лишний выбор не принят (третий ответ в SE, N + 1-й в «Нескольких ответах»): подсказка повторяется диктору,
    /// пока человек не сменит выбор.
    private(set) var selectionLimit = false
    /// Сколько раз лишний выбор не приняли: каждый отказ заново подсвечивает строку задания и повторяет её диктору
    /// (R6), даже если отказ — второй подряд и `selectionLimit` уже стоит.
    private(set) var limitHits = 0
    private var position: Int?
    private var selection: [String]?
    private var answers: [Int: GivenAnswer] = [:]
    private var finish: TrainingFinish?
    // Записи идут в очередь TrainingModel; экран показывает их сразу (как answers и finish выше).
    private var returnPosition: Int??
    private var drafts: [Int: [String]] = [:]
    private var timeoutSeen = false
    private var date: Date
    private var shownAt: Date
    private var elapsedBeforeShowing: Int
    @ObservationIgnored private var cachedResult: Components.Schemas.TrainingSummary?
    /// Запись набранного числа ждёт паузы в наборе (300 мс, как DRAFT_DELAY_MS веба): иначе каждая цифра писала бы
    /// тренировку на диск, а в «Проверке» ещё и отправляла ответ. Любая другая запись сначала выполняет отложенную.
    @ObservationIgnored private var pendingWrite: (@MainActor () -> Void)?
    @ObservationIgnored private var pendingTask: Task<Void, Never>?
    /// Сколько записей ушло в очередь: склейку набора видно без ожидания диска (тесты).
    @ObservationIgnored private(set) var queuedWrites = 0
    static let typingDelay = Duration.milliseconds(300)
    /// Секунды до конца «Проверки», после которых набор числа пишется без паузы.
    static let immediateBeforeDeadline = 2

    struct Screen {
        let training: StoredTraining
        let position: Int
        let selection: [String]
        let remaining: Int?
        var question: Question { training.session.items[position].question }
        var answer: GivenAnswer? { training.answers[position] }
        var revealed: Bool { reviewing || (!training.isCheck && answer != nil) }
        var format: AnswerFormat { AnswerFormat.of(question) }
        /// Значение как ответ — для проверки до записи.
        var draft: GivenAnswer { AnswerFormat.draftAnswer(question, selection) }
        let reviewing: Bool
        /// Вопрос, на котором человек остановился в «Практике»; на текущем — сама позиция.
        var returnPosition: Int { training.practiceReturnPosition ?? position }
        /// Прошлый вопрос «Практики» (R20): ответ засчитан, менять нельзя, главная кнопка ведёт обратно.
        var browsingPast: Bool {
            !training.isCheck && training.practiceReturnPosition != nil && position < returnPosition && revealed
        }
        /// «Время вышло» ещё не показано: экран идёт перед итогом (R14).
        var showsTimeout: Bool { training.finish?.timedOut == true && training.timeoutSeen != true }
        var flagged: Bool { answer?.flagged == true }
        var isLast: Bool { position == training.total - 1 }
        var canCheck: Bool { AnswerFormat.isComplete(question, draft) }
        /// «Дальше» или «Пропустить» в «Проверке».
        var canAdvance: Bool { AnswerFormat.canAdvance(question, draft, complete: canCheck) }
        var missing: [Int] { format == .choice ? TrainingRules.missingGroups(question, selection) : [] }
        func isAnswered(_ index: Int) -> Bool {
            AnswerFormat.isComplete(training.session.items[index].question, training.answers[index])
        }
        var answeredCount: Int { (0..<training.total).filter(isAnswered).count }
        let result: Components.Schemas.TrainingSummary?
        init(
            training: StoredTraining, position: Int, selection: [String], remaining: Int?,
            result: Components.Schemas.TrainingSummary? = nil, reviewing: Bool = false
        ) {
            self.training = training
            self.position = position
            self.selection = selection
            self.remaining = remaining
            self.result = result
            self.reviewing = reviewing
        }
        var keyboardGroup: Components.Schemas.OptionGroup? {
            let index = missing.first ?? (question.groups.count - 1)
            return question.groups.indices.contains(index) ? question.groups[index] : nil
        }
    }

    init(id: String, trainings: TrainingModel) {
        self.id = id
        self.trainings = trainings
        epoch = trainings.revision
        date = trainings.currentDate
        shownAt = trainings.currentDate
        let t = trainings.trainings[id]
        elapsedBeforeShowing = t?.answers[t?.position ?? 0]?.elapsedMs ?? 0
    }

    var screen: Screen? {
        guard trainings.revision == epoch, var t = trainings.trainings[id], t.total > 0 else { return nil }
        for (position, answer) in answers {
            t.answers[position] = answer
            // Засчитанный ответ «Практики» снимает черновик; в «Проверке» черновик живёт рядом с ответом.
            if !t.isCheck { t.drafts?[position] = nil }
        }
        for (position, value) in drafts {
            var all = t.drafts ?? [:]
            all[position] = value.contains { !$0.isEmpty } ? value : nil
            t.drafts = all.isEmpty ? nil : all
        }
        if let finish { t.finish = finish }
        if let returnPosition { t.practiceReturnPosition = returnPosition }
        if timeoutSeen { t.timeoutSeen = true }
        let p = min(t.total - 1, max(0, position ?? t.position))
        // Законченную тренировку больше нельзя менять; ViewThatFits использует один готовый итог.
        if t.isFinished, cachedResult == nil { cachedResult = TrainingRules.result(t) }
        return Screen(
            training: t, position: p, selection: selection ?? Self.value(t, at: p),
            remaining: t.isFinished
                ? nil : TrainingRules.remainingSeconds(t, nowMillis: Int64(date.timeIntervalSince1970 * 1000)),
            result: cachedResult)
    }

    private func activeScreen() -> Screen? {
        // Нажатие на границе срока не должно сохранять ответ после конца «Проверки».
        tick()
        guard let s = screen, !s.training.isFinished else { return nil }
        return s
    }

    /// Значение позиции при открытии: черновик главнее ответа (в «Практике» засчитанный ответ черновик снимает).
    private static func value(_ training: StoredTraining, at position: Int) -> [String] {
        training.drafts?[position] ?? training.answers[position].map(AnswerFormat.decode) ?? []
    }

    /// Нажатие на вариант или предложение.
    func select(_ input: String) {
        guard let s = activeScreen(), !s.revealed else { return }
        let next = AnswerFormat.select(s.question, s.selection, input)
        selectionLimit = next.limit
        guard !next.limit else {
            limitHits += 1
            return
        }
        update(s, value: next.value, typing: false)
    }

    /// Набор числа: строки полей как есть (с запятой, незаконченные); ошибку формы показывает поле.
    func change(_ value: [String]) {
        guard let s = activeScreen(), !s.revealed, s.format == .numeric else { return }
        update(s, value: value, typing: true)
    }

    private func update(_ s: Screen, value: [String], typing: Bool) {
        selection = value
        drafts[s.position] = value
        if s.training.isCheck {
            // У самого срока набор пишется сразу: отложенная запись не должна прийти после конца «Проверки», когда
            // очередь уже закрыла тренировку по таймеру и ответ на диск не примет.
            let late = (s.remaining ?? Int.max) <= Self.immediateBeforeDeadline
            save(s, value: value, flagged: s.flagged, draft: value, deferred: typing && !late)
        } else {
            let id = id
            let position = s.position
            write(deferred: typing) { [trainings] in trainings.recordDraft(id, position: position, value: value) }
        }
    }

    func check() {
        guard let s = activeScreen(), !s.training.isCheck, !s.revealed, s.canCheck else { return }
        whyNotOpen = false
        selectionLimit = false
        drafts[s.position] = nil
        save(s, value: s.selection)
    }

    func dontKnow() {
        guard let s = activeScreen(), !s.training.isCheck, !s.revealed else { return }
        selection = []
        whyNotOpen = false
        selectionLimit = false
        drafts[s.position] = nil
        save(s, value: [], dontKnow: true)
    }

    private func save(
        _ s: Screen, value: [String], dontKnow: Bool = false, flagged: Bool = false, draft: [String]? = nil,
        deferred: Bool = false
    ) {
        let now = visitDate(s.training)
        let elapsed = elapsedBeforeShowing + max(0, Int(now.timeIntervalSince(shownAt) * 1000))
        let boundedElapsed = min(86_400_000, elapsed)
        let encoded = AnswerFormat.encode(s.question, value)
        answers[s.position] = .init(
            position: s.position, optionIds: encoded.optionIDs, numericAnswer: encoded.numericAnswer,
            sentenceId: encoded.sentenceID, dontKnow: dontKnow, flagged: flagged, answeredAt: now,
            elapsedMs: boundedElapsed)
        let id = id
        let position = s.position
        write(deferred: deferred) { [trainings] in
            trainings.recordAnswer(
                id, position: position, optionIDs: encoded.optionIDs, numericAnswer: encoded.numericAnswer,
                sentenceID: encoded.sentenceID, draft: draft, dontKnow: dontKnow, flagged: flagged,
                elapsedMs: boundedElapsed)
        }
    }

    /// Запись в очередь TrainingModel: сразу или после паузы в наборе. Следующий знак заменяет отложенную запись, а не
    /// выполняет её («1», «12», «123» — на диск уходит одно «123»); запись сразу сначала выполняет отложенную, так что
    /// порядок в очереди сохраняется.
    private func write(deferred: Bool, _ action: @escaping @MainActor () -> Void) {
        guard deferred else {
            flush()
            queuedWrites += 1
            return action()
        }
        pendingTask?.cancel()
        pendingWrite = action
        pendingTask = Task { [weak self] in
            do { try await Task.sleep(for: Self.typingDelay) } catch { return }
            self?.flush()
        }
    }

    /// Отложенная запись — сейчас: уход с экрана, фон, «Проверить», переход.
    func flush() {
        pendingTask?.cancel()
        pendingTask = nil
        guard let action = pendingWrite else { return }
        pendingWrite = nil
        queuedWrites += 1
        action()
    }

    func next() {
        guard let s = activeScreen(), s.training.isCheck || s.revealed else { return }
        if !s.isLast {
            move(s.position + 1, training: s.training)
        } else if s.training.isCheck {
            overview = true
        } else {
            end()
        }
    }

    /// Шаг назад: в «Проверке» — к любому прошлому, в «Практике» — к засчитанному (R20), с точкой возврата.
    func previous() {
        guard let s = activeScreen(), s.position > 0, !overview else { return }
        move(s.position - 1, training: s.training)
    }

    /// «К вопросу N» с прошлого вопроса «Практики»: туда, где остановились, с невыбранным до конца выбором.
    func returnToCurrent() {
        guard let s = activeScreen(), s.browsingPast else { return }
        move(s.returnPosition, training: s.training)
    }

    func goTo(_ position: Int) {
        guard let s = activeScreen(), s.training.isCheck, (0..<s.training.total).contains(position) else { return }
        move(position, training: s.training)
    }

    private func move(_ position: Int, training: StoredTraining) {
        let current = self.position ?? training.position
        guard position != current else {
            overview = false
            return
        }
        flush()
        closeVisit()
        // Как move веба: шаг раньше якоря «Практики» держит якорь, шаг на него или дальше снимает.
        let anchor = training.practiceReturnPosition ?? current
        let back: Int? = !training.isCheck && position < anchor ? anchor : nil
        returnPosition = .some(back)
        self.position = position
        selection = Self.value(training, at: position)
        selectionLimit = false
        overview = false
        whyNotOpen = false
        shownAt = trainings.currentDate
        elapsedBeforeShowing = answers[position]?.elapsedMs ?? training.answers[position]?.elapsedMs ?? 0
        trainings.recordPosition(id, position: position, returnPosition: back)
    }

    /// «К итогу» с экрана «Время вышло»: показ запоминается, при новом открытии — сразу итог.
    func acknowledgeTimeout() {
        guard let s = screen, s.showsTimeout else { return }
        timeoutSeen = true
        trainings.acknowledgeTimeout(id)
    }

    func toggleFlag() {
        guard let s = activeScreen(), s.training.isCheck else { return }
        save(s, value: s.selection, flagged: !s.flagged, draft: s.selection)
    }

    func openOverview() {
        guard let s = activeScreen(), s.training.isCheck else { return }
        overview = true
    }
    func closeOverview() { overview = false }

    func tick() {
        guard let s = screen, s.training.isCheck, !s.training.isFinished else { return }
        let now = trainings.currentDate
        let remaining = TrainingRules.remainingSeconds(s.training, nowMillis: Int64(now.timeIntervalSince1970 * 1000))
        if remaining != s.remaining { date = now }
        if remaining == 0 { complete(timedOut: true) }
    }

    func end() {
        guard activeScreen() != nil else { return }
        complete(timedOut: false)
    }

    private func complete(timedOut: Bool) {
        flush()
        closeVisit()
        finish = .init(finishedAt: trainings.currentDate, timedOut: timedOut)
        overview = false
        trainings.recordFinish(id, timedOut: timedOut)
    }

    private func closeVisit() {
        guard let s = screen, !s.training.isFinished else { return }
        // «Проверка» дописывает время после последнего выбора; частичный ответ при этом остаётся частичным. Ответ
        // «Практики» засчитан на «Проверить» и при уходе с вопроса не переписывается и не отправляется заново — ни
        // «Дальше», ни ‹ (как на вебе).
        if s.training.isCheck {
            save(s, value: s.selection, dontKnow: s.answer?.dontKnow ?? false, flagged: s.flagged, draft: s.selection)
        }
    }

    private func visitDate(_ training: StoredTraining) -> Date {
        let now = trainings.currentDate
        guard training.isCheck, let limit = training.session.timeLimitSeconds else { return now }
        return min(now, Date(timeIntervalSince1970: Double(training.startedAtMillis) / 1000 + Double(limit)))
    }

    var hasTimer: Bool { screen.map { $0.training.isCheck && !$0.training.isFinished } ?? false }
    nonisolated static let optionKeys = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ")

    /// Буквы относятся к первому незаполненному пропуску; диапазон определяется числом вариантов в группе. У числа и
    /// текста букв нет.
    func selectKey(_ letter: String) {
        guard let s = activeScreen(), !s.revealed, s.format == .choice, let group = s.keyboardGroup,
            letter.count == 1, let character = letter.uppercased().first,
            let index = Self.optionKeys.firstIndex(of: character), group.options.indices.contains(index)
        else {
            return
        }
        select(group.options[index].id)
    }

    /// ↑ / ↓ в выборе предложения — соседнее предложение текста, как стрелки у переключателей (на вебе предложения —
    /// кнопки по Tab). Без выбора ↓ берёт первое, ↑ — последнее.
    func moveSentence(_ step: Int) {
        guard let s = activeScreen(), !s.revealed, s.format == .passage else { return }
        let ids = s.question.passage?.paragraphs.flatMap { $0.sentences.map(\.id) } ?? []
        guard !ids.isEmpty else { return }
        let next =
            s.selection.first.flatMap { ids.firstIndex(of: $0) }.map { min(ids.count - 1, max(0, $0 + step)) }
            ?? (step > 0 ? 0 : ids.count - 1)
        select(ids[next])
    }

    func repeatMistakes() async -> String? {
        guard let s = screen, let result = s.result, !result.review.isEmpty, !startingRepeat else { return nil }
        startingRepeat = true
        repeatProblem = nil
        defer { startingRepeat = false }
        let request = TrainingRequest(
            exam: s.training.session.exam ?? .gre, section: s.training.session.section,
            questionTypes: s.training.session.questionTypes,
            topicIds: result.review.map(\.topicId),
            count: TrainingRules.repeatCount(result.review.reduce(0) { $0 + $1.mistakes }), mode: .practice)
        do {
            return try await trainings.start(request)
        } catch {
            switch error {
            case .cancelled: break
            case .offline: repeatProblem = .offline
            case let .server(_, code, _) where code == "no_questions": repeatProblem = .noQuestions
            default: repeatProblem = .failed
            }
            return nil
        }
    }
}
