package dev.greprepapp.app.feature.training.calculator

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.key.utf16CodePoint
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import dev.greprepapp.app.R
import dev.greprepapp.design.Gp
import dev.greprepapp.design.pressScale
import greprep.design.GpLayout
import greprep.design.GpMotion
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace

/*
 * Калькулятор экзамена GRE (R13) — как у веба (`apps/web/src/training/calculator/Calculator.tsx`): раскладка клавиш ETS,
 * дисплей на 8 цифр со строкой выражения, «ERROR» с причиной над ним, перенос числа в поле ответа (Transfer Display).
 * На телефоне — шторка снизу, клавиши сворачиваются до дисплея (решение Даши 13.11.2026); на планшете — окно над
 * вопросом, как на сайте и iPad (решение Даши 15.12.2026): тянется за шапку, кнопкой встаёт к другому краю.
 */

/** Раскладка — как у калькулятора на экзамене GRE (ETS), а не как в макете R13 (решение Даши 17.11.2026). */
internal val CALCULATOR_KEYS =
    listOf("MR", "MC", "M+", "(", ")", "7", "8", "9", "÷", "C", "4", "5", "6", "×", "CE", "1", "2", "3", "−", "√", "±", "0", ".", "+", "=")
private val OPERATOR_KEYS = setOf("÷", "×", "−", "+", "√", "±", "(", ")")
private const val COLUMNS = 5
private val ARROWS =
    mapOf(
        Key.DirectionLeft to FocusDirection.Left,
        Key.DirectionRight to FocusDirection.Right,
        Key.DirectionUp to FocusDirection.Up,
        Key.DirectionDown to FocusDirection.Down,
    )

/** Клавиши без символа, которые сессия читает как сочетания (TrainingKeyboard): у открытого калькулятора они его. */
private val SESSION_KEYS =
    setOf(Key.DirectionLeft, Key.DirectionRight, Key.DirectionUp, Key.DirectionDown, Key.Enter, Key.NumPadEnter, Key.Spacebar)

private enum class KeyKind { Digit, Operator, Function, Equals }

private fun kind(key: String): KeyKind =
    when {
        key.length == 1 && (key[0] in '0'..'9' || key[0] == '.') -> KeyKind.Digit
        key == "=" -> KeyKind.Equals
        key in OPERATOR_KEYS -> KeyKind.Operator
        else -> KeyKind.Function
    }

@Composable
private fun keyLabel(key: String): String =
    stringResource(
        when (key) {
            "+" -> R.string.calculator_key_plus
            "−" -> R.string.calculator_key_minus
            "×" -> R.string.calculator_key_times
            "÷" -> R.string.calculator_key_divide
            "√" -> R.string.calculator_key_root
            "±" -> R.string.calculator_key_sign
            "MR" -> R.string.calculator_key_mr
            "MC" -> R.string.calculator_key_mc
            "M+" -> R.string.calculator_key_mplus
            "C" -> R.string.calculator_key_c
            "CE" -> R.string.calculator_key_ce
            "=" -> R.string.calculator_key_equals
            "." -> R.string.calculator_key_point
            "(" -> R.string.calculator_key_open
            else -> R.string.calculator_key_close
        },
    )

@Composable
private fun errorText(error: CalculatorError): String =
    stringResource(
        when (error) {
            CalculatorError.DIVISION_ZERO -> R.string.calculator_error_division_zero
            CalculatorError.NEGATIVE_ROOT -> R.string.calculator_error_negative_root
            CalculatorError.OVERFLOW -> R.string.calculator_error_overflow
            CalculatorError.PARENTHESES -> R.string.calculator_error_parentheses
            CalculatorError.INCOMPLETE -> R.string.calculator_error_incomplete
        },
    )

/** Число на дисплее и в поле ответа — по-русски с запятой, как у веба (localNumber). */
@Composable
internal fun localNumber(value: String): String =
    if (LocalConfiguration.current.locales[0].language ==
        "ru"
    ) {
        value.replace('.', ',')
    } else {
        value
    }

/**
 * Клавиша физической клавиатуры → клавиша калькулятора: цифры и знаки как есть, Enter и «=» — «=», Backspace — CE,
 * Delete — C (как у веба). null — не калькулятора: событие уходит дальше.
 */
internal fun calculatorKey(event: KeyEvent): String? =
    when (event.key) {
        Key.Enter, Key.NumPadEnter -> {
            "="
        }

        Key.Backspace -> {
            "CE"
        }

        Key.Delete -> {
            "C"
        }

        else -> {
            event.utf16CodePoint
                .toChar()
                .toString()
                .takeIf { it.length == 1 && it[0] in "0123456789.,+-−*/×÷()=" }
        }
    }

/**
 * Калькулятор сессии. window — окно планшета, иначе шторка телефона; position — где окно сейчас (считает раскладка
 * экрана, CalculatorWindowLayout). onTransfer есть, только когда ответ — поле числа (format number), как у веба.
 */
@Composable
internal fun CalculatorPanel(
    ui: CalculatorUi,
    window: Boolean,
    onKey: (String) -> Unit,
    onClose: () -> Unit,
    onCollapse: () -> Unit,
    modifier: Modifier = Modifier,
    maxHeight: Dp = Dp.Infinity,
    onSettledHeight: (Int) -> Unit = {},
    onTransfer: ((String) -> Unit)? = null,
    onDrag: (Offset) -> Unit = {},
    onDragEnd: () -> Unit = {},
    onSwap: () -> Unit = {},
) {
    val colors = Gp.colors
    val state = ui.state
    val collapsed = ui.collapsed && !window
    val focusManager = LocalFocusManager.current
    val focus = remember { FocusRequester() }
    var rootFocused by remember { mutableStateOf(false) }
    LaunchedEffect(ui.open) { if (ui.open) focus.requestFocus() }
    val shape = if (window) RoundedCornerShape(GpRadius.l) else RoundedCornerShape(topStart = GpRadius.l, topEnd = GpRadius.l)
    val title = stringResource(R.string.calculator)
    // Высота шторки — экрану, чтобы вопрос кончался над ней: только устоявшаяся, а не на каждом кадре сворачивания
    // клавиш — иначе вопрос перекладывался бы весь путь (у веба — data-moving, обзор кода 3б-2).
    val keys = remember { MutableTransitionState(!collapsed) }
    keys.targetState = !collapsed
    var height by remember { mutableIntStateOf(0) }
    LaunchedEffect(keys.isIdle, height) { if (keys.isIdle && height > 0) onSettledHeight(height) }
    Column(
        modifier
            .then(if (window) Modifier.widthIn(max = GpLayout.textMax) else Modifier.fillMaxWidth())
            // Выше предела — листается под неподвижным заголовком, как у веба (max-height и overflow у шторки и окна):
            // телефон в ландшафте и крупный шрифт иначе срезали бы клавиши и перенос.
            .heightIn(max = maxHeight)
            .onSizeChanged { height = it.height }
            .clip(shape)
            .background(colors.surface)
            .border(GpSize.hairline, colors.line, shape)
            .semantics { paneTitle = title }
            // Касание мимо клавиш (зазор, дисплей, заголовок) остаётся у калькулятора, а не проходит к тому, что под ним:
            // иначе промах между «±» и «0» нажимал «Не знаю» под шторкой (обзор кода 3б-2).
            .pointerInput(Unit) {
                awaitEachGesture {
                    do {
                        val event = awaitPointerEvent(PointerEventPass.Final)
                        event.changes.forEach { it.consume() }
                    } while (event.changes.any { it.pressed })
                }
            }.focusRequester(focus)
            .onFocusChanged { rootFocused = it.isFocused }
            .onKeyEvent { event ->
                // Событие калькулятора не доходит до сочетаний сессии (буквы вариантов, Enter, стрелки), как у веба.
                if (event.isCtrlPressed || event.isAltPressed || event.isMetaPressed) return@onKeyEvent false
                val down = event.type == KeyEventType.KeyDown
                when (event.key) {
                    Key.Escape -> {
                        if (down) onClose()
                        return@onKeyEvent true
                    }

                    // Tab водит фокус по клавишам сам; «Назад» и прочие системные клавиши уходят системе.
                    Key.Tab -> {
                        return@onKeyEvent false
                    }

                    else -> {
                        ARROWS[event.key]?.let { direction ->
                            // Стрелки ходят по клавишам калькулятора, а не листают вопросы сессии; с самой панели — внутрь.
                            if (down) focusManager.moveFocus(if (rootFocused) FocusDirection.Enter else direction)
                            return@onKeyEvent true
                        }
                    }
                }
                val key = calculatorKey(event)
                if (key != null && down) onKey(key)
                // Буквы и Enter не доходят до сочетаний сессии (у веба — stopPropagation).
                key != null || event.utf16CodePoint != 0 || event.key in SESSION_KEYS
            }.focusable()
            .then(if (window) Modifier else Modifier.windowInsetsPadding(WindowInsets.navigationBars))
            .padding(
                start = if (window) GpSpace.s14 else GpSpace.s16,
                end = if (window) GpSpace.s14 else GpSpace.s16,
                top = GpSpace.s10,
                bottom = GpSpace.s16,
            ).testTag("calculator"),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // На широкой шторке (телефон в ландшафте) содержимое — колонкой не шире колонки входа, как у веба.
        Column(
            Modifier.widthIn(max = if (window) Dp.Unspecified else GpLayout.authColumnMax).fillMaxWidth().weight(1f, fill = false),
            verticalArrangement = Arrangement.spacedBy(GpSpace.s10),
        ) {
            Heading(window, collapsed, onClose, onCollapse, onDrag, onDragEnd, onSwap)
            Column(
                Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(GpSpace.s10),
            ) {
                Display(state)
                // Видимая клавиша — 44 dp (токен tapTarget), как у веба: без этого Material добавляет поле до 48 dp вокруг
                // каждой, и сетка расходится — 8 dp между колонками и 12 между рядами.
                CompositionLocalProvider(LocalMinimumInteractiveComponentSize provides GpSize.tapTarget) {
                    AnimatedVisibility(
                        visibleState = keys,
                        enter = expandVertically(tween(GpMotion.REVEAL, easing = GpMotion.EaseOut)) + fadeIn(tween(GpMotion.REVEAL)),
                        exit = shrinkVertically(tween(GpMotion.REVEAL, easing = GpMotion.EaseOut)) + fadeOut(tween(GpMotion.REVEAL)),
                    ) {
                        Keys(state, onKey)
                    }
                    if (onTransfer != null) Transfer(state, onTransfer)
                }
            }
        }
        Announcer(state)
    }
}

/**
 * Диктору — только результат и ошибка (announcement), а не каждая цифра, как живая строка у веба. Отдельный узел под
 * панелью, а не поверх дисплея: иначе он закрыл бы текущее число от TalkBack. Следующее нажатие без объявления
 * очищает его, чтобы тот же результат подряд объявился снова.
 */
@Composable
private fun Announcer(state: CalculatorState) {
    val error = state.error
    val message =
        if (error !=
            null
        ) {
            errorText(error)
        } else {
            stringResource(R.string.calculator_result, localNumber(state.display).ifEmpty { "0" })
        }
    val current by rememberUpdatedState(message)
    var seen by remember { mutableIntStateOf(state.announcement) }
    var announced by remember { mutableStateOf("") }
    LaunchedEffect(state) {
        announced = if (state.announcement != seen) current else ""
        seen = state.announcement
    }
    Box(
        Modifier
            .fillMaxWidth()
            .height(GpSize.hairline)
            .clearAndSetSemantics {
                liveRegion = LiveRegionMode.Polite
                contentDescription = announced
                testTag = "calculator.announcement"
            },
    )
}

@Composable
private fun Heading(
    window: Boolean,
    collapsed: Boolean,
    onClose: () -> Unit,
    onCollapse: () -> Unit,
    onDrag: (Offset) -> Unit,
    onDragEnd: () -> Unit,
    onSwap: () -> Unit,
) {
    val colors = Gp.colors
    // Жест живёт дольше одного кадра: обработчики — свежие, иначе окно тянулось бы от места первого кадра.
    val drag by rememberUpdatedState(onDrag)
    val dragEnd by rememberUpdatedState(onDragEnd)
    Row(
        Modifier
            .fillMaxWidth()
            .then(
                if (window) {
                    Modifier.pointerInput(Unit) {
                        detectDragGestures(onDragEnd = { dragEnd() }, onDragCancel = { dragEnd() }) { change, delta ->
                            change.consume()
                            drag(delta)
                        }
                    }
                } else {
                    Modifier
                },
            ).testTag("calculator.heading"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s8),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s2)) {
            Text(
                stringResource(R.string.calculator),
                style = Gp.type.action.copy(fontWeight = FontWeight.W700),
                color = colors.text,
                modifier = Modifier.semantics { heading() },
            )
            if (window) Text(stringResource(R.string.calculator_drag), style = Gp.type.caption, color = colors.text3)
        }
        if (window) {
            IconButton(onClick = onSwap, modifier = Modifier.testTag("calculator.swap")) {
                Icon(painterResource(R.drawable.ic_swap_horiz), stringResource(R.string.calculator_swap), tint = colors.text)
            }
        } else {
            val turn by animateFloatAsState(if (collapsed) 180f else 0f, tween(GpMotion.PRESS, easing = GpMotion.EaseOut), label = "fold")
            IconButton(onClick = onCollapse, modifier = Modifier.testTag("calculator.collapse")) {
                Icon(
                    painterResource(R.drawable.ic_expand_more),
                    stringResource(if (collapsed) R.string.calculator_expand else R.string.calculator_collapse),
                    tint = colors.text,
                    modifier = Modifier.rotate(turn),
                )
            }
        }
        IconButton(onClick = onClose, modifier = Modifier.testTag("calculator.close")) {
            Icon(painterResource(R.drawable.ic_close), stringResource(R.string.calculator_close), tint = colors.text)
        }
    }
}

/** Высота дисплея не меняется ни от длинного выражения, ни от ошибки: иначе клавиши в окне съезжают под пальцем. */
@Composable
private fun Display(state: CalculatorState) {
    val colors = Gp.colors
    val error = state.error
    val displayed = if (error != null) "ERROR" else localNumber(state.display).ifEmpty { "0" }
    val reason = error?.let { errorText(it) }
    val memory = stringResource(R.string.calculator_memory)
    val expression = localNumber(state.expression)
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(GpRadius.s))
            .background(colors.bg)
            .padding(horizontal = GpSpace.s14, vertical = GpSpace.s8)
            .semantics(mergeDescendants = true) {}
            .testTag("calculator.display"),
        verticalArrangement = Arrangement.spacedBy(GpSpace.s2),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s8), verticalAlignment = Alignment.CenterVertically) {
            if (state.hasMemory) {
                Text(
                    "M",
                    style = Gp.type.caption.copy(fontWeight = FontWeight.W600),
                    color = colors.text3,
                    modifier = Modifier.semantics { contentDescription = memory },
                )
            }
            // Длинное выражение обрезается слева: видно последнее введённое, как на ленте калькулятора.
            Text(
                reason ?: expression,
                style = Gp.type.caption.copy(textAlign = TextAlign.End),
                color = if (error != null) colors.wrong else colors.text3,
                maxLines = 1,
                overflow = TextOverflow.StartEllipsis,
                modifier = Modifier.weight(1f).testTag("calculator.expression"),
            )
        }
        // Восемь цифр со знаком при крупном шрифте на узком телефоне не помещаются — число ужимается до numLabel.
        BasicText(
            displayed,
            style =
                Gp.type.numCompact.copy(
                    textAlign = TextAlign.End,
                    fontFeatureSettings = "tnum",
                    color = if (error != null) colors.wrong else colors.text,
                ),
            maxLines = 1,
            autoSize = TextAutoSize.StepBased(minFontSize = Gp.type.numLabel.fontSize, maxFontSize = Gp.type.numCompact.fontSize),
            modifier = Modifier.fillMaxWidth().testTag("calculator.result"),
        )
    }
}

@Composable
private fun Keys(
    state: CalculatorState,
    onKey: (String) -> Unit,
) {
    val colors = Gp.colors
    val point = localNumber(".")
    Column(Modifier.testTag("calculator.keys"), verticalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
        CALCULATOR_KEYS.chunked(COLUMNS).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
                row.forEach { key ->
                    val kind = kind(key)
                    // При ошибке работает только C (как на экзамене) — она и выделена.
                    val strong = kind == KeyKind.Equals || (key == "C" && state.error != null)
                    val interaction = remember { MutableInteractionSource() }
                    val label = keyLabel(key)
                    Button(
                        onClick = { onKey(key) },
                        interactionSource = interaction,
                        shape = RoundedCornerShape(GpRadius.s),
                        colors =
                            ButtonDefaults.buttonColors(
                                containerColor =
                                    when {
                                        strong -> colors.text
                                        kind == KeyKind.Digit -> colors.surface2
                                        else -> colors.surface3
                                    },
                                contentColor = if (strong) colors.bg else colors.text,
                            ),
                        contentPadding =
                            androidx.compose.foundation.layout
                                .PaddingValues(),
                        modifier =
                            Modifier
                                .weight(1f)
                                .heightIn(min = GpSize.tapTarget)
                                .pressScale(interaction)
                                .semantics { if (kind != KeyKind.Digit || key == ".") contentDescription = label }
                                .testTag("calculator.key.$key"),
                    ) {
                        Text(
                            if (key == ".") point else key,
                            style =
                                when (kind) {
                                    KeyKind.Operator -> Gp.type.numLabel
                                    KeyKind.Function -> Gp.type.action
                                    else -> Gp.type.opt.copy(fontWeight = FontWeight.W600)
                                },
                        )
                    }
                }
            }
        }
    }
}

/** Перенос — вторичная капсула во всю ширину под клавишами, как Transfer Display у ETS; нельзя — причина диктору. */
@Composable
private fun Transfer(
    state: CalculatorState,
    onTransfer: (String) -> Unit,
) {
    val colors = Gp.colors
    val answer = calculatorAnswer(state)
    val reason =
        when {
            state.error != null -> stringResource(R.string.calculator_clear_first)
            answer == null -> stringResource(R.string.calculator_empty)
            else -> null
        }
    val local = answer?.let { localNumber(it) }
    val interaction = remember { MutableInteractionSource() }
    Button(
        onClick = { if (local != null && reason == null) onTransfer(local) },
        enabled = reason == null,
        interactionSource = interaction,
        shape = RoundedCornerShape(GpRadius.full),
        colors =
            ButtonDefaults.buttonColors(
                containerColor = colors.surface2,
                contentColor = colors.text,
                disabledContainerColor = colors.surface2,
                disabledContentColor = colors.text3,
            ),
        modifier =
            Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = GpSize.tapTarget)
                .pressScale(interaction)
                .semantics { if (reason != null) stateDescription = reason }
                .testTag("calculator.transfer"),
    ) {
        Text(stringResource(R.string.calculator_transfer), style = Gp.type.action)
    }
}
