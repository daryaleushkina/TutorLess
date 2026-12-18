import GPAPI

@testable import GrePrep

/// Задания Data Interpretation для снимков и сценариев — те же данные, что у веба (`e2e/figures.ts`) и Android
/// (`NewQuestionFixtures.kt`): кадры трёх платформ сравниваются рядом.
extension TrainingFixture {
    static let parcels = DataFigure(
        id: "weekly-parcels", kind: .bar, title: "Parcels sent by two depots", xLabel: "Day", yLabel: "Parcels",
        unit: "parcels", categories: ["Monday", "Tuesday", "Wednesday"],
        series: [
            .init(id: "east", label: "East", values: [18, 24, 30]),
            .init(id: "west", label: "West", values: [12, 20, 28]),
        ],
        description:
            "East sent 18, 24, and 30 parcels on Monday, Tuesday, and Wednesday. West sent 12, 20, and 28 parcels on those days."
    )

    static let orders = DataFigure(
        id: "daily-orders", kind: .line, title: "Orders received over four days", xLabel: "Day", yLabel: "Orders",
        unit: "orders", categories: ["1", "2", "3", "4"],
        series: [.init(id: "orders", label: "Orders", values: [6, 10, 14, 18])],
        description: "On days 1, 2, 3, and 4 the shop received 6, 10, 14, and 18 orders, respectively.")

    /// #116: линии с близкими и совпадающими значениями — подпись нижней точки уходит под её маркер.
    static let closeLines = DataFigure(
        id: "synthetic-close-lines", kind: .line, title: "Synthetic orders at two stores", xLabel: "Day",
        yLabel: "Orders", unit: "orders", categories: ["1", "2", "3", "4"],
        series: [
            .init(id: "a", label: "Store A", values: [6, 14, 9, 18]),
            .init(id: "b", label: "Store B", values: [7.25, 12, 9, 15.5]),
        ],
        description: "Synthetic orders at two stores over four days; Store A 6, 14, 9, 18; Store B 7.25, 12, 9, 15.5.")

    static var parcelsTable: DataFigure {
        var figure = parcels
        figure.id = "synthetic-table"
        figure.kind = .table
        figure.title = "Synthetic depot data table"
        return figure
    }

    /// Десять столбцов (#133): после переноса заголовков шесть помещались бы в одно окно.
    static var wideTable: DataFigure {
        var figure = parcelsTable
        figure.id = "synthetic-wide-table"
        figure.title = "Synthetic data from ten depots"
        figure.series = (0..<10).map { i in
            .init(id: "s\(i)", label: "Depot \(i + 1) — weekly parcels", values: [Double(i * 5), 0, Double(-i * 10)])
        }
        figure.description =
            "Synthetic table with ten depots; Monday values 0, 5, 10, 15, 20, 25, 30, 35, 40, 45; Tuesday all zero; "
            + "Wednesday 0, −10, −20, −30, −40, −50, −60, −70, −80, −90."
        return figure
    }

    /// Длины рядов не совпадают: рисунок не строится, вместо него — описание.
    static var brokenFigure: DataFigure {
        var figure = parcels
        figure.id = "synthetic-broken"
        figure.series[1].values = [12, 20]
        return figure
    }

    static var figureBar: Question {
        var q = sample(.multipleChoice)
        q.id = "00000000-0000-4000-8000-000000000090"
        q.questionType = .multipleChoiceMulti
        q.section = .quant
        q.topicId = "data-interpretation"
        q.topicTitle = .init(ru: "Чтение графиков и таблиц", en: "Data interpretation")
        q.prompt = "Select all days on which East sent exactly 6 more parcels than West."
        q.condition = nil
        q.groups = [.init(options: options(["Monday", "Tuesday", "Wednesday"]))]
        q.selectCount = 0
        q.answer = ["A"]
        q.figure = parcels
        q.explanation.solution = .init(
            ru: "Разности по дням: \\(18 - 12 = 6\\), \\(24 - 20 = 4\\), \\(30 - 28 = 2\\). "
                + "Подходит только понедельник.",
            en: "The daily differences are \\(18 - 12 = 6\\), \\(24 - 20 = 4\\), and \\(30 - 28 = 2\\). "
                + "Only Monday qualifies."
        )
        q.explanation.options = []
        return q
    }

    static var figureLine: Question {
        var q = sample(.multipleChoice)
        q.id = "00000000-0000-4000-8000-000000000091"
        q.section = .quant
        q.topicId = "data-interpretation"
        q.topicTitle = figureBar.topicTitle
        q.prompt = "By what percent did daily orders increase from day 1 to day 4?"
        q.condition = nil
        q.groups = [.init(options: options(["50%", "100%", "150%", "200%", "300%"]))]
        q.selectCount = 1
        q.answer = ["D"]
        q.figure = orders
        q.explanation.solution = .init(
            ru: "Заказов стало на \\(18 - 6 = 12\\) больше. "
                + "Относительно исходных 6 это \\(\\frac{12}{6} \\times 100\\% = 200\\%\\).",
            en: "Orders increased by \\(18 - 6 = 12\\). "
                + "Relative to the original 6, this is \\(\\frac{12}{6} \\times 100\\% = 200\\%\\)."
        )
        q.explanation.options = []
        return q
    }

    /// Варианты A, B, C… с заданными текстами.
    private static func options(_ texts: [String]) -> [Components.Schemas.QuestionOption] {
        texts.enumerated().map { i, text in .init(id: String(UnicodeScalar(UInt8(65 + i))), text: text) }
    }

    static func figureQuestion(_ base: Question, id: String, figure: DataFigure) -> Question {
        var q = base
        q.id = id
        q.figure = figure
        return q
    }

    static var figureLineClose: Question {
        figureQuestion(figureLine, id: "00000000-0000-4000-8000-000000000094", figure: closeLines)
    }
    static var figureTable: Question {
        figureQuestion(figureBar, id: "00000000-0000-4000-8000-000000000092", figure: parcelsTable)
    }
    static var figureWide: Question {
        figureQuestion(figureBar, id: "00000000-0000-4000-8000-000000000093", figure: wideTable)
    }
    static var figureBroken: Question {
        figureQuestion(figureBar, id: "00000000-0000-4000-8000-000000000095", figure: brokenFigure)
    }
}
