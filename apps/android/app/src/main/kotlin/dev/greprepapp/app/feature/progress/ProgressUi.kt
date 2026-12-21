package dev.greprepapp.app.feature.progress

import androidx.annotation.DrawableRes
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.greprepapp.api.models.Section
import dev.greprepapp.api.models.TrainingHistoryItem
import dev.greprepapp.api.models.TrainingMode
import dev.greprepapp.app.R
import dev.greprepapp.app.feature.training.TrainingRules
import dev.greprepapp.app.feature.training.label
import dev.greprepapp.app.ui.label
import dev.greprepapp.design.Gp
import dev.greprepapp.design.GpPrimaryButton
import greprep.design.GpColors
import greprep.design.GpLayout
import greprep.design.GpMotion
import greprep.design.GpOpacity
import greprep.design.GpRadius
import greprep.design.GpSize
import greprep.design.GpSpace
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale

/** Цвет раздела на «Прогрессе»: точка строки, линия графика, полоса типа (как --section-color у веба). */
fun Section.color(colors: GpColors): Color =
    when (this) {
        Section.VERBAL -> colors.verbal
        Section.QUANT -> colors.quant
        Section.ESSAY -> colors.essay
        Section.WORDS -> colors.words
        Section.READING -> colors.reading
        Section.LISTENING -> colors.listening
        Section.WRITING -> colors.writing
        Section.SPEAKING -> colors.speaking
    }

/** Цвет крупных цифр раздела — «чернила» (контраст текста), как --section-ink у веба. */
fun Section.ink(colors: GpColors): Color =
    when (this) {
        Section.VERBAL -> colors.verbalInk
        Section.QUANT -> colors.quantInk
        Section.ESSAY -> colors.essayInk
        Section.WORDS -> colors.wordsInk
        Section.READING -> colors.readingInk
        Section.LISTENING -> colors.listeningInk
        Section.WRITING -> colors.writingInk
        Section.SPEAKING -> colors.speakingInk
    }

/** Названия разделов экзамена — английские и в русском интерфейсе (как sectionNameLang у веба); эссе и слова — нет. */
fun Section.englishName(): Boolean = this != Section.WORDS && this != Section.ESSAY

/** Типы с английским названием на экране (строки без перевода); «Ввод числа» и подобные — по-русски. */
fun dev.greprepapp.api.models.QuestionType.englishName(): Boolean = this in ENGLISH_TYPES

private val ENGLISH_TYPES =
    setOf(
        dev.greprepapp.api.models.QuestionType.TEXT_COMPLETION,
        dev.greprepapp.api.models.QuestionType.SENTENCE_EQUIVALENCE,
        dev.greprepapp.api.models.QuestionType.QUANTITATIVE_COMPARISON,
        dev.greprepapp.api.models.QuestionType.MULTIPLE_CHOICE,
    )

/**
 * Фраза для TalkBack из частей через запятую; английские — с языком в самом тексте (LocaleSpan, как english() разбора):
 * «Text Completion» звучит английским голосом и в русском интерфейсе, как lang="en" у веба.
 */
fun spoken(vararg parts: Pair<String?, Boolean>): androidx.compose.ui.text.AnnotatedString =
    androidx.compose.ui.text.buildAnnotatedString {
        parts.filter { !it.first.isNullOrEmpty() }.forEachIndexed { index, (text, english) ->
            if (index > 0) append(", ")
            if (english) {
                pushStyle(
                    androidx.compose.ui.text
                        .SpanStyle(
                            localeList =
                                androidx.compose.ui.text.intl
                                    .LocaleList("en"),
                        ),
                )
                append(text)
                pop()
            } else {
                append(text)
            }
        }
    }

/** Язык интерфейса — для дат (как locale у веба). */
@Composable
@ReadOnlyComposable
fun interfaceLocale(): Locale = LocalConfiguration.current.locales[0]

/**
 * Экран открыт через местную полночь: «сегодня» календаря и истории — уже новый день (как useToday веба). Ждёт экран, а
 * не модель: таймер живёт, пока экран на месте, и не мешает тестам с виртуальным временем.
 */
@Composable
fun OnMidnight(
    today: LocalDate,
    zone: ZoneId,
    onDayChanged: () -> Unit,
) {
    val latest by androidx.compose.runtime.rememberUpdatedState(onDayChanged)
    androidx.compose.runtime.LaunchedEffect(today, zone) {
        val now = java.time.ZonedDateTime.now(zone)
        val midnight = today.plusDays(1).atStartOfDay(zone)
        kotlinx.coroutines.delay(
            java.time.Duration
                .between(now, midnight)
                .toMillis()
                .coerceAtLeast(1),
        )
        latest()
    }
}

/** Карточка «Прогресса»: surface с тонкой рамкой (как .progressCard у веба). */
@Composable
fun ProgressCard(
    modifier: Modifier = Modifier,
    padded: Boolean = true,
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(
        color = Gp.colors.surface,
        shape = RoundedCornerShape(GpRadius.l),
        border = BorderStroke(GpSize.hairline, Gp.colors.line),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = if (padded) Modifier.padding(GpSpace.s20) else Modifier,
            verticalArrangement = Arrangement.spacedBy(if (padded) GpSpace.s16 else 0.dp),
            content = content,
        )
    }
}

@Composable
fun CardTitle(
    text: String,
    modifier: Modifier = Modifier,
) {
    Text(text, style = Gp.type.h3, color = Gp.colors.text, modifier = modifier.semantics { heading() })
}

/** «12 мин», «1 ч 20 мин» — как duration главной веба. */
@Composable
fun durationText(minutes: Int): String =
    when {
        minutes < MINUTES_PER_HOUR -> stringResource(R.string.progress_duration_minutes, minutes)
        minutes % MINUTES_PER_HOUR == 0 -> stringResource(R.string.progress_duration_hours, minutes / MINUTES_PER_HOUR)
        else -> stringResource(R.string.progress_duration_hours_minutes, minutes / MINUTES_PER_HOUR, minutes % MINUTES_PER_HOUR)
    }

private const val MINUTES_PER_HOUR = 60

/** Минуты законченной — как в итоге тренировки (TrainingRules.summaryMinutes), не меньше одной. */
@Composable
private fun historyDuration(item: TrainingHistoryItem): String? =
    item.durationSeconds?.let { durationText(TrainingRules.summaryMinutes(it, null).first) }

/** Строка крупно: тип, а если типов несколько — раздел (как historyTitle веба). */
@Composable
fun historyTitle(
    section: Section,
    types: Collection<dev.greprepapp.api.models.QuestionType>,
): String = types.singleOrNull()?.label() ?: section.label()

/** Когда: «Сегодня, 14:20», «Вчера», дата; другой год — с годом. Сравниваются местные даты, а не 24 часа. */
@Composable
fun historyWhen(
    startedAt: String,
    today: LocalDate,
    zone: ZoneId,
): String {
    val locale = interfaceLocale()
    val date = ProgressRules.localDate(startedAt, zone) ?: return ""
    return when (ProgressRules.relativeDay(date, today)) {
        ProgressRules.RelativeDay.Today -> stringResource(R.string.progress_today_time, ProgressRules.historyTime(startedAt, zone, locale))
        ProgressRules.RelativeDay.Yesterday -> stringResource(R.string.progress_yesterday)
        null -> ProgressRules.longDate(date, today, locale)
    }
}

/** Подпись строки G1: когда · сколько длилась; незаконченная — «не закончена · 4 из 10» (решение Даши 17.11.2026). */
@Composable
fun historyMeta(
    item: TrainingHistoryItem,
    today: LocalDate,
    zone: ZoneId,
): String {
    val whenText = historyWhen(item.startedAt, today, zone)
    if (item.finishedAt == null) return "$whenText · ${stringResource(R.string.progress_unfinished, item.answered, item.propertySize)}"
    return listOfNotNull(whenText, historyDuration(item)).joinToString(" · ")
}

/** Строка G7: день уже в заголовке над строками, поэтому время · режим · длительность или ход. */
@Composable
fun historyRowMeta(
    item: TrainingHistoryItem,
    zone: ZoneId,
): String {
    val mode = stringResource(if (item.mode == TrainingMode.CHECK) R.string.mode_check else R.string.mode_practice)
    val tail =
        if (item.finishedAt !=
            null
        ) {
            historyDuration(item)
        } else {
            stringResource(R.string.progress_unfinished, item.answered, item.propertySize)
        }
    return listOfNotNull(
        ProgressRules.historyTime(item.startedAt, zone, interfaceLocale()).takeIf {
            it.isNotEmpty()
        },
        mode,
        tail,
    ).joinToString(" · ")
}

/**
 * Строка истории — одна на «Прогрессе» (G1) и во «Всей истории» (G7): тип или раздел, подпись, счёт. У незаконченной
 * счёта нет: ход уже в подписи, а «3/10» рядом с «4 из 10» читалось бы как итог (решение Даши 06.12.2026).
 */
@Composable
fun HistoryRow(
    item: TrainingHistoryItem,
    meta: String,
    onOpen: () -> Unit,
    divider: Boolean,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val colors = Gp.colors
    val title = historyTitle(item.section, item.questionTypes)
    val result =
        if (item.finishedAt !=
            null
        ) {
            pluralStringResource(R.plurals.progress_result, item.propertySize, item.correct, item.propertySize)
        } else {
            null
        }
    Column(modifier) {
        if (divider) HorizontalDivider(thickness = GpSize.hairline, color = colors.line, modifier = Modifier.padding(start = GpSpace.s20))
        Row(
            modifier =
                Modifier
                    .testTag("history.row.${item.id}")
                    .fillMaxWidth()
                    .heightIn(min = GpSize.sectionRow)
                    .clickable(enabled = enabled, role = Role.Button, onClick = onOpen)
                    .clearAndSetSemantics {
                        text =
                            spoken(
                                title to (item.questionTypes.singleOrNull()?.englishName() ?: item.section.englishName()),
                                meta to false,
                                result to false,
                            )
                    }.padding(start = GpSpace.s20, end = GpSpace.s16, top = GpSpace.s12, bottom = GpSpace.s12),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(GpSpace.s12),
        ) {
            Box(Modifier.size(GpSize.sectionMark).background(item.section.color(colors), CircleShape))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GpSpace.s2)) {
                Text(title, style = Gp.type.sectionName, color = colors.text)
                Text(meta, style = Gp.type.caption, color = colors.text3)
            }
            if (item.finishedAt != null) {
                Text("${item.correct}/${item.propertySize}", style = Gp.type.sectionStat, color = colors.text)
            }
            Icon(painterResource(R.drawable.ic_chevron_right), null, tint = colors.text3, modifier = Modifier.size(GpSize.iconSm))
        }
    }
}

/** Экран или карточка без данных: нет сети или сбой — значок, заголовок, фраза и повтор (как .state главной веба). */
@Composable
fun ProblemState(
    offline: Boolean,
    title: String,
    message: String,
    retrying: Boolean,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.fillMaxWidth().padding(vertical = GpSpace.s24),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(GpSpace.s8),
    ) {
        Icon(
            painterResource(if (offline) R.drawable.ic_wifi_off else R.drawable.ic_error),
            null,
            tint = Gp.colors.text2,
            modifier = Modifier.size(GpSpace.s40).padding(bottom = GpSpace.s4),
        )
        // Отказ сменил скелет — TalkBack объявляет заголовок и фразу (как role="status" у веба); кнопка — отдельно.
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(GpSpace.s8),
            modifier = Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        ) {
            Text(
                if (offline) stringResource(R.string.home_offline_title) else title,
                style = Gp.type.h2,
                color = Gp.colors.text,
                textAlign = TextAlign.Center,
                modifier = Modifier.semantics { heading() },
            )
            Text(
                message,
                style = Gp.type.lead,
                color = Gp.colors.text2,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(horizontal = GpSpace.s16),
            )
        }
        GpPrimaryButton(
            text = stringResource(R.string.home_retry),
            onClick = onRetry,
            busy = retrying,
            modifier = Modifier.padding(top = GpSpace.s12).testTag("progress.retry"),
        )
    }
}

/** Тихая строка над загруженным: обновить не вышло — данные остаются. */
@Composable
fun StaleLine(
    offline: Boolean,
    modifier: Modifier = Modifier,
) {
    dev.greprepapp.app.ui.StatusLine(
        icon = staleIcon(offline),
        text = stringResource(if (offline) R.string.home_stale_offline else R.string.home_stale_failed),
        modifier = modifier.testTag("progress.stale"),
    )
}

@DrawableRes
private fun staleIcon(offline: Boolean): Int = if (offline) R.drawable.ic_wifi_off else R.drawable.ic_error

/** Пульс скелета (как progressPulse веба): весь скелет мигает в одном такте, без сдвига вёрстки при подмене данными. */
@Composable
fun skeletonAlpha(): Float {
    val transition = rememberInfiniteTransition(label = "skeleton")
    val alpha by transition.animateFloat(
        initialValue = 1f,
        targetValue = GpOpacity.DISABLED,
        animationSpec = infiniteRepeatable(tween(GpMotion.PULSE / 2), RepeatMode.Reverse),
        label = "skeleton.alpha",
    )
    return alpha
}

/** Серая плашка скелета. */
@Composable
fun SkeletonBlock(
    alpha: Float,
    modifier: Modifier = Modifier,
    shape: androidx.compose.ui.graphics.Shape = CircleShape,
) {
    Box(modifier.alpha(alpha).background(Gp.colors.surface2, shape))
}

/** Колонка экрана «Прогресса» на широком экране — без предела ширины текста (как data-two-columns веба). */
val wideColumnsMax: Dp get() = GpLayout.contentMax + GpLayout.textMax + GpSpace.s28

/** Подпись ссылки «Вся история»: тихая, под строками (решение Даши 05.12.2026). */
@Composable
fun QuietLink(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier =
            modifier
                .heightIn(min = GpSize.tapTarget)
                .clip(CircleShape)
                .clickable(role = Role.Button, onClick = onClick)
                .padding(horizontal = GpSpace.s12),
        contentAlignment = Alignment.CenterStart,
    ) {
        Text(text, style = Gp.type.meta.copy(fontWeight = FontWeight.SemiBold), color = Gp.colors.text2)
    }
}
