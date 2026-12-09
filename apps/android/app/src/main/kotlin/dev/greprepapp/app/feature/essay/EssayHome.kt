package dev.greprepapp.app.feature.essay

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.greprepapp.api.models.EssayKind
import dev.greprepapp.api.models.EssaySummary
import dev.greprepapp.app.R
import dev.greprepapp.app.ui.StatusLine
import dev.greprepapp.design.Gp
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace

/**
 * Раздел «Эссе» во вкладке «Экзамен» вместо заглушки (макет X1 без пробника — его на телефонах нет): карточка «Эссе ·
 * Analyze an Issue» с остатком оценок и «Мои эссе» под ней (решение Даши 09.12.2026).
 */
@Composable
fun EssayHomeSection(
    onTopics: () -> Unit,
    onOpen: (String) -> Unit,
    modifier: Modifier = Modifier,
    viewModel: EssayHomeViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    // Вкладка уходит из композиции, когда поверх кладут письмо или оценку; возврат перезапрашивает список. Пересоздание
    // Activity (поворот) — не возврат.
    val activity = LocalActivity.current
    DisposableEffect(viewModel, activity) {
        viewModel.shown()
        onDispose { if (activity?.isChangingConfigurations != true) viewModel.left() }
    }
    EssayHomeContent(state, onTopics, onOpen, viewModel::load, modifier)
}

@Composable
fun EssayHomeContent(
    state: EssayHomeViewModel.UiState,
    onTopics: () -> Unit,
    onOpen: (String) -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier.fillMaxWidth().testTag("essay.home"), verticalArrangement = Arrangement.spacedBy(GpSpace.s12)) {
        TrainingCard(state, onTopics)
        Text(
            stringResource(R.string.essay_mine_title),
            style = Gp.type.h2,
            color = Gp.colors.text,
            modifier = Modifier.padding(top = GpSpace.s24).semantics { heading() },
        )
        val list = state.list
        val problem = state.problem
        if (problem != null) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.testTag("essay.mine.problem")) {
                StatusLine(
                    if (problem == EssayProblem.Offline) R.drawable.ic_wifi_off else R.drawable.ic_error,
                    stringResource(if (problem == EssayProblem.Offline) R.string.essay_mine_offline else R.string.essay_mine_failed),
                    Modifier.weight(1f),
                )
                TextButton(onClick = onRetry, modifier = Modifier.testTag("essay.mine.retry")) {
                    Text(stringResource(R.string.essay_retry), style = Gp.type.action, color = Gp.colors.text)
                }
            }
        }
        when {
            list == null && state.loading -> {
                Box(Modifier.fillMaxWidth().padding(GpSpace.s16), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = Gp.colors.text2, modifier = Modifier.size(GpSpace.s24).testTag("essay.mine.loading"))
                }
            }

            list != null && list.items.isEmpty() -> {
                Text(
                    stringResource(R.string.essay_mine_empty),
                    style = Gp.type.meta,
                    color = Gp.colors.text2,
                    modifier = Modifier.testTag("essay.mine.empty"),
                )
            }

            list != null -> {
                list.items.forEach { item -> EssayRow(item) { onOpen(item.id) } }
            }
        }
    }
}

@Composable
private fun TrainingCard(
    state: EssayHomeViewModel.UiState,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        color = Gp.colors.surface,
        shape = RoundedCornerShape(GpRadius.m),
        modifier = Modifier.fillMaxWidth().testTag("essay.card"),
    ) {
        Row(
            Modifier.padding(GpSpace.s16),
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier.size(GpSpace.s40).background(Gp.colors.essaySoft, RoundedCornerShape(GpRadius.s)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(painterResource(R.drawable.ic_edit), null, tint = Gp.colors.essayInk, modifier = Modifier.size(GpSize.icon))
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s4)) {
                Text(stringResource(R.string.essay_card_title), style = Gp.type.h3, color = Gp.colors.text)
                Text(stringResource(R.string.essay_card_subtitle), style = Gp.type.meta, color = Gp.colors.text3)
            }
            state.list?.quota?.let { quota ->
                Column(horizontalAlignment = Alignment.End, modifier = Modifier.testTag("essay.card.quota")) {
                    Text(stringResource(R.string.essay_card_left, quota.remaining, quota.limit), style = Gp.type.h3, color = Gp.colors.text)
                    Text(stringResource(R.string.essay_card_left_note), style = Gp.type.caption, color = Gp.colors.text3)
                }
            }
            Icon(painterResource(R.drawable.ic_chevron_right), null, tint = Gp.colors.text3, modifier = Modifier.size(GpSpace.s20))
        }
    }
}

/** Строка «Моих эссе»: дата, тема в одну-две строки и полоса, если эссе оценено; пробник — с пометкой. */
@Composable
private fun EssayRow(
    item: EssaySummary,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        color = Gp.colors.surface,
        shape = RoundedCornerShape(GpRadius.m),
        modifier = Modifier.fillMaxWidth().testTag("essay.mine.${item.id}"),
    ) {
        Row(
            Modifier.padding(GpSpace.s16),
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s4)) {
                Row(horizontalArrangement = Arrangement.spacedBy(GpSpace.s8), verticalAlignment = Alignment.CenterVertically) {
                    essayDate(item.createdAt)?.let { Text(it, style = Gp.type.caption, color = Gp.colors.text3) }
                    if (item.kind == EssayKind.MOCK) {
                        Text(
                            stringResource(R.string.essay_mine_mock),
                            style = Gp.type.caption,
                            color = Gp.colors.text2,
                            modifier =
                                Modifier
                                    .background(Gp.colors.surface2, CircleShape)
                                    .padding(horizontal = GpSpace.s8, vertical = GpSpace.s2)
                                    .testTag("essay.mine.mock"),
                        )
                    }
                }
                Text(
                    "“${item.claim}”",
                    style = Gp.type.body,
                    color = Gp.colors.text,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            val band = item.band
            if (item.evaluating) {
                // Оценка ещё идёт (ушли с «Читаем эссе…»): эссе откроется в ожидании.
                Text(
                    stringResource(R.string.essay_mine_evaluating),
                    style = Gp.type.caption,
                    color = Gp.colors.essayInk,
                    modifier = Modifier.testTag("essay.mine.evaluating"),
                )
            } else if (band != null) {
                Column(horizontalAlignment = Alignment.End) {
                    Text(bandRange(band, decimalSeparator()), style = Gp.type.h3, color = Gp.colors.essayInk)
                    Text(stringResource(R.string.essay_mine_about), style = Gp.type.caption, color = Gp.colors.text3)
                }
            } else {
                Text(stringResource(R.string.essay_mine_unscored), style = Gp.type.caption, color = Gp.colors.text3)
            }
            Icon(painterResource(R.drawable.ic_chevron_right), null, tint = Gp.colors.text3, modifier = Modifier.size(GpSpace.s20))
        }
    }
}
