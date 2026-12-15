import Foundation
import GPAPI

@testable import GrePrep

/// Статьи теории для тестов — две свои маленькие из `server/internal/theory/testdata/theory.json` (те же, что у
/// сервера и стенда e2e веба), переложенные в ответ `GET /api/theory/{topicId}` так же, как это делает сервер:
/// название и раздел — от темы набора разработки, мини-проверки — только видов из возможностей клиента.
enum TheoryFixture {
    private final class ResourceBundle: NSObject {}
    typealias Text = Components.Schemas.LocalizedText

    private struct File: Decodable { let articles: [Article] }
    private struct Article: Decodable {
        let topic: String
        let minutes: Int
        let sections: [Section]
    }
    private struct Section: Decodable {
        let id: String
        let title: Text
        let blocks: [Block]
    }
    private struct Block: Decodable {
        let kind: String
        let text: Text?
        let items: [Text]?
        let head: [Text]?
        let rows: [[Text]]?
        let prompt: String?
        let solution: Text?
        let svg: String?
        let alt: Text?
        let caption: Text?
        let question: Check?
    }
    private struct Check: Decodable {
        struct Body: Decodable {
            let prompt: String
            let condition: String?
            let quantityA: String?
            let quantityB: String?
            let groups: [Components.Schemas.OptionGroup]
            let selectCount: Int
            let numericEntry: NumericEntry?
        }
        let id: String
        let type: String
        let body: Body
        let answer: [String]
        let numericAnswer: NumericAnswer?
        let explanation: Components.Schemas.Explanation
    }
    private struct Seed: Decodable {
        struct Topic: Decodable {
            let id: String
            let section: Components.Schemas.Section
            let title: Text
        }
        let topics: [Topic]
    }

    private static func resource(_ name: String) -> Data {
        let url = Bundle(for: ResourceBundle.self).url(forResource: name, withExtension: "json")!
        return try! Data(contentsOf: url)
    }

    static func article(_ topicID: String) -> TheoryArticle {
        let file = try! JSONDecoder().decode(File.self, from: resource("theory"))
        let topic = try! JSONDecoder().decode(Seed.self, from: resource("questions")).topics.first { $0.id == topicID }!
        let source = file.articles.first { $0.topic == topicID }!
        return TheoryArticle(
            topicId: topicID, title: topic.title, section: topic.section, minutes: source.minutes,
            sections: source.sections.map { section in
                .init(
                    id: section.id, title: section.title,
                    blocks: section.blocks.compactMap { block(in: $0, topic: topic, minutes: source.minutes) })
            })
    }

    private static func block(in block: Block, topic: Seed.Topic, minutes: Int) -> TheoryBlock? {
        var question: Question?
        if let check = block.question {
            // Сервер не отдаёт проверки видов, которых нет в X-Training-Capabilities клиента.
            guard let type = Components.Schemas.QuestionType(rawValue: check.type), API.trainingTypes.contains(type)
            else { return nil }
            question = Question(
                id: check.id, questionType: type, section: topic.section, topicId: topic.id, topicTitle: topic.title,
                difficulty: .easy, prompt: check.body.prompt, condition: check.body.condition,
                quantityA: check.body.quantityA, quantityB: check.body.quantityB, groups: check.body.groups,
                selectCount: check.body.selectCount, answer: check.answer, numericEntry: check.body.numericEntry,
                numericAnswer: check.numericAnswer, explanation: check.explanation,
                hasTheory: true, theoryMinutes: minutes)
        }
        return TheoryBlock(
            kind: block.kind, text: block.text, items: block.items, head: block.head,
            rows: block.rows?.map { .init(cells: $0) }, prompt: block.prompt, solution: block.solution, svg: block.svg,
            alt: block.alt, caption: block.caption, question: question)
    }

    static func json(_ article: TheoryArticle) -> String { TrainingFixture.json(article) }
}
