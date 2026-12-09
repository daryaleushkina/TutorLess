package dev.greprepapp.app.feature.theory

import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Context
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.test.core.app.ApplicationProvider
import dev.greprepapp.app.feature.theory.TheoryViewModel.Content
import dev.greprepapp.app.feature.theory.TheoryViewModel.UiState
import dev.greprepapp.app.feature.training.isComplete
import dev.greprepapp.app.testing.TheoryFixtures
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Вердикт мини-проверки — диктору (как фокус на вердикте у веба): «Проверить» исчезает, и фокус переходит на вердикт —
 * Compose шлёт TYPE_VIEW_FOCUSED, по нему TalkBack ставит свой фокус и читает вердикт. Вердикт к тому же внутри живой
 * области, которая стоит и до проверки: появившийся в ней текст объявляется, а живая область, появившаяся вместе с
 * текстом, — нет. Настоящий TalkBack здесь не запустить: это сторона Compose, которую TalkBack слушает.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-w411dp-h914dp-420dpi")
class TheoryCheckAccessibilityTest {
    @get:Rule val compose = createAppComposeRule()

    private val check = TheoryFixtures.contrastCheck

    private fun inCheck(tag: String) = hasTestTag(tag) and hasAnyAncestor(hasTestTag("theory.check.${check.id}"))

    @Test fun afterCheckTheVerdictTakesFocusInsideAStandingLiveRegion() {
        val manager = ApplicationProvider.getApplicationContext<Context>().getSystemService(AccessibilityManager::class.java)
        shadowOf(manager).apply {
            setEnabled(true)
            setTouchExplorationEnabled(true)
            setEnabledAccessibilityServiceList(listOf(AccessibilityServiceInfo()))
        }
        compose.setContent {
            var state by remember { mutableStateOf(UiState(Content.Ready(TheoryFixtures.contrast))) }
            GpTheme {
                TheoryContent(
                    state,
                    TheoryActions(
                        onEdit = { _, edit ->
                            val current = state.check(check)
                            state =
                                state.copy(checks = state.checks + (check.id to current.copy(response = edit(current.response).response)))
                        },
                        onCheck = {
                            val current = state.check(check)
                            if (current.response.isComplete(check)) {
                                state = state.copy(checks = state.checks + (check.id to current.copy(revealed = true)))
                            }
                        },
                    ),
                )
            }
        }
        compose.onNodeWithTag("theory").performScrollToNode(hasTestTag("theory.check.${check.id}"))
        compose.onNode(inCheck("option.B")).performScrollTo().performClick()
        // Живая область вердикта стоит и до проверки — пустая.
        val region = compose.onNode(inCheck("theory.check.verdictRegion"), useUnmergedTree = true).fetchSemanticsNode()
        assertEquals(LiveRegionMode.Polite, region.config[SemanticsProperties.LiveRegion])
        assertTrue(region.children.isEmpty())
        val sentBefore = shadowOf(manager).sentAccessibilityEvents.size
        compose.onNode(inCheck("theory.check.submit")).performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNode(inCheck("theory.check.verdict")).assertIsFocused()
        val focused =
            shadowOf(manager)
                .sentAccessibilityEvents
                .drop(sentBefore)
                .filter { it.eventType == AccessibilityEvent.TYPE_VIEW_FOCUSED }
        assertEquals(1, focused.size)
    }
}
