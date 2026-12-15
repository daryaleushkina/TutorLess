package dev.greprepapp.app.testing

import dev.greprepapp.api.models.DataFigure
import dev.greprepapp.api.models.DataSeries
import dev.greprepapp.api.models.Explanation
import dev.greprepapp.api.models.LocalizedText
import dev.greprepapp.api.models.NumericAnswer
import dev.greprepapp.api.models.NumericEntry
import dev.greprepapp.api.models.OptionGroup
import dev.greprepapp.api.models.Passage
import dev.greprepapp.api.models.PassageParagraph
import dev.greprepapp.api.models.PassageSentence
import dev.greprepapp.api.models.QuestionOption
import dev.greprepapp.api.models.QuestionType
import dev.greprepapp.api.models.Section

/** Только тестовые состояния макетов R7–R11b; ожидания арифметики читаются из общих примеров договора. */
object NewQuestionFixtures {
    val rcMulti = questionTypeExamples().first { it.name == "reading_multi_correct" }.question

    val passage =
        Passage(
            "deep-ocean",
            listOf(
                PassageParagraph(
                    listOf(
                        PassageSentence(
                            "s1",
                            "For decades, ecologists assumed that the deep ocean floor was nearly static, " +
                                "receiving only a slow drizzle of organic debris from the surface.",
                        ),
                        PassageSentence("s2", "Long-term camera studies have complicated that picture."),
                        PassageSentence(
                            "s3",
                            "At one site off California, researchers recorded sudden pulses of sinking material—so-called marine snow—" +
                                "that arrived within weeks of surface plankton blooms.",
                        ),
                    ),
                ),
                PassageParagraph(
                    listOf(
                        PassageSentence(
                            "s4",
                            "During these pulses, populations of sea cucumbers and other deposit feeders shifted noticeably, " +
                                "suggesting that the seafloor community responds to events far above it with surprising speed.",
                        ),
                        PassageSentence(
                            "s5",
                            "The findings do not mean that the abyss is as dynamic as a coastal reef; most of the time, change there remains slow.",
                        ),
                        PassageSentence(
                            "s6",
                            "But they imply that models treating the deep sea as a buffered, unchanging system may underestimate " +
                                "how quickly it reacts to warming at the surface.",
                        ),
                    ),
                ),
            ),
        )
    val rc =
        Fixtures.mc.copy(
            id = "00000000-0000-4000-8000-000000000031",
            section = Section.VERBAL,
            topicId = "reading-evidence",
            topicTitle = LocalizedText("Доказательства в тексте", "Evidence in passages"),
            prompt = "The passage suggests that the camera studies chiefly challenge which assumption?",
            passage = passage,
            groups =
                listOf(
                    OptionGroup(
                        listOf(
                            QuestionOption("A", "that marine snow reaches the seafloor only in winter"),
                            QuestionOption("B", "that the deep seafloor changes little over short periods"),
                            QuestionOption("C", "that deposit feeders depend on nearby coastal reefs"),
                            QuestionOption("D", "that plankton blooms are rare at the surface"),
                            QuestionOption("E", "that warming affects only the upper ocean"),
                        ),
                    ),
                ),
            answer = listOf("B"),
            explanation =
                Explanation(
                    LocalizedText(
                        "Камеры показали быстрые изменения. Это противоречит представлению о почти неизменном дне океана.",
                        "The cameras recorded rapid changes, challenging the assumption that the seafloor changes little.",
                    ),
                    emptyList(),
                ),
        )
    val sentence =
        rc.copy(
            id = "00000000-0000-4000-8000-000000000032",
            questionType = QuestionType.SELECT_IN_PASSAGE,
            prompt = "Select the sentence that limits how far the camera findings should be generalized.",
            groups = emptyList(),
            selectCount = 0,
            answer = listOf("s5"),
            explanation =
                Explanation(
                    LocalizedText(
                        "В пятом предложении автор уточняет: изменения на дне обычно остаются медленными.",
                        "The fifth sentence limits the conclusion: change on the seafloor usually remains slow.",
                    ),
                    emptyList(),
                ),
        )
    val multi =
        Fixtures.mc.copy(
            id = "00000000-0000-4000-8000-000000000033",
            questionType = QuestionType.MULTIPLE_CHOICE_MULTI,
            prompt = "\\(x\\) is an integer, and \\(3 < x^2 < 30\\). Which of the following could be the value of \\(x\\)?",
            groups =
                listOf(
                    OptionGroup(
                        listOf("−5", "−4", "−1", "2", "5", "6").mapIndexed {
                            i,
                            text,
                            ->
                            QuestionOption(('A' + i).toString(), text)
                        },
                    ),
                ),
            selectCount = 0,
            answer = listOf("A", "B", "D", "E"),
            topicId = "integer-properties",
            topicTitle = LocalizedText("Свойства целых чисел", "Integer properties"),
            explanation =
                Explanation(
                    LocalizedText(
                        "Из списка подходят −5, −4, 2 и 5: их квадраты больше 3 и меньше 30.",
                        "Of the listed values, −5, −4, 2, and 5 have squares greater than 3 and less than 30.",
                    ),
                    emptyList(),
                ),
        )
    val number =
        Fixtures.mc.copy(
            id = "00000000-0000-4000-8000-000000000034",
            questionType = QuestionType.NUMERIC_ENTRY,
            prompt = "A store sells pens for $1.25 each. How many dollars do 18 pens cost?",
            groups = emptyList(),
            selectCount = 0,
            answer = emptyList(),
            numericEntry = NumericEntry(NumericEntry.Format.NUMBER, unitBefore = "$"),
            numericAnswer = NumericAnswer(number = "22.50"),
            explanation =
                Explanation(
                    LocalizedText(
                        "\\(18 \\times 1{,}25 = 22{,}5\\) доллара.",
                        "\\(18 \\times 1.25 = 22.5\\) dollars.",
                    ),
                    emptyList(),
                ),
        )
    val fraction =
        number.copy(
            id = "00000000-0000-4000-8000-000000000035",
            prompt =
                "A bag holds 4 red, 6 blue, and 5 green marbles. One marble is drawn at random. " +
                    "What is the probability that it is not blue?",
            numericEntry = NumericEntry(NumericEntry.Format.FRACTION),
            numericAnswer = NumericAnswer(numerator = "3", denominator = "5"),
            explanation =
                Explanation(
                    LocalizedText(
                        "Не синих шаров 9 из 15: \\(\\frac{9}{15} = \\frac{3}{5}\\).",
                        "9 of 15 marbles are not blue: \\(\\frac{9}{15} = \\frac{3}{5}\\).",
                    ),
                    emptyList(),
                ),
        )

    // Формулы Quant (#23) — те же задания, что в сквозном сценарии веба (e2e/training-types.ts, formulaScreens).
    val formulaComparison =
        Fixtures.qc.copy(
            id = "00000000-0000-4000-8000-0000000000f1",
            condition = "\\(0 < x < 1\\)",
            quantityA = "\\(x^2\\)",
            quantityB = "\\(\\sqrt{x}\\)",
            explanation =
                Explanation(
                    LocalizedText(
                        "При \\(0 < x < 1\\) степень уменьшает число: \\(x^2 < x < \\sqrt{x}\\).",
                        "For \\(0 < x < 1\\), powers shrink the number: \\(x^2 < x < \\sqrt{x}\\).",
                    ),
                    Fixtures.qc.explanation.options,
                ),
        )

    // Длинная группа в растянутых скобках в узкой ячейке величины QC (#62): переносится внутри скобок и не мельчает;
    // рядом — корень с показателем под чертой (#61).
    val formulaLongGroup =
        formulaComparison.copy(
            id = "00000000-0000-4000-8000-0000000000f4",
            quantityA = "\\(\\left(1+\\frac{1}{2}+\\frac{1}{3}+\\frac{1}{4}\\right)^2\\)",
            quantityB = "\\(\\sqrt{x^2-4}\\)",
        )
    val formulaChoice =
        Fixtures.mc.copy(
            id = "00000000-0000-4000-8000-0000000000f2",
            prompt = "If \\(\\frac{x+1}{2} = \\sqrt{x^2-4}\\) and \\(x > 0\\), which of the following is closest to \\(x\\)?",
            groups =
                listOf(
                    OptionGroup(
                        listOf("\\(\\frac{5}{3}\\)", "\\(2\\sqrt{2}\\)", "\\(3^{1.5}\\)", "\\(|{-2.5}|\\)", "\\(\\sqrt[3]{27}\\)")
                            .mapIndexed { i, text -> QuestionOption("ABCDE"[i].toString(), text) },
                    ),
                ),
            answer = listOf("B"),
            explanation =
                Explanation(
                    LocalizedText(
                        "Возведём в квадрат: \\(\\frac{(x+1)^2}{4} = x^2 - 4\\).",
                        "Square both sides: \\(\\frac{(x+1)^2}{4} = x^2 - 4\\).",
                    ),
                    emptyList(),
                ),
        )
    val formulaNumber =
        number.copy(
            id = "00000000-0000-4000-8000-0000000000f3",
            prompt = "What is the value of \\(2^{3} \\times \\left(\\frac{1}{2}\\right)^2 + \\overline{AB}\\) if \\(AB = 1\\)?",
            numericEntry = NumericEntry(NumericEntry.Format.NUMBER),
            numericAnswer = NumericAnswer(number = "3"),
        )

    // Рисунки Data Interpretation (R12) — данные сида разработки, как на снимках веба (e2e/figures.ts, figureScreens).
    val parcels =
        DataFigure(
            "weekly-parcels",
            DataFigure.Kind.BAR,
            "Parcels sent by two depots",
            "Day",
            "Parcels",
            "parcels",
            listOf("Monday", "Tuesday", "Wednesday"),
            listOf(DataSeries("east", "East", listOf(18.0, 24.0, 30.0)), DataSeries("west", "West", listOf(12.0, 20.0, 28.0))),
            "East sent 18, 24, and 30 parcels on Monday, Tuesday, and Wednesday. West sent 12, 20, and 28 parcels on those days.",
        )
    val orders =
        DataFigure(
            "daily-orders",
            DataFigure.Kind.LINE,
            "Orders received over four days",
            "Day",
            "Orders",
            "orders",
            listOf("1", "2", "3", "4"),
            listOf(DataSeries("orders", "Orders", listOf(6.0, 10.0, 14.0, 18.0))),
            "On days 1, 2, 3, and 4 the shop received 6, 10, 14, and 18 orders, respectively.",
        )
    val parcelsTable = parcels.copy(id = "synthetic-table", kind = DataFigure.Kind.TABLE, title = "Synthetic depot data table")
    val wideTable =
        parcelsTable.copy(
            id = "synthetic-wide-table",
            title = "Synthetic data from six depots",
            series = (0 until 6).map { i -> DataSeries("s$i", "Depot ${i + 1} — weekly parcels", listOf(i * 5.0, 0.0, -i * 10.0)) },
            description =
                "Synthetic table with six depots; Monday values 0, 5, 10, 15, 20, 25; Tuesday all zero; " +
                    "Wednesday 0, −10, −20, −30, −40, −50.",
        )
    val figureBar =
        Fixtures.mc.copy(
            id = "00000000-0000-4000-8000-000000000090",
            questionType = QuestionType.MULTIPLE_CHOICE_MULTI,
            topicId = "data-interpretation",
            topicTitle = LocalizedText("Чтение графиков и таблиц", "Data interpretation"),
            prompt = "Select all days on which East sent exactly 6 more parcels than West.",
            groups =
                listOf(
                    OptionGroup(
                        listOf("Monday", "Tuesday", "Wednesday").mapIndexed {
                            i,
                            t,
                            ->
                            QuestionOption(('A' + i).toString(), t)
                        },
                    ),
                ),
            selectCount = 0,
            answer = listOf("A"),
            figure = parcels,
            explanation =
                Explanation(
                    LocalizedText(
                        "Разности по дням: \\(18 - 12 = 6\\), \\(24 - 20 = 4\\), \\(30 - 28 = 2\\). Подходит только понедельник.",
                        "The daily differences are \\(18 - 12 = 6\\), \\(24 - 20 = 4\\), and \\(30 - 28 = 2\\). Only Monday qualifies.",
                    ),
                    emptyList(),
                ),
        )
    val figureLine =
        Fixtures.mc.copy(
            id = "00000000-0000-4000-8000-000000000091",
            topicId = "data-interpretation",
            topicTitle = figureBar.topicTitle,
            prompt = "By what percent did daily orders increase from day 1 to day 4?",
            groups =
                listOf(
                    OptionGroup(
                        listOf("50%", "100%", "150%", "200%", "300%").mapIndexed {
                            i,
                            t,
                            ->
                            QuestionOption(('A' + i).toString(), t)
                        },
                    ),
                ),
            answer = listOf("D"),
            figure = orders,
            explanation =
                Explanation(
                    LocalizedText(
                        "Заказов стало на \\(18 - 6 = 12\\) больше. Относительно исходных 6 это \\(\\frac{12}{6} \\times 100\\% = 200\\%\\).",
                        "Orders increased by \\(18 - 6 = 12\\). Relative to the original 6, this is \\(\\frac{12}{6} \\times 100\\% = 200\\%\\).",
                    ),
                    emptyList(),
                ),
        )

    // #116: линии с близкими и совпадающими значениями — подпись нижней точки уходит под её маркер (e2e/figures.ts, closeLines).
    val closeLines =
        DataFigure(
            "synthetic-close-lines",
            DataFigure.Kind.LINE,
            "Synthetic orders at two stores",
            "Day",
            "Orders",
            "orders",
            listOf("1", "2", "3", "4"),
            listOf(
                DataSeries("a", "Store A", listOf(6.0, 14.0, 9.0, 18.0)),
                DataSeries("b", "Store B", listOf(7.25, 12.0, 9.0, 15.5)),
            ),
            "Synthetic orders at two stores over four days; Store A 6, 14, 9, 18; Store B 7.25, 12, 9, 15.5.",
        )
    val figureLineClose = figureLine.copy(id = "00000000-0000-4000-8000-000000000094", figure = closeLines)
    val figureTable = figureBar.copy(id = "00000000-0000-4000-8000-000000000092", figure = parcelsTable)
    val figureWide = figureBar.copy(id = "00000000-0000-4000-8000-000000000093", figure = wideTable)
}
