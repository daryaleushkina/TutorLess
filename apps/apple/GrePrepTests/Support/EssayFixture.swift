import Foundation
import GPAPI

@testable import GrePrep

/// Эссе по договору для тестов и снимков: свой текст-образец (не настоящих учеников), темы и оценка как у подмены
/// сервера (`internal/essay/fake.go`): советы цитируют первый и последний абзацы.
enum EssayFixture {
    static let id = "6f1c9a52-7d3e-4b8a-9c21-5e0d4a7b8c90"
    /// Полдень UTC: дата строки и сброса не съезжает на соседний день ни в одном часовом поясе Мака.
    static let started = Date(timeIntervalSince1970: 1_796_904_000)
    static let resets = Date(timeIntervalSince1970: 1_799_928_000)

    static let paragraphs = [
        "Closing a city center to cars is usually presented as simple gain: cleaner air, quieter streets, safer crossings. I agree that most residents benefit, but the claim that everyone does goes too far.",
        "The strongest case for the claim is what happens to public space. A single traffic lane moves a few hundred cars an hour; the same strip, given to pedestrians and trees, becomes a place where people stay.",
        "Yet everyone includes people for whom the car is a necessity. An elderly resident with limited mobility or a nurse finishing a night shift can face a longer and harder day.",
        "The cities where car-free centers work best pair the ban with exceptions: delivery windows in the early morning, permits for residents with disabilities and frequent night buses.",
        "In the end, closing a center to cars makes a city better for most of its residents, but only if policy is built around the people the car still serves.",
    ]
    static var body: String { paragraphs.joined(separator: "\n\n") }

    static func quota(remaining: Int = 17, limit: Int = 20) -> EssayQuota {
        EssayQuota(limit: limit, used: limit - remaining, remaining: remaining, resetsAt: resets)
    }

    static let topics: [EssayTopic] = [
        .init(
            id: "local-languages",
            claim:
                "Governments should spend more on keeping local languages alive than on teaching one global language.",
            instructions: "Write a response in which you discuss the extent to which you agree or disagree."),
        .init(
            id: "outsiders",
            claim: "The most important discoveries usually come from people working outside the recognized experts.",
            instructions: "Write a response in which you discuss the extent to which you agree or disagree."),
        .init(
            id: "car-free",
            claim: "A city that closes its center to cars becomes a better place to live for everyone.",
            instructions:
                "Write a response in which you discuss the extent to which you agree or disagree with the claim."),
    ]

    static func topicsJSON(_ topics: [EssayTopic] = topics, quota: EssayQuota = quota(remaining: 18)) -> String {
        ShellFixture.json(
            EssayTopics(
                topics: topics,
                poolUrl:
                    "https://www.ets.org/gre/test-takers/general-test/prepare/content/analytical-writing/issue.html",
                quota: quota))
    }

    static let tips: [EssayTip] = [
        .init(
            kind: .argument, title: "Ответ на возражение — без единого примера",
            quote: "The cities where car-free centers work best",
            body: "Какие города? Назовите один город и что там изменилось.", paragraph: 3, more: 0),
        .init(
            kind: .coherence, title: "Вывод повторяет вступление",
            quote: "makes a city better for most of its residents",
            body: "Закончите тем, что следует из ваших доводов.", paragraph: 4, more: 0),
        .init(
            kind: .language, title: "Пропущен артикль", quote: "as simple gain",
            body: "Перед исчисляемым существительным в единственном числе нужен артикль: a simple gain.",
            paragraph: 0, more: 4),
    ]

    static func evaluation(
        body: String = body, minutes: Int? = 34, low: Double = 3.5, high: Double = 4.5, nearest: Double = 4
    ) -> EssayEvaluation {
        EssayEvaluation(
            id: "0b7e5c1d-2a3f-4e6b-8c9d-1f2e3a4b5c6d", essayId: id, createdAt: started.addingTimeInterval(2100),
            body: body, words: EssayText.words(body), band: .init(low: low, high: high, nearest: nearest), tips: tips,
            minutes: minutes, overTime: (minutes ?? 0) > 30)
    }

    static let rewrite = EssayRewrite(
        id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", paragraph: 3, before: paragraphs[3],
        after:
            "This does not defeat the claim so much as qualify it. Pontevedra, in Spain, closed its center to through traffic in 1999, yet delivery vans may still stop there for short periods.",
        comment:
            "Теперь у ответа есть город и конкретные исключения. Будет ещё сильнее, если показать, кому это помогло.",
        applied: .yes, createdAt: started.addingTimeInterval(2400))

    static func essay(
        body: String = body, timed: Bool = true, kind: Components.Schemas.EssayKind = .training,
        evaluation: EssayEvaluation? = nil, rewrites: [EssayRewrite] = [], savedAt: Date? = nil,
        evaluating: Bool = false
    ) -> Essay {
        Essay(
            id: id, kind: kind, topicId: "car-free", claim: topics[2].claim, instructions: topics[2].instructions,
            body: body, timed: timed, startedAt: started, savedAt: savedAt ?? started.addingTimeInterval(60),
            words: EssayText.words(body), evaluating: evaluating, evaluation: evaluation, rewrites: rewrites)
    }

    static func listJSON(_ items: [EssaySummary] = summaries, quota: EssayQuota = quota()) -> String {
        ShellFixture.json(EssayList(items: items, quota: quota))
    }

    static let summaries: [EssaySummary] = [
        .init(
            id: id, kind: .training, claim: topics[2].claim, createdAt: started, words: 180, evaluating: false,
            band: .init(low: 3.5, high: 4.5, nearest: 4), evaluatedAt: started.addingTimeInterval(2100)),
        .init(
            id: "1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a", kind: .training, claim: topics[0].claim,
            createdAt: started.addingTimeInterval(-86_400), words: 40, evaluating: false),
        .init(
            id: "2e3d4c5b-6a7f-4e8d-9cab-1f2e3d4c5b6a", kind: .mock,
            claim: "Educational institutions should actively encourage their students to choose fields of study.",
            createdAt: started.addingTimeInterval(-3 * 86_400), words: 320, evaluating: false,
            band: .init(low: 4, high: 5, nearest: 4.5), evaluatedAt: started.addingTimeInterval(-3 * 86_400)),
    ]

    /// Подменный сервер эссе: список, темы и одно эссе.
    static func stub(_ server: StubServer, essay: Essay = essay(), items: [EssaySummary] = summaries) {
        server.on("GET /api/essays", .json(200, listJSON(items)))
        server.on("GET /api/essays/topics", .json(200, topicsJSON()))
        server.on("GET /api/essays/\(essay.id)", .json(200, ShellFixture.json(essay)))
    }
}

/// Часы теста: идут только паузами модели (автосохранение, ожидание оценки) и сдвигами из теста.
final class EssayClock: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Date

    init(_ start: Date) { value = start }

    var now: Date { lock.withLock { value } }

    func advance(by seconds: TimeInterval) { lock.withLock { value = value.addingTimeInterval(seconds) } }

    func advance(by duration: Duration) {
        advance(by: Double(duration.components.seconds) + Double(duration.components.attoseconds) / 1e18)
    }
}

/// Модель «Эссе» поверх подменного сервера: время и пауза автосохранения — из теста; прошедшая пауза двигает часы.
@MainActor
func essayModel(
    _ server: StubServer, network: NetworkMonitor = NetworkMonitor(), drafts: EssayDrafts = temporaryEssayDrafts(),
    now: Date = EssayFixture.started.addingTimeInterval(41 * 60 + 18), clock: EssayClock? = nil,
    sleep: @escaping EssayModel.Sleep = { _ in }, unauthorized: @escaping () -> Void = {}, reports: Reports = Reports()
) -> EssayModel {
    let clock = clock ?? EssayClock(now)
    return EssayModel(
        api: API(config: server.config(), session: server.session, tokens: MemoryTokenStore("t")), network: network,
        drafts: drafts,
        sleep: { duration in
            try await sleep(duration)
            clock.advance(by: duration)
        }, now: { clock.now }, unauthorized: unauthorized, report: { message, _ in reports.add(message) })
}

/// Лежит ли на устройстве текст эссе: запись идёт в фоне, проверка ждёт файл, а не паузу.
func essayDraftExists(_ drafts: EssayDrafts, _ id: String = EssayFixture.id) -> Bool {
    FileManager.default.fileExists(atPath: drafts.directory.appending(path: id + ".json").path)
}

func temporaryEssayDrafts() -> EssayDrafts {
    EssayDrafts(
        directory: FileManager.default.temporaryDirectory.appending(
            path: "Application Support \(UUID().uuidString)/trainings/essays"))
}

/// Текст эссе на устройстве, прочитанный сразу, без очереди хранилища: ожидающая проверка не может ждать `await`.
func essayDraftBody(_ drafts: EssayDrafts, _ id: String = EssayFixture.id) -> String? {
    guard let data = try? Data(contentsOf: drafts.directory.appending(path: id + ".json")) else { return nil }
    return (try? JSONDecoder().decode(EssayDrafts.Draft.self, from: data))?.body
}
