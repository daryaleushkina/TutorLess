package dev.greprepapp.app.testing

import dev.greprepapp.api.apis.TheoryApi
import dev.greprepapp.api.models.Difficulty
import dev.greprepapp.api.models.Explanation
import dev.greprepapp.api.models.LocalizedText
import dev.greprepapp.api.models.NumericAnswer
import dev.greprepapp.api.models.NumericEntry
import dev.greprepapp.api.models.OptionExplanation
import dev.greprepapp.api.models.OptionGroup
import dev.greprepapp.api.models.Question
import dev.greprepapp.api.models.QuestionOption
import dev.greprepapp.api.models.QuestionType
import dev.greprepapp.api.models.Section
import dev.greprepapp.api.models.TheoryArticle
import dev.greprepapp.api.models.TheoryBlock
import dev.greprepapp.api.models.TheoryBlockKind
import dev.greprepapp.api.models.TheorySection
import dev.greprepapp.api.models.TheoryTableRow
import kotlinx.coroutines.CompletableDeferred
import retrofit2.Response

/**
 * Статьи теории для тестов — те же две маленькие, что у сервера (server/internal/theory/testdata/theory.json): свои,
 * не из платного контента. contrast-signals — с таблицей и проверкой TC, geometry — со схемой и проверками
 * сравнения и числа.
 */
object TheoryFixtures {
    private fun text(
        ru: String,
        en: String = ru,
    ) = LocalizedText(ru = ru, en = en)

    val contrastCheck =
        Question(
            id = "7e000000-0000-4000-8000-000000000001",
            questionType = QuestionType.TEXT_COMPLETION,
            section = Section.VERBAL,
            topicId = "contrast-signals",
            topicTitle = Fixtures.contrast,
            difficulty = Difficulty.EASY,
            prompt = "The sample paragraph was short, but its argument was surprisingly ___.",
            groups =
                listOf(
                    OptionGroup(
                        listOf(
                            QuestionOption("A", "brief"),
                            QuestionOption("B", "thorough"),
                            QuestionOption("C", "hasty"),
                            QuestionOption("D", "thin"),
                            QuestionOption("E", "vague"),
                        ),
                    ),
                ),
            selectCount = 1,
            answer = listOf("B"),
            explanation =
                Explanation(
                    solution = text("*but* спорит с «коротким»: нужна полнота — *thorough*.", "*But* argues with “short”: *thorough*."),
                    options =
                        listOf(
                            OptionExplanation("A", text("Повторяет «короткий», а не спорит с ним.", "Repeats “short”.")),
                            OptionExplanation("C", text("Ещё один недостаток — спора нет.", "Another flaw — no contrast.")),
                            OptionExplanation("D", text("Тот же недостаток, что «короткий».", "The same flaw as “short”.")),
                            OptionExplanation(
                                "E",
                                text("Недостаток, а после *but* нужен плюс.", "A flaw; after *but* we need a strength."),
                            ),
                        ),
                ),
            hasTheory = true,
        )

    val contrast =
        TheoryArticle(
            topicId = "contrast-signals",
            title = Fixtures.contrast,
            section = Section.VERBAL,
            minutes = 2,
            sections =
                listOf(
                    TheorySection(
                        id = "flip-the-clue",
                        title = text("Сигнал переворачивает подсказку", "A signal flips the clue"),
                        blocks =
                            listOf(
                                TheoryBlock(
                                    TheoryBlockKind.TEXT,
                                    text =
                                        text(
                                            "Слова *although*, *but* и *yet* обещают, что вторая часть фразы спорит с первой.",
                                            "Words like *although*, *but* and *yet* promise that the second half argues with the first.",
                                        ),
                                ),
                                TheoryBlock(
                                    TheoryBlockKind.STEPS,
                                    items =
                                        listOf(
                                            text("Найдите слово-сигнал и подсказку перед ним.", "Find the signal word and the clue."),
                                            text("Подберите своё слово с обратным смыслом.", "Predict a word with the opposite sense."),
                                        ),
                                ),
                                TheoryBlock(
                                    TheoryBlockKind.TRAPS,
                                    items =
                                        listOf(
                                            text("Вариант повторяет подсказку, а не спорит с ней.", "The option repeats the clue."),
                                            text("Два сигнала подряд отменяют друг друга.", "Two signals in a row cancel out."),
                                        ),
                                ),
                                TheoryBlock(
                                    TheoryBlockKind.TABLE,
                                    head = listOf(text("Сигнал", "Signal"), text("Что делает", "What it does")),
                                    rows =
                                        listOf(
                                            TheoryTableRow(listOf(text("*although*", "although"), text("переворачивает", "flips"))),
                                            TheoryTableRow(listOf(text("*yet*", "yet"), text("переворачивает", "flips"))),
                                        ),
                                ),
                                TheoryBlock(
                                    TheoryBlockKind.EXAMPLE,
                                    prompt = "The test lamp was cheap,\nyet it proved remarkably ___.",
                                    solution =
                                        text(
                                            "*yet* спорит с «дешёвой»: нужна похвала — *durable*.",
                                            "*Yet* argues with “cheap”: the blank needs praise — *durable*.",
                                        ),
                                ),
                                TheoryBlock(TheoryBlockKind.CHECK, question = contrastCheck),
                            ),
                    ),
                ),
        )

    const val TRIANGLE =
        "<svg viewBox=\"0 0 200 120\" xmlns=\"http://www.w3.org/2000/svg\">" +
            "<polygon points=\"20,100 180,100 70,20\" class=\"line area\"/>" +
            "<circle cx=\"70\" cy=\"20\" r=\"3\" class=\"point\"/>" +
            "<text x=\"34\" y=\"94\" class=\"label-small\">50°</text>" +
            "<text x=\"150\" y=\"94\" class=\"label-small\">60°</text>" +
            "<text x=\"70\" y=\"44\" text-anchor=\"middle\" class=\"label-accent\">" +
            "x<tspan dy=\"4\" class=\"label-small\">1</tspan></text>" +
            "</svg>"

    /**
     * Все элементы, классы и преобразования белого списка в одной схеме — как в настоящих статьях: круги Эйлера с дугой,
     * числовая прямая с точками, пунктирная стрелка, повёрнутая подпись, нижний индекс и незнакомый элемент.
     */
    const val RICH_DIAGRAM =
        "<svg viewBox=\"0 0 420 240\" xmlns=\"http://www.w3.org/2000/svg\">" +
            "<circle cx=\"110\" cy=\"90\" r=\"70\" class=\"line area\"/>" +
            "<circle cx=\"200\" cy=\"90\" r=\"70\" class=\"line thin area\"/>" +
            "<path d=\"M155,36 A70,70 0 0,1 155,144 A70,70 0 0,1 155,36 Z\" class=\"line accent area-accent\"/>" +
            "<path d=\"M10,10 L\" class=\"line\"/>" +
            "<text x=\"155\" y=\"90\" text-anchor=\"middle\" dominant-baseline=\"middle\" class=\"label-accent\">answer</text>" +
            "<g class=\"muted\" transform=\"translate(300, 20)\">" +
            "<rect x=\"0\" y=\"0\" width=\"100\" height=\"44\" rx=\"10\"/>" +
            "<text x=\"94\" y=\"6\" text-anchor=\"end\" dominant-baseline=\"hanging\" class=\"label-small\">clue</text>" +
            "</g>" +
            "<line x1=\"300\" y1=\"120\" x2=\"400\" y2=\"120\" class=\"line dashed bold\"/>" +
            "<polyline points=\"392,114 400,120 392,126\" class=\"line bold\"/>" +
            "<ellipse cx=\"350\" cy=\"160\" rx=\"30\" ry=\"12\" class=\"area-accent\"/>" +
            "<line x1=\"20\" y1=\"200\" x2=\"400\" y2=\"200\" class=\"line\"/>" +
            "<circle cx=\"80\" cy=\"200\" r=\"5\" class=\"point\"/>" +
            "<circle cx=\"200\" cy=\"200\" r=\"5\" class=\"point accent\"/>" +
            "<circle cx=\"320\" cy=\"200\" r=\"5\" class=\"point muted\"/>" +
            "<text x=\"80\" y=\"226\" text-anchor=\"middle\" class=\"label-small muted\">a<tspan dy=\"4\">1</tspan>" +
            "<tspan dy=\"-4\"> &lt; b</tspan><tspan x=\"200\" dy=\"0\" class=\"label\">x</tspan></text>" +
            "<text x=\"20\" y=\"180\" transform=\"rotate(-90 20 180)\" class=\"label\">axis</text>" +
            "<image href=\"x.png\"/>" +
            "</svg>"

    val comparisonCheck =
        Fixtures.qc.copy(
            id = "7e000000-0000-4000-8000-000000000002",
            topicId = "geometry",
            topicTitle = text("Углы и треугольники", "Angles and triangles"),
            difficulty = Difficulty.EASY,
            condition = "In triangle ABC, angle A measures \\(40^\\circ\\) and angle B measures \\(70^\\circ\\).",
            quantityA = "The measure of angle C",
            quantityB = "\\(65^\\circ\\)",
            answer = listOf("A"),
            explanation =
                Explanation(
                    solution = text("\\(C = 180 - 40 - 70 = 70\\), а \\(70 > 65\\).", "\\(C = 180 - 40 - 70 = 70\\), and \\(70 > 65\\)."),
                    options =
                        listOf(
                            OptionExplanation("B", text("Так выйдет, если вычесть из \\(175\\).", "That comes from 175.")),
                            OptionExplanation("C", text("Угол C равен \\(70^\\circ\\), а не \\(65^\\circ\\).", "Angle C is 70.")),
                            OptionExplanation("D", text("Два угла известны — третий определён.", "Two angles fix the third.")),
                        ),
                ),
            hasTheory = true,
        )

    /** Дробь проверяется по значению: 50/56 = 25/28. */
    val fractionCheck =
        Question(
            id = "7e000000-0000-4000-8000-000000000003",
            questionType = QuestionType.NUMERIC_ENTRY,
            section = Section.QUANT,
            topicId = "geometry",
            topicTitle = text("Углы и треугольники", "Angles and triangles"),
            difficulty = Difficulty.EASY,
            prompt = "Angle x is 50° of a 56° angle. What fraction of the larger angle is x?",
            groups = emptyList(),
            selectCount = 0,
            answer = emptyList(),
            numericEntry = NumericEntry(NumericEntry.Format.FRACTION),
            numericAnswer = NumericAnswer(numerator = "25", denominator = "28"),
            explanation =
                Explanation(
                    text("\\(\\frac{50}{56} = \\frac{25}{28}\\).", "\\(\\frac{50}{56} = \\frac{25}{28}\\)."),
                    emptyList(),
                ),
            hasTheory = true,
        )

    val geometry =
        TheoryArticle(
            topicId = "geometry",
            title = text("Углы и треугольники", "Angles and triangles"),
            section = Section.QUANT,
            minutes = 3,
            sections =
                listOf(
                    TheorySection(
                        id = "triangle-angles",
                        title = text("Углы треугольника", "Angles of a triangle"),
                        blocks =
                            listOf(
                                TheoryBlock(
                                    TheoryBlockKind.TEXT,
                                    text =
                                        text(
                                            "Углы треугольника в сумме дают \\(180^\\circ\\).",
                                            "The angles of a triangle add up to \\(180^\\circ\\).",
                                        ),
                                ),
                                TheoryBlock(
                                    TheoryBlockKind.DIAGRAM,
                                    svg = TRIANGLE,
                                    alt = text("Треугольник с углами 50 и 60 градусов.", "A triangle with angles of 50 and 60 degrees."),
                                    caption = text("\\(x = 180 - 50 - 60 = 70\\)"),
                                ),
                                TheoryBlock(
                                    TheoryBlockKind.TABLE,
                                    head =
                                        listOf(
                                            text("Треугольник", "Triangle"),
                                            text("Стороны", "Sides"),
                                            text("Откуда", "Where it comes from"),
                                        ),
                                    rows =
                                        listOf(
                                            TheoryTableRow(
                                                listOf(
                                                    text("45-45-90"),
                                                    text("\\(x : x : x\\sqrt{2}\\)"),
                                                    text("половина квадрата, гипотенуза — его диагональ", "half a square"),
                                                ),
                                            ),
                                            TheoryTableRow(
                                                listOf(
                                                    text("30-60-90"),
                                                    text("\\(x : x\\sqrt{3} : 2x\\)"),
                                                    text("половина равностороннего треугольника", "half an equilateral triangle"),
                                                ),
                                            ),
                                        ),
                                ),
                                TheoryBlock(TheoryBlockKind.CHECK, question = comparisonCheck),
                                TheoryBlock(TheoryBlockKind.CHECK, question = fractionCheck),
                            ),
                    ),
                ),
        )
}

/** Подменный клиент теории: что ответить и о чём спросили. */
class FakeTheoryApi : TheoryApi {
    val articles = mutableMapOf<String, Reply<TheoryArticle>>()
    var gate: CompletableDeferred<Unit>? = null
    val calls = mutableListOf<String>()

    override suspend fun getTheory(topicId: String): Response<TheoryArticle> {
        calls += topicId
        gate?.await()
        return (articles[topicId] ?: Reply.Error(404, "not_found")).toResponse()
    }
}
