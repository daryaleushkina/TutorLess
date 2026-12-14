import Foundation
import GPAPI
import Observation

/// Одно эссе от письма (X9) до оценки (X10, вариант Б) и переписанных абзацев. Действия принадлежат модели, а не
/// экрану: закрыл эссе посреди оценки — запрос доводится до конца, и оценка появляется в «Моих эссе».
@MainActor
@Observable
final class EssaySession {
    enum Phase: Equatable {
        case loading
        case unavailable(EssayProblem)
        case writing
        /// «Читаем эссе…»: оценка занимает 10–30 с (решение Даши 10.12.2026); тот же экран — пока ждём оценку или
        /// проверку абзаца, ответ на которую потерялся.
        case evaluating
        case review
        case rewriting
        case rewritten(EssayRewrite)
    }

    let id: String
    let essays: EssayModel
    private(set) var essay: Essay?
    private(set) var phase: Phase
    /// Отказ последнего действия: оценки, проверки абзаца или загрузки.
    private(set) var problem: EssayProblem?
    /// Сервер не получил последний текст (нет сети или сбой); на устройстве он есть.
    private(set) var saveProblem: EssayProblem?
    /// Копия на устройство не записалась (нет места, сбой диска): пока сервер не получил текст, его нет нигде.
    private(set) var draftFailed = false
    /// Текст не сохранён ни на устройстве, ни на сервере — экран говорит об этом, а не только отчёт.
    var unprotected: Bool { draftFailed && saveProblem != nil }
    /// Выбранный для правки абзац — индекс в тексте эссе (`essay.body`, абзацы — непустые строки).
    private(set) var paragraph = 0
    private(set) var checking = false
    /// «Удалить эссе» (#78): запрос в пути — недоступны и она, и «Закрыть», «Готово», «Отправить на оценку»: поздний
    /// ответ не застаёт на экране другое эссе, а удаляемое не уходит на оценку.
    private(set) var deleting = false
    /// Эссе удалено — в этом окне или в другом окне с тем же эссе (Mac, iPad; `EssayModel.deletedIDs`): экраны
    /// закрываются, набранное больше никуда не пишется — ни на устройство, ни на сервер.
    var deleted: Bool { essays.isDeleted(id) }
    /// Удалить не получилось: причина — сразу под шапкой, удалить можно снова. Отказ уходит, когда стал неправдой:
    /// правка текста, отправка на оценку и её результат, правка абзаца; «нет сети» — с возвратом сети
    /// (`networkReturned`) или первым ответом сервера на любой запрос, как отказ старта тренировки (`ShellModel`).
    private(set) var deleteProblem: EssayDeleteProblem? {
        get {
            deleteRefusal == .offline && essays.api.connection.revision != deleteRefusalRevision ? nil : deleteRefusal
        }
        set {
            deleteRefusal = newValue
            deleteRefusalRevision = essays.api.connection.revision
        }
    }
    private var deleteRefusal: EssayDeleteProblem?
    private var deleteRefusalRevision = 0
    private var text = ""
    private var edits: [Int: String] = [:]
    @ObservationIgnored private var serverBody = ""
    /// Последний текст, записанный на устройство (или пришедший с сервера): копия переписывается при любой правке,
    /// даже вернувшей текст сервера, — иначе устаревшая копия («AB» после удаления «B») вернула бы стёртое.
    @ObservationIgnored private var localBody = ""
    @ObservationIgnored private var editedAt: Date
    /// Отметка последнего текста, ушедшего на сервер: он мог его записать, и дописанное после — на секунду позже.
    @ObservationIgnored private var sentAt = Date.distantPast
    /// Ожидание проверки кончилось без ответа: сервер ещё мог её записать. Следующая проверка сначала читает эссе.
    @ObservationIgnored private var unsettled: Essay?
    @ObservationIgnored private var localTask: Task<Void, Never>?
    @ObservationIgnored private var serverTask: Task<Void, Never>?
    @ObservationIgnored private var saving: Task<Bool, Never>?

    /// Ожидание идущей на сервере оценки: эссе перезапрашивается раз в 3 с, но не дольше 3 минут вместе со временем
    /// запросов — столько сервер держит оценку «идущей» (essayPendingTTL), потом её можно отправить снова.
    static let pollInterval: Duration = .seconds(3)
    static let waitLimit: TimeInterval = 180

    /// Только что начатое эссе (X8 → X9).
    init(essay: Essay, essays: EssayModel) {
        id = essay.id
        self.essays = essays
        editedAt = essay.savedAt
        phase = .loading
        open(essay)
    }

    /// Эссе из «Моих эссе»: сначала с сервера (`getEssay`).
    init(id: String, essays: EssayModel) {
        self.id = id
        self.essays = essays
        editedAt = .distantPast
        phase = .loading
    }

    // MARK: - Письмо

    /// Текст поля: каждая правка — на устройство почти сразу, на сервер — не чаще раза в 2 с (как веб).
    var body: String {
        get { text }
        set {
            let value = API.prefix(newValue, EssayText.maximumLength)
            guard value != text, editable else { return }
            text = value
            deleteProblem = nil
            editedAt = nextStamp()
            scheduleSaves()
        }
    }

    /// Отметка правки для `savedAt` — целые секунды, как их хранит и отдаёт сервер: часы устройства, но позже отметки
    /// сервера и последнего отправленного текста и не раньше прошлой правки. Иначе отстающие часы или правка в ту же
    /// секунду проиграли бы тексту на сервере (он оставляет самый поздний), а копия на устройстве при открытии эссе
    /// побеждает только строго более позднюю отметку. Правки в одну секунду до отправки делят отметку: серия нажатий
    /// не уводит её вперёд часов.
    private func nextStamp() -> Date {
        let server = EssayText.wholeSecond(essay?.savedAt ?? .distantPast).addingTimeInterval(1)
        return max(EssayText.wholeSecond(essays.now()), server, editedAt, sentAt.addingTimeInterval(1))
    }

    var words: Int { EssayText.words(text) }
    /// Эссе пробника — только чтение: его текст и оценку не правят.
    var readOnly: Bool { essay?.kind == .mock }
    private var editable: Bool { phase == .writing && !readOnly && !deleted }

    /// Секунды до конца 30 минут; nil — эссе без таймера.
    var remainingSeconds: Int? {
        // У эссе пробника таймер не идёт: его только читают.
        guard let essay, essay.timed, !readOnly else { return nil }
        return EssayText.remainingSeconds(from: essay.startedAt, to: essays.now())
    }

    /// Появление экрана и «Попробовать снова»: эссе из списка грузится с сервера, текст на устройстве — если он новее.
    func load() async {
        guard essay == nil else { return }
        phase = .loading
        do {
            let essay = essays.received(try await essays.api.essay(id))
            guard !essays.retired else { return }
            open(essay)
            // Оценку этого эссе ещё доводит сервер (закрыли экран посреди «Читаем эссе…»): ждём её, а не даём
            // отправить снова — повтор списал бы вторую оценку.
            if essay.evaluating { await waitForServer(after: essay, origin: phase, failure: nil) }
            await restoreDraft(over: essay)
        } catch {
            phase = .unavailable(essays.handle(error, route: "essay") ?? .failed)
        }
    }

    private func open(_ essay: Essay) {
        self.essay = essay
        text = essay.body
        serverBody = essay.body
        localBody = essay.body
        editedAt = essay.savedAt
        phase = essay.evaluation == nil ? .writing : .review
    }

    /// Текст на устройстве новее сервера (сеть пропала посреди письма, приложение закрылось): он и есть последний.
    private func restoreDraft(over essay: Essay) async {
        guard editable else { return }
        do {
            guard let draft = try await essays.drafts.load(id), draft.savedAt > essay.savedAt, draft.body != text
            else { return }
            text = draft.body
            editedAt = draft.savedAt
            scheduleSaves()
        } catch {
            // Нечитаемая копия: текст сервера остаётся, в отчёте — только тип ошибки.
            essays.report("essay draft unreadable: \(TrainingStore.reason(error))")
        }
    }

    private func scheduleSaves() {
        let sleep = essays.sleep
        if localTask == nil {
            localTask = Task { [weak self] in
                do { try await sleep(.milliseconds(400)) } catch { return }
                self?.localTask = nil
                await self?.saveLocal()
            }
        }
        if serverTask == nil {
            serverTask = Task { [weak self] in
                do { try await sleep(.seconds(2)) } catch { return }
                self?.serverTask = nil
                _ = await self?.saveServer()
            }
        }
    }

    /// Уход с экрана, фон, возврат сети и отправка на оценку: всё набранное — на устройство и на сервер сейчас.
    /// true — сервер получил последний текст.
    @discardableResult
    func flush() async -> Bool {
        localTask?.cancel()
        localTask = nil
        serverTask?.cancel()
        serverTask = nil
        await saveLocal()
        return await saveServer()
    }

    /// На устройство пишется и после 401: текст ждёт входа того же человека. Не пишется после выхода и входа другого
    /// — их данные стираются вместе с тренировками (`EssayModel.draftsWritable`).
    private func saveLocal() async {
        guard essays.draftsWritable, !readOnly, !deleted, text != localBody else { return }
        let body = text
        do {
            try await essays.drafts.save(id, .init(body: body, savedAt: editedAt))
            localBody = body
            draftFailed = false
        } catch {
            draftFailed = true
            essays.report("essay draft save failed: \(TrainingStore.reason(error))")
        }
    }

    /// Сохранения на сервер идут по одному: следующее ждёт предыдущее и отправляет текст, который есть к его началу.
    private func saveServer() async -> Bool {
        let previous = saving
        let task = Task { [weak self] () -> Bool in
            _ = await previous?.value
            return await self?.sendLatest() ?? false
        }
        saving = task
        return await task.value
    }

    private func sendLatest() async -> Bool {
        guard !essays.retired, !readOnly, !deleted else { return false }
        let body = text
        guard body != serverBody else {
            saveProblem = nil
            return true
        }
        let mark = editedAt
        sentAt = max(sentAt, mark)
        do {
            try await essays.api.saveEssay(id, body: body, savedAt: mark)
            // Удалено, пока сохранение было в пути: экрана уже нет, писать некуда.
            guard !essays.retired, !deleted else { return false }
            serverBody = body
            saveProblem = nil
            return true
        } catch {
            guard !essays.retired, !deleted else { return false }
            saveProblem = essays.handle(error, route: "essay-save")
            return false
        }
    }

    // MARK: - Удаление (#78)

    /// Сеть вернулась: «нет сети — удалить можно, когда сеть вернётся» уже неправда, а набранное уходит на сервер
    /// сейчас, а не через 2 с.
    func networkReturned() async {
        if deleteRefusal == .offline { deleteProblem = nil }
        await flush()
    }

    /// Кнопка «Удалить эссе» — у эссе тренировки, на письме и на оценке; во время отправки на оценку (`evaluating`) её
    /// нет: оценка уже ушла на сервер, и он ответил бы 409 (решение Даши 14.12.2026).
    var canDelete: Bool {
        guard essay?.kind == .training, !deleted else { return false }
        return phase == .writing || phase == .review
    }

    /// Пустой черновик без оценки — пусто и на сервере, и на устройстве: удаляется сразу, без окна подтверждения.
    var deletesWithoutAsking: Bool {
        evaluation == nil && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && serverBody.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Удалить эссе на сервере, затем его строку в «Моих эссе» и копию текста на устройстве. Эссе, которого на сервере
    /// уже нет (404 `not_found` — удалено с другого устройства), считается удалённым. true — удалено: экраны этого
    /// эссе закрываются сами (`deleted`). Отказ оставляет эссе как было: отложенные сохранения идут своим чередом, а
    /// набранное не теряется.
    func delete() async -> Bool {
        guard canDelete, !deleting else { return false }
        deleting = true
        deleteProblem = nil
        defer { deleting = false }
        do {
            try await essays.api.deleteEssay(id)
        } catch {
            guard !essays.retired else { return false }
            // Уже удалено — 404 с кодом договора `not_found`. 404 без него — ответ не нашего сервера (страница прокси):
            // эссе на месте, как на вебе (`removeEssay`) и в Android.
            guard case .server(404, "not_found", _) = error else {
                deleteProblem = deleteFailure(error)
                return false
            }
        }
        guard !essays.retired else { return false }
        localTask?.cancel()
        localTask = nil
        serverTask?.cancel()
        serverTask = nil
        // Отметку «удалено» forget ставит до первой паузы: сохранение, что ещё ждёт паузы, уход с экрана (flush) или
        // второе окно с этим эссе не вернут текст ни на устройство, ни на сервер.
        await essays.forget(id)
        return true
    }

    private func deleteFailure(_ error: APIFailure) -> EssayDeleteProblem? {
        switch error {
        case .offline: return .offline
        case let .server(_, code, _) where code == "essay_evaluation_pending": return .evaluating
        default:
            // 401 — на вход, отмена — ничего; сбой сервера уходит в client_errors.
            return essays.handle(error, route: "essay-delete") == nil ? nil : .failed
        }
    }

    // MARK: - Оценка

    /// «Отправить на оценку»: меньше 50 слов — сразу ответ без запроса; иначе текст — на сервер, затем оценка.
    func submit() async {
        guard editable, !deleting, let essay else { return }
        problem = nil
        deleteProblem = nil
        guard words >= EssayText.minimumWords else {
            problem = .tooShort
            return
        }
        phase = .evaluating
        guard await flush() else {
            // Выход посреди сохранения: экран прежнего входа уже не показывается.
            if !essays.retired {
                phase = .writing
                problem = saveProblem ?? .failed
            }
            return
        }
        do {
            let minutes = essay.timed ? EssayText.minutes(from: essay.startedAt, to: essays.now()) : nil
            let result = try await essays.api.evaluateEssay(id, minutes: minutes)
            scored(result.evaluation, quota: result.quota)
        } catch {
            guard !essays.retired else { return }
            if mayStillRun(error, route: "essay-evaluate") {
                await waitForServer(after: essay, origin: .writing, failure: .scoringFailed)
            } else {
                phase = .writing
                problem = essays.handle(error, route: "essay-evaluate")
            }
        }
    }

    private func scored(_ evaluation: EssayEvaluation, quota: EssayQuota?) {
        guard !essays.retired else { return }
        deleteProblem = nil
        // Текст эссе — тот, что оценён: правка абзаца сверяется с сервером по нему, а не по тексту при старте.
        essay?.body = evaluation.body
        essay?.evaluation = evaluation
        essay?.rewrites = []
        if let quota { essays.update(quota) }
        phase = .review
        let essays = essays
        let id = id
        Task {
            do { try await essays.drafts.remove(id) } catch {
                essays.report("essay draft remove failed: \(TrainingStore.reason(error))")
            }
            await essays.load()
        }
    }

    /// Ответ потерян (сеть, обрыв, чужое тело) или сервер говорит, что оценка этого эссе уже идёт: результат может
    /// появиться на сервере, и повторная отправка списала бы вторую оценку (находка обзора Android, 10.12.2026).
    /// 5xx без кода договора — тоже неизвестность: сервер мог записать оценку или проверку абзаца и упасть после
    /// (на чтении остатка), а повтор того же абзаца он отклонит 400 — результат остался бы невидим. Окончательны
    /// только отказы модели с кодом: «не удалось оценить» (502) и «оценка выключена» (503) — ничего не записано.
    private func mayStillRun(_ error: APIFailure, route: String) -> Bool {
        switch error {
        case .offline: return true
        case .unexpected:
            _ = essays.handle(error, route: route)
            return true
        case let .server(status, code, _):
            if code == "essay_evaluation_pending" { return true }
            guard status >= 500, !Self.scoringRefusals.contains(code) else { return false }
            _ = essays.handle(error, route: route)
            return true
        case .unauthorized, .cancelled: return false
        }
    }

    private static let scoringRefusals: Set<String> = ["essay_scoring_failed", "essay_scoring_unavailable"]

    /// «Читаем эссе…», пока сервер не доведёт идущую оценку или проверку абзаца; потом — её результат, а если его нет
    /// (модель не ответила, оценка снята без списания) — прежний экран, и отправить можно снова.
    private func waitForServer(after before: Essay, origin: Phase, failure: EssayProblem?) async {
        phase = .evaluating
        problem = nil
        unsettled = nil
        var last = failure
        let deadline = essays.now().addingTimeInterval(Self.waitLimit)
        while true {
            do { try await essays.sleep(Self.pollInterval) } catch { return }
            guard !essays.retired else { return }
            let remaining = deadline.timeIntervalSince(essays.now())
            guard remaining > 0 else { break }
            do {
                let fresh = essays.received(try await Self.essay(essays.api, id, within: remaining))
                guard !essays.retired else { return }
                if fresh.evaluating { continue }
                settle(fresh, after: before, origin: origin, failure: failure)
                return
            } catch {
                // Без сети — ждём дальше: сеть вернётся, а оценка на сервере идёт своим чередом.
                guard let shown = essays.handle(error, route: "essay-wait") else { return }
                last = shown
            }
        }
        // Срок вышел без результата, а сервер ещё может его записать: следующая проверка абзаца сначала читает эссе.
        unsettled = before
        phase = origin
        problem = last
    }

    /// `getEssay` не дольше оставшегося срока ожидания: висящий запрос (таймаут сессии — 15–30 с) не продлевает его.
    /// Не дождались — как без сети.
    private nonisolated static func essay(_ api: API, _ id: String, within seconds: TimeInterval)
        async throws(APIFailure) -> Essay
    {
        let first = await withTaskGroup(of: Result<Essay, APIFailure>?.self) { group in
            group.addTask {
                do throws(APIFailure) { return .success(try await api.essay(id)) } catch { return .failure(error) }
            }
            group.addTask {
                try? await Task.sleep(for: .seconds(seconds))
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
        guard let first else { throw .offline }
        return try first.get()
    }

    private func settle(_ fresh: Essay, after before: Essay, origin: Phase, failure: EssayProblem?) {
        // Оценка или проверка абзаца кончилась: «эссе сейчас оценивается» больше не правда.
        deleteProblem = nil
        if let evaluation = fresh.evaluation, evaluation.id != before.evaluation?.id {
            essay = fresh
            scored(evaluation, quota: nil)
            return
        }
        let known = Set(before.rewrites.map(\.id))
        if let rewrite = fresh.rewrites.last(where: { !known.contains($0.id) }) {
            essay = fresh
            edits[rewrite.paragraph] = nil
            phase = .rewritten(rewrite)
            Task { await essays.load() }
            return
        }
        essay?.evaluating = false
        phase = origin
        problem = failure
    }

    // MARK: - Оценка и переписывание абзаца

    var evaluation: EssayEvaluation? { essay?.evaluation }
    /// Абзацы оценённого текста: номера советов — индексы здесь.
    var scoredParagraphs: [String] { EssayText.paragraphs(evaluation?.body ?? "") }
    /// Абзацы текущего текста эссе: после проверки абзаца сервер заменяет его в тексте, число абзацев то же.
    var paragraphs: [String] { EssayText.paragraphs(essay?.body ?? "") }
    var canRewrite: Bool { evaluation != nil && !readOnly }

    /// Совет к абзацу, если он есть.
    func tip(for paragraph: Int) -> (number: Int, tip: EssayTip)? {
        evaluation?.tips.enumerated().first { $0.element.paragraph == paragraph }.map { ($0.offset + 1, $0.element) }
    }

    /// «Переписать абзац»: по умолчанию выбран абзац первого совета, можно любой (решение Даши 09.12.2026).
    func startRewrite() {
        guard canRewrite else { return }
        problem = nil
        deleteProblem = nil
        let first = evaluation?.tips.first?.paragraph ?? 0
        paragraph = paragraphs.indices.contains(first) ? first : 0
        phase = .rewriting
    }

    func select(_ index: Int) {
        guard paragraphs.indices.contains(index) else { return }
        paragraph = index
    }

    /// Правка выбранного абзаца прямо в тексте; правки других абзацев не теряются при переключении.
    var draft: String {
        get { edits[paragraph] ?? (paragraphs.indices.contains(paragraph) ? paragraphs[paragraph] : "") }
        set { edits[paragraph] = API.prefix(newValue, 5000) }
    }

    var draftWords: Int { EssayText.words(draft) }
    /// Проверка тратит оценку: тот же абзац (с точностью до пробелов) не отправляется — сервер ответил бы 400.
    var canCheck: Bool {
        let new = EssayText.oneParagraph(draft)
        let old = paragraphs.indices.contains(paragraph) ? EssayText.normalized(paragraphs[paragraph]) : ""
        return !checking && !new.isEmpty && EssayText.normalized(new) != old
    }

    /// «Писали N минут — дольше 30» — только у эссе с таймером (решение Даши 10.12.2026).
    var overTimeMinutes: Int? {
        guard essay?.timed == true, let evaluation, evaluation.overTime else { return nil }
        return evaluation.minutes
    }

    /// «Проверить абзац»: тратит одну оценку из 20; нового балла нет.
    func checkRewrite() async {
        guard phase == .rewriting, canCheck else { return }
        if let pending = unsettled {
            guard await recheck(pending) else { return }
        }
        guard phase == .rewriting, let before = essay else { return }
        let index = paragraph
        let text = EssayText.oneParagraph(draft)
        checking = true
        problem = nil
        defer { checking = false }
        do {
            let result = try await essays.api.rewriteEssay(id, paragraph: index, text: text)
            guard !essays.retired else { return }
            essay?.body = result.body
            essay?.rewrites.append(result.rewrite)
            essays.update(result.quota)
            unsettled = nil
            // Правка уходит вместе с отправленным текстом; дописанное после отправки остаётся черновиком абзаца.
            if let edit = edits[index], EssayText.oneParagraph(edit) == text { edits[index] = nil }
            // Экран мог уйти с правки (закрыли поверх): ответ ложится в список переписанных, а не уводит на «было — стало».
            if phase == .rewriting { phase = .rewritten(result.rewrite) }
            Task { await essays.load() }
        } catch {
            guard !essays.retired else { return }
            if mayStillRun(error, route: "essay-rewrite") {
                checking = false
                await waitForServer(after: before, origin: .rewriting, failure: .scoringFailed)
            } else {
                problem = essays.handle(error, route: "essay-rewrite")
            }
        }
    }

    /// Прошлое ожидание кончилось без ответа: проверка могла дойти до конца на сервере, и повтор того же абзаца он
    /// отклонил бы 400 — «было — стало» осталось бы невидимым. Сначала эссе: новая проверка есть — показывается она.
    /// true — проверки на сервере нет, абзац можно отправлять.
    private func recheck(_ pending: Essay) async -> Bool {
        checking = true
        problem = nil
        defer { checking = false }
        do {
            let fresh = essays.received(try await essays.api.essay(id))
            guard !essays.retired else { return false }
            if fresh.evaluating {
                checking = false
                await waitForServer(after: pending, origin: .rewriting, failure: .scoringFailed)
                return false
            }
            unsettled = nil
            let known = Set(pending.rewrites.map(\.id))
            guard fresh.rewrites.contains(where: { !known.contains($0.id) }) else { return true }
            settle(fresh, after: pending, origin: .rewriting, failure: nil)
            return false
        } catch {
            guard !essays.retired else { return false }
            problem = essays.handle(error, route: "essay")
            return false
        }
    }

    /// «Назад к советам» и «Готово» после «было — стало». Пока абзац проверяется, назад не уйти: ответ увёл бы
    /// с советов на «было — стало» посреди чтения.
    func backToReview() {
        guard !checking else { return }
        problem = nil
        phase = .review
    }

    /// «Другой абзац» после «было — стало».
    func anotherParagraph() {
        problem = nil
        phase = .rewriting
    }

    /// Проверенный раньше абзац из списка под оценкой.
    func show(_ rewrite: EssayRewrite) {
        phase = .rewritten(rewrite)
    }
}

/// Почему эссе не удалилось (#78) — свои тексты, а не общие отказы эссе.
enum EssayDeleteProblem: Equatable, Sendable {
    /// «Нет сети — удалить эссе можно, когда сеть вернётся».
    case offline
    /// 409 `essay_evaluation_pending`: идёт оценка или проверка абзаца — удалить после неё.
    case evaluating
    /// «Не получилось удалить. Попробуйте ещё раз.»
    case failed
}
