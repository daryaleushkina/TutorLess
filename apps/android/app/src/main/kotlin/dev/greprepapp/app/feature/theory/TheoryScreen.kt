package dev.greprepapp.app.feature.theory

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.greprepapp.api.models.LocalizedText
import dev.greprepapp.api.models.Question
import dev.greprepapp.api.models.TheoryArticle
import dev.greprepapp.api.models.TheoryBlock
import dev.greprepapp.api.models.TheoryTableRow
import dev.greprepapp.app.R
import dev.greprepapp.app.feature.math.MathAwareText
import dev.greprepapp.app.feature.math.plainText
import dev.greprepapp.app.feature.theory.TheoryViewModel.Content
import dev.greprepapp.app.feature.theory.TheoryViewModel.UiState
import dev.greprepapp.app.feature.training.AnswerVerdict
import dev.greprepapp.app.feature.training.BottomActions
import dev.greprepapp.app.feature.training.BuilderPrefill
import dev.greprepapp.app.feature.training.ExplanationPanel
import dev.greprepapp.app.feature.training.LanguageSwitch
import dev.greprepapp.app.feature.training.QuestionContent
import dev.greprepapp.app.feature.training.RecordedAnswer
import dev.greprepapp.app.feature.training.ResponseEdit
import dev.greprepapp.app.feature.training.TrainingProblem
import dev.greprepapp.app.feature.training.isComplete
import dev.greprepapp.app.feature.training.pick
import dev.greprepapp.app.feature.training.study
import dev.greprepapp.app.feature.training.typeLabel
import dev.greprepapp.app.feature.training.withLanguage
import dev.greprepapp.app.ui.EmptyState
import dev.greprepapp.app.ui.LoadingState
import dev.greprepapp.app.ui.NestedScreen
import dev.greprepapp.app.ui.StatusLine
import dev.greprepapp.app.ui.label
import dev.greprepapp.design.Gp
import dev.greprepapp.design.GpPrimaryButton
import dev.greprepapp.design.GpSecondaryButton
import dev.greprepapp.design.StudySection
import greprep.design.GpLayout
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace

/** Действия страницы теории — одним набором, чтобы снимки подставляли пустые. */
@Immutable
class TheoryActions(
    val onBack: () -> Unit = {},
    val onPractice: (BuilderPrefill) -> Unit = {},
    val onLanguage: (Boolean) -> Unit = {},
    val onEdit: (String, ResponseEdit) -> Unit = { _, _ -> },
    val onCheck: (String) -> Unit = {},
    val onToggleWhyNot: (String) -> Unit = {},
    val onRetry: () -> Unit = {},
)

/**
 * Теория по теме (макет R18): название, раздел и время чтения, RU/EN, разделы с блоками, внизу — «Потренировать»
 * (конструктор с этой темой, «Практика»). Открывается из строки темы в разборе и из «Что повторить».
 */
@Composable
fun TheoryScreen(
    topicId: String,
    onBack: () -> Unit,
    onPractice: (BuilderPrefill) -> Unit,
    modifier: Modifier = Modifier,
    viewModel: TheoryViewModel =
        hiltViewModel<TheoryViewModel, TheoryViewModel.Factory>(key = topicId) { it.create(topicId) },
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    TheoryContent(
        state = state,
        actions =
            TheoryActions(
                onBack = onBack,
                onPractice = onPractice,
                onLanguage = viewModel::setEnglish,
                onEdit = viewModel::edit,
                onCheck = viewModel::check,
                onToggleWhyNot = viewModel::toggleWhyNot,
                onRetry = viewModel::load,
            ),
        modifier = modifier,
    )
}

@Composable
fun TheoryContent(
    state: UiState,
    actions: TheoryActions,
    modifier: Modifier = Modifier,
) {
    val ready = state.content as? Content.Ready
    NestedScreen(
        // Решение Даши 07.12.2026: слово «Теория» — в пометке над заголовком (макет R18), панель — только «Назад».
        title = "",
        onBack = actions.onBack,
        modifier = modifier,
        bottomBar = {
            if (ready != null) {
                // Поле ответа мини-проверки поднимает панель над клавиатурой, а с ней и конец статьи.
                Column(Modifier.imePadding()) {
                    BottomActions {
                        val article = ready.article
                        // Кнопка — по ширине колонки статьи, а не всей панели: на планшете она стоит под текстом.
                        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                            GpPrimaryButton(
                                text = stringResource(R.string.theory_practice),
                                onClick = { actions.onPractice(BuilderPrefill(article.section, topicId = article.topicId)) },
                                modifier = Modifier.widthIn(max = GpLayout.contentMax).fillMaxWidth().testTag("theory.practice"),
                            )
                        }
                    }
                }
            }
        },
    ) { padding ->
        when (val content = state.content) {
            Content.Loading -> {
                LoadingState(stringResource(R.string.theory_loading), Modifier.padding(padding).testTag("theory.loading"))
            }

            Content.Missing -> {
                EmptyState(
                    title = stringResource(R.string.theory_missing_title),
                    message = stringResource(R.string.theory_missing_message),
                    modifier = Modifier.padding(padding).testTag("theory.missing"),
                )
            }

            is Content.Unavailable -> {
                if (content.problem == TrainingProblem.Offline) {
                    // Повтор и здесь: «нет сети» — это и 502–504 прокси, и сеть кафе со страницей входа, когда система
                    // считает себя в сети и сама страницу не перезапросит (как у веба и Apple).
                    EmptyState(
                        title = stringResource(R.string.theory_offline_title),
                        message = stringResource(R.string.theory_offline_message),
                        icon = R.drawable.ic_wifi_off,
                        action = stringResource(R.string.theory_retry),
                        onAction = actions.onRetry,
                        modifier = Modifier.padding(padding).testTag("theory.offline"),
                    )
                } else {
                    EmptyState(
                        title = stringResource(R.string.theory_failed_title),
                        message = stringResource(R.string.theory_failed_message),
                        action = stringResource(R.string.theory_retry),
                        onAction = actions.onRetry,
                        modifier = Modifier.padding(padding).testTag("theory.failed"),
                    )
                }
            }

            is Content.Ready -> {
                Article(content, state, actions, padding)
            }
        }
    }
}

@Composable
private fun Article(
    content: Content.Ready,
    state: UiState,
    actions: TheoryActions,
    padding: PaddingValues,
) {
    val article = content.article
    val english = state.english ?: (LocalConfiguration.current.locales[0].language == "en")
    val section = article.section.study()
    Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
        Column(
            modifier =
                Modifier
                    .widthIn(max = GpLayout.contentMax + GpLayout.gutter * 2)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = GpLayout.gutter, vertical = GpSpace.s8)
                    .testTag("theory"),
            verticalArrangement = Arrangement.spacedBy(GpSpace.s32),
        ) {
            Header(article, section, english, actions.onLanguage, content.offline)
            article.sections.forEach { part ->
                Column(
                    modifier = Modifier.testTag("theory.section.${part.id}"),
                    verticalArrangement = Arrangement.spacedBy(GpSpace.s16),
                ) {
                    Text(
                        text = part.title.pick(english),
                        style = Gp.type.h2,
                        color = Gp.colors.text,
                        modifier = Modifier.semantics { heading() },
                    )
                    part.blocks.forEach { block -> Block(block, section, english, state, actions) }
                }
            }
        }
    }
}

@Composable
private fun Header(
    article: TheoryArticle,
    section: StudySection,
    english: Boolean,
    onLanguage: (Boolean) -> Unit,
    offline: Boolean,
) {
    // Как на макете R18 (решение Даши 07.12.2026): пометка «● Теория · Verbal · 2 мин чтения» — на языке статьи, под ней
    // крупный заголовок темы и рядом RU/EN, как в разборе.
    Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s12)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
            Box(Modifier.size(GpSize.sectionMark).background(section.color(Gp.colors), CircleShape))
            Text(
                text =
                    stringResource(
                        if (english) R.string.theory_kicker_en else R.string.theory_kicker_ru,
                        article.section.label(),
                        article.minutes,
                    ),
                style = Gp.type.meta,
                color = Gp.colors.text2,
                modifier = Modifier.testTag("theory.meta"),
            )
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(GpSpace.s12)) {
            Text(
                text = article.title.pick(english),
                style = if (Gp.isWide) Gp.type.h1Wide else Gp.type.h1,
                color = Gp.colors.text,
                modifier = Modifier.weight(1f).semantics { heading() }.testTag("theory.title"),
            )
            LanguageSwitch(english = english, onChange = onLanguage)
        }
        if (offline) {
            StatusLine(
                R.drawable.ic_wifi_off,
                stringResource(R.string.theory_offline_copy),
                Modifier.testTag("theory.offlineCopy"),
            )
        }
    }
}

@Composable
private fun Block(
    block: TheoryBlock,
    section: StudySection,
    english: Boolean,
    state: UiState,
    actions: TheoryActions,
) {
    // Блок без полей своего вида и незнакомый вид пропускаются: пустая карточка хуже никакой.
    when (block.kind) {
        TheoryKind.TEXT -> {
            block.text?.let { Paragraph(it.pick(english), english) }
        }

        TheoryKind.STEPS -> {
            block.items?.let { Steps(it, english) }
        }

        TheoryKind.TRAPS -> {
            block.items?.let { Traps(it, english) }
        }

        TheoryKind.TABLE -> {
            val head = block.head
            val rows = block.rows
            if (head != null && rows != null) TheoryTable(head, rows, english)
        }

        TheoryKind.EXAMPLE -> {
            val prompt = block.prompt
            val solution = block.solution
            if (prompt != null && solution != null) Example(prompt, solution.pick(english), english)
        }

        TheoryKind.DIAGRAM -> {
            val svg = block.svg
            val alt = block.alt
            if (svg != null && alt != null) Diagram(svg, alt.pick(english), block.caption?.pick(english), section, english)
        }

        TheoryKind.CHECK -> {
            block.question?.let { MiniCheck(it, english, state.check(it), actions) }
        }

        // Вид, появившийся на сервере позже этой версии приложения, пропускается: статья остаётся.
        else -> {}
    }
}

private fun bodyStyle(
    style: TextStyle,
    english: Boolean,
): TextStyle = style.withLanguage(english)

@Composable
private fun Paragraph(
    text: String,
    english: Boolean,
    modifier: Modifier = Modifier,
) {
    MathAwareText(
        text = text,
        style = bodyStyle(Gp.type.explainBody, english),
        color = Gp.colors.text,
        english = english,
        marks = true,
        modifier = modifier,
    )
}

/** Приём по шагам — нумерованный список: номер в кружке, чтобы шаги считывались с одного взгляда. */
@Composable
private fun Steps(
    items: List<LocalizedText>,
    english: Boolean,
) {
    Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s12), modifier = Modifier.testTag("theory.steps")) {
        items.forEachIndexed { index, item ->
            Row(
                horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
                modifier = Modifier.semantics(mergeDescendants = true) {},
            ) {
                Box(
                    Modifier
                        .padding(top = GpSpace.s2)
                        .sizeIn(minWidth = GpSize.icon, minHeight = GpSize.icon)
                        .background(Gp.colors.surface2, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Text((index + 1).toString(), style = Gp.type.seg, color = Gp.colors.text2)
                }
                Paragraph(item.pick(english), english, Modifier.weight(1f))
            }
        }
    }
}

/**
 * Ловушки — на surface-2, как «где ловушка» в разборе (DESIGN.md, «Сессия и разбор»). Подписи блоков — на языке статьи,
 * кнопки и подсказки ввода — на языке интерфейса (решение Даши 07.12.2026).
 */
@Composable
private fun Traps(
    items: List<LocalizedText>,
    english: Boolean,
) {
    val colors = Gp.colors
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .background(colors.surface2, RoundedCornerShape(GpRadius.m))
                .padding(GpSpace.s16)
                .testTag("theory.traps"),
        verticalArrangement = Arrangement.spacedBy(GpSpace.s10),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s8), verticalAlignment = Alignment.CenterVertically) {
            Icon(
                painterResource(R.drawable.ic_error),
                contentDescription = null,
                tint = colors.text2,
                modifier = Modifier.size(GpSize.iconSm),
            )
            Text(
                stringResource(if (english) R.string.theory_traps_en else R.string.theory_traps_ru),
                style = Gp.type.sectionName,
                color = colors.text,
                modifier = Modifier.semantics { heading() },
            )
        }
        items.forEach { item ->
            Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s10)) {
                Box(Modifier.padding(top = GpSpace.s10).size(GpSpace.s6).background(colors.text3, CircleShape))
                Paragraph(item.pick(english), english, Modifier.weight(1f))
            }
        }
    }
}

/**
 * Шпаргалка (как слова-сигналы на макете R18): на телефоне таблица из трёх-четырёх колонок с длинным текстом
 * складывается — строка становится карточкой «ячейка — подпись колонки — значение», чтобы не листать вбок. Короткие
 * ячейки (числа, формулы) и две колонки остаются сеткой.
 */
@Composable
private fun TheoryTable(
    head: List<LocalizedText>,
    rows: List<TheoryTableRow>,
    english: Boolean,
) {
    val colors = Gp.colors
    val shape = RoundedCornerShape(GpRadius.l)
    val grid =
        Gp.isWide || head.size <= 2 ||
            rows.all { row -> row.cells.all { plainText(it.pick(english)).length <= SHORT_CELL } }
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .background(colors.surface, shape)
                .border(GpSize.hairline, colors.line, shape)
                .testTag(if (grid) "theory.table" else "theory.table.folded"),
    ) {
        if (grid) {
            TableRow(head, english, header = true)
            rows.forEach { row ->
                HorizontalDivider(thickness = GpSize.hairline, color = colors.line, modifier = Modifier.padding(start = GpSpace.s16))
                TableRow(row.cells, english, header = false)
            }
        } else {
            rows.forEachIndexed { index, row ->
                if (index >
                    0
                ) {
                    HorizontalDivider(
                        thickness = GpSize.hairline,
                        color = colors.line,
                        modifier = Modifier.padding(start = GpSpace.s16),
                    )
                }
                Column(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = GpSpace.s16, vertical = GpSpace.s12),
                    verticalArrangement = Arrangement.spacedBy(GpSpace.s8),
                ) {
                    row.cells.firstOrNull()?.let { Cell(it, english, Gp.type.answer, colors.text) }
                    row.cells.drop(1).forEachIndexed { i, cell ->
                        Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s2)) {
                            head.getOrNull(i + 1)?.let { Cell(it, english, Gp.type.caption, colors.text3) }
                            Cell(cell, english, Gp.type.wordMeta, colors.text2)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TableRow(
    cells: List<LocalizedText>,
    english: Boolean,
    header: Boolean,
) {
    val colors = Gp.colors
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = GpSpace.s16, vertical = GpSpace.s12),
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
    ) {
        cells.forEachIndexed { i, cell ->
            val style =
                when {
                    header -> Gp.type.caption
                    i == 0 -> Gp.type.answer
                    else -> Gp.type.wordMeta
                }
            val color =
                when {
                    header -> colors.text3
                    i == 0 -> colors.text
                    else -> colors.text2
                }
            // Первая колонка — термин, она уже остальных (макет R18: 116 px из ширины строки).
            Cell(cell, english, style, color, Modifier.weight(if (i == 0) FIRST_COLUMN else 1f))
        }
    }
}

@Composable
private fun Cell(
    text: LocalizedText,
    english: Boolean,
    style: TextStyle,
    color: androidx.compose.ui.graphics.Color,
    modifier: Modifier = Modifier,
) {
    MathAwareText(
        text = text.pick(english),
        style = style.withLanguage(english),
        color = color,
        english = english,
        marks = true,
        modifier = modifier,
    )
}

/** Разобранный пример: условие — по-английски, как на экзамене (переносы строк сохраняются), под ним разбор. */
@Composable
private fun Example(
    prompt: String,
    solution: String,
    english: Boolean,
) {
    val colors = Gp.colors
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .background(colors.surface2, RoundedCornerShape(GpRadius.m))
                .padding(GpSpace.s16)
                .testTag("theory.example"),
        verticalArrangement = Arrangement.spacedBy(GpSpace.s8),
    ) {
        Text(
            stringResource(if (english) R.string.theory_example_en else R.string.theory_example_ru),
            style = Gp.type.eyebrow,
            color = colors.text3,
        )
        MathAwareText(
            text = prompt,
            style = bodyStyle(Gp.type.explainBody, english = true),
            color = colors.text,
            english = true,
            marks = true,
            tag = "theory.example.prompt",
        )
        // Решение отделено линией и тише условия (text2), как на вебе и Apple: иначе разбор читается продолжением задачи,
        // и ответ виден раньше, чем ученик подумал.
        HorizontalDivider(thickness = GpSize.hairline, color = colors.line)
        MathAwareText(
            text = solution,
            style = bodyStyle(Gp.type.explainBody, english),
            color = colors.text2,
            english = english,
            marks = true,
        )
    }
}

@Composable
private fun Diagram(
    svg: String,
    alt: String,
    caption: String?,
    section: StudySection,
    english: Boolean,
) {
    val colors = Gp.colors
    val shape = RoundedCornerShape(GpRadius.l)
    val diagram = remember(svg) { SvgDiagramParser.parse(svg) }
    Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
        Box(
            Modifier
                .fillMaxWidth()
                .background(colors.surface, shape)
                .border(GpSize.hairline, colors.line, shape)
                .padding(GpSpace.s16),
        ) {
            if (diagram != null) {
                DiagramCanvas(diagram, alt, diagramPalette(section), Modifier.testTag("theory.diagram"))
            } else {
                // Схема не разобралась — словесное описание вместо рисунка: содержание не теряется.
                Text(
                    alt,
                    style = Gp.type.meta.withLanguage(english),
                    color = colors.text2,
                    modifier = Modifier.testTag("theory.diagram.alt"),
                )
            }
        }
        caption?.let {
            MathAwareText(
                text = it,
                style = bodyStyle(Gp.type.meta, english),
                color = colors.text2,
                english = english,
                marks = true,
                tag = "theory.diagram.caption",
            )
        }
    }
}

/**
 * Мини-проверка: задание тем же компонентом, что в тренировке, «Проверить» — и вердикт с разбором и «Почему не …?».
 * Язык разбора — язык статьи, поэтому своего RU/EN и строки темы у разбора здесь нет.
 */
@Composable
private fun MiniCheck(
    question: Question,
    english: Boolean,
    check: TheoryViewModel.Check,
    actions: TheoryActions,
) {
    val answer = if (check.revealed) RecordedAnswer(0, check.response, false, false, "", 0) else null
    Column(
        modifier = Modifier.fillMaxWidth().testTag("theory.check.${question.id}"),
        verticalArrangement = Arrangement.spacedBy(GpSpace.s16),
    ) {
        Text(
            stringResource(if (english) R.string.theory_check_en else R.string.theory_check_ru),
            style = Gp.type.h3,
            color = Gp.colors.text,
            modifier = Modifier.semantics { heading() },
        )
        Text(question.typeLabel(), style = Gp.type.meta, color = question.section.study().ink(Gp.colors))
        // Кнопка «Проверить» исчезает вместе с фокусом — вердикт объявляется сам (как фокус на вердикте у веба).
        if (answer != null) {
            AnswerVerdict(
                question,
                answer,
                english,
                Modifier.testTag("theory.check.verdict").semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
        QuestionContent(
            question,
            check.response,
            revealed = check.revealed,
            onEditResponse = { actions.onEdit(question.id, it) },
            selectionLimitHit = check.limitHit,
        )
        if (answer == null) {
            GpSecondaryButton(
                text = stringResource(R.string.question_check),
                onClick = { actions.onCheck(question.id) },
                enabled = check.response.isComplete(question),
                modifier = Modifier.testTag("theory.check.submit"),
            )
        } else {
            ExplanationPanel(
                question = question,
                answer = answer,
                english = english,
                whyNotOpen = check.whyNotOpen,
                onLanguage = actions.onLanguage,
                onToggleWhyNot = { actions.onToggleWhyNot(question.id) },
                showLanguage = false,
                showTopic = false,
            )
        }
    }
}

/** Ячейка короче этого — таблица остаётся сеткой и на телефоне (числа, формулы, короткие слова). */
private const val SHORT_CELL = 14

/** Доля первой колонки относительно остальных. */
private const val FIRST_COLUMN = 0.8f
