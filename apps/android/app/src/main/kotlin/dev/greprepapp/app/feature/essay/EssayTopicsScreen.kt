package dev.greprepapp.app.feature.essay

import android.content.ActivityNotFoundException
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextDecoration
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.greprepapp.api.models.EssayTopic
import dev.greprepapp.app.R
import dev.greprepapp.app.feature.essay.EssayTopicsViewModel.Start
import dev.greprepapp.app.feature.essay.EssayTopicsViewModel.UiState
import dev.greprepapp.app.ui.NestedScreen
import dev.greprepapp.app.ui.StatusLine
import dev.greprepapp.design.Gp
import dev.greprepapp.design.GpSecondaryButton
import greprep.design.GpLayout
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace

/** Действия экрана тем — одним набором, чтобы снимки подставляли пустые. */
@Immutable
class EssayTopicsActions(
    val onBack: () -> Unit = {},
    val onTimed: (Boolean) -> Unit = {},
    val onClaim: (String) -> Unit = {},
    val onInstructions: (String) -> Unit = {},
    val onStart: (Start) -> Unit = {},
    val onRetry: () -> Unit = {},
)

/**
 * Выбор темы (макет X8) — во вкладке «Экзамен», над её корнем: три темы, «Случайная тема», своя тема со ссылкой на пул
 * ETS (темы ETS в приложении не показываем — ETS их не лицензирует, решение Даши 10.12.2026) и таймер 30 минут.
 */
@Composable
fun EssayTopicsScreen(
    onBack: () -> Unit,
    onStarted: (String) -> Unit,
    modifier: Modifier = Modifier,
    viewModel: EssayTopicsViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.started) {
        state.started?.let {
            viewModel.consumeStarted()
            onStarted(it)
        }
    }
    EssayTopicsContent(
        state,
        EssayTopicsActions(
            onBack = onBack,
            onTimed = viewModel::setTimed,
            onClaim = viewModel::setClaim,
            onInstructions = viewModel::setInstructions,
            onStart = viewModel::start,
            onRetry = viewModel::load,
        ),
        modifier,
    )
}

@Composable
fun EssayTopicsContent(
    state: UiState,
    actions: EssayTopicsActions,
    modifier: Modifier = Modifier,
) {
    NestedScreen(title = stringResource(R.string.tab_exam), onBack = actions.onBack, modifier = modifier) { padding ->
        Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
            Column(
                Modifier
                    .widthIn(max = GpLayout.contentMax + GpLayout.gutter * 2)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = GpLayout.gutter, vertical = GpSpace.s8)
                    .testTag("essay.topics"),
                verticalArrangement = Arrangement.spacedBy(GpSpace.s16),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s8)) {
                    Text(
                        stringResource(R.string.essay_topics_title),
                        style = if (Gp.isWide) Gp.type.h1Wide else Gp.type.h1,
                        color = Gp.colors.text,
                        modifier = Modifier.semantics { heading() },
                    )
                    Text(stringResource(R.string.essay_topics_lead), style = Gp.type.lead, color = Gp.colors.text2)
                    quotaLine(state.topics?.quota)?.let {
                        Text(it, style = Gp.type.meta, color = Gp.colors.text3, modifier = Modifier.testTag("essay.topics.quota"))
                    }
                }
                TimerSwitch(state.timed, actions.onTimed)
                Topics(state, actions)
                OwnTopic(state, actions)
            }
        }
    }
}

/** Таймер 30 минут — по умолчанию включён (решение Даши 09.12.2026); после конца писать можно дальше. */
@Composable
private fun TimerSwitch(
    timed: Boolean,
    onTimed: (Boolean) -> Unit,
) {
    Surface(
        color = Gp.colors.surface,
        shape = RoundedCornerShape(GpRadius.m),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            Modifier.padding(horizontal = GpSpace.s16, vertical = GpSpace.s12),
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(painterResource(R.drawable.ic_timer), null, tint = Gp.colors.text2, modifier = Modifier.size(GpSize.icon))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s2)) {
                Text(stringResource(R.string.essay_timer_title), style = Gp.type.h3, color = Gp.colors.text)
                Text(stringResource(R.string.essay_timer_note), style = Gp.type.caption, color = Gp.colors.text3)
            }
            Switch(
                checked = timed,
                onCheckedChange = onTimed,
                colors =
                    SwitchDefaults.colors(
                        checkedThumbColor = Gp.colors.onAccent,
                        checkedTrackColor = Gp.colors.accent,
                        checkedBorderColor = Gp.colors.accent,
                        uncheckedThumbColor = Gp.colors.text3,
                        uncheckedTrackColor = Gp.colors.surface2,
                        uncheckedBorderColor = Gp.colors.lineStrong,
                    ),
                modifier = Modifier.testTag("essay.timer"),
            )
        }
    }
}

@Composable
private fun Topics(
    state: UiState,
    actions: EssayTopicsActions,
) {
    val topics = state.topics
    val problem = state.problem
    Column(verticalArrangement = Arrangement.spacedBy(GpSpace.s10)) {
        when {
            topics == null && state.loading -> {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(vertical = GpSpace.s8).testTag("essay.topics.loading"),
                ) {
                    CircularProgressIndicator(color = Gp.colors.text2, modifier = Modifier.size(GpSpace.s20))
                    Text(stringResource(R.string.essay_topics_loading), style = Gp.type.meta, color = Gp.colors.text2)
                }
            }

            topics == null && problem != null -> {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.testTag("essay.topics.problem")) {
                    StatusLine(
                        if (problem == EssayProblem.Offline) R.drawable.ic_wifi_off else R.drawable.ic_error,
                        if (problem == EssayProblem.Offline) {
                            stringResource(R.string.essay_topics_offline_message)
                        } else {
                            stringResource(R.string.essay_topics_failed_title)
                        },
                        Modifier.weight(1f),
                    )
                    TextButton(onClick = actions.onRetry, modifier = Modifier.testTag("essay.topics.retry")) {
                        Text(stringResource(R.string.essay_retry), style = Gp.type.action, color = Gp.colors.text)
                    }
                }
            }

            topics != null && topics.topics.isEmpty() -> {
                Text(
                    stringResource(R.string.essay_error_no_topics),
                    style = Gp.type.meta,
                    color = Gp.colors.text2,
                    modifier = Modifier.testTag("essay.topics.none"),
                )
            }

            topics != null -> {
                topics.topics.forEach { topic -> TopicCard(topic, state.starting, actions.onStart) }
                EssayIconButton(
                    text = stringResource(R.string.essay_random),
                    icon = R.drawable.ic_shuffle,
                    onClick = { actions.onStart(Start.Random) },
                    enabled = state.starting == null,
                    modifier = Modifier.testTag("essay.random"),
                )
            }
        }
        state.startProblem?.takeIf { it.first != Start.Own }?.let { (_, failure) -> EssayErrorLine(failure.message(state.topics?.quota)) }
    }
}

@Composable
private fun TopicCard(
    topic: EssayTopic,
    starting: Start?,
    onStart: (Start) -> Unit,
) {
    val start = Start.Topic(topic.id)
    Surface(
        onClick = { onStart(start) },
        enabled = starting == null,
        color = Gp.colors.surface,
        shape = RoundedCornerShape(GpRadius.m),
        modifier = Modifier.fillMaxWidth().testTag("essay.topic.${topic.id}"),
    ) {
        Row(
            Modifier.padding(GpSpace.s16),
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("“${topic.claim}”", style = Gp.type.body, color = Gp.colors.text, modifier = Modifier.weight(1f))
            if (starting == start) {
                CircularProgressIndicator(color = Gp.colors.text2, modifier = Modifier.size(GpSpace.s20))
            } else {
                Icon(painterResource(R.drawable.ic_chevron_right), null, tint = Gp.colors.text3, modifier = Modifier.size(GpSpace.s20))
            }
        }
    }
}

/** «Вставить свою тему»: утверждение, инструкция по желанию и ссылка на пул тем ETS — тему оттуда человек вставляет сам. */
@Composable
private fun OwnTopic(
    state: UiState,
    actions: EssayTopicsActions,
) {
    val colors = Gp.colors
    val fieldColors =
        OutlinedTextFieldDefaults.colors(
            focusedContainerColor = colors.surface,
            unfocusedContainerColor = colors.surface,
            focusedBorderColor = colors.focus,
            unfocusedBorderColor = colors.line,
            focusedTextColor = colors.text,
            unfocusedTextColor = colors.text,
            cursorColor = colors.text,
            focusedLabelColor = colors.text2,
            unfocusedLabelColor = colors.text2,
        )
    val uri = LocalUriHandler.current
    // Ссылку некому открыть (нет браузера, его отключили): openUri бросает — показать адрес, а не упасть.
    var poolFailed by rememberSaveable { mutableStateOf(false) }
    Column(
        Modifier.padding(top = GpSpace.s16).testTag("essay.own"),
        verticalArrangement = Arrangement.spacedBy(GpSpace.s12),
    ) {
        Text(
            stringResource(R.string.essay_own_title),
            style = Gp.type.h3,
            color = colors.text,
            modifier = Modifier.semantics { heading() },
        )
        Text(stringResource(R.string.essay_own_note), style = Gp.type.meta, color = colors.text2)
        state.topics?.poolUrl?.toString()?.takeIf { it.startsWith("https://") }?.let { url ->
            // Ссылка — по краю текста над ней, без внутреннего поля кнопки слева.
            TextButton(
                onClick = { poolFailed = !openLink(uri, url) },
                contentPadding = PaddingValues(vertical = GpSpace.s8),
                modifier = Modifier.testTag("essay.pool"),
            ) {
                Text(
                    stringResource(R.string.essay_pool_link),
                    style = Gp.type.action.copy(textDecoration = TextDecoration.Underline),
                    color = colors.text,
                )
                Icon(
                    painterResource(R.drawable.ic_open_in_new),
                    null,
                    tint = colors.text2,
                    modifier = Modifier.padding(start = GpSpace.s6).size(GpSize.iconSm),
                )
            }
        }
        state.topics?.poolUrl?.toString()?.takeIf { poolFailed }?.let { url ->
            EssayErrorLine(stringResource(R.string.essay_pool_failed, url))
        }
        OutlinedTextField(
            value = state.claim,
            onValueChange = actions.onClaim,
            label = { Text(stringResource(R.string.essay_own_claim)) },
            minLines = 2,
            textStyle = Gp.type.body,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            colors = fieldColors,
            modifier = Modifier.fillMaxWidth().testTag("essay.own.claim"),
        )
        OutlinedTextField(
            value = state.instructions,
            onValueChange = actions.onInstructions,
            label = { Text(stringResource(R.string.essay_own_instructions)) },
            textStyle = Gp.type.body,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            colors = fieldColors,
            modifier = Modifier.fillMaxWidth().testTag("essay.own.instructions"),
        )
        GpSecondaryButton(
            text = stringResource(R.string.essay_own_start),
            onClick = { actions.onStart(Start.Own) },
            enabled = state.claim.isNotBlank() && state.starting == null,
            modifier = Modifier.testTag("essay.own.start"),
        )
        state.startProblem?.takeIf { it.first == Start.Own }?.let { (_, failure) -> EssayErrorLine(failure.message(state.topics?.quota)) }
    }
}

/** Открыть адрес в браузере; некому открыть — false. */
private fun openLink(
    handler: UriHandler,
    url: String,
): Boolean =
    try {
        handler.openUri(url)
        true
    } catch (_: ActivityNotFoundException) {
        false
    } catch (_: IllegalArgumentException) {
        // Compose сам переводит ActivityNotFoundException в IllegalArgumentException («Can't open …»).
        false
    }
