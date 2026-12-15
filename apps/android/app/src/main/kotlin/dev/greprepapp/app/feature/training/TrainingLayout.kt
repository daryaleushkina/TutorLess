package dev.greprepapp.app.feature.training

import android.content.res.Configuration
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import dev.greprepapp.design.Gp
import greprep.design.GpLayout
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace

@Composable
internal fun hasHardwareKeyboard(): Boolean =
    with(LocalConfiguration.current) {
        keyboard == Configuration.KEYBOARD_QWERTY && hardKeyboardHidden != Configuration.HARDKEYBOARDHIDDEN_YES
    }

/** После потомков: Enter в фокусе принадлежит кнопке, системные сочетания остаются системе. */
@Composable
internal fun TrainingKeyboard(
    onKey: (Key) -> Boolean,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val enabled = hasHardwareKeyboard()
    val focus = remember { FocusRequester() }
    LaunchedEffect(enabled) { if (enabled) focus.requestFocus() }
    Box(
        modifier =
            modifier
                .fillMaxSize()
                .testTag("training.keyboard")
                .focusRequester(focus)
                .onKeyEvent { event: KeyEvent ->
                    enabled && event.type == KeyEventType.KeyUp && !event.isCtrlPressed && !event.isAltPressed && !event.isMetaPressed &&
                        onKey(event.key)
                }.focusable(enabled),
    ) { content() }
}

/** Каждая половина листается независимо; общая ширина ограничивает длину строк на большом окне. */
@Composable
internal fun TrainingSplit(
    padding: PaddingValues,
    tag: String,
    left: @Composable () -> Unit,
    right: @Composable () -> Unit,
    leftScrollable: Boolean = true,
    leftScroll: ScrollState = rememberScrollState(),
    rightScroll: ScrollState = rememberScrollState(),
    maxWidth: Dp = GpLayout.contentMax * 2 + GpLayout.gutter * 2,
    gap: Dp = GpSpace.s32,
    leftWeight: Float = 1f,
) {
    Box(Modifier.fillMaxSize().padding(padding).testTag(tag), contentAlignment = Alignment.TopCenter) {
        Row(
            modifier =
                Modifier
                    .widthIn(max = maxWidth)
                    .fillMaxSize()
                    .padding(horizontal = GpLayout.gutter, vertical = GpSpace.s8)
                    .testTag("$tag.split"),
            horizontalArrangement = Arrangement.spacedBy(gap),
        ) {
            Column(
                modifier =
                    Modifier
                        .weight(leftWeight)
                        .fillMaxHeight()
                        .then(
                            if (leftScrollable) Modifier.verticalScroll(leftScroll) else Modifier,
                        ).testTag("$tag.left"),
                verticalArrangement = Arrangement.spacedBy(GpSpace.s20),
            ) { left() }
            Column(
                modifier =
                    Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .verticalScroll(rightScroll)
                        .testTag("$tag.right"),
                verticalArrangement = Arrangement.spacedBy(GpSpace.s20),
            ) { right() }
        }
    }
}

/**
 * Две колонки вопроса на планшете (#115, решения Даши 15.12.2026) — раскладка сайта от 900 px: шириной с шапку сессии
 * (sessionMax), промежуток --space-48. Материал (рисунок, текст Reading) слева — 1,1 к 1, вопрос и разбор — справа;
 * обычный вопрос слева с самого начала, разбор справа (до ответа колонка пуста — после «Проверить» ничего не прыгает).
 */
@Composable
internal fun QuestionSplit(
    padding: PaddingValues,
    tag: String,
    material: Boolean,
    left: @Composable () -> Unit,
    right: @Composable () -> Unit,
    leftScroll: ScrollState = rememberScrollState(),
    rightScroll: ScrollState = rememberScrollState(),
) = TrainingSplit(
    padding,
    tag,
    left,
    right,
    leftScroll = leftScroll,
    rightScroll = rightScroll,
    maxWidth = GpLayout.sessionMax,
    gap = GpSpace.s48,
    leftWeight = if (material) MATERIAL_WEIGHT else 1f,
)

// Колонка материала на сайте — minmax(0, 1.1fr) против 1fr у вопроса (Training.module.css, .rcColumns).
private const val MATERIAL_WEIGHT = 1.1f

/**
 * Прокрутка экрана вопроса: колонки вопроса, разбора (справа от обычного вопроса) и материала (рисунка, текста Reading),
 * а ещё рамки рисунка вбок. Держится над развилкой раскладки: экран, пересозданный по другую сторону 900 dp, рисует
 * вопрос другой веткой, а `rememberSaveable` восстанавливает по месту в дереве (внешнее ревью).
 */
internal class QuestionScrolls(
    val question: ScrollState,
    val explanation: ScrollState,
    val material: ScrollState,
    val figure: ScrollState,
)

/**
 * Две колонки остаются тем же экземпляром от задания к заданию, поэтому прокрутка — своя у каждого задания: следующее
 * открывается сверху; общий материал (рисунок, текст Reading) помнит прокрутку на всех своих заданиях. После «Проверить»
 * колонка вопроса на планшете встаёт наверх, к вердикту (внешнее ревью) — только на самом переходе к разбору:
 * пересозданный экран (шрифт, окно, клавиатура) уже разобранный вопрос не поднимает, иначе теряется место в длинном
 * разборе (обзор интерфейса 15.12.2026). Телефон прокрутку на «Проверить» не трогает, как и раньше.
 */
@Composable
internal fun rememberQuestionScrolls(
    questionId: String,
    materialId: String?,
    revealed: Boolean,
): QuestionScrolls {
    val question = rememberSaveable(questionId, saver = ScrollState.Saver) { ScrollState(0) }
    val explanation = rememberSaveable(questionId, saver = ScrollState.Saver) { ScrollState(0) }
    val material = rememberSaveable(materialId, saver = ScrollState.Saver) { ScrollState(0) }
    val figure = rememberSaveable(materialId, saver = ScrollState.Saver) { ScrollState(0) }
    var shownRevealed by rememberSaveable(questionId) { mutableStateOf(revealed) }
    val wide = Gp.isWide
    LaunchedEffect(questionId, revealed) {
        if (revealed && !shownRevealed && wide) question.scrollTo(0)
        shownRevealed = revealed
    }
    return QuestionScrolls(question, explanation, material, figure)
}

internal val AnswerKeys =
    listOf(
        Key.A,
        Key.B,
        Key.C,
        Key.D,
        Key.E,
        Key.F,
        Key.G,
        Key.H,
        Key.I,
        Key.J,
        Key.K,
        Key.L,
        Key.M,
        Key.N,
        Key.O,
        Key.P,
        Key.Q,
        Key.R,
        Key.S,
        Key.T,
        Key.U,
        Key.V,
        Key.W,
        Key.X,
        Key.Y,
        Key.Z,
    )
