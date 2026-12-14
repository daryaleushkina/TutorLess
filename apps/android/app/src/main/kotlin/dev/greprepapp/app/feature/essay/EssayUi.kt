package dev.greprepapp.app.feature.essay

import androidx.annotation.DrawableRes
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import dev.greprepapp.api.models.EssayBand
import dev.greprepapp.api.models.EssayQuota
import dev.greprepapp.app.R
import dev.greprepapp.design.Gp
import dev.greprepapp.design.SectionBackground
import dev.greprepapp.design.pressScale
import greprep.design.GpLayout
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace
import java.text.DecimalFormatSymbols
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** Шкала оценки эссе — 0–6 (договор, EssayBand). */
private const val SCORE_MAX = 6

/** Десятичный знак языка интерфейса: «3,5» по-русски, «3.5» по-английски. */
@Composable
@ReadOnlyComposable
internal fun decimalSeparator(): Char = DecimalFormatSymbols.getInstance(LocalConfiguration.current.locales[0]).decimalSeparator

/** Дата без года на языке интерфейса — «14 января», «January 14»; в часовом поясе устройства. */
@Composable
@ReadOnlyComposable
internal fun essayDate(value: String): String? {
    val instant = parseTime(value) ?: return null
    val formatter = DateTimeFormatter.ofPattern(stringResource(R.string.essay_date_pattern), LocalConfiguration.current.locales[0])
    return formatter.format(instant.atZone(ZoneId.systemDefault()))
}

/** «Осталось 17 из 20 оценок до 14 января»; без остатка — null. */
@Composable
internal fun quotaLine(quota: EssayQuota?): String? {
    quota ?: return null
    val date = essayDate(quota.resetsAt) ?: return null
    return pluralStringResource(R.plurals.essay_quota_left, quota.limit, quota.remaining, quota.limit, date)
}

/** Текст отказа по коду договора (решение по договору: экран показывает текст по коду, а не message). */
@Composable
internal fun EssayProblem.message(quota: EssayQuota?): String =
    when (this) {
        EssayProblem.Offline -> {
            stringResource(R.string.essay_error_offline)
        }

        EssayProblem.Failed -> {
            stringResource(R.string.essay_error_failed)
        }

        EssayProblem.Missing -> {
            stringResource(R.string.essay_error_missing)
        }

        EssayProblem.NoTopics -> {
            stringResource(R.string.essay_error_no_topics)
        }

        EssayProblem.ReadOnly -> {
            stringResource(R.string.essay_error_read_only)
        }

        EssayProblem.NotScored -> {
            stringResource(R.string.essay_error_not_scored)
        }

        EssayProblem.Pending -> {
            stringResource(R.string.essay_error_pending)
        }

        EssayProblem.Busy -> {
            stringResource(R.string.essay_error_busy)
        }

        EssayProblem.TooShort -> {
            stringResource(R.string.essay_error_too_short)
        }

        EssayProblem.MetaText -> {
            stringResource(R.string.essay_error_meta)
        }

        EssayProblem.LimitReached -> {
            quota?.resetsAt?.let { essayDate(it) }?.let { stringResource(R.string.essay_error_limit, it) }
                ?: stringResource(R.string.essay_error_limit_plain)
        }

        EssayProblem.ScoringUnavailable -> {
            stringResource(R.string.essay_error_unavailable)
        }

        EssayProblem.ScoringFailed -> {
            stringResource(R.string.essay_error_scoring_failed)
        }
    }

/** Отказ действия — у кнопки, в живой области: TalkBack объявляет его сам. */
@Composable
internal fun EssayErrorLine(
    text: String,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }.testTag("essay.error"),
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s8),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(painterResource(R.drawable.ic_error), null, tint = Gp.colors.wrong, modifier = Modifier.size(GpSize.iconSm))
        Text(text, style = Gp.type.meta, color = Gp.colors.text)
    }
}

/**
 * Экран эссе поверх вкладок (X9, X10): «Закрыть» или «Назад» и короткий заголовок слева, справа — счётчик или таймер и
 * кнопка-значок (action: «Удалить эссе»), снизу — панель действий над клавиатурой.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun EssayScaffold(
    title: String,
    onNavigate: () -> Unit,
    modifier: Modifier = Modifier,
    @DrawableRes navigationIcon: Int = R.drawable.ic_close,
    navigationLabel: String = stringResource(R.string.essay_close),
    trailing: @Composable RowScope.() -> Unit = {},
    action: (@Composable () -> Unit)? = null,
    bottomBar: @Composable () -> Unit = {},
    content: @Composable (PaddingValues) -> Unit,
) {
    SectionBackground(modifier = modifier) {
        Scaffold(
            containerColor = Color.Transparent,
            bottomBar = { Column(Modifier.imePadding()) { bottomBar() } },
            topBar = {
                TopAppBar(
                    title = { Text(title, style = Gp.type.h3, color = Gp.colors.text2, modifier = Modifier.testTag("essay.title")) },
                    navigationIcon = {
                        IconButton(onClick = onNavigate, modifier = Modifier.testTag("essay.navigate")) {
                            Icon(painterResource(navigationIcon), contentDescription = navigationLabel)
                        }
                    },
                    actions = {
                        // Кнопка-значок — у края панели, зеркально «Закрыть» слева (свой круг касания уже даёт отступ);
                        // текст справа без неё держит отступ колонки.
                        Row(
                            Modifier.padding(end = if (action == null) GpLayout.gutter else GpSpace.s4),
                            verticalAlignment = Alignment.CenterVertically,
                            content = trailing,
                        )
                        action?.invoke()
                    },
                    colors =
                        TopAppBarDefaults.topAppBarColors(
                            containerColor = Color.Transparent,
                            scrolledContainerColor = Gp.colors.bg,
                            titleContentColor = Gp.colors.text2,
                            navigationIconContentColor = Gp.colors.text,
                            actionIconContentColor = Gp.colors.text2,
                        ),
                )
            },
            content = content,
        )
    }
}

/**
 * «Удалить эссе» в шапке эссе тренировки (#78): контурная корзина цвета второго текста, как остальные значки панели, —
 * потеря данных подтверждается окном, а не цветом кнопки. Занята, пока удаление в пути. Пустой черновик удаляется без
 * окна: тогда индикатор крутится на месте корзины, а TalkBack слышит «Удаляем эссе…» — иначе нажатие выглядело бы
 * пустым, а поле молча не принимало бы ввод. С окном индикатор — в его кнопке «Удалить», корзина под затемнением просто
 * занята.
 */
@Composable
internal fun DeleteEssayButton(
    deletion: EssayViewModel.Deletion,
    onClick: () -> Unit,
) {
    val progress = deletion.busy && !deletion.asking
    IconButton(
        onClick = onClick,
        enabled = !deletion.busy,
        modifier = Modifier.deletingState(progress, stringResource(R.string.essay_delete_busy)).testTag("essay.delete"),
    ) {
        BusyContent(progress, Gp.colors.text2, "essay.delete.progress") {
            Icon(painterResource(R.drawable.ic_delete), contentDescription = stringResource(R.string.essay_delete))
        }
    }
}

/**
 * Удаление в пути (#78): кнопка, с которой оно начато, сообщает TalkBack «Удаляем эссе…» — состоянием (stateDescription),
 * а живая область объявляет его сама, без перевода фокуса. Только пока запрос в пути: отказ объявит своя строка, а не
 * кнопка ещё раз.
 */
internal fun Modifier.deletingState(
    busy: Boolean,
    text: String,
): Modifier =
    if (busy) {
        semantics {
            stateDescription = text
            liveRegion = LiveRegionMode.Polite
        }
    } else {
        this
    }

/**
 * Индикатор прогресса на месте содержимого кнопки, пока действие в пути: содержимое остаётся прозрачным, поэтому кнопка
 * не меняет размер, а её имя для TalkBack — на месте (как у GpPrimaryButton с busy).
 */
@Composable
internal fun BusyContent(
    busy: Boolean,
    color: Color,
    tag: String,
    content: @Composable () -> Unit,
) {
    Box(contentAlignment = Alignment.Center) {
        Box(Modifier.alpha(if (busy) 0f else 1f)) { content() }
        if (busy) CircularProgressIndicator(color = color, modifier = Modifier.size(GpSpace.s20).testTag(tag))
    }
}

/** Нижняя панель эссе: кнопки в одну строку, под ними — тихая строка об оценках (макет X9 и правка абзаца). */
@Composable
internal fun EssayBottomBar(
    modifier: Modifier = Modifier,
    error: String? = null,
    note: String? = null,
    buttons: @Composable RowScope.() -> Unit,
) {
    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .background(Gp.colors.bg)
                .navigationBarsPadding()
                .padding(start = GpLayout.gutter, end = GpLayout.gutter, top = GpSpace.s8, bottom = GpSpace.s12),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(GpSpace.s10),
    ) {
        if (error != null) EssayErrorLine(error, Modifier.widthIn(max = GpLayout.sessionMax).fillMaxWidth())
        Row(
            Modifier.widthIn(max = GpLayout.sessionMax).fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s12, Alignment.End),
            content = buttons,
        )
        if (note != null) Text(note, style = Gp.type.caption, color = Gp.colors.text3, modifier = Modifier.testTag("essay.note"))
    }
}

/** Кнопка панели: на телефоне — на остаток строки, на планшете — по тексту и справа, как в макете X10 для компьютера. */
internal fun Modifier.barWidth(
    row: RowScope,
    wide: Boolean,
): Modifier = if (wide) this else with(row) { this@barWidth.weight(1f) }

/** Карточка на поверхности: в светлой теме с тонкой кромкой, в тёмной поверхность и так отделена от фона. */
@Composable
internal fun EssayCard(
    modifier: Modifier = Modifier,
    color: Color = Gp.colors.surface,
    padding: PaddingValues = PaddingValues(GpSpace.s16),
    content: @Composable ColumnScope.() -> Unit,
) {
    val shape = RoundedCornerShape(GpRadius.l)
    val edge = if (Gp.isDark) Modifier else Modifier.border(GpSize.hairline, Gp.colors.line, shape)
    Surface(color = color, shape = shape, modifier = modifier.then(edge)) {
        Column(Modifier.padding(padding), verticalArrangement = Arrangement.spacedBy(GpSpace.s12), content = content)
    }
}

/** Номер совета в кружке цвета эссе — тот же у совета и у места в тексте. */
@Composable
internal fun TipNumber(
    number: Int,
    description: String?,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier =
            modifier.size(GpSpace.s24).background(Gp.colors.essay, CircleShape).clearAndSetSemantics {
                if (description != null) contentDescription = description
            },
        contentAlignment = Alignment.Center,
    ) {
        Text("$number", style = Gp.type.caption.copy(fontWeight = FontWeight.SemiBold), color = Gp.colors.bg)
    }
}

/** Второстепенная кнопка со значком: «Случайная тема». */
@Composable
internal fun EssayIconButton(
    text: String,
    @DrawableRes icon: Int,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val interaction =
        androidx.compose.runtime.remember {
            androidx.compose.foundation.interaction
                .MutableInteractionSource()
        }
    Button(
        onClick = onClick,
        enabled = enabled,
        interactionSource = interaction,
        shape = CircleShape,
        colors =
            ButtonDefaults.buttonColors(
                containerColor = Gp.colors.surface2,
                contentColor = Gp.colors.text,
                disabledContainerColor = Gp.colors.surface2,
                disabledContentColor = Gp.colors.text3,
            ),
        contentPadding = PaddingValues(horizontal = GpSpace.s20),
        modifier = modifier.height(GpSize.button).pressScale(interaction),
    ) {
        Icon(painterResource(icon), null, modifier = Modifier.size(GpSize.iconSm))
        Text(text, style = Gp.type.button, modifier = Modifier.padding(start = GpSpace.s8))
    }
}

/**
 * Оценка (X10, вариант Б): «примерно 3,5–4,5 · ближе к 4», полоса на шкале 0–6 и «тренировочная оценка, не балл ETS».
 * Шкала подписана: полосу без подписей читают по-разному (research/notes.md, Apple Weather).
 */
@Composable
internal fun ScoreCard(
    band: EssayBand,
    modifier: Modifier = Modifier,
) {
    val separator = decimalSeparator()
    val low = formatScore(band.low, separator)
    val high = formatScore(band.high, separator)
    val near = formatScore(band.nearest, separator)
    EssayCard(modifier = modifier.fillMaxWidth().testTag("essay.score")) {
        Text(stringResource(R.string.essay_score_label), style = Gp.type.eyebrow, color = Gp.colors.text3)
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s10),
            itemVerticalAlignment = Alignment.Bottom,
            modifier = Modifier.testTag("essay.band"),
        ) {
            Text(
                stringResource(R.string.essay_score_about),
                style = Gp.type.meta,
                color = Gp.colors.text2,
                modifier = Modifier.alignByBaseline(),
            )
            Text(
                bandRange(band, separator),
                style = Gp.type.scoreNum,
                color = Gp.colors.text,
                modifier = Modifier.alignByBaseline(),
            )
            val nearText = stringResource(R.string.essay_score_near, near)
            Text(
                buildAnnotatedString {
                    val at = nearText.lastIndexOf(near)
                    append(nearText.substring(0, at))
                    withStyle(SpanStyle(color = Gp.colors.text, fontWeight = FontWeight.SemiBold)) { append(near) }
                    append(nearText.substring(at + near.length))
                },
                style = Gp.type.meta,
                color = Gp.colors.text2,
                modifier = Modifier.alignByBaseline(),
            )
        }
        BandBar(band, stringResource(R.string.essay_band_description, low, high, near))
        Text(
            stringResource(R.string.essay_score_note),
            style = Gp.type.caption,
            color = Gp.colors.text3,
            modifier = Modifier.testTag("essay.score.note"),
        )
    }
}

/** Отрезок — полоса, точка — «ближе к»; деления через единицу. Для TalkBack — одно изображение с описанием словами. */
@Composable
private fun BandBar(
    band: EssayBand,
    description: String,
) {
    val colors = Gp.colors
    val track = if (Gp.isDark) colors.lineStrong else colors.surface2
    val gap = if (Gp.isDark) colors.surface else colors.bg
    Column(
        verticalArrangement = Arrangement.spacedBy(GpSpace.s6),
        modifier = Modifier.semantics(mergeDescendants = true) { contentDescription = description },
    ) {
        Canvas(Modifier.fillMaxWidth().height(GpSpace.s16).clearAndSetSemantics { }) {
            val trackHeight = GpSpace.s6.toPx()
            val top = (size.height - trackHeight) / 2
            drawRoundRect(track, Offset(0f, top), Size(size.width, trackHeight), CornerRadius(trackHeight / 2))
            val gapWidth = GpSpace.s2.toPx()
            for (mark in 1 until SCORE_MAX) {
                val x = size.width * mark / SCORE_MAX
                drawRect(gap, Offset(x - gapWidth / 2, top), Size(gapWidth, trackHeight))
            }
            val from = size.width * band.low.toFloat() / SCORE_MAX
            val to = size.width * band.high.toFloat() / SCORE_MAX
            val radius = CornerRadius(size.height / 2)
            drawRoundRect(colors.essaySoft, Offset(from, 0f), Size(to - from, size.height), radius)
            val stroke = GpSize.hairline.toPx()
            drawRoundRect(
                colors.essay,
                Offset(from + stroke / 2, stroke / 2),
                Size(to - from - stroke, size.height - stroke),
                radius,
                style = Stroke(stroke),
            )
            drawCircle(colors.essay, GpSpace.s10.toPx() / 2, Offset(size.width * band.nearest.toFloat() / SCORE_MAX, size.height / 2))
        }
        Row(Modifier.fillMaxWidth().clearAndSetSemantics { }, horizontalArrangement = Arrangement.SpaceBetween) {
            for (mark in 0..SCORE_MAX) Text("$mark", style = Gp.type.caption, color = Gp.colors.text3)
        }
    }
}

/** Строка со значком часов: «Писали 34 минуты — дольше 30». */
@Composable
internal fun OverTimeLine(minutes: Int) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(GpSpace.s6),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.semantics(mergeDescendants = true) { }.testTag("essay.overtime"),
    ) {
        Icon(painterResource(R.drawable.ic_schedule), null, tint = Gp.colors.essayInk, modifier = Modifier.size(GpSize.iconSm))
        Text(pluralStringResource(R.plurals.essay_over_time, minutes, minutes), style = Gp.type.meta, color = Gp.colors.text2)
    }
}
