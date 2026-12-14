package dev.greprepapp.app.feature.essay

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
import dev.greprepapp.api.models.EssayKind
import dev.greprepapp.api.models.EssayRewriteApplied
import dev.greprepapp.app.feature.essay.EssayTopicsViewModel.Start
import dev.greprepapp.app.feature.essay.EssayViewModel.Content
import dev.greprepapp.app.feature.essay.EssayViewModel.Stage
import dev.greprepapp.app.feature.essay.EssayViewModel.UiState
import dev.greprepapp.app.testing.EssayFixtures
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.net.URI

/** Состояния экранов эссе, которых нет в сценариях и снимках: отказы загрузки, пустые списки, пробник, края остатка. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-w411dp-h914dp")
class EssayStatesTest {
    @get:Rule val compose = createAppComposeRule()

    private val scored = Content.Scored(EssayFixtures.rewritten, EssayFixtures.evaluation)

    @Test fun essayScreenStates() {
        var state by mutableStateOf(UiState())
        var texts by mutableStateOf(EssayTexts())
        val calls = mutableListOf<String>()
        val actions =
            EssayActions(
                onClose = { calls += "close" },
                onRetry = { calls += "retry" },
                onSelectParagraph = { calls += "select $it" },
                onShowRewrite = { calls += "show $it" },
            )
        compose.setContent { GpTheme { EssayContent(state, texts, null, actions) } }
        compose.onNodeWithTag("essay.loading").assertExists()

        state = UiState(Content.Unavailable(EssayProblem.Offline))
        compose.onNodeWithText("Эссе загрузится, когда сеть вернётся.").assertExists()
        compose.onNodeWithText("Попробовать снова").performClick()
        state = UiState(Content.Unavailable(EssayProblem.Failed))
        compose.onNodeWithTag("essay.failed").assertExists()
        state = UiState(Content.Unavailable(EssayProblem.Missing))
        compose.onNodeWithText("Возможно, его удалили.").assertExists()

        // Эссе пробника без оценки — только текст.
        state = UiState(Content.ReadOnly(EssayFixtures.writing.copy(kind = EssayKind.MOCK)))
        compose.onNodeWithTag("essay.paragraph.4").assertExists()
        compose.onNodeWithTag("essay.done").performClick()

        // Остатка ещё нет — строки под кнопкой нет; оценки кончились — вместо «Останется» отказ с датой.
        state = UiState(Content.Writing(EssayFixtures.writing))
        compose.onAllNodesWithTag("essay.note").assertCountEquals(0)
        // Счётчик слов — не живая область: TalkBack не объявляет каждое набранное слово.
        compose.onNodeWithTag("essay.words").assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.LiveRegion))
        state = state.copy(quota = EssayFixtures.quota.copy(used = 20, remaining = 0))
        compose.onNodeWithTag("essay.note").assertTextEquals("Оценки на\u00A0этот месяц закончились\u00A0— новые будут 14\u00A0января")
        // Текста нет ни на устройстве, ни на сервере — это видно над кнопкой.
        state = state.copy(unsafe = true)
        compose.onNodeWithTag("essay.error").assertTextContains("не\u00A0сохранился на\u00A0устройстве", substring = true)
        state = state.copy(unsafe = false)

        // Пока абзац проверяется, поле только для чтения.
        texts = EssayTexts(editText = EssayFixtures.paragraphs[1])
        state = UiState(scored, stage = Stage.Edit(1), checking = true)
        compose.onNodeWithTag("essay.edit.field").assert(SemanticsMatcher.expectValue(SemanticsProperties.IsEditable, false))
        // Правка: без остатка — общая строка, без оценок — отказ.
        state = UiState(scored, stage = Stage.Edit(1))
        compose.onNodeWithTag("essay.edit.field").assert(SemanticsMatcher.expectValue(SemanticsProperties.IsEditable, true))
        compose.onNodeWithTag("essay.note").assertTextEquals("Проверка займёт одну оценку из\u00A0лимита")
        compose.onNodeWithText("Абзац 2 · правите сейчас").assertExists()
        state = state.copy(quota = EssayFixtures.quota.copy(remaining = 0), problem = EssayProblem.NotScored)
        compose.onNodeWithTag("essay.note").assertTextContains("закончились", substring = true)
        compose.onNodeWithTag("essay.error").assertTextContains("Сначала отправьте эссе на\u00A0оценку")
        // Свёрнутая строка абзаца — цель нажатия не меньше 48 dp.
        val target =
            compose
                .onNodeWithTag("essay.paragraph.0")
                .fetchSemanticsNode()
                .touchBoundsInRoot.height
        assertTrue("цель нажатия $target px", with(compose.density) { target.toDp() } >= 48.dp)
        compose.onNodeWithTag("essay.paragraph.0").performScrollTo().performClick()

        // Признак проверки: частично и пока нет.
        for ((applied, text) in listOf(
            EssayRewriteApplied.PARTLY to "Совет учтён частично",
            EssayRewriteApplied.NO to "Совет пока не\u00A0учтён",
        )) {
            val rewrite = EssayFixtures.rewrite.copy(applied = applied)
            state = UiState(scored.copy(essay = EssayFixtures.rewritten.copy(rewrites = listOf(rewrite))), stage = Stage.Result(rewrite.id))
            compose.onNodeWithTag("essay.verdict.applied").assertTextEquals(text)
        }
        // Проверки, которой нет, — оценка.
        state = UiState(scored, stage = Stage.Result("gone"))
        compose.onNodeWithTag("essay.result").assertExists()
        compose.onNodeWithTag("essay.rewrite.${EssayFixtures.rewrite.id}").performScrollTo().performClick()

        // Два совета — «Советы»; без советов — ни заголовка, ни подписи к номерам.
        state = UiState(Content.Scored(EssayFixtures.rewritten, EssayFixtures.evaluation.copy(tips = EssayFixtures.tips.take(2))))
        compose.onNodeWithText("Советы").assertExists()
        state = UiState(Content.Scored(EssayFixtures.scored, EssayFixtures.evaluation.copy(tips = emptyList(), overTime = false)))
        compose.onAllNodesWithTag("essay.tips").assertCountEquals(0)
        compose.onAllNodesWithTag("essay.overtime").assertCountEquals(0)
        // Без таймера пометки «дольше 30» нет, даже если она пришла в старой оценке (решение Даши 10.12.2026).
        state = UiState(Content.Scored(EssayFixtures.scored.copy(timed = false), EssayFixtures.evaluation))
        compose.onNodeWithTag("essay.result").assertExists()
        compose.onAllNodesWithTag("essay.overtime").assertCountEquals(0)

        // Цитата одного совета внутри цитаты другого (так делает тренировочный оценщик): номера обоих у одной пометки.
        val inside =
            EssayFixtures.tips[2].copy(paragraph = 4, quote = "better for most")
        state = UiState(Content.Scored(EssayFixtures.scored, EssayFixtures.evaluation.copy(tips = EssayFixtures.tips.take(2) + inside)))
        compose.onNodeWithTag("essay.marked.4").assertTextContains("(Совет 2)", substring = true)
        compose.onNodeWithTag("essay.marked.4").assertTextContains("(Совет 3)", substring = true)

        // Открыли эссе, пока сервер доводит проверку абзаца, — ожидание, а не старая оценка.
        state = UiState(scored, evaluating = true)
        compose.onNodeWithTag("essay.waiting").assertExists()

        // Пробник с оценкой — только чтение.
        state = UiState(Content.Scored(EssayFixtures.scored.copy(kind = EssayKind.MOCK), EssayFixtures.evaluation))
        compose.onNodeWithText("Эссе пробника\u00A0— только для чтения.").assertExists()
        compose.onAllNodesWithTag("essay.rewrite").assertCountEquals(0)

        assertEquals(listOf("retry", "close", "select 0", "show ${EssayFixtures.rewrite.id}"), calls)
    }

    // «Удалить эссе» (#78): корзина — у эссе тренировки на письме и на оценке; её нет у пробника, в ожидании оценки, в
    // правке абзаца. Окно: текст — с оценкой или без, причина отказа — над кнопками, пока удаление в пути — кнопки заняты,
    // на месте «Удалить» индикатор, а TalkBack слышит «Удаляем эссе…». Пустой черновик удаляется без окна: индикатор — на
    // месте корзины, поле только для чтения.
    @Test fun deleteButtonAndDialogStates() {
        var state by mutableStateOf(UiState(Content.Writing(EssayFixtures.writing)))
        val calls = mutableListOf<String>()
        val actions =
            EssayActions(
                onDelete = { calls += "delete" },
                onConfirmDelete = { calls += "confirm" },
                onDismissDelete = { calls += "dismiss" },
            )
        compose.setContent { GpTheme { EssayContent(state, EssayTexts(), null, actions) } }
        compose.onNodeWithTag("essay.body").assert(SemanticsMatcher.expectValue(SemanticsProperties.IsEditable, true))
        compose.onAllNodesWithTag("essay.delete.progress", useUnmergedTree = true).assertCountEquals(0)
        compose
            .onNodeWithTag("essay.delete")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.ContentDescription, listOf("Удалить эссе")))
            .assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.StateDescription))
            .performClick()
        compose.onAllNodesWithTag("essay.delete.dialog").assertCountEquals(0)

        state = state.copy(deletion = EssayViewModel.Deletion(asking = true))
        compose.onNodeWithText("Удалить эссе?").assertExists()
        compose.onNodeWithTag("essay.delete.text").assertTextEquals("Текст эссе удалится насовсем.")
        compose.onAllNodesWithTag("essay.delete.error").assertCountEquals(0)
        compose.onNodeWithTag("essay.delete.cancel").assertTextEquals("Отмена").performClick()
        compose
            .onNodeWithTag("essay.delete.confirm")
            .assertTextEquals("Удалить")
            .assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.StateDescription))
            .assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.LiveRegion))
            .performClick()
        compose.onAllNodesWithTag("essay.delete.confirm.progress", useUnmergedTree = true).assertCountEquals(0)
        for ((problem, text) in listOf(
            EssayProblem.Offline to "Нет сети\u00A0— удалить эссе можно, когда сеть вернётся",
            EssayProblem.Pending to "Эссе сейчас оценивается\u00A0— удалить его можно после оценки",
            EssayProblem.Failed to "Не\u00A0получилось удалить. Попробуйте ещё раз.",
        )) {
            state = state.copy(deletion = EssayViewModel.Deletion(asking = true, problem = problem))
            compose
                .onNodeWithTag("essay.delete.error")
                .assertTextEquals(text)
                .assert(SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite))
        }
        state = state.copy(deletion = EssayViewModel.Deletion(asking = true, busy = true))
        compose
            .onNodeWithTag("essay.delete.confirm")
            .assertIsNotEnabled()
            // Имя кнопки — на месте (слово прозрачное), состояние — «Удаляем эссе…» в живой области.
            .assertTextEquals("Удалить")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Удаляем эссе…"))
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite))
        compose.onNodeWithTag("essay.delete.confirm.progress", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("essay.delete.cancel").assertIsNotEnabled()
        // Корзина под затемнением окна занята, но без второго индикатора: он — в кнопке окна.
        compose.onNodeWithTag("essay.delete").assertIsNotEnabled()
        compose.onAllNodesWithTag("essay.delete.progress", useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithTag("essay.body").assert(SemanticsMatcher.expectValue(SemanticsProperties.IsEditable, false))

        // Пустой черновик — без окна: индикатор на месте корзины, «Удаляем эссе…» для TalkBack, поле только для чтения.
        state = state.copy(deletion = EssayViewModel.Deletion(busy = true))
        compose.onAllNodesWithTag("essay.delete.dialog").assertCountEquals(0)
        compose
            .onNodeWithTag("essay.delete")
            .assertIsNotEnabled()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.ContentDescription, listOf("Удалить эссе")))
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Удаляем эссе…"))
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite))
        compose.onNodeWithTag("essay.delete.progress", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("essay.body").assert(SemanticsMatcher.expectValue(SemanticsProperties.IsEditable, false))

        // Оценённое: окно говорит, что оценка и советы уйдут, а потраченная не вернётся.
        state = UiState(scored, deletion = EssayViewModel.Deletion(asking = true))
        compose
            .onNodeWithTag("essay.delete.text")
            .assertTextEquals("Эссе, его оценка и\u00A0советы удалятся насовсем. Потраченная оценка не\u00A0вернётся.")
        state = UiState(scored)
        compose.onNodeWithTag("essay.delete").assertIsEnabled()

        // Без корзины: правка абзаца, проверка абзаца, ожидание оценки, пробник с оценкой и без.
        for (without in listOf(
            UiState(scored, stage = Stage.Edit(1)),
            UiState(scored, checking = true),
            UiState(Content.Writing(EssayFixtures.writing), evaluating = true),
            UiState(Content.Scored(EssayFixtures.scored.copy(kind = EssayKind.MOCK), EssayFixtures.evaluation)),
            UiState(Content.ReadOnly(EssayFixtures.writing.copy(kind = EssayKind.MOCK))),
        )) {
            state = without
            compose.waitForIdle()
            assertEquals(without.toString(), 0, compose.onAllNodesWithTag("essay.delete").fetchSemanticsNodes().size)
        }
        assertEquals(listOf("delete", "dismiss", "confirm"), calls)
    }

    @Test fun topicsStates() {
        var state by mutableStateOf(EssayTopicsViewModel.UiState())
        val calls = mutableListOf<String>()
        val actions = EssayTopicsActions(onRetry = { calls += "retry" })
        compose.setContent { GpTheme { EssayTopicsContent(state, actions) } }
        compose.onNodeWithTag("essay.topics.loading").assertExists()
        compose.onAllNodesWithTag("essay.topics.quota").assertCountEquals(0)

        state = EssayTopicsViewModel.UiState(loading = false, problem = EssayProblem.Offline)
        compose.onNodeWithText("Темы загрузятся, когда сеть вернётся.").assertExists()
        compose.onNodeWithTag("essay.topics.retry").performClick()
        state = state.copy(problem = EssayProblem.Failed)
        compose.onNodeWithText("Не\u00A0получилось загрузить темы").assertExists()

        // Тем нет — объяснение и без «Случайной темы»; своя тема по-прежнему есть. Адрес пула не https — ссылки нет.
        state =
            EssayTopicsViewModel.UiState(
                topics = EssayFixtures.essayTopics.copy(topics = emptyList(), poolUrl = URI("http://example.invalid/pool")),
                loading = false,
                startProblem = Start.Random to EssayProblem.NoTopics,
            )
        compose.onNodeWithTag("essay.topics.none").assertTextEquals("Темы скоро появятся")
        compose.onAllNodesWithTag("essay.random").assertCountEquals(0)
        compose.onAllNodesWithTag("essay.pool").assertCountEquals(0)
        compose.onNodeWithTag("essay.own").assertExists()

        // Отказ своей темы — под её кнопкой; тема в пути — крутилка вместо шеврона.
        state =
            EssayTopicsViewModel.UiState(
                topics = EssayFixtures.essayTopics,
                loading = false,
                claim = "Cities should ban cars.",
                startProblem = Start.Own to EssayProblem.Offline,
                starting = Start.Topic("car-free-centers"),
            )
        compose.onNode(hasTestTag("essay.error")).performScrollTo().assertTextContains("Нет сети\u00A0— попробуйте, когда она появится")
        assertEquals(listOf("retry"), calls)
    }

    // «Пул тем ETS» открывает адрес из ответа в браузере.
    @Test fun poolLinkOpensThePoolAddress() {
        val opened = mutableListOf<String>()
        val recording =
            object : UriHandler {
                override fun openUri(uri: String) {
                    opened += uri
                }
            }
        compose.setContent {
            GpTheme {
                CompositionLocalProvider(LocalUriHandler provides recording) {
                    EssayTopicsContent(
                        EssayTopicsViewModel.UiState(topics = EssayFixtures.essayTopics, loading = false),
                        EssayTopicsActions(),
                    )
                }
            }
        }
        compose.onNodeWithTag("essay.pool").performScrollTo().performClick()
        assertEquals(listOf(EssayFixtures.essayTopics.poolUrl.toString()), opened)
        compose.onAllNodesWithTag("essay.error").assertCountEquals(0)
    }

    // Ссылку на пул некому открыть (нет браузера): openUri бросает — экран остаётся и показывает адрес.
    @Test fun poolLinkThatCannotOpenShowsTheAddress() {
        val failing =
            object : UriHandler {
                override fun openUri(uri: String) = throw IllegalArgumentException("Can't open $uri.")
            }
        compose.setContent {
            GpTheme {
                CompositionLocalProvider(LocalUriHandler provides failing) {
                    EssayTopicsContent(
                        EssayTopicsViewModel.UiState(topics = EssayFixtures.essayTopics, loading = false),
                        EssayTopicsActions(),
                    )
                }
            }
        }
        compose.onNodeWithTag("essay.pool").performScrollTo().performClick()
        compose
            .onNodeWithTag("essay.error")
            .assertTextContains("Не\u00A0получилось открыть ссылку", substring = true)
            .assertTextContains(EssayFixtures.essayTopics.poolUrl.toString(), substring = true)
    }

    @Test fun myEssaysStates() {
        var state by mutableStateOf(EssayHomeViewModel.UiState())
        val calls = mutableListOf<String>()
        compose.setContent {
            GpTheme {
                EssayHomeContent(state, onTopics = { calls += "topics" }, onOpen = { calls += it }, onRetry = { calls += "retry" })
            }
        }
        compose.onNodeWithTag("essay.mine.loading").assertExists()
        compose.onAllNodesWithTag("essay.card.quota").assertCountEquals(0)
        compose.onNodeWithTag("essay.card").performClick()
        state = EssayHomeViewModel.UiState(EssayFixtures.list.copy(items = emptyList()), loading = false)
        compose.onNodeWithTag("essay.mine.empty").assertTextEquals("Здесь появятся ваши эссе с\u00A0оценками.")
        // Оценка ещё идёт — «оценивается» вместо полосы.
        val running = EssayFixtures.list.items[1].copy(evaluating = true)
        state = EssayHomeViewModel.UiState(EssayFixtures.list.copy(items = listOf(running)), loading = false)
        compose.onNodeWithTag("essay.mine.${running.id}").assertTextContains("оценивается", substring = true)
        // Список уже был, освежить не вышло — список остаётся, сверху строка о сбое.
        state = EssayHomeViewModel.UiState(EssayFixtures.list, loading = false, problem = EssayProblem.Failed)
        compose.onNodeWithText("Не\u00A0получилось загрузить эссе.").assertExists()
        compose.onNodeWithTag("essay.mine.${EssayFixtures.ESSAY_ID}").performClick()
        compose.onNodeWithTag("essay.mine.retry").performClick()
        assertEquals(listOf("topics", EssayFixtures.ESSAY_ID, "retry"), calls)
    }
}
