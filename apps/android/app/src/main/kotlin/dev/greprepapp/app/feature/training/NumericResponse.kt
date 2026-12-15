package dev.greprepapp.app.feature.training

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import dev.greprepapp.api.models.NumericAnswer
import dev.greprepapp.api.models.NumericEntry
import dev.greprepapp.api.models.Question
import dev.greprepapp.app.R
import dev.greprepapp.app.feature.training.calculator.CalculatorFields
import dev.greprepapp.app.feature.training.calculator.CalculatorLink
import dev.greprepapp.design.Gp
import dev.greprepapp.design.MathFamily
import greprep.design.GpLayout
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace

/**
 * Сырой ввод полей числа. Держит его тот, кто стоит выше развилки раскладки: экран сессии рисует вопрос то одной, то двумя
 * колонками (планшет у 900 dp), а сохранение `rememberSaveable` привязано к месту в дереве — экран, пересозданный в
 * другой ширине, не нашёл бы недописанную дробь, которой в модели нет (в ответе это пустой ответ; внешнее ревью #115).
 */
@Stable
internal class NumericDraft(
    val questionId: String,
    number: String,
    numerator: String,
    denominator: String,
) {
    var number by mutableStateOf(number)
    var numerator by mutableStateOf(numerator)
    var denominator by mutableStateOf(denominator)

    companion object {
        /**
         * rememberSaveable не сверяет свои входы при восстановлении, а после выгрузки процесса модель открывает своё
         * задание (человек мог листать прошлое): черновик другого задания не возвращается — поля берутся из ответа
         * (внешнее ревью #115).
         */
        fun saver(questionId: String): Saver<NumericDraft, Any> =
            listSaver(
                { listOf(it.questionId, it.number, it.numerator, it.denominator) },
                { saved -> if (saved[0] == questionId) NumericDraft(saved[0], saved[1], saved[2], saved[3]) else null },
            )
    }
}

/** Черновик вопроса из его ответа; новый вопрос — новый черновик. */
@Composable
internal fun rememberNumericDraft(
    question: Question,
    response: Response,
): NumericDraft =
    rememberSaveable(question.id, saver = NumericDraft.saver(question.id)) {
        val value = (response as? Response.Numeric)?.value ?: NumericAnswer()
        NumericDraft(question.id, value.number.orEmpty(), value.numerator.orEmpty(), value.denominator.orEmpty())
    }

/**
 * Сырой ввод принадлежит полю и переживает пересоздание. В ответ сессии попадает только валидное число
 * с точкой; иначе — пустой ответ. Поэтому «Проверка», сохраняющая каждый ввод, не отправит плохую вставку.
 * Ответ приходит снаружи: новый Numeric (в том числе из будущего калькулятора) обновляет поля.
 */
@Composable
internal fun NumericResponse(
    question: Question,
    response: Response,
    revealed: Boolean,
    onEdit: (ResponseEdit) -> Unit,
    calculator: CalculatorLink? = null,
    draft: NumericDraft = rememberNumericDraft(question, response),
) {
    val transfer = calculator?.transfer
    val format = checkNotNull(question.numericEntry).format
    val value = (response as? Response.Numeric)?.value ?: NumericAnswer()
    var number by draft::number
    var numerator by draft::numerator
    var denominator by draft::denominator
    var emitted by remember(question.id) { mutableStateOf(response) }
    LaunchedEffect(response, revealed) {
        if (response != emitted || (revealed && response.isEmpty)) {
            number = value.number.orEmpty()
            numerator = value.numerator.orEmpty()
            denominator = value.denominator.orEmpty()
            emitted = response
        }
    }

    fun publish() {
        val candidate =
            Response.Numeric(
                if (format == NumericEntry.Format.NUMBER) {
                    NumericAnswer(number = number.replace(',', '.'))
                } else {
                    NumericAnswer(numerator = numerator, denominator = denominator)
                },
            )
        val next = if (candidate.isComplete(question)) candidate else Response.Options()
        emitted = next
        onEdit { ResponseChange(next) }
    }
    // Число из калькулятора (Transfer Display) встаёт в поле так, будто его набрали, — как externalValue у веба.
    val numberFocus = remember { FocusRequester() }
    LaunchedEffect(transfer?.id) {
        if (transfer == null || transfer.questionId != question.id || revealed) return@LaunchedEffect
        // Событие разовое: модель его забывает, и после возврата к вопросу или поворота поле не перезапишет то, что
        // человек поправил после переноса (обзор кода 3б-2).
        calculator.onTransferred(transfer.id)
        if (format == NumericEntry.Format.NUMBER) {
            number = transfer.text
            publish()
            // Фокус — в поле, куда встало число, как у веба: диктор слышит, что перенос случился.
            numberFocus.requestFocus()
        }
    }
    // После выгрузки процесса поле восстанавливается раньше новой ViewModel: возвращаем ей черновик.
    LaunchedEffect(question.id) {
        if (!revealed && response.isEmpty && listOf(number, numerator, denominator).any { it.isNotEmpty() }) publish()
    }
    val errorId = numericDraftError(question, number, numerator, denominator)
    val errorText = errorId?.let { stringResource(it) }
    val correct = response.isCorrect(question)
    // #47: без годного ключа свой ответ не красится ни в верный, ни в неверный.
    val feedbackColor =
        if (revealed && !response.isEmpty && !keyMissing(question)) {
            if (correct) {
                Gp.colors.right
            } else {
                Gp.colors.wrong
            }
        } else {
            null
        }
    val mark =
        if (feedbackColor !=
            null
        ) {
            stringResource(if (correct) R.string.question_correct_mark else R.string.question_yours_mark)
        } else {
            null
        }
    val denominatorFocus = remember { FocusRequester() }
    val focus = LocalFocusManager.current
    if (!revealed) {
        Text(
            stringResource(if (format == NumericEntry.Format.NUMBER) R.string.question_enter_number else R.string.question_enter_fraction),
            style = Gp.type.meta,
            color = Gp.colors.text2,
        )
    }
    PlainPrompt(question)
    val fieldMax = minOf(GpLayout.textMax, GpSize.button * 3 * LocalDensity.current.fontScale.coerceAtLeast(1f))
    val folded = calculator?.folded == true
    val reveal = remember { BringIntoViewRequester() }
    // Шторку калькулятора свернули ради поля — поле встаёт в видимую часть над ней.
    LaunchedEffect(folded) { if (folded && !revealed) reveal.bringIntoView() }
    Column(
        verticalArrangement = Arrangement.spacedBy(GpSpace.s12),
        modifier =
            Modifier
                .fillMaxWidth()
                .bringIntoViewRequester(reveal),
    ) {
        // Ширину держит само поле: единицы у числа стоят снаружи и не должны его сжимать (#45); у дроби единиц нет.
        Column(
            if (format == NumericEntry.Format.NUMBER) Modifier.fillMaxWidth() else Modifier.widthIn(max = fieldMax),
            verticalArrangement = Arrangement.spacedBy(GpSpace.s8),
        ) {
            if (format == NumericEntry.Format.NUMBER) {
                NumericField(
                    number,
                    { next ->
                        if (allowsNumericEdit(number, next, integer = false)) {
                            number = next
                            publish()
                        }
                    },
                    stringResource(R.string.numeric_answer),
                    "numeric.number",
                    KeyboardType.Decimal,
                    revealed,
                    errorText,
                    Modifier.focusRequester(numberFocus),
                    onDone = { focus.clearFocus() },
                    feedbackColor = feedbackColor,
                    mark = mark,
                    unitBefore = question.numericEntry?.unitBefore,
                    unitAfter = question.numericEntry?.unitAfter,
                    fieldMax = fieldMax,
                    fields = calculator?.fields,
                )
            } else {
                NumericField(
                    numerator,
                    { next ->
                        if (allowsNumericEdit(numerator, next, integer = true)) {
                            numerator = next
                            publish()
                        }
                    },
                    stringResource(R.string.numeric_numerator),
                    "numeric.numerator",
                    KeyboardType.Number,
                    revealed,
                    errorText,
                    imeAction = ImeAction.Next,
                    onNext = { denominatorFocus.requestFocus() },
                    fields = calculator?.fields,
                    feedbackColor = feedbackColor,
                    mark = mark,
                )
                Box(Modifier.fillMaxWidth().height(GpSpace.s2).background(Gp.colors.text))
                NumericField(
                    denominator,
                    { next ->
                        if (allowsNumericEdit(denominator, next, integer = true)) {
                            denominator = next
                            publish()
                        }
                    },
                    stringResource(R.string.numeric_denominator),
                    "numeric.denominator",
                    KeyboardType.Number,
                    revealed,
                    errorText,
                    Modifier.focusRequester(denominatorFocus),
                    fields = calculator?.fields,
                    onDone = { focus.clearFocus() },
                    feedbackColor = feedbackColor,
                    mark = mark,
                )
            }
        }
        if (errorText != null && !revealed) {
            Text(
                errorText,
                color = Gp.colors.wrong,
                style = Gp.type.meta,
                modifier = Modifier.testTag("numeric.error").semantics { liveRegion = LiveRegionMode.Polite },
            )
        } else if (format == NumericEntry.Format.FRACTION && !revealed) {
            Text(stringResource(R.string.numeric_fraction_hint), color = Gp.colors.text2, style = Gp.type.caption)
        }
    }
}

@Composable
private fun NumericField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    tag: String,
    keyboard: KeyboardType,
    readOnly: Boolean,
    errorText: String?,
    modifier: Modifier = Modifier,
    imeAction: ImeAction = ImeAction.Done,
    onNext: () -> Unit = {},
    onDone: () -> Unit = {},
    feedbackColor: Color? = null,
    mark: String? = null,
    unitBefore: String? = null,
    unitAfter: String? = null,
    fieldMax: Dp = Dp.Unspecified,
    fields: CalculatorFields? = null,
) {
    // #45: единицы — подписью снаружи по бокам поля, как в R11 и на вебе; чтение экрана слышит их в описании поля,
    // а сами подписи от него скрыты, чтобы не звучать дважды.
    val unitStyle = Gp.type.sessionCount.copy(fontFamily = MathFamily, color = Gp.colors.text2)
    Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s4)) {
        // Подпись над полем может переноситься при 200%: плавающая Material-подпись обрезалась бы.
        Text(if (mark == null) label else "$label · $mark", style = Gp.type.meta, color = feedbackColor ?: Gp.colors.text2)
        // Единица справа, которой не хватает места рядом с полем, уходит на следующую строку: поле не сжимается до
        // нуля, а подпись не пропадает и при крупном шрифте (#45). Единица слева держится вместе с полем.
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s8),
            verticalArrangement = Arrangement.spacedBy(GpSpace.s4),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
                unitBefore?.let { UnitLabel(it, "numeric.unitBefore", unitStyle, Modifier.widthIn(max = fieldMax / 2)) }
                OutlinedTextField(
                    value,
                    onValueChange,
                    modifier =
                        modifier
                            .weight(1f, fill = false)
                            .widthIn(max = fieldMax)
                            .onGloballyPositioned { if (!readOnly) fields?.report(tag, it.boundsInRoot()) }
                            .testTag(tag)
                            .onKeyEvent {
                                // TextField обрабатывает KeyDown; его KeyUp тоже принадлежит полю, а не навигации.
                                !readOnly && it.type == KeyEventType.KeyUp && it.key in listOf(Key.DirectionLeft, Key.DirectionRight)
                            }.semantics {
                                contentDescription = listOfNotNull(label, unitBefore, unitAfter).joinToString(", ")
                                if (errorText != null) error(errorText)
                                if (mark != null) stateDescription = mark
                            },
                    readOnly = readOnly,
                    singleLine = true,
                    isError = errorText != null,
                    textStyle = Gp.type.sessionCount.copy(fontFamily = MathFamily, textAlign = TextAlign.Center),
                    keyboardOptions = KeyboardOptions(keyboardType = keyboard, imeAction = imeAction),
                    keyboardActions = KeyboardActions(onNext = { onNext() }, onDone = { onDone() }),
                    shape = RoundedCornerShape(GpRadius.m),
                    colors =
                        OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = feedbackColor ?: Gp.colors.text,
                            unfocusedBorderColor = feedbackColor ?: Gp.colors.lineStrong,
                            errorBorderColor = Gp.colors.wrong,
                            errorCursorColor = Gp.colors.wrong,
                            cursorColor = Gp.colors.text,
                            focusedContainerColor = Gp.colors.surface,
                            unfocusedContainerColor = Gp.colors.surface,
                            errorContainerColor = Gp.colors.surface,
                        ),
                )
            }
            unitAfter?.let { UnitLabel(it, "numeric.unitAfter", unitStyle, Modifier) }
        }
    }
}

/** Одиночный набранный символ фильтруется; вставка целиком остаётся видна с объяснением ошибки. */
internal fun allowsNumericEdit(
    before: String,
    after: String,
    integer: Boolean,
): Boolean {
    val prefix = before.commonPrefixWith(after).length
    val suffix = before.drop(prefix).commonSuffixWith(after.drop(prefix)).length
    val inserted = after.substring(prefix, after.length - suffix)
    return inserted.length != 1 || (if (integer) INTEGER_DRAFT else NUMBER_DRAFT).matches(after)
}

internal fun numericDraftError(
    question: Question,
    number: String,
    numerator: String,
    denominator: String,
): Int? =
    if ((if (question.numericEntry?.format == NumericEntry.Format.NUMBER) listOf(number) else listOf(numerator, denominator))
            .any { it.length > NumericResponseComponent.MAX_NUMERIC_LENGTH }
    ) {
        R.string.numeric_too_long
    } else if (question.numericEntry?.format == NumericEntry.Format.NUMBER) {
        if (number in listOf("", "-", ".", ",", "-.", "-,") ||
            Response.Numeric(NumericAnswer(number = number.replace(',', '.'))).isComplete(question)
        ) {
            null
        } else {
            R.string.numeric_invalid_number
        }
    } else {
        when {
            listOf(numerator, denominator).any { it != "" && it != "-" && !NumericResponseComponent.validInteger(it) } -> {
                R.string.numeric_invalid_integer
            }

            NumericResponseComponent.zeroInteger(denominator) -> {
                R.string.numeric_zero_denominator
            }

            else -> {
                null
            }
        }
    }

private val NUMBER_DRAFT = Regex("-?[0-9]*(?:[.,][0-9]*)?")
private val INTEGER_DRAFT = Regex("-?[0-9]*")

@Composable
private fun UnitLabel(
    text: String,
    tag: String,
    style: TextStyle,
    modifier: Modifier = Modifier,
) {
    Text(text, style = style, modifier = modifier.testTag(tag).clearAndSetSemantics {})
}
