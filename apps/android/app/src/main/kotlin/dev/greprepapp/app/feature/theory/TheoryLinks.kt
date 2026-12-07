package dev.greprepapp.app.feature.theory

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.lifecycle.ViewModel
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.greprepapp.app.R
import dev.greprepapp.design.Gp
import dev.greprepapp.design.pressScale
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace
import kotlinx.coroutines.flow.StateFlow
import javax.inject.Inject

/**
 * Ссылки на теорию с экранов тренировки: минуты статей, которые уже на устройстве, переход и тихая подгрузка статьи,
 * как только ссылка появилась. null вместо ссылок — экран ведёт себя как раньше (снимки и тесты без Hilt).
 */
@Immutable
class TheoryLinks(
    val minutes: Map<String, Int> = emptyMap(),
    val onOpen: (String) -> Unit = {},
    val onPrefetch: (String) -> Unit = {},
)

/** Ссылки для экранов тренировки: минуты и подгрузка — из TheoryRepository, переход — у навигации. */
@HiltViewModel
class TheoryLinksViewModel
    @Inject
    constructor(
        private val repository: TheoryRepository,
    ) : ViewModel() {
        val minutes: StateFlow<Map<String, Int>> = repository.minutes

        fun prefetch(topicId: String) = repository.prefetch(topicId)
    }

/** Разделитель частей строки, как в итоге: «2 ошибки · вопросы 3 и 5». */
internal const val SEPARATOR = " · "

/** «теория 4 мин» — без минут, пока статьи нет на устройстве. */
@Composable
internal fun theorySuffix(minutes: Int?): String =
    if (minutes != null) stringResource(R.string.theory_link_minutes, minutes) else stringResource(R.string.theory_link)

/**
 * «Тема: Слова-сигналы контраста · теория 4 мин» в разборе (макет R4, строка-ссылка): значок книги, шеврон — строка
 * открывает экран (DESIGN.md, «Ссылки»).
 */
@Composable
fun TheoryTopicLink(
    topicId: String,
    title: String,
    theory: TheoryLinks,
    modifier: Modifier = Modifier,
) {
    LaunchedEffect(topicId) { theory.onPrefetch(topicId) }
    val colors = Gp.colors
    val shape = RoundedCornerShape(GpRadius.m)
    val interaction = remember { MutableInteractionSource() }
    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .heightIn(min = GpSize.opt)
                .pressScale(interaction)
                .clip(shape)
                .background(colors.surface)
                .border(GpSize.hairline, colors.line, shape)
                .clickable(
                    interactionSource = interaction,
                    indication = ripple(),
                    role = Role.Button,
                    onClick = { theory.onOpen(topicId) },
                ).padding(horizontal = GpSpace.s16, vertical = GpSpace.s12),
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            painter = painterResource(R.drawable.ic_tab_words),
            contentDescription = null,
            tint = colors.text2,
            modifier = Modifier.size(GpSize.iconSm),
        )
        Text(
            text = stringResource(R.string.question_topic, title) + SEPARATOR + theorySuffix(theory.minutes[topicId]),
            style = Gp.type.action,
            color = colors.text,
            modifier = Modifier.weight(1f),
        )
        Icon(
            painter = painterResource(R.drawable.ic_chevron_right),
            contentDescription = null,
            tint = colors.text2,
            modifier = Modifier.size(GpSize.iconSm),
        )
    }
}
