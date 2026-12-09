package dev.greprepapp.app.feature.theory

import android.content.res.Configuration
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import java.util.Locale

/**
 * Строки ресурсов внутри — на языке текста рядом, а не интерфейса, как I18nProvider у веба: обвязка мини-проверки,
 * схема и её лист — на языке статьи, строка темы в разборе — на языке разбора (решения Даши 07–09.12.2026). Русский —
 * ресурсы по умолчанию (values), английский — values-en. Конфигурация — копия текущей с другим языком: тема, размер
 * окна и шрифта остаются; так же язык аккаунта подставляет MainActivity.
 */
@Composable
internal fun InLanguage(
    english: Boolean,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val configuration = LocalConfiguration.current
    val resources =
        remember(context, configuration, english) {
            val localized = Configuration(configuration)
            localized.setLocale(if (english) Locale.ENGLISH else Locale.forLanguageTag(RUSSIAN))
            context.createConfigurationContext(localized).resources
        }
    CompositionLocalProvider(
        LocalConfiguration provides resources.configuration,
        LocalResources provides resources,
        content = content,
    )
}

private const val RUSSIAN = "ru"
