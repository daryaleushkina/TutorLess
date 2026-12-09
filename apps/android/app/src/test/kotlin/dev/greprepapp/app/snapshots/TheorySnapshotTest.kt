package dev.greprepapp.app.snapshots

import androidx.compose.runtime.Composable
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import com.github.takahirom.roborazzi.RobolectricDeviceQualifiers
import dev.greprepapp.api.models.GivenAnswer
import dev.greprepapp.api.models.LocalizedText
import dev.greprepapp.api.models.NumericAnswer
import dev.greprepapp.api.models.TheoryBlock
import dev.greprepapp.api.models.TheorySection
import dev.greprepapp.api.models.TrainingFinish
import dev.greprepapp.app.feature.theory.TheoryActions
import dev.greprepapp.app.feature.theory.TheoryContent
import dev.greprepapp.app.feature.theory.TheoryKind
import dev.greprepapp.app.feature.theory.TheoryLinks
import dev.greprepapp.app.feature.theory.TheoryViewModel.Check
import dev.greprepapp.app.feature.theory.TheoryViewModel.Content
import dev.greprepapp.app.feature.theory.TheoryViewModel.UiState
import dev.greprepapp.app.feature.training.Response
import dev.greprepapp.app.feature.training.ReviewItemContent
import dev.greprepapp.app.feature.training.ReviewViewModel
import dev.greprepapp.app.feature.training.SessionActions
import dev.greprepapp.app.feature.training.SessionContent
import dev.greprepapp.app.feature.training.SessionViewModel
import dev.greprepapp.app.feature.training.TrainingProblem
import dev.greprepapp.app.feature.training.TrainingRules
import dev.greprepapp.app.testing.Fixtures
import dev.greprepapp.app.testing.TheoryFixtures
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Готовые состояния теории (макет R18) и ссылок на неё из разбора (R4) и итога (R15). */
object TheoryScreens {
    val verbal = UiState(Content.Ready(TheoryFixtures.contrast))

    /** Мини-проверка: неверно, раскрыт «Почему не …?». */
    val verbalChecked =
        verbal.copy(
            checks = mapOf(TheoryFixtures.contrastCheck.id to Check(Response.Options(listOf("A")), revealed = true, whyNotOpen = true)),
        )

    val quant =
        UiState(
            Content.Ready(TheoryFixtures.geometry),
            checks =
                mapOf(
                    TheoryFixtures.comparisonCheck.id to Check(Response.Options(listOf("A")), revealed = true),
                    TheoryFixtures.fractionCheck.id to Check(Response.Numeric(NumericAnswer(numerator = "50", denominator = "56"))),
                ),
        )

    /** Схема со всеми классами и преобразованиями и схема, которая не разобралась (вместо неё — описание). */
    val diagrams =
        UiState(
            Content.Ready(
                TheoryFixtures.geometry.copy(
                    sections =
                        listOf(
                            TheorySection(
                                id = "diagrams",
                                title = LocalizedText("Схемы", "Diagrams"),
                                blocks =
                                    listOf(
                                        TheoryBlock(
                                            TheoryKind.DIAGRAM,
                                            svg = TheoryFixtures.RICH_DIAGRAM,
                                            alt =
                                                LocalizedText(
                                                    "Два пересекающихся круга и числовая прямая.",
                                                    "Two circles and a number line.",
                                                ),
                                        ),
                                        TheoryBlock(
                                            TheoryKind.DIAGRAM,
                                            svg = "<svg viewBox=\"0 0 10 10\"><line></svg>",
                                            alt =
                                                LocalizedText(
                                                    "Схема не нарисовалась — вот её описание.",
                                                    "The diagram is described instead.",
                                                ),
                                            caption = LocalizedText("Подпись остаётся.", "The caption stays."),
                                        ),
                                    ),
                            ),
                        ),
                ),
            ),
        )

    val offlineCopy = UiState(Content.Ready(TheoryFixtures.contrast, offline = true), english = true)

    val offline = UiState(Content.Unavailable(TrainingProblem.Offline))

    val failed = UiState(Content.Unavailable(TrainingProblem.Failed))

    @Composable
    fun Theory(state: UiState) = TheoryContent(state, TheoryActions())

    fun openDiagram(compose: androidx.compose.ui.test.junit4.ComposeContentTestRule) {
        compose.onNodeWithTag("theory").performScrollToNode(hasTestTag("theory.diagram.open"))
        compose.onNodeWithTag("theory.diagram.open").performClick()
        compose.waitUntil(SHEET_TIMEOUT) { compose.onAllNodes(hasTestTag("theory.viewer.stage")).fetchSemanticsNodes().isNotEmpty() }
    }

    private const val SHEET_TIMEOUT = 5_000L

    private val links = TheoryLinks()

    private fun answer(
        position: Int,
        vararg ids: String,
    ) = GivenAnswer(position, ids.toList(), false, false, "2026-10-06T09:02:00Z", 30_000)

    private val withTheory = Fixtures.tc1.copy(hasTheory = true, theoryMinutes = 2)

    private val training =
        TrainingScreens.stored(
            withTheory,
            Fixtures.se,
            Fixtures.tc3.copy(hasTheory = false),
            answers = listOf(answer(0, "C"), answer(1, "A", "B"), answer(2, "B", "D", "G")),
            finish = TrainingFinish("2026-10-06T09:06:00Z", false),
        )

    /** Разбор с «Тема: … · теория 2 мин» (R4). */
    @Composable
    fun ReviewItem() =
        ReviewItemContent(
            ReviewViewModel.UiState.Ready(training, TrainingRules.result(training)),
            position = 0,
            onBack = {},
            onReport = {},
            theory = links,
        )

    /** «Что повторить»: тема со статьёй ведёт на теорию, тема без статьи — как раньше (R15). */
    @Composable
    fun Summary() =
        SessionContent(
            SessionViewModel.UiState.Active(SessionViewModel.Screen(training, 0, Response.Options(), null, false, null, false)),
            SessionViewModel.RepeatState(),
            SessionActions(),
            theory = links,
        )
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "ru-" + RobolectricDeviceQualifiers.MediumPhone)
class TheorySnapshotTest(
    theme: String,
    private val large: Boolean,
) : SnapshotBase(theme) {
    private val suffix get() = if (large) "-large" else ""

    private fun scrollTo(tag: String) = compose.onNodeWithTag("theory").performScrollToNode(hasTestTag(tag))

    @Test fun article() = snap("theory-r18$suffix", large = large) { TheoryScreens.Theory(TheoryScreens.verbal) }

    @Test fun articleCheck() =
        snap("theory-r18-check$suffix", large = large, beforeCapture = { scrollTo("theory.check.${TheoryFixtures.contrastCheck.id}") }) {
            TheoryScreens.Theory(TheoryScreens.verbalChecked)
        }

    @Test fun quant() = snap("theory-r18-quant$suffix", large = large) { TheoryScreens.Theory(TheoryScreens.quant) }

    @Test fun quantTable() =
        snap("theory-r18-quant-table$suffix", large = large, beforeCapture = { scrollTo("theory.table.folded") }) {
            TheoryScreens.Theory(TheoryScreens.quant)
        }

    @Test fun quantChecks() =
        snap(
            "theory-r18-quant-check$suffix",
            large = large,
            beforeCapture = { scrollTo("theory.check.${TheoryFixtures.fractionCheck.id}") },
        ) {
            TheoryScreens.Theory(TheoryScreens.quant)
        }

    @Test fun diagrams() = snap("theory-r18-diagrams$suffix", large = large) { TheoryScreens.Theory(TheoryScreens.diagrams) }

    /** Схема во весь экран (лист): нажатие на значок в углу карточки. */
    @Test fun diagramViewer() =
        snap("theory-r18-diagram-viewer$suffix", large = large, beforeCapture = { TheoryScreens.openDiagram(compose) }) {
            TheoryScreens.Theory(TheoryScreens.quant)
        }

    @Test fun offlineCopy() = snap("theory-r18-offline-copy$suffix", large = large) { TheoryScreens.Theory(TheoryScreens.offlineCopy) }

    @Test fun offline() = snap("theory-r18-offline$suffix", large = large) { TheoryScreens.Theory(TheoryScreens.offline) }

    @Test fun failed() = snap("theory-r18-failed$suffix", large = large) { TheoryScreens.Theory(TheoryScreens.failed) }

    @Test fun reviewLink() = snap("theory-r4-link$suffix", large = large) { TheoryScreens.ReviewItem() }

    @Test fun summaryLink() = snap("theory-r15-link$suffix", large = large) { TheoryScreens.Summary() }

    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}-large={1}")
        fun themes() =
            listOf(arrayOf<Any>("light", false), arrayOf<Any>("dark", false), arrayOf<Any>("light", true), arrayOf<Any>("dark", true))
    }
}

/** Планшет — отдельным классом (TabletSnapshotTest): колонка статьи не шире 720 и по центру. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "ru-" + RobolectricDeviceQualifiers.MediumTablet)
class TheoryTabletSnapshotTest(
    theme: String,
) : SnapshotBase(theme) {
    @Test fun article() = snap("tablet-theory-r18", large = false) { TheoryScreens.Theory(TheoryScreens.verbal) }

    @Test fun quant() = snap("tablet-theory-r18-quant", large = false) { TheoryScreens.Theory(TheoryScreens.quant) }

    @Test fun quantLarge() = snap("tablet-theory-r18-quant-large", large = true) { TheoryScreens.Theory(TheoryScreens.quant) }

    @Test fun diagramViewer() =
        snap("tablet-theory-r18-diagram-viewer", large = false, beforeCapture = { TheoryScreens.openDiagram(compose) }) {
            TheoryScreens.Theory(TheoryScreens.quant)
        }

    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun themes() = listOf(arrayOf("light"), arrayOf("dark"))
    }
}
