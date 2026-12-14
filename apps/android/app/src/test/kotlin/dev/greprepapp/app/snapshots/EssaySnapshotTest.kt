package dev.greprepapp.app.snapshots

import androidx.compose.runtime.Composable
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollToNode
import com.github.takahirom.roborazzi.RobolectricDeviceQualifiers
import dev.greprepapp.app.feature.essay.EssayActions
import dev.greprepapp.app.feature.essay.EssayContent
import dev.greprepapp.app.feature.essay.EssayHomeContent
import dev.greprepapp.app.feature.essay.EssayHomeViewModel
import dev.greprepapp.app.feature.essay.EssayProblem
import dev.greprepapp.app.feature.essay.EssayTexts
import dev.greprepapp.app.feature.essay.EssayTopicsActions
import dev.greprepapp.app.feature.essay.EssayTopicsContent
import dev.greprepapp.app.feature.essay.EssayTopicsViewModel
import dev.greprepapp.app.feature.essay.EssayViewModel.Content
import dev.greprepapp.app.feature.essay.EssayViewModel.Deletion
import dev.greprepapp.app.feature.essay.EssayViewModel.Stage
import dev.greprepapp.app.feature.essay.EssayViewModel.Timer
import dev.greprepapp.app.feature.essay.EssayViewModel.UiState
import dev.greprepapp.app.feature.essay.countWords
import dev.greprepapp.app.feature.shell.ExamEssays
import dev.greprepapp.app.testing.EssayFixtures
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Duration

/** Готовые состояния эссе (X8–X10, вариант Б) и раздела «Эссе» во вкладке «Экзамен». */
object EssayScreens {
    val home = EssayHomeViewModel.UiState(list = EssayFixtures.list, loading = false)

    /** Вкладка «Экзамен» GRE в снимках оболочки: раздел «Эссе» вместо заглушки. */
    val examEssays =
        ExamEssays(
            home = { onTopics -> EssayHomeContent(home, onTopics, {}, {}) },
            topics = { _, _ -> Topics() },
            open = {},
        )

    val topics = EssayTopicsViewModel.UiState(topics = EssayFixtures.essayTopics, loading = false)

    private val draft = EssayFixtures.paragraphs.take(2).joinToString("\n\n")
    private val writingEssay = EssayFixtures.writing.copy(body = draft, evaluation = null)

    val writing = UiState(content = Content.Writing(writingEssay), quota = EssayFixtures.quota)
    val writingTexts = EssayTexts(body = draft, words = countWords(draft))
    val writingTimer = Timer(Duration.ofSeconds(17 * 60 + 41))

    /** Время вышло, оценка сейчас недоступна: текст отказа над кнопкой. */
    val writingRefused = writing.copy(problem = EssayProblem.ScoringUnavailable)

    val waiting = writing.copy(evaluating = true)

    private val scored = Content.Scored(EssayFixtures.rewritten, EssayFixtures.evaluation)
    val score = UiState(content = scored, quota = EssayFixtures.quota.copy(used = 4, remaining = 16))
    val edit = score.copy(stage = Stage.Edit(3))
    val editTexts = EssayTexts(editText = EssayFixtures.REWRITTEN_PARAGRAPH, canCheck = true)
    val result = score.copy(stage = Stage.Result(EssayFixtures.rewrite.id), quota = EssayFixtures.quota.copy(used = 5, remaining = 15))

    /** «Удалить эссе?» над письмом (#78): текст без оценки. */
    val writingDelete = writing.copy(deletion = Deletion(asking = true))

    /** «Удалить эссе?» над оценкой: оценка не вернётся; удалить не вышло без сети — причина над кнопками. */
    val scoreDeleteOffline = score.copy(deletion = Deletion(asking = true, problem = EssayProblem.Offline))

    /** Удаление в пути: индикатор на месте «Удалить», кнопки окна заняты. */
    val writingDeleteBusy = writing.copy(deletion = Deletion(asking = true, busy = true))

    /** Пустой черновик удаляется без окна: индикатор на месте корзины. */
    val emptyDeleting =
        UiState(
            content = Content.Writing(writingEssay.copy(body = "", words = 0)),
            quota = EssayFixtures.quota,
            deletion = Deletion(busy = true),
        )

    @Composable
    fun Topics(state: EssayTopicsViewModel.UiState = topics) = EssayTopicsContent(state, EssayTopicsActions())

    @Composable
    fun Essay(
        state: UiState,
        texts: EssayTexts = EssayTexts(),
        timer: Timer? = null,
    ) = EssayContent(state, texts, timer, EssayActions())

    /** Прокрутить оценку к тексту ученика с пометками советов. */
    fun scrollToText(compose: ComposeContentTestRule) {
        compose.onNodeWithTag("essay.result.scroll").performScrollToNode(hasTestTag("essay.paragraph.3"))
    }
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "ru-" + RobolectricDeviceQualifiers.MediumPhone)
class EssaySnapshotTest(
    theme: String,
    private val large: Boolean,
) : SnapshotBase(theme) {
    private val suffix get() = if (large) "-large" else ""

    @Test fun topics() = snap("essay-x8$suffix", large = large) { EssayScreens.Topics() }

    @Test fun writing() =
        snap("essay-x9$suffix", large = large) {
            EssayScreens.Essay(EssayScreens.writing, EssayScreens.writingTexts, EssayScreens.writingTimer)
        }

    @Test fun writingTimeUpAndRefused() =
        snap("essay-x9-refused$suffix", large = large) {
            EssayScreens.Essay(EssayScreens.writingRefused, EssayScreens.writingTexts, Timer(Duration.ZERO))
        }

    @Test fun waiting() = snap("essay-x9-waiting$suffix", large = large) { EssayScreens.Essay(EssayScreens.waiting) }

    @Test fun score() = snap("essay-x10-score$suffix", large = large) { EssayScreens.Essay(EssayScreens.score) }

    @Test fun scoreText() =
        snap("essay-x10-score-text$suffix", large = large, beforeCapture = { EssayScreens.scrollToText(compose) }) {
            EssayScreens.Essay(EssayScreens.score)
        }

    @Test fun edit() = snap("essay-x10-edit$suffix", large = large) { EssayScreens.Essay(EssayScreens.edit, EssayScreens.editTexts) }

    @Test fun result() = snap("essay-x10-result$suffix", large = large) { EssayScreens.Essay(EssayScreens.result) }

    @Test fun writingDelete() =
        snap("essay-x9-delete$suffix", large = large, dialog = true) {
            EssayScreens.Essay(EssayScreens.writingDelete, EssayScreens.writingTexts, EssayScreens.writingTimer)
        }

    @Test fun scoreDeleteOffline() =
        snap("essay-x10-delete-offline$suffix", large = large, dialog = true) {
            EssayScreens.Essay(EssayScreens.scoreDeleteOffline)
        }

    @Test fun writingDeleteBusy() =
        snap("essay-x9-delete-busy$suffix", large = large, dialog = true) {
            EssayScreens.Essay(EssayScreens.writingDeleteBusy, EssayScreens.writingTexts, EssayScreens.writingTimer)
        }

    @Test fun emptyDraftDeleting() =
        snap("essay-x9-deleting$suffix", large = large) {
            EssayScreens.Essay(EssayScreens.emptyDeleting, timer = EssayScreens.writingTimer)
        }

    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}-large={1}")
        fun themes() =
            listOf(arrayOf<Any>("light", false), arrayOf<Any>("dark", false), arrayOf<Any>("light", true), arrayOf<Any>("dark", true))
    }
}

/** Планшет — отдельным классом (TabletSnapshotTest): «рукопись с полями» — советы слева, текст справа. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "ru-" + RobolectricDeviceQualifiers.MediumTablet)
class EssayTabletSnapshotTest(
    theme: String,
) : SnapshotBase(theme) {
    @Test fun topics() = snap("tablet-essay-x8", large = false) { EssayScreens.Topics() }

    @Test fun writing() =
        snap("tablet-essay-x9", large = false) {
            EssayScreens.Essay(EssayScreens.writing, EssayScreens.writingTexts, EssayScreens.writingTimer)
        }

    @Test fun score() = snap("tablet-essay-x10-score", large = false) { EssayScreens.Essay(EssayScreens.score) }

    @Test fun scoreLarge() = snap("tablet-essay-x10-score-large", large = true) { EssayScreens.Essay(EssayScreens.score) }

    @Test fun edit() = snap("tablet-essay-x10-edit", large = false) { EssayScreens.Essay(EssayScreens.edit, EssayScreens.editTexts) }

    @Test fun result() = snap("tablet-essay-x10-result", large = false) { EssayScreens.Essay(EssayScreens.result) }

    @Test fun scoreDeleteOffline() =
        snap("tablet-essay-x10-delete-offline", large = false, dialog = true) {
            EssayScreens.Essay(EssayScreens.scoreDeleteOffline)
        }

    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun themes() = listOf(arrayOf("light"), arrayOf("dark"))
    }
}
