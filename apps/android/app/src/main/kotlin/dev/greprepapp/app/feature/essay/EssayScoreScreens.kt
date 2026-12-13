package dev.greprepapp.app.feature.essay

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.movableContentOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.em
import dev.greprepapp.api.models.EssayQuota
import dev.greprepapp.api.models.EssayRewrite
import dev.greprepapp.api.models.EssayRewriteApplied
import dev.greprepapp.api.models.EssayTip
import dev.greprepapp.api.models.EssayTipKind
import dev.greprepapp.app.R
import dev.greprepapp.app.feature.essay.EssayViewModel.Content
import dev.greprepapp.app.feature.essay.EssayViewModel.UiState
import dev.greprepapp.app.feature.math.MARK
import dev.greprepapp.app.feature.math.drawMark
import dev.greprepapp.app.feature.math.markRects
import dev.greprepapp.app.feature.math.rememberMarkMetrics
import dev.greprepapp.design.Gp
import dev.greprepapp.design.GpPrimaryButton
import dev.greprepapp.design.GpSecondaryButton
import greprep.design.GpLayout
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace

/** Кружок с номером совета в тексте — чуть выше строчных букв, как надстрочный знак (макет X10, вариант Б). */
private val InlineMarkWidth = 1.5.em
private val InlineMarkHeight = 1.2.em

/**
 * Раскладка этапов оценки: на телефоне — одна колонка (советы, полоса, текст), на планшете — «рукопись с полями»: слева
 * советы и полоса, справа текст, каждая колонка листается сама. afterMain — на телефоне под текстом, на планшете — в конце
 * левой колонки.
 */
@Composable
private fun StageLayout(
    padding: PaddingValues,
    tag: String,
    side: @Composable ColumnScope.() -> Unit,
    main: @Composable ColumnScope.() -> Unit,
    afterMain: @Composable ColumnScope.() -> Unit = {},
) {
    // Окно сменило ширину (поворот, сплит) — куски переезжают между колонкой и строкой со своим состоянием: правка абзаца
    // и прокрутка не теряются. Поэтому каждый кусок — movableContentOf, а не вызов слота в двух местах.
    val currentSide by rememberUpdatedState(side)
    val currentMain by rememberUpdatedState(main)
    val currentAfter by rememberUpdatedState(afterMain)
    val sideBlock = remember { movableContentOf<ColumnScope> { scope -> scope.currentSide() } }
    val mainBlock = remember { movableContentOf<ColumnScope> { scope -> scope.currentMain() } }
    val afterBlock = remember { movableContentOf<ColumnScope> { scope -> scope.currentAfter() } }
    Box(Modifier.fillMaxSize().padding(padding).testTag(tag), contentAlignment = Alignment.TopCenter) {
        if (Gp.isWide) {
            Row(
                Modifier.widthIn(max = GpLayout.sessionMax).fillMaxSize().padding(horizontal = GpLayout.gutter),
                horizontalArrangement = Arrangement.spacedBy(GpSpace.s40),
            ) {
                Column(
                    Modifier
                        .weight(SIDE_WEIGHT)
                        .fillMaxHeight()
                        .verticalScroll(rememberScrollState())
                        .padding(vertical = GpSpace.s8),
                    verticalArrangement = Arrangement.spacedBy(GpSpace.s16),
                ) {
                    sideBlock(this)
                    afterBlock(this)
                }
                Column(
                    Modifier
                        .weight(MAIN_WEIGHT)
                        .fillMaxHeight()
                        .verticalScroll(rememberScrollState())
                        .padding(vertical = GpSpace.s8),
                    verticalArrangement = Arrangement.spacedBy(GpSpace.s16),
                ) { mainBlock(this) }
            }
        } else {
            Column(
                Modifier
                    .widthIn(max = GpLayout.contentMax + GpLayout.gutter * 2)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = GpLayout.gutter, vertical = GpSpace.s8)
                    .testTag("$tag.scroll"),
                verticalArrangement = Arrangement.spacedBy(GpSpace.s16),
            ) {
                sideBlock(this)
                mainBlock(this)
                afterBlock(this)
            }
        }
    }
}

/** Доли колонок планшета: советы уже, текст шире (макет: 400 и остальное из 1040). */
private const val SIDE_WEIGHT = 2f
private const val MAIN_WEIGHT = 3f

// ---------- Состояние 1: оценка ----------

/**
 * Оценка (X10, вариант Б «Пометки на тексте», выбор Даши 10.12.2026): сверху три совета с номерами, под ними полоса
 * и «тренировочная оценка, не балл ETS», ниже — текст ученика с теми же номерами в местах советов.
 */
@Composable
internal fun ScoreStage(
    content: Content.Scored,
    state: UiState,
    actions: EssayActions,
    modifier: Modifier = Modifier,
) {
    val evaluation = content.evaluation
    EssayScaffold(
        title = pluralStringResource(R.plurals.essay_header_words, evaluation.words, evaluation.words),
        onNavigate = actions.onClose,
        modifier = modifier,
        action = if (state.canDelete) ({ DeleteEssayButton(state.deletion.busy, actions.onDelete) }) else null,
        bottomBar = {
            EssayBottomBar {
                if (content.readOnly) {
                    GpPrimaryButton(
                        stringResource(R.string.essay_done),
                        actions.onClose,
                        Modifier.barWidth(this, Gp.isWide).testTag("essay.done"),
                    )
                } else {
                    GpSecondaryButton(stringResource(R.string.essay_done), actions.onClose, Modifier.testTag("essay.done"))
                    GpPrimaryButton(
                        stringResource(R.string.essay_rewrite),
                        actions.onRewrite,
                        Modifier.barWidth(this, Gp.isWide).testTag("essay.rewrite"),
                    )
                }
            }
        },
    ) { padding ->
        StageLayout(
            padding = padding,
            tag = "essay.result",
            side = {
                Tips(evaluation.tips)
                ScoreCard(evaluation.band)
                // Без таймера минут нет и пометки «дольше 30» тоже (решение Даши 10.12.2026).
                ScoreMeta(evaluation.overTime && content.essay.timed, evaluation.minutes, state.quota)
            },
            main = {
                if (content.readOnly) Text(stringResource(R.string.essay_mock_note), style = Gp.type.meta, color = Gp.colors.text2)
                Paper(
                    header = {
                        PaperHeader(stringResource(R.string.essay_paper_title)) {
                            if (evaluation.tips.isNotEmpty()) {
                                Text(stringResource(R.string.essay_paper_legend), style = Gp.type.caption, color = Gp.colors.text3)
                            }
                        }
                    },
                ) {
                    val paragraphs = essayParagraphs(evaluation.body)
                    paragraphs.forEachIndexed { index, text ->
                        val marks =
                            mergeTipMarks(
                                evaluation.tips.mapIndexedNotNull { number, tip ->
                                    if (tip.paragraph != index) null else quoteRange(text, tip.quote)?.let { it to number + 1 }
                                },
                            )
                        if (marks.isEmpty()) PlainParagraph(index, text) else MarkedParagraph(index, text, marks)
                    }
                }
                if (content.essay.rewrites.isNotEmpty()) CheckedParagraphs(content.essay.rewrites, actions.onShowRewrite)
            },
        )
    }
}

@Composable
private fun Tips(tips: List<EssayTip>) {
    if (tips.isEmpty()) return
    Column(Modifier.testTag("essay.tips")) {
        Text(
            stringResource(if (tips.size == THREE) R.string.essay_tips_three else R.string.essay_tips),
            style = Gp.type.h2,
            color = Gp.colors.text,
            modifier = Modifier.padding(top = GpSpace.s4, bottom = GpSpace.s4).semantics { heading() },
        )
        tips.forEachIndexed { index, tip ->
            if (index > 0) HorizontalDivider(color = Gp.colors.line)
            TipRow(index + 1, tip)
        }
    }
}

private const val THREE = 3

@Composable
private fun TipRow(
    number: Int,
    tip: EssayTip,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(vertical = GpSpace.s14)
            .semantics(mergeDescendants = true) { }
            .testTag("essay.tip.$number"),
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
    ) {
        TipNumber(number, stringResource(R.string.essay_tip_number, number))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s4)) {
            Text(
                stringResource(R.string.essay_tip_meta, tip.kind.label(), tip.paragraph + 1),
                style = Gp.type.caption.copy(fontWeight = FontWeight.Medium),
                color = Gp.colors.text3,
            )
            Text(tip.title, style = Gp.type.sectionName, color = Gp.colors.text)
            Text(
                "“${tip.quote}”",
                style = Gp.type.meta,
                color = Gp.colors.essayInk,
                maxLines = QUOTE_LINES,
                overflow = TextOverflow.Ellipsis,
            )
            Text(tip.body, style = Gp.type.meta, color = Gp.colors.text2)
            if (tip.more > 0) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(GpSpace.s6),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(top = GpSpace.s2).testTag("essay.tip.more"),
                ) {
                    Icon(painterResource(R.drawable.ic_search), null, tint = Gp.colors.essayInk, modifier = Modifier.size(GpSize.iconSm))
                    Text(
                        pluralStringResource(R.plurals.essay_tip_more, tip.more, tip.more),
                        style = Gp.type.meta.copy(fontWeight = FontWeight.Medium),
                        color = Gp.colors.essayInk,
                    )
                }
            }
        }
    }
}

/** Цитата в совете — обрывок: полный контекст в тексте ниже, где то же место помечено номером. */
private const val QUOTE_LINES = 3

@Composable
private fun EssayTipKind.label(): String =
    stringResource(
        when (this) {
            EssayTipKind.ARGUMENT -> R.string.essay_tip_argument
            EssayTipKind.COHERENCE -> R.string.essay_tip_coherence
            EssayTipKind.LANGUAGE -> R.string.essay_tip_language
        },
    )

/** «Писали 34 минуты — дольше 30» и «Осталось N из 20 оценок до <даты>». */
@Composable
private fun ScoreMeta(
    overTime: Boolean,
    minutes: Int?,
    quota: EssayQuota?,
) {
    val line = quotaLine(quota)
    if (!overTime && line == null) return
    Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s6), modifier = Modifier.padding(horizontal = GpSpace.s2)) {
        if (overTime && minutes != null) OverTimeLine(minutes)
        line?.let { Text(it, style = Gp.type.meta, color = Gp.colors.text3, modifier = Modifier.testTag("essay.quota")) }
    }
}

/**
 * Абзац с пометками советов: место цитаты подсвечено цветом эссе по высоте букв и подчёркнуто, за ним — кружок с номером
 * совета. Для TalkBack кружок читается как «Совет N».
 */
@Composable
private fun MarkedParagraph(
    index: Int,
    text: String,
    marks: List<TipMark>,
) {
    val numbers = marks.flatMap { it.numbers }
    val labels = numbers.associateWith { number -> stringResource(R.string.essay_tip_number, number) }
    val annotated =
        remember(text, marks, labels) {
            buildAnnotatedString {
                var cursor = 0
                marks.forEach { mark ->
                    append(text.substring(cursor, mark.range.first))
                    pushStringAnnotation(MARK, mark.numbers.joinToString(","))
                    append(text.substring(mark.range.first, mark.range.last + 1))
                    pop()
                    // Цитаты нескольких советов слились в одну пометку — после неё номера всех.
                    mark.numbers.forEach { number -> appendInlineContent("tip$number", " (${labels.getValue(number)})") }
                    cursor = mark.range.last + 1
                }
                append(text.substring(cursor))
            }
        }
    val inline =
        numbers.associate { number ->
            "tip$number" to
                InlineTextContent(Placeholder(InlineMarkWidth, InlineMarkHeight, PlaceholderVerticalAlign.TextCenter)) {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.CenterEnd) {
                        Box(
                            Modifier.fillMaxHeight().aspectRatio(1f).background(Gp.colors.essay, CircleShape),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                "$number",
                                style = Gp.type.caption.copy(fontWeight = FontWeight.SemiBold, lineHeight = TextUnit.Unspecified),
                                color = Gp.colors.bg,
                            )
                        }
                    }
                }
        }
    val style = Gp.type.explainBody
    val metrics = rememberMarkMetrics(style)
    val layout = remember { mutableStateOf<TextLayoutResult?>(null) }
    val fill = Gp.colors.essaySoft
    val line = Gp.colors.essay
    ParagraphRow(index) {
        Text(
            annotated,
            style = style,
            color = Gp.colors.text,
            inlineContent = inline,
            onTextLayout = { layout.value = it },
            modifier =
                Modifier
                    .drawBehind {
                        val laid = layout.value ?: return@drawBehind
                        if (laid.layoutInput.text != annotated) return@drawBehind
                        val stroke = GpSpace.s2.toPx()
                        markRects(annotated, laid, metrics).forEach {
                            drawMark(it.left, it.top, it.right, it.bottom, it.start, it.end, fill)
                            drawRect(line, Offset(it.left, it.bottom - stroke), Size(it.right - it.left, stroke))
                        }
                    }.testTag("essay.marked.$index"),
        )
    }
}

/** Проверенные абзацы этой оценки: открыть «было — стало» и комментарий. */
@Composable
private fun CheckedParagraphs(
    rewrites: List<EssayRewrite>,
    onShow: (String) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s10), modifier = Modifier.testTag("essay.rewrites")) {
        Text(
            stringResource(R.string.essay_rewrites_title),
            style = Gp.type.h3,
            color = Gp.colors.text,
            modifier = Modifier.padding(top = GpSpace.s8).semantics { heading() },
        )
        rewrites.forEach { rewrite ->
            Surface(
                onClick = { onShow(rewrite.id) },
                color = Gp.colors.surface,
                shape = RoundedCornerShape(GpRadius.m),
                modifier = Modifier.fillMaxWidth().testTag("essay.rewrite.${rewrite.id}"),
            ) {
                Row(
                    Modifier.padding(GpSpace.s16),
                    horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s4)) {
                        Text(stringResource(R.string.essay_paragraph, rewrite.paragraph + 1), style = Gp.type.h3, color = Gp.colors.text)
                        Text(rewrite.applied.label(), style = Gp.type.meta, color = rewrite.applied.ink())
                    }
                    Icon(painterResource(R.drawable.ic_chevron_right), null, tint = Gp.colors.text3, modifier = Modifier.size(GpSpace.s20))
                }
            }
        }
    }
}

@Composable
private fun EssayRewriteApplied.label(): String =
    stringResource(
        when (this) {
            EssayRewriteApplied.YES -> R.string.essay_applied_yes
            EssayRewriteApplied.PARTLY -> R.string.essay_applied_partly
            EssayRewriteApplied.NO -> R.string.essay_applied_no
        },
    )

@Composable
private fun EssayRewriteApplied.ink(): Color =
    when (this) {
        EssayRewriteApplied.YES -> Gp.colors.right
        EssayRewriteApplied.PARTLY -> Gp.colors.essayInk
        EssayRewriteApplied.NO -> Gp.colors.text2
    }

@Composable
private fun EssayRewriteApplied.soft(): Color =
    when (this) {
        EssayRewriteApplied.YES -> Gp.colors.rightSoft
        EssayRewriteApplied.PARTLY -> Gp.colors.essaySoft
        EssayRewriteApplied.NO -> Gp.colors.surface2
    }

// ---------- Состояние 2: правка абзаца ----------

/**
 * Правка абзаца прямо в тексте: выбранный абзац раскрыт в поле, остальные свёрнуты в строку — нажатие раскрывает любой.
 * По умолчанию выбран абзац первого совета (решение Даши 09.12.2026); проверка тратит одну оценку из лимита.
 */
@Composable
internal fun EditStage(
    content: Content.Scored,
    paragraph: Int,
    state: UiState,
    texts: EssayTexts,
    actions: EssayActions,
    modifier: Modifier = Modifier,
) {
    val paragraphs = essayParagraphs(content.essay.body)
    val tipIndex = content.evaluation.tips.indexOfFirst { it.paragraph == paragraph }
    val tip = content.evaluation.tips.getOrNull(tipIndex)
    EssayScaffold(
        title = stringResource(R.string.essay_rewrite),
        onNavigate = actions.onBackToScore,
        modifier = modifier,
        navigationIcon = R.drawable.ic_arrow_back,
        navigationLabel = stringResource(R.string.navigate_back),
        bottomBar = {
            EssayBottomBar(error = state.problem?.message(state.quota), note = checkCost(state.quota)) {
                GpPrimaryButton(
                    text = stringResource(R.string.essay_check),
                    onClick = actions.onCheck,
                    enabled = texts.canCheck,
                    busy = state.checking,
                    modifier = Modifier.barWidth(this, Gp.isWide).testTag("essay.check"),
                )
            }
        },
    ) { padding ->
        StageLayout(
            padding = padding,
            tag = "essay.edit",
            side = {
                if (tip != null) TipNote(tipIndex + 1, paragraph, tip)
                Text(stringResource(R.string.essay_edit_howto), style = Gp.type.meta, color = Gp.colors.text2)
            },
            main = {
                Paper(
                    header = {
                        PaperHeader(stringResource(R.string.essay_paper_title)) {
                            Text(
                                stringResource(R.string.essay_edit_selected, paragraph + 1),
                                style = Gp.type.caption,
                                color = Gp.colors.text3,
                            )
                        }
                    },
                ) {
                    paragraphs.forEachIndexed { index, text ->
                        if (index == paragraph) {
                            EditingParagraph(index, tip?.let { tipIndex + 1 }, texts.editText, state.checking, actions.onEditParagraph)
                        } else {
                            DimParagraph(index, text, onClick = { actions.onSelectParagraph(index) })
                        }
                    }
                    val words = countWords(texts.editText)
                    Text(
                        pluralStringResource(R.plurals.essay_edit_words, words, words),
                        style = Gp.type.caption,
                        color = Gp.colors.text3,
                        modifier = Modifier.fillMaxWidth().testTag("essay.edit.words"),
                        textAlign = androidx.compose.ui.text.style.TextAlign.End,
                    )
                }
            },
        )
    }
}

/** «Проверка займёт 1 из 20 оценок — останется 16»; оценки кончились — текст отказа с датой. */
@Composable
private fun checkCost(quota: EssayQuota?): String =
    when {
        quota == null -> stringResource(R.string.essay_check_cost_plain)
        quota.remaining > 0 -> pluralStringResource(R.plurals.essay_check_cost, quota.limit, quota.remaining - 1, quota.limit)
        else -> EssayProblem.LimitReached.message(quota)
    }

@Composable
private fun TipNote(
    number: Int,
    paragraph: Int,
    tip: EssayTip,
) {
    Row(
        Modifier.fillMaxWidth().semantics(mergeDescendants = true) { }.testTag("essay.edit.tip"),
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
    ) {
        TipNumber(number, null)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s2)) {
            Text(stringResource(R.string.essay_edit_tip_meta, number, paragraph + 1), style = Gp.type.caption, color = Gp.colors.text3)
            Text(tip.title, style = Gp.type.sectionName, color = Gp.colors.text)
            Text(tip.body, style = Gp.type.meta, color = Gp.colors.text2)
        }
    }
}

/** Свёрнутый абзац — одна строка; в правке нажатие раскрывает его. */
@Composable
private fun DimParagraph(
    index: Int,
    text: String,
    onClick: (() -> Unit)?,
) {
    val label = stringResource(R.string.essay_paragraph, index + 1)
    ParagraphRow(
        index,
        Modifier.then(
            // Свёрнутая строка — одна строка мелкого текста: цель нажатия добирается до 48 dp, как у кнопок Material.
            if (onClick != null) {
                Modifier.minimumInteractiveComponentSize().clickable(onClickLabel = label, onClick = onClick)
            } else {
                Modifier
            },
        ),
    ) {
        Text(text, style = Gp.type.meta, color = Gp.colors.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** Абзац в правке: акцентная рамка и поле прямо в тексте. */
@Composable
private fun EditingParagraph(
    index: Int,
    tipNumber: Int?,
    text: String,
    checking: Boolean,
    onEdit: (String) -> Unit,
) {
    val shape = RoundedCornerShape(GpRadius.m)
    val ground = if (Gp.isDark) Gp.colors.surface2 else Gp.colors.bg
    val label = stringResource(R.string.essay_paragraph, index + 1)
    Column(
        Modifier
            .fillMaxWidth()
            .background(ground, shape)
            .border(GpSpace.s2, Gp.colors.accent, shape)
            .padding(GpSpace.s12)
            .testTag("essay.paragraph.$index"),
        verticalArrangement = Arrangement.spacedBy(GpSpace.s6),
    ) {
        Text(
            if (tipNumber != null) {
                stringResource(R.string.essay_edit_tag_tip, index + 1, tipNumber)
            } else {
                stringResource(R.string.essay_edit_tag, index + 1)
            },
            style = Gp.type.caption.copy(fontWeight = FontWeight.Medium),
            color = Gp.colors.accent,
        )
        BasicTextField(
            value = text,
            onValueChange = onEdit,
            // Пока абзац проверяется — только чтение: набранное потом заменилось бы ответом проверки.
            readOnly = checking,
            textStyle = Gp.type.explainBody.copy(color = Gp.colors.text),
            cursorBrush = SolidColor(Gp.colors.text),
            modifier = Modifier.fillMaxWidth().semantics { contentDescription = label }.testTag("essay.edit.field"),
        )
    }
}

// ---------- Состояние 3: было — стало ----------

/**
 * «Было — стало» в самом абзаце: убранное зачёркнуто на мягком красном, добавленное подчёркнуто на мягком зелёном и в
 * полный цвет, неизменное тише. Над текстом — признак, учтён ли совет, и комментарий; нового балла нет (решение Даши).
 */
@Composable
internal fun ResultStage(
    content: Content.Scored,
    rewriteId: String,
    state: UiState,
    actions: EssayActions,
    modifier: Modifier = Modifier,
) {
    val rewrite = content.essay.rewrites.firstOrNull { it.id == rewriteId }
    if (rewrite == null) {
        ScoreStage(content, state, actions, modifier)
        return
    }
    val paragraphs = essayParagraphs(content.essay.body)
    EssayScaffold(
        title = stringResource(R.string.essay_result_title, rewrite.paragraph + 1),
        onNavigate = actions.onBackToScore,
        modifier = modifier,
        navigationIcon = R.drawable.ic_arrow_back,
        navigationLabel = stringResource(R.string.navigate_back),
        bottomBar = {
            EssayBottomBar {
                GpSecondaryButton(stringResource(R.string.essay_other_paragraph), actions.onRewrite, Modifier.testTag("essay.other"))
                GpPrimaryButton(
                    stringResource(R.string.essay_done),
                    actions.onClose,
                    Modifier.barWidth(this, Gp.isWide).testTag("essay.done"),
                )
            }
        },
    ) { padding ->
        StageLayout(
            padding = padding,
            tag = "essay.rewritten",
            side = { Verdict(rewrite) },
            main = {
                Paper(
                    header = {
                        PaperHeader(stringResource(R.string.essay_paper_title)) {
                            Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
                                Text(
                                    stringResource(R.string.essay_diff_before),
                                    style = Gp.type.caption.copy(textDecoration = TextDecoration.LineThrough),
                                    color = Gp.colors.text2,
                                    modifier = Modifier.background(Gp.colors.wrongSoft).padding(horizontal = GpSpace.s4),
                                )
                                Text(
                                    stringResource(R.string.essay_diff_after),
                                    style = Gp.type.caption.copy(textDecoration = TextDecoration.Underline),
                                    color = Gp.colors.text,
                                    modifier = Modifier.background(Gp.colors.rightSoft).padding(horizontal = GpSpace.s4),
                                )
                            }
                        }
                    },
                ) {
                    paragraphs.forEachIndexed { index, text ->
                        if (index == rewrite.paragraph) DiffParagraph(index, rewrite) else DimParagraph(index, text, onClick = null)
                    }
                }
            },
            afterMain = {
                Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s6), modifier = Modifier.padding(horizontal = GpSpace.s2)) {
                    Text(stringResource(R.string.essay_no_new_score), style = Gp.type.meta, color = Gp.colors.text2)
                    quotaLine(
                        state.quota,
                    )?.let { Text(it, style = Gp.type.meta, color = Gp.colors.text3, modifier = Modifier.testTag("essay.quota")) }
                }
            },
        )
    }
}

@Composable
private fun Verdict(rewrite: EssayRewrite) {
    EssayCard(color = rewrite.applied.soft(), modifier = Modifier.fillMaxWidth().testTag("essay.verdict")) {
        Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s6), verticalAlignment = Alignment.CenterVertically) {
            Icon(
                painterResource(if (rewrite.applied == EssayRewriteApplied.YES) R.drawable.ic_check else R.drawable.ic_info),
                null,
                tint = rewrite.applied.ink(),
                modifier = Modifier.size(GpSize.iconSm),
            )
            Text(
                rewrite.applied.label(),
                style = Gp.type.action,
                color = rewrite.applied.ink(),
                modifier = Modifier.testTag("essay.verdict.applied"),
            )
        }
        Text(rewrite.comment, style = Gp.type.body, color = Gp.colors.text, modifier = Modifier.testTag("essay.verdict.comment"))
    }
}

/** Абзац «было — стало»: разница по словам (wordDiff), фон правок — по высоте букв, как пометки советов. */
@Composable
private fun DiffParagraph(
    index: Int,
    rewrite: EssayRewrite,
) {
    val parts = remember(rewrite.before, rewrite.after) { separated(wordDiff(rewrite.before, rewrite.after)) }
    val colors = Gp.colors
    val shown =
        buildAnnotatedString {
            parts.forEach { part ->
                when (part.kind) {
                    DiffKind.Same -> {
                        withStyle(SpanStyle(color = colors.text2)) { append(part.text) }
                    }

                    DiffKind.Removed -> {
                        withStyle(
                            SpanStyle(color = colors.text2, textDecoration = TextDecoration.LineThrough),
                        ) { append(part.text) }
                    }

                    DiffKind.Added -> {
                        withStyle(
                            SpanStyle(color = colors.text, textDecoration = TextDecoration.Underline),
                        ) { append(part.text) }
                    }
                }
            }
        }
    val removed = remember(parts) { marksOf(parts, DiffKind.Removed) }
    val added = remember(parts) { marksOf(parts, DiffKind.Added) }
    val style = Gp.type.explainBody
    val metrics = rememberMarkMetrics(style)
    val layout = remember { mutableStateOf<TextLayoutResult?>(null) }
    val description = stringResource(R.string.essay_diff_description, rewrite.before, rewrite.after)
    ParagraphRow(index) {
        Text(
            shown,
            style = style,
            onTextLayout = { layout.value = it },
            modifier =
                Modifier
                    .drawBehind {
                        val laid = layout.value ?: return@drawBehind
                        if (laid.layoutInput.text.text != shown.text) return@drawBehind
                        markRects(
                            removed,
                            laid,
                            metrics,
                        ).forEach { drawMark(it.left, it.top, it.right, it.bottom, it.start, it.end, colors.wrongSoft) }
                        markRects(
                            added,
                            laid,
                            metrics,
                        ).forEach { drawMark(it.left, it.top, it.right, it.bottom, it.start, it.end, colors.rightSoft) }
                    }.testTag("essay.diff")
                    .clearAndSetSemantics { contentDescription = description },
        )
    }
}

/** Тот же текст, что на экране, с отметками кусков одного вида — по ним рисуется фон правок. */
private fun marksOf(
    parts: List<DiffPart>,
    kind: DiffKind,
): AnnotatedString =
    buildAnnotatedString {
        parts.forEach { part ->
            if (part.kind == kind) {
                pushStringAnnotation(MARK, kind.name)
                append(part.text)
                pop()
            } else {
                append(part.text)
            }
        }
    }
