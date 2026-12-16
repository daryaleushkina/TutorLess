package dev.greprepapp.app.feature.training

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.greprepapp.api.models.LocalizedText
import dev.greprepapp.api.models.Question
import dev.greprepapp.api.models.QuestionOption
import dev.greprepapp.api.models.QuestionType
import dev.greprepapp.api.models.Section
import dev.greprepapp.app.R
import dev.greprepapp.app.feature.math.MathAwareText
import dev.greprepapp.app.feature.math.PrettyText
import dev.greprepapp.app.feature.math.plainText
import dev.greprepapp.app.feature.theory.TheoryLinks
import dev.greprepapp.app.feature.theory.TheoryTopicLink
import dev.greprepapp.design.Gp
import dev.greprepapp.design.StudySection
import dev.greprepapp.design.pressScale
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace

/** Текст задания и вариантов — английский: TalkBack читает его английским голосом. */
internal val English = LocaleList("en")

/**
 * Английский текст с языком в самом тексте: язык из TextStyle до TalkBack не доходит (семантика Text(String) — строка без
 * языка), а SpanStyle становится LocaleSpan доступного текста (обзор интерфейса 15.12.2026; остальной текст задания — #117).
 */
internal fun english(text: String): AnnotatedString = AnnotatedString(text, SpanStyle(localeList = English))

/** Пропуск в тексте задания (договор, Question.prompt). */
internal const val BLANK = "___"

/** Пустой пропуск в строке: четыре широких пробела, подчёркнутых, — видно место под слово. */
private const val BLANK_GAP = "    "

/** Римские номера пропусков, как в GRE: (i), (ii), (iii). */
internal val BLANK_NUMBERS = listOf("(i)", "(ii)", "(iii)")

fun Section.study(): StudySection = if (this == Section.QUANT) StudySection.Quant else StudySection.Verbal

@Composable
@ReadOnlyComposable
fun QuestionType.label(): String =
    stringResource(
        when (this) {
            QuestionType.TEXT_COMPLETION -> R.string.type_text_completion
            QuestionType.SENTENCE_EQUIVALENCE -> R.string.type_sentence_equivalence
            QuestionType.QUANTITATIVE_COMPARISON -> R.string.type_quantitative_comparison
            QuestionType.MULTIPLE_CHOICE -> R.string.type_multiple_choice
            QuestionType.MULTIPLE_CHOICE_MULTI -> R.string.type_multiple_choice_multi
            QuestionType.NUMERIC_ENTRY -> R.string.type_numeric_entry
            QuestionType.SELECT_IN_PASSAGE -> R.string.type_select_in_passage
        },
    )

/** «Text Completion · три пропуска», «Sentence Equivalence · два ответа» — над заданием (макеты R5, R6). */
@Composable
@ReadOnlyComposable
fun Question.typeLabel(): String {
    if (passage != null) return stringResource(R.string.type_reading_comprehension)
    if (numericEntry?.format == dev.greprepapp.api.models.NumericEntry.Format.FRACTION) return stringResource(R.string.type_fraction_entry)
    val note =
        when {
            questionType == QuestionType.TEXT_COMPLETION && groups.size == 2 -> R.string.type_two_blanks
            questionType == QuestionType.TEXT_COMPLETION && groups.size == 3 -> R.string.type_three_blanks
            questionType == QuestionType.SENTENCE_EQUIVALENCE -> R.string.type_two_answers
            else -> null
        } ?: return questionType.label()
    return stringResource(R.string.type_with_note, questionType.label(), stringResource(note))
}

fun LocalizedText.pick(english: Boolean): String = if (english) en else ru

/** Как вариант отмечен на экране. */
enum class OptionMark { None, Selected, Correct, Wrong }

/**
 * Вариант ответа (компонент answer-option): строка на плотной поверхности; выбранный — спокойная подложка и
 * обводка цветом текста; после проверки — «верный» цветом right с галочкой и «ваш ответ» оранжевым с крестиком (DESIGN.md,
 * «Правило двух цветов ответа»).
 */
@Composable
fun OptionRow(
    option: QuestionOption,
    mark: OptionMark,
    modifier: Modifier = Modifier,
    chosen: Boolean = true,
    multiple: Boolean = false,
    onClick: (() -> Unit)? = null,
) {
    val colors = Gp.colors
    val selectionColor = colors.text
    val container =
        when (mark) {
            OptionMark.Selected -> colors.surface2
            OptionMark.Correct -> colors.rightSoft
            OptionMark.Wrong -> colors.wrongSoft
            else -> colors.surface
        }
    val interaction = remember { MutableInteractionSource() }
    val markText =
        when (mark) {
            OptionMark.Correct -> stringResource(R.string.question_correct_mark)
            OptionMark.Wrong -> stringResource(R.string.question_yours_mark)
            else -> null
        }
    val answerState =
        if (multiple && onClick == null) {
            stringResource(
                when {
                    mark == OptionMark.Wrong -> R.string.question_selected_wrong
                    mark == OptionMark.Correct && chosen -> R.string.question_selected_correct
                    mark == OptionMark.Correct -> R.string.question_omitted_correct
                    else -> R.string.question_not_selected
                },
            )
        } else {
            markText
        }
    val clickable =
        if (onClick != null) {
            Modifier.pressScale(interaction).then(
                if (multiple) {
                    Modifier.toggleable(
                        value = mark == OptionMark.Selected,
                        interactionSource = interaction,
                        indication = ripple(),
                        role = Role.Checkbox,
                        onValueChange = { onClick() },
                    )
                } else {
                    Modifier.selectable(
                        selected = mark == OptionMark.Selected,
                        interactionSource = interaction,
                        indication = ripple(),
                        role = Role.RadioButton,
                        onClick = onClick,
                    )
                },
            )
        } else {
            Modifier.semantics(mergeDescendants = true) {
                if (answerState != null) stateDescription = answerState
                if (multiple) {
                    role = Role.Checkbox
                    toggleableState = if (chosen) ToggleableState.On else ToggleableState.Off
                }
            }
        }
    Surface(
        color = container,
        shape = RoundedCornerShape(GpRadius.m),
        border =
            when (mark) {
                OptionMark.Selected -> BorderStroke(GpSize.hairline, selectionColor)
                OptionMark.Correct -> if (chosen) BorderStroke(GpSize.hairline, colors.right) else null
                OptionMark.Wrong -> BorderStroke(GpSize.hairline, colors.wrong)
                else -> null
            },
        modifier =
            modifier
                .fillMaxWidth()
                .then(clickable)
                .then(if (mark == OptionMark.Correct && !chosen) Modifier.dashedOutline(colors.right, GpRadius.m) else Modifier)
                .testTag("option.${option.id}"),
    ) {
        Row(
            modifier = Modifier.heightIn(min = GpSize.opt).padding(horizontal = GpSpace.s12, vertical = GpSpace.s8),
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val checked = mark == OptionMark.Selected || (mark in listOf(OptionMark.Correct, OptionMark.Wrong) && chosen)
            if (multiple) {
                Checkbox(
                    checked = checked,
                    onCheckedChange = null,
                    colors = CheckboxDefaults.colors(checkedColor = colors.text, checkmarkColor = colors.bg, uncheckedColor = colors.text3),
                )
            } else {
                RadioButton(
                    selected = checked,
                    onClick = null,
                    colors = RadioButtonDefaults.colors(selectedColor = colors.text, unselectedColor = colors.text3),
                )
            }
            MathAwareText(
                text = option.text,
                style = Gp.type.opt.copy(localeList = English),
                color = colors.text,
                english = true,
                modifier = Modifier.weight(1f),
                pretty = true,
            )
            if (markText != null) {
                val markColor = if (mark == OptionMark.Correct) colors.right else colors.wrong
                Text(text = markText, style = Gp.type.meta, color = markColor)
                MarkDot(correct = mark == OptionMark.Correct, color = markColor)
            }
        }
    }
}

/** Галочка или крестик в кружке — верно или неверно. */
@Composable
fun MarkDot(
    correct: Boolean,
    color: Color,
    modifier: Modifier = Modifier,
    size: Dp = GpSpace.s20,
) {
    Box(
        modifier = modifier.size(size).background(color, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painter = painterResource(if (correct) R.drawable.ic_check else R.drawable.ic_close),
            contentDescription = null,
            tint = Gp.colors.surface,
            modifier = Modifier.size(size * 2 / 3),
        )
    }
}

/**
 * Текст задания с пропусками. Где пропусков несколько, выбранное слово сразу встаёт в свой пропуск — фраза
 * читается целиком (макет R5); выбранное слово видно и у одного пропуска.
 */
@Composable
fun PromptText(
    question: Question,
    selection: List<String>,
    modifier: Modifier = Modifier,
    revealed: Boolean = false,
) {
    val colors = Gp.colors
    val selectionColor = colors.text
    val blank = stringResource(R.string.question_blank)
    val parts = question.prompt.split(BLANK)
    val many = question.groups.size > 1
    val text =
        buildAnnotatedString {
            parts.forEachIndexed { i, part ->
                // Формула в задании с пропусками — строкой без вёрстки, как на вебе (plainText).
                append(plainText(part))
                if (i == parts.lastIndex) return@forEachIndexed
                if (many) {
                    withStyle(SpanStyle(fontSize = Gp.type.caption.fontSize, color = colors.text2)) {
                        append(BLANK_NUMBERS.getOrElse(i) { "" })
                    }
                }
                val chosen =
                    question.groups
                        .getOrNull(i)
                        ?.options
                        ?.firstOrNull { it.id in selection }
                if (chosen != null) {
                    withStyle(
                        SpanStyle(
                            color =
                                if (!revealed) {
                                    selectionColor
                                } else if (chosen.id in question.answer) {
                                    colors.right
                                } else {
                                    colors.wrong
                                },
                            background =
                                if (!revealed) {
                                    androidx.compose.ui.graphics.Color.Transparent
                                } else if (chosen.id in
                                    question.answer
                                ) {
                                    colors.rightSoft
                                } else {
                                    colors.wrongSoft
                                },
                            textDecoration = if (revealed && chosen.id !in question.answer) TextDecoration.LineThrough else null,
                            fontWeight = Gp.type.opt.fontWeight,
                        ),
                    ) { append(plainText(chosen.text)) }
                } else {
                    withStyle(SpanStyle(textDecoration = TextDecoration.Underline, color = colors.text2)) { append(BLANK_GAP) }
                }
            }
        }
    // Для TalkBack пропуск — словом, а не пробелами.
    val spoken =
        parts.foldIndexed("") { i, acc, part ->
            val chosen =
                question.groups
                    .getOrNull(i)
                    ?.options
                    ?.firstOrNull { it.id in selection }
                    ?.let { option ->
                        plainText(option.text) +
                            if (revealed) {
                                ", " +
                                    stringResource(
                                        if (option.id in
                                            question.answer
                                        ) {
                                            R.string.review_correct
                                        } else {
                                            R.string.review_wrong
                                        },
                                    )
                            } else {
                                ""
                            }
                    }
            acc + plainText(part) + if (i < parts.lastIndex) " ${chosen ?: blank} " else ""
        }
    PrettyText(
        text = text,
        style = (if (Gp.isWide) Gp.type.qTextWide else Gp.type.qText).copy(localeList = English),
        color = colors.text,
        modifier = modifier.fillMaxWidth(),
        textModifier = Modifier.fillMaxWidth().semantics { contentDescription = spoken }.testTag("question.prompt"),
    )
}

/**
 * Разбор после ответа (макет R4): узел-вердикт на нити слева, одна фраза «Верно» или «Неверно. Верный ответ —
 * equivocal», объяснение ключа; второй уровень — «Почему не …?» по нажатию; язык — переключатель RU/EN рядом
 * (PRODUCT.md, «Разбор ошибок»).
 */
@Composable
fun ExplanationPanel(
    question: Question,
    answer: RecordedAnswer?,
    english: Boolean,
    whyNotOpen: Boolean,
    onLanguage: (Boolean) -> Unit,
    onToggleWhyNot: () -> Unit,
    modifier: Modifier = Modifier,
    onTopic: (() -> Unit)? = null,
    topicStarting: Boolean = false,
    theory: TheoryLinks? = null,
    showLanguage: Boolean = true,
    showTopic: Boolean = true,
) {
    val colors = Gp.colors
    val chosen = answer?.optionIds.orEmpty()
    val wrongChosen = chosen.filterNot { it in question.answer }
    val whyNot = question.explanation.options.filter { it.optionId in wrongChosen }
    Column(modifier = modifier.fillMaxWidth().testTag("explanation"), verticalArrangement = Arrangement.spacedBy(GpSpace.s16)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.explanation_title), style = Gp.type.h2, modifier = Modifier.weight(1f))
            if (showLanguage) LanguageSwitch(english = english, onChange = onLanguage)
        }
        MathAwareText(
            text = question.explanation.solution.pick(english),
            style = Gp.type.explainBody.withLanguage(english),
            color = colors.text,
            english = english,
            marks = true,
            tag = "explanation.solution",
            pretty = true,
        )
        Row(
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s8),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (whyNot.isNotEmpty()) {
                WhyNotChip(
                    text = whyNotLabel(question, wrongChosen, english),
                    open = whyNotOpen,
                    onClick = onToggleWhyNot,
                    modifier = Modifier.weight(1f, fill = false),
                )
            }
        }
        if (whyNotOpen) {
            whyNot.forEach { item ->
                Surface(
                    color = colors.surface,
                    shape = RoundedCornerShape(GpRadius.l),
                    modifier = Modifier.fillMaxWidth().testTag("explanation.whyNot"),
                ) {
                    MathAwareText(
                        text = item.text.pick(english),
                        style = Gp.type.meta.withLanguage(english),
                        color = colors.text,
                        english = english,
                        marks = true,
                        modifier = Modifier.padding(GpSpace.s16),
                        pretty = true,
                    )
                }
            }
        }
        val topicTitle = question.topicTitle.pick(english)
        val topicText = stringResource(R.string.question_topic, topicTitle)
        when {
            !showTopic -> {}

            // Есть статья — строка ведёт на теорию (макет R4); без статьи — как раньше.
            theory != null && question.hasTheory == true -> {
                TheoryTopicLink(question.topicId, topicTitle, question.theoryMinutes, english, theory, Modifier.testTag("question.theory"))
            }

            onTopic == null -> {
                Text(topicText, style = Gp.type.action, modifier = Modifier.testTag("question.topic"))
            }

            else -> {
                LinkText(topicText, onTopic, Modifier.testTag("question.topic"), enabled = !topicStarting)
            }
        }
    }
}

/** [saved] — ответ сохранён (тренировка, разбор); мини-проверка теории ничего не сохраняет (#131). */
@Composable
fun AnswerVerdict(
    question: Question,
    answer: RecordedAnswer?,
    english: Boolean,
    modifier: Modifier = Modifier,
    saved: Boolean = true,
) {
    val unanswered = answer?.response?.isEmpty != false
    // #47: без годного ключа ответ не проверить — ни «Неверно», ни «Верно», нейтральная строка.
    val unchecked = answer?.dontKnow != true && !unanswered && keyMissing(question)
    val correct = !unchecked && answer?.response?.let { it.isCorrect(question) } == true
    // Значок — у первой строки, а не по центру вердикта в несколько строк (#134, решение Даши 16.12.2026; так у GOV.UK,
    // GitHub Primer, Atlassian): рамка значка высотой в строку текста, ряд — по верху; с «Крупнее» строка растёт вместе.
    val line =
        with(LocalDensity.current) {
            Gp.type.body.lineHeight
                .toDp()
        }
    Row(modifier = modifier, horizontalArrangement = Arrangement.spacedBy(GpSpace.s12), verticalAlignment = Alignment.Top) {
        Box(Modifier.heightIn(min = line).testTag("explanation.verdictIcon"), contentAlignment = Alignment.Center) {
            if (answer?.dontKnow == true) {
                Icon(painterResource(R.drawable.ic_tab_words), null, tint = Gp.colors.text2)
            } else if (unchecked) {
                Icon(painterResource(R.drawable.ic_info), null, tint = Gp.colors.text2)
            } else {
                MarkDot(correct, if (correct) Gp.colors.right else Gp.colors.wrong)
            }
        }
        PrettyText(
            text =
                if (answer?.dontKnow == true) {
                    buildAnnotatedString { append(stringResource(R.string.verdict_dont_know)) }
                } else if (unchecked) {
                    buildAnnotatedString {
                        append(
                            stringResource(
                                when {
                                    !saved && english -> R.string.verdict_no_key_en
                                    !saved -> R.string.verdict_no_key_ru
                                    english -> R.string.verdict_unchecked_en
                                    else -> R.string.verdict_unchecked_ru
                                },
                            ),
                        )
                    }
                } else {
                    verdict(question, correct, unanswered, english)
                },
            style = Gp.type.body,
            color = Gp.colors.text,
            textModifier = Modifier.testTag("explanation.verdict"),
        )
    }
}

internal fun TextStyle.withLanguage(english: Boolean): TextStyle = if (english) copy(localeList = English) else this

/** «Неверно. Верный ответ — equivocal.» на языке разбора. */
@Composable
private fun verdict(
    question: Question,
    correct: Boolean,
    unanswered: Boolean,
    english: Boolean,
): AnnotatedString {
    val lead =
        when {
            correct -> stringResource(if (english) R.string.verdict_correct_en else R.string.verdict_correct_ru)
            unanswered -> null
            else -> stringResource(if (english) R.string.verdict_wrong_en else R.string.verdict_wrong_ru)
        }
    val keys = answerList(question, english)
    val key =
        stringResource(
            when {
                english && question.answer.size > 1 -> R.string.verdict_answers_en
                english -> R.string.verdict_answer_en
                question.answer.size > 1 -> R.string.verdict_answers_ru
                else -> R.string.verdict_answer_ru
            },
            keys,
        )
    // Нечего назвать (ввод числа без годного ключа, #47) — без строки «Верный ответ — .»; без ответа — как в списке.
    val named = keys.isNotEmpty()
    val unansweredText = stringResource(R.string.review_unanswered)
    return buildAnnotatedString {
        if (lead != null) {
            withStyle(SpanStyle(fontWeight = Gp.type.sectionName.fontWeight)) { append(lead) }
        }
        if (!correct && named) {
            if (lead != null) append(' ')
            append(key)
        } else if (lead == null) {
            append(unansweredText)
        }
    }
}

/** Ввод числа без годного ключа: проверить ответ нечем (#47). */
internal fun keyMissing(question: Question): Boolean =
    question.questionType == QuestionType.NUMERIC_ENTRY && !NumericResponseComponent.hasUsableKey(question)

/**
 * «equivocal», «equivocal и obdurate», «Loans increased» в кавычках и без своей точки (#46); в Text Completion с
 * пропусками — слова по порядку.
 */
private fun answerList(
    question: Question,
    english: Boolean,
): String {
    if (question.questionType == QuestionType.NUMERIC_ENTRY) return NumericResponseComponent.keyText(question, english)
    if (question.questionType == QuestionType.SELECT_IN_PASSAGE) {
        return question.passage
            ?.paragraphs
            ?.flatMap { it.sentences }
            ?.firstOrNull { it.id in question.answer }
            ?.text
            ?.let { AnswerLabels.label(it, english) }
            .orEmpty()
    }
    val options = question.groups.flatMap { it.options }.associateBy { it.id }
    return AnswerLabels.list(question.answer.mapNotNull { id -> options[id]?.text?.let(::plainText) }, english)
}

@Composable
private fun whyNotLabel(
    question: Question,
    wrong: List<String>,
    english: Boolean,
): String {
    val options = question.groups.flatMap { it.options }.associateBy { it.id }
    val words = AnswerLabels.list(wrong.mapNotNull { options[it]?.text?.let(::plainText) }, english)
    return stringResource(if (english) R.string.why_not_en else R.string.why_not_ru, words)
}

@Composable
private fun WhyNotChip(
    text: String,
    open: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Gp.colors
    val interaction = remember { MutableInteractionSource() }
    Surface(
        onClick = onClick,
        color = colors.surface2,
        shape = CircleShape,
        interactionSource = interaction,
        modifier =
            modifier
                .heightIn(min = GpSize.tapTarget)
                .pressScale(interaction)
                .testTag("explanation.whyNotToggle"),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = GpSpace.s16),
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s6),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = text,
                style = Gp.type.eyebrow,
                color = colors.text,
                maxLines = 2,
                modifier = Modifier.weight(1f, fill = false),
            )
            Icon(
                painter = painterResource(R.drawable.ic_expand_more),
                contentDescription = null,
                tint = colors.text2,
                modifier = Modifier.size(GpSpace.s20).rotate(if (open) HALF_TURN else 0f),
            )
        }
    }
}

/** RU/EN — по сегменту в ширину кнопки: рядом остаётся место для «Почему не …?». */
private val LanguageSwitchWidth = GpSize.button * 2

/** Стрелка «развернуть» вверх, когда второй уровень разбора открыт. */
private const val HALF_TURN = 180f

/**
 * RU/EN разбора и теории — как сегменты веба: бегунок цвета текста с текстом цвета фона, невыбранное — text-3. Бегунок
 * surface на дорожке surface-2 давал 1,17 : 1 — границу выбранного не было видно (WCAG 1.4.11 требует 3 : 1).
 */
@Composable
internal fun LanguageSwitch(
    english: Boolean,
    onChange: (Boolean) -> Unit,
) {
    val label = stringResource(R.string.explanation_language)
    ContentChoices(
        options = listOf(stringResource(R.string.language_ru), stringResource(R.string.language_en)),
        selected = if (english) 1 else 0,
        onSelect = { onChange(it == 1) },
        modifier = Modifier.width(LanguageSwitchWidth).semantics { contentDescription = label }.testTag("explanation.language"),
        colors = ChoiceColors(thumb = Gp.colors.text, selected = Gp.colors.bg, other = Gp.colors.text3),
    )
}

/** Цвета сегментов: бегунок выбранного, текст на нём и текст остальных. */
@Immutable
internal class ChoiceColors(
    val thumb: Color,
    val selected: Color,
    val other: Color,
)

/**
 * Сегменты на surface2: выбранный — surface с текстом text в обеих темах.
 * Капсула без рамок и галочки (DESIGN.md, «Сегменты»).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SegmentedChoice(
    options: List<String>,
    selected: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
    tags: List<String>? = null,
) {
    ContentChoices(options, selected, onSelect, modifier, tags.orEmpty())
}

/** Ширина каждого выбора следует за текстом, а FlowRow переносит целые кнопки при крупном шрифте. */
@Composable
internal fun ContentChoices(
    options: List<String>,
    selected: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
    tags: List<String> = emptyList(),
    colors: ChoiceColors = ChoiceColors(thumb = Gp.colors.surface, selected = Gp.colors.text, other = Gp.colors.text),
) {
    FlowRow(
        modifier = modifier.background(Gp.colors.surface2, RoundedCornerShape(GpRadius.l)).selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s4),
        verticalArrangement = Arrangement.spacedBy(GpSpace.s4),
    ) {
        options.forEachIndexed { index, text ->
            val interaction = remember { MutableInteractionSource() }
            Surface(
                color = if (selected == index) colors.thumb else Gp.colors.surface2,
                shape = CircleShape,
                modifier =
                    Modifier
                        .width(IntrinsicSize.Min)
                        .widthIn(min = GpSize.tapTarget)
                        .selectable(
                            selected = selected == index,
                            role = Role.RadioButton,
                            interactionSource = interaction,
                            indication = ripple(),
                            onClick = { onSelect(index) },
                        ).then(tags.getOrNull(index)?.let { Modifier.testTag(it) } ?: Modifier),
            ) {
                Box(
                    Modifier.heightIn(min = GpSize.tapTarget).padding(horizontal = GpSpace.s12, vertical = GpSpace.s8),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(text, style = Gp.type.seg, color = if (selected == index) colors.selected else colors.other, softWrap = false)
                }
            }
        }
    }
}

/** Пунктир отличает верный невыбранный ответ и вопрос без ответа без опоры только на цвет. */
internal fun Modifier.dashedOutline(
    color: Color,
    radius: Dp,
): Modifier =
    drawWithContent {
        drawContent()
        val stroke = GpSize.hairline.toPx()
        drawRoundRect(
            color,
            topLeft = Offset(stroke / 2, stroke / 2),
            size = Size(size.width - stroke, size.height - stroke),
            cornerRadius = CornerRadius(radius.toPx()),
            style = Stroke(stroke, pathEffect = PathEffect.dashPathEffect(floatArrayOf(GpSpace.s4.toPx(), GpSpace.s4.toPx()))),
        )
    }
