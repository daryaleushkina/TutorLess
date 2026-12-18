import CoreGraphics
import Testing

@testable import GrePrep

/// Таблица рисунка по варианту C (#133, решение Даши 16.12.2026): помещается — во всю рамку по своим ширинам; нет —
/// столбцы данных одной ширины, окно — закреплённый столбец и только целые столбцы; прокрутка и стрелки — по столбцам.
@Suite("Рисунки DI: таблица и края рамки")
struct FigureTableTests {
    @Test func fittingTableFillsTheFrameByItsOwnWidths() {
        let columns = FigureTableColumns.fit(
            pinnedNatural: 72, natural: [40, 60], narrowest: [40, 60], numbers: [40, 60], frame: 500)
        // Закреплённый 72 + 28 = 100, столбцы — не уже 96: 96 и 96; всего 292, рамка 500 — запас делится по ширинам.
        #expect(columns.visible == 2)
        #expect(columns.column == 0)
        #expect(columns.hidden == 0)
        #expect(columns.snaps == [0])
        #expect(abs(columns.pinned + columns.widths.reduce(0, +) - 500) < 0.001)
        #expect(abs(columns.pinned / columns.widths[0] - 100 / 96) < 0.001)
    }

    @Test func wideTableShowsOnlyWholeColumnsOfOneWidth() {
        let columns = FigureTableColumns.fit(
            pinnedNatural: 70, natural: Array(repeating: 180, count: 10), narrowest: Array(repeating: 60, count: 10),
            numbers: Array(repeating: 30, count: 10), frame: 400)
        // Закреплённый 98; рядом 302 — наименьшая ширина 96 входит трижды: три столбца по 302 / 3.
        #expect(columns.pinned == 98)
        #expect(columns.visible == 3)
        #expect(abs(columns.column - 302.0 / 3) < 0.001)
        #expect(columns.widths.allSatisfy { $0 == columns.column })
        #expect(columns.hidden == 7)
        #expect(columns.snaps.count == 8)
        #expect(columns.snaps.last.map { abs($0 - 7 * columns.column) < 0.001 } == true)
    }

    @Test func longWordOrNumberWidensTheColumnsAndPinnedStaysWithinHalfTheFrame() {
        let columns = FigureTableColumns.fit(
            pinnedNatural: 400, natural: [300, 300, 300], narrowest: [140, 20, 20], numbers: [20, 20, 20], frame: 400)
        // Закреплённый — не шире половины рамки; самое длинное слово 140 + 28 = 168 > 96 — в 200 входит один столбец.
        #expect(columns.pinned == 200)
        #expect(columns.visible == 1)
        #expect(columns.column == 200)
    }

    @Test func headerWordWiderThanTheRoomKeepsOneWholeColumn() {
        // Слово заголовка 240 не входит в 200 рядом с закреплённым, а числа входят: один целый столбец, слово
        // переносится внутри (как у веба после внешнего ревью #133).
        let columns = FigureTableColumns.fit(
            pinnedNatural: 400, natural: [300, 300], narrowest: [240, 30], numbers: [30, 30], frame: 400)
        #expect(columns.visible == 1)
        #expect(columns.column == 200)
        #expect(columns.hidden == 1)
    }

    @Test func numberWiderThanTheRoomGivesTheTableItsOwnLayout() {
        // Число 250 не входит в 200 — окно из целых столбцов невозможно: свои ширины, без прилипания и подписи.
        let columns = FigureTableColumns.fit(
            pinnedNatural: 400, natural: [300, 300], narrowest: [250, 30], numbers: [250, 30], frame: 400)
        #expect(columns.column == 0)
        #expect(columns.hidden == 0)
        #expect(columns.snaps == [0])
        #expect(columns.widths == [200, 200])
    }

    @Test func snapsGoToTheNearestColumnAndArrowsStepByOne() {
        let columns = FigureTableColumns(pinned: 100, widths: Array(repeating: 100, count: 5), visible: 2, column: 100)
        #expect(columns.snaps == [0, 100, 200, 300])
        #expect(columns.nearestSnap(to: 140) == 100)
        #expect(columns.nearestSnap(to: 160) == 200)
        #expect(columns.nearestSnap(to: 900) == 300)
        #expect(columns.step(from: 100, direction: 1) == 200)
        #expect(columns.step(from: 100.5, direction: 1) == 200)
        #expect(columns.step(from: 300, direction: 1) == 300)
        #expect(columns.step(from: 100, direction: -1) == 0)
        #expect(columns.step(from: 0, direction: -1) == 0)
        #expect(FigureTableColumns.empty.nearestSnap(to: 40) == 0)
        #expect(FigureTableColumns.empty.step(from: 0, direction: 1) == 0)
    }

    @Test func edgesCountWholeColumnsBehindEachSide() {
        let start = FigureEdges(offset: 0, content: 800, container: 400, column: 100, hidden: 4)
        #expect(!start.start && start.end && start.left == 0 && start.right == 4)
        let middle = FigureEdges(offset: 200, content: 800, container: 400, column: 100, hidden: 4)
        #expect(middle.start && middle.end && middle.left == 2 && middle.right == 2)
        // Дробная прокрутка не дотягивает до края на доли точки — край всё равно достигнут.
        let end = FigureEdges(offset: 399.5, content: 800, container: 400, column: 100, hidden: 4)
        #expect(end.start && !end.end && end.left == 4 && end.right == 0)
        let chart = FigureEdges(offset: 10, content: 600, container: 400)
        #expect(chart.start && chart.end && chart.left == 0 && chart.right == 0)
    }

    @MainActor @Test func swipeStartedOnAFigureDoesNotTurnTheReviewPage() {
        let exclusions = SwipeExclusions()
        exclusions.set("table", CGRect(x: 20, y: 100, width: 300, height: 200))
        #expect(exclusions.contains(CGPoint(x: 50, y: 150)))
        #expect(!exclusions.contains(CGPoint(x: 50, y: 350)))
        exclusions.remove("table")
        #expect(!exclusions.contains(CGPoint(x: 50, y: 150)))
    }
}
