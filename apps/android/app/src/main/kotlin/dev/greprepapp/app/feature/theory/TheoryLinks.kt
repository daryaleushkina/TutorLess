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
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import dev.greprepapp.app.R
import dev.greprepapp.design.Gp
import dev.greprepapp.design.pressScale
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace

/**
 * Переход на теорию с экранов тренировки. Минуты чтения приходят с заданием и темой итога (theoryMinutes), статью ради
 * них не грузим. null вместо ссылок — экран ведёт себя как раньше (снимки и тесты без навигации).
 */
@Immutable
class TheoryLinks(
    val onOpen: (String) -> Unit = {},
)

/** Разделитель частей строки, как в итоге: «2 ошибки · вопросы 3 и 5». */
internal const val SEPARATOR = " · "

/** «Теория · 4 мин» — третья строка темы в «Что повторить» (R15); без минут — у сессий, сохранённых до theoryMinutes. */
@Composable
internal fun theoryReview(minutes: Int?): String =
    if (minutes != null) stringResource(R.string.theory_review, minutes) else stringResource(R.string.theory_review_plain)

/**
 * «Тема: Слова-сигналы контраста · теория 4 мин» в разборе (макет R4, строка-ссылка, как TheoryTopicRow веба): значок
 * книги, шеврон — строка открывает экран (DESIGN.md, «Ссылки»). Вся строка — на языке разбора (english), а не
 * интерфейса: она продолжает разбор. Без минут (сессия, сохранённая до theoryMinutes) — только «Тема: …».
 */
@Composable
fun TheoryTopicLink(
    topicId: String,
    title: String,
    minutes: Int?,
    english: Boolean,
    theory: TheoryLinks,
    modifier: Modifier = Modifier,
) = InLanguage(english) {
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
                ).padding(horizontal = GpSpace.s16, vertical = GpSpace.s8),
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            painter = painterResource(R.drawable.ic_tab_words),
            contentDescription = null,
            tint = colors.text3,
            modifier = Modifier.size(GpSize.iconSm),
        )
        Text(
            text =
                stringResource(R.string.question_topic, title) +
                    (minutes?.let { SEPARATOR + stringResource(R.string.theory_link_minutes, it) } ?: ""),
            style = Gp.type.action,
            color = colors.text,
            modifier = Modifier.weight(1f),
        )
        Icon(
            painter = painterResource(R.drawable.ic_chevron_right),
            contentDescription = null,
            tint = colors.text3,
            modifier = Modifier.size(GpSize.iconSm),
        )
    }
}
