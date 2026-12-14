package dev.greprepapp.app.feature.essay

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.greprepapp.api.models.Essay
import dev.greprepapp.app.R
import dev.greprepapp.app.feature.essay.EssayViewModel.Content
import dev.greprepapp.app.feature.essay.EssayViewModel.Deletion
import dev.greprepapp.app.feature.essay.EssayViewModel.Stage
import dev.greprepapp.app.feature.essay.EssayViewModel.Timer
import dev.greprepapp.app.feature.essay.EssayViewModel.UiState
import dev.greprepapp.app.ui.EmptyState
import dev.greprepapp.app.ui.LoadingState
import dev.greprepapp.design.Gp
import dev.greprepapp.design.GpPrimaryButton
import greprep.design.GpLayout
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace

/** Действия экрана эссе — одним набором, чтобы снимки подставляли пустые. */
@Immutable
class EssayActions(
    val onClose: () -> Unit = {},
    val onEdit: (String) -> Unit = {},
    val onSubmit: () -> Unit = {},
    val onRetry: () -> Unit = {},
    val onRewrite: () -> Unit = {},
    val onSelectParagraph: (Int) -> Unit = {},
    val onEditParagraph: (String) -> Unit = {},
    val onCheck: () -> Unit = {},
    val onShowRewrite: (String) -> Unit = {},
    val onBackToScore: () -> Unit = {},
    val onDelete: () -> Unit = {},
    val onConfirmDelete: () -> Unit = {},
    val onDismissDelete: () -> Unit = {},
)

/** Что поле ввода и таймер читают из модели: текст письма, слова и правка абзаца. */
@Immutable
class EssayTexts(
    val body: String = "",
    val words: Int = 0,
    val editText: String = "",
    val canCheck: Boolean = false,
)

/**
 * Эссе поверх вкладок: письмо (X9), «Читаем эссе…», оценка с советами, правка абзаца и «было — стало» (X10, вариант Б).
 * Открывается после выбора темы и из «Моих эссе».
 */
@Composable
fun EssayScreen(
    essayId: String,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
    viewModel: EssayViewModel =
        hiltViewModel<EssayViewModel, EssayViewModel.Factory>(key = essayId) { it.create(essayId) },
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val timer by viewModel.timer.collectAsStateWithLifecycle()
    // Свернули приложение — набранное уходит на сервер сразу, не дожидаясь двух секунд.
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { viewModel.flush() }
    BackHandler(enabled = state.stage != Stage.Score) { viewModel.back() }
    // Эссе удалено (#78) — назад, к «Моим эссе»: там его уже нет.
    val deleted = state.deletion.done
    val close by rememberUpdatedState(onClose)
    LaunchedEffect(deleted) { if (deleted) close() }
    EssayContent(
        state = state,
        texts = EssayTexts(viewModel.body, viewModel.words, viewModel.editText, viewModel.canCheck()),
        timer = timer,
        actions =
            EssayActions(
                onClose = onClose,
                onEdit = viewModel::edit,
                onSubmit = viewModel::submit,
                onRetry = viewModel::load,
                onRewrite = viewModel::startRewrite,
                onSelectParagraph = viewModel::selectParagraph,
                onEditParagraph = viewModel::editParagraph,
                onCheck = viewModel::check,
                onShowRewrite = viewModel::showRewrite,
                onBackToScore = { viewModel.back() },
                onDelete = viewModel::requestDelete,
                onConfirmDelete = viewModel::confirmDelete,
                onDismissDelete = viewModel::dismissDelete,
            ),
        modifier = modifier,
    )
}

@Composable
fun EssayContent(
    state: UiState,
    texts: EssayTexts,
    timer: Timer?,
    actions: EssayActions,
    modifier: Modifier = Modifier,
) {
    when (val content = state.content) {
        Content.Loading -> {
            EssayScaffold(stringResource(R.string.essay_write_title), actions.onClose, modifier) { padding ->
                LoadingState(stringResource(R.string.essay_loading), Modifier.padding(padding).testTag("essay.loading"))
            }
        }

        is Content.Unavailable -> {
            EssayScaffold(stringResource(R.string.essay_write_title), actions.onClose, modifier) { padding ->
                Unavailable(content.problem, actions.onRetry, Modifier.padding(padding))
            }
        }

        is Content.Writing -> {
            if (state.evaluating) Waiting(actions.onClose, modifier) else Writing(content.essay, state, texts, timer, actions, modifier)
        }

        is Content.ReadOnly -> {
            ReadOnly(content.essay, actions.onClose, modifier)
        }

        is Content.Scored -> {
            // Открыли эссе, пока сервер доводит проверку абзаца: ждать её, а не показывать старое.
            if (state.evaluating) {
                Waiting(actions.onClose, modifier)
            } else {
                when (val stage = state.stage) {
                    Stage.Score -> ScoreStage(content, state, actions, modifier)
                    is Stage.Edit -> EditStage(content, stage.paragraph, state, texts, actions, modifier)
                    is Stage.Result -> ResultStage(content, stage.rewriteId, state, actions, modifier)
                }
            }
        }
    }
    if (state.deletion.asking && state.canDelete) {
        DeleteEssayDialog(scored = state.content is Content.Scored, deletion = state.deletion, actions = actions)
    }
}

/**
 * «Удалить эссе?» (#78, решение Даши 14.12.2026): у оценённого — что оценка и советы уйдут, а потраченная оценка не
 * вернётся. Не удалилось — причина в том же окне над кнопками (живая область — TalkBack её объявит), «Удалить» повторяет.
 * «Удалить» — словом цвета destructive, без заливки (DESIGN.md, «Опасное действие»); окно — Material, как выход из
 * «Проверки» (SessionScreen). Пока запрос в пути, кнопки заняты, на месте «Удалить» — индикатор, и окно не закрывается.
 */
@Composable
private fun DeleteEssayDialog(
    scored: Boolean,
    deletion: Deletion,
    actions: EssayActions,
) {
    AlertDialog(
        onDismissRequest = actions.onDismissDelete,
        title = { Text(stringResource(R.string.essay_delete_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s12)) {
                Text(
                    stringResource(if (scored) R.string.essay_delete_text_scored else R.string.essay_delete_text),
                    modifier = Modifier.testTag("essay.delete.text"),
                )
                deletion.problem?.let { problem ->
                    Text(
                        stringResource(
                            when (problem) {
                                EssayProblem.Offline -> R.string.essay_delete_offline
                                EssayProblem.Pending -> R.string.essay_delete_evaluating
                                else -> R.string.essay_delete_failed
                            },
                        ),
                        color = Gp.colors.destructive,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("essay.delete.error"),
                    )
                }
            }
        },
        confirmButton = {
            // Пока запрос в пути — индикатор на месте слова «Удалить» и «Удаляем эссе…» для TalkBack: серые кнопки без
            // этого выглядели бы зависшими. Цвет — destructive и у занятой кнопки: это то же действие, а не отключённое.
            TextButton(
                onClick = actions.onConfirmDelete,
                enabled = !deletion.busy,
                colors = ButtonDefaults.textButtonColors(contentColor = Gp.colors.destructive),
                modifier =
                    Modifier
                        .deletingState(deletion.busy, stringResource(R.string.essay_delete_busy))
                        .testTag("essay.delete.confirm"),
            ) {
                BusyContent(deletion.busy, Gp.colors.destructive, "essay.delete.confirm.progress") {
                    Text(stringResource(R.string.essay_delete_confirm))
                }
            }
        },
        dismissButton = {
            TextButton(
                onClick = actions.onDismissDelete,
                enabled = !deletion.busy,
                modifier = Modifier.testTag("essay.delete.cancel"),
            ) { Text(stringResource(R.string.essay_delete_cancel)) }
        },
        modifier = Modifier.testTag("essay.delete.dialog"),
    )
}

@Composable
private fun Unavailable(
    problem: EssayProblem,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    when (problem) {
        EssayProblem.Offline -> {
            EmptyState(
                title = stringResource(R.string.essay_offline_title),
                message = stringResource(R.string.essay_offline_message),
                icon = R.drawable.ic_wifi_off,
                action = stringResource(R.string.essay_retry),
                onAction = onRetry,
                modifier = modifier.testTag("essay.offline"),
            )
        }

        EssayProblem.Missing -> {
            EmptyState(
                title = stringResource(R.string.essay_error_missing),
                message = stringResource(R.string.essay_missing_message),
                modifier = modifier.testTag("essay.missing"),
            )
        }

        else -> {
            EmptyState(
                title = stringResource(R.string.essay_failed_title),
                message = stringResource(R.string.essay_failed_message),
                icon = R.drawable.ic_error,
                action = stringResource(R.string.essay_retry),
                onAction = onRetry,
                modifier = modifier.testTag("essay.failed"),
            )
        }
    }
}

/**
 * Письмо (X9): тема сверху, поле, счётчик слов, таймер, если включён. Когда 30 минут кончились, писать можно дальше —
 * таймер показывает «время вышло», а оценка ставит пометку (решение Даши 09.12.2026).
 */
@Composable
private fun Writing(
    essay: Essay,
    state: UiState,
    texts: EssayTexts,
    timer: Timer?,
    actions: EssayActions,
    modifier: Modifier = Modifier,
) {
    val quota = state.quota
    EssayScaffold(
        title = stringResource(R.string.essay_write_title),
        onNavigate = actions.onClose,
        modifier = modifier,
        trailing = {
            Text(
                pluralStringResource(R.plurals.essay_words, texts.words, texts.words),
                style = Gp.type.meta,
                color = Gp.colors.text2,
                // Не живая область: TalkBack объявлял бы каждое набранное слово.
                modifier = Modifier.testTag("essay.words"),
            )
        },
        action = if (state.canDelete) ({ DeleteEssayButton(state.deletion, actions.onDelete) }) else null,
        bottomBar = {
            EssayBottomBar(
                // Набранное нигде не сохранилось — это важнее прошлого отказа.
                error = if (state.unsafe) stringResource(R.string.essay_draft_unsafe) else state.problem?.message(quota),
                // Отказ «оценки закончились» уже над кнопкой — та же строка под ней не повторяется.
                note =
                    quota?.takeIf { state.problem != EssayProblem.LimitReached }?.let {
                        if (it.remaining > 0) {
                            pluralStringResource(R.plurals.essay_submit_left, it.limit, it.remaining - 1, it.limit)
                        } else {
                            EssayProblem.LimitReached.message(it)
                        }
                    },
            ) {
                GpPrimaryButton(
                    text = stringResource(R.string.essay_submit),
                    onClick = actions.onSubmit,
                    modifier = Modifier.barWidth(this, Gp.isWide).testTag("essay.submit"),
                )
            }
        },
    ) { padding ->
        BoxWithConstraints(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
            // Поле не меньше пяти строк: на маленьком телефоне с клавиатурой, «Крупнее» и длинной темой оно иначе
            // сжималось в щель. Тема тогда уступает место и листается внутри карточки.
            val style = Gp.type.explainBody
            val fieldMin = with(LocalDensity.current) { (style.lineHeight * FIELD_MIN_LINES).toDp() } + GpSpace.s16 * 2
            val promptMax = (maxHeight - fieldMin - GpSpace.s12 - GpSpace.s16).coerceAtLeast(GpSize.button)
            Column(
                Modifier
                    .widthIn(max = GpLayout.contentMax + GpLayout.gutter * 2)
                    .fillMaxSize()
                    .padding(horizontal = GpLayout.gutter)
                    .padding(top = GpSpace.s8),
                verticalArrangement = Arrangement.spacedBy(GpSpace.s12),
            ) {
                Prompt(essay, timer, Modifier.heightIn(max = promptMax), scrolls = true)
                val colors = Gp.colors
                val fieldLabel = stringResource(R.string.essay_field_label)
                OutlinedTextField(
                    value = texts.body,
                    onValueChange = actions.onEdit,
                    // Эссе удаляется — набранное некуда сохранить (EssayViewModel.edit его не примет): поле только для
                    // чтения, и TalkBack слышит, что оно не правится, а не теряет буквы молча.
                    readOnly = state.deletion.busy,
                    placeholder = { Text(stringResource(R.string.essay_field_placeholder), color = colors.text3) },
                    textStyle = style,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, autoCorrectEnabled = false),
                    shape = RoundedCornerShape(GpRadius.m),
                    colors =
                        OutlinedTextFieldDefaults.colors(
                            focusedContainerColor = colors.surface,
                            unfocusedContainerColor = colors.surface,
                            focusedBorderColor = colors.focus,
                            unfocusedBorderColor = colors.line,
                            focusedTextColor = colors.text,
                            unfocusedTextColor = colors.text,
                            cursorColor = colors.text,
                        ),
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .weight(1f)
                            .heightIn(min = fieldMin)
                            .padding(bottom = GpSpace.s8)
                            .semantics { contentDescription = fieldLabel }
                            .testTag("essay.body"),
                )
            }
        }
    }
}

/** Тема и инструкция ETS; у эссе с таймером — сколько осталось или «время вышло». */
@Composable
private fun Prompt(
    essay: Essay,
    timer: Timer?,
    modifier: Modifier = Modifier,
    scrolls: Boolean = false,
) {
    EssayCard(modifier = modifier.fillMaxWidth().testTag("essay.prompt"), padding = PaddingValues(GpSpace.s16)) {
        // В письме высота карточки ограничена: длинная тема листается внутри, поле не сжимается. В листаемом экране
        // (пробник) своя прокрутка карточке не нужна.
        Column(
            if (scrolls) Modifier.verticalScroll(rememberScrollState()).testTag("essay.prompt.scroll") else Modifier,
            verticalArrangement = Arrangement.spacedBy(GpSpace.s12),
        ) {
            Text("“${essay.claim}”", style = Gp.type.h3, color = Gp.colors.text, modifier = Modifier.testTag("essay.claim"))
            Text(essay.instructions, style = Gp.type.meta, color = Gp.colors.text2)
            if (timer != null) TimerLine(timer)
        }
    }
}

/** Поле письма — не ниже пяти строк. */
private const val FIELD_MIN_LINES = 5

@Composable
private fun TimerLine(timer: Timer) {
    val text =
        if (timer.expired) {
            stringResource(
                R.string.essay_time_up,
            )
        } else {
            stringResource(R.string.essay_time_left, clockText(timer.left))
        }
    Row(
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s6),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.semantics(mergeDescendants = true) { }.testTag("essay.timer.left"),
    ) {
        Icon(
            painterResource(R.drawable.ic_schedule),
            null,
            tint = if (timer.expired) Gp.colors.essayInk else Gp.colors.text2,
            modifier = Modifier.size(GpSize.iconSm),
        )
        Text(text, style = Gp.type.statValue, color = if (timer.expired) Gp.colors.essayInk else Gp.colors.text)
    }
}

/** «Читаем эссе…» на том же экране (решение Даши 10.12.2026): уйти можно — сервер доведёт оценку до «Моих эссе». */
@Composable
private fun Waiting(
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    EssayScaffold(stringResource(R.string.essay_write_title), onClose, modifier) { padding ->
        Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(GpSpace.s12),
                modifier =
                    Modifier
                        .widthIn(max = GpLayout.textMax)
                        .padding(GpSpace.s24)
                        .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }
                        .testTag("essay.waiting"),
            ) {
                CircularProgressIndicator(color = Gp.colors.essay)
                Text(
                    stringResource(R.string.essay_waiting),
                    style = Gp.type.h3,
                    color = Gp.colors.text,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.semantics { heading() },
                )
                Text(
                    stringResource(R.string.essay_waiting_note),
                    style = Gp.type.meta,
                    color = Gp.colors.text2,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}

/** Эссе пробника без оценки: текст только для чтения, оценка пробника — на вебе. */
@Composable
private fun ReadOnly(
    essay: Essay,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    EssayScaffold(
        title = pluralStringResource(R.plurals.essay_header_words, essay.words, essay.words),
        onNavigate = onClose,
        modifier = modifier,
        bottomBar = {
            EssayBottomBar {
                GpPrimaryButton(stringResource(R.string.essay_done), onClose, Modifier.barWidth(this, Gp.isWide).testTag("essay.done"))
            }
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
            Column(
                Modifier
                    .widthIn(max = GpLayout.contentMax + GpLayout.gutter * 2)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = GpLayout.gutter, vertical = GpSpace.s8)
                    .testTag("essay.readonly"),
                verticalArrangement = Arrangement.spacedBy(GpSpace.s16),
            ) {
                Text(stringResource(R.string.essay_mock_note), style = Gp.type.meta, color = Gp.colors.text2)
                Prompt(essay, timer = null)
                Paper(header = { PaperHeader(stringResource(R.string.essay_paper_title)) }) {
                    essayParagraphs(essay.body).forEachIndexed { index, text -> PlainParagraph(index, text) }
                }
            }
        }
    }
}

/** Лист текста ученика: номера абзацев на полях (вариант Б). */
@Composable
internal fun Paper(
    header: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    EssayCard(modifier = modifier.fillMaxWidth().testTag("essay.paper"), padding = PaddingValues(GpSpace.s16)) {
        header()
        Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s12)) { content() }
    }
}

@Composable
internal fun PaperHeader(
    title: String,
    trailing: @Composable () -> Unit = {},
) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
        Text(title, style = Gp.type.eyebrow, color = Gp.colors.text3)
        trailing()
    }
}

/** Абзац без пометок: номер на полях и текст. */
@Composable
internal fun PlainParagraph(
    index: Int,
    text: String,
) {
    ParagraphRow(index) { Text(text, style = Gp.type.explainBody, color = Gp.colors.text) }
}

/** Номер абзаца на полях, текст справа; номер — по первой строке. */
@Composable
internal fun ParagraphRow(
    index: Int,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    Row(modifier.fillMaxWidth().testTag("essay.paragraph.$index")) {
        Text(
            "${index + 1}",
            style = Gp.type.caption,
            color = Gp.colors.text3,
            modifier = Modifier.padding(top = GpSpace.s4).widthIn(min = GpSpace.s24),
        )
        Box(Modifier.weight(1f)) { content() }
    }
}
