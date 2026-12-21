package dev.greprepapp.app.feature.progress

import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.RobolectricDeviceQualifiers
import dev.greprepapp.api.models.ActiveExam
import dev.greprepapp.app.feature.shell.AppTab
import dev.greprepapp.app.feature.shell.MainScaffold
import dev.greprepapp.app.feature.shell.ProgressScreens
import dev.greprepapp.app.snapshots.ShellFixtures
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Вложенные экраны «Прогресса» живут во вкладке, пока экзамен тот же: другой экзамен — другой прогресс. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "ru-" + RobolectricDeviceQualifiers.MediumPhone)
class ProgressNavigationTest {
    @get:Rule val compose = createAppComposeRule()

    @Test
    fun anotherExamTakesFullHistoryAndTheHistoryTrainingOffTheTab() {
        var profile by mutableStateOf(ShellFixtures.history)
        val screens =
            ProgressScreens(
                tab = { navigation ->
                    TextButton(onClick = navigation.onHistory, modifier = Modifier.testTag("open.history")) { Text("История") }
                },
                history = { _, _ -> Text("Вся история", modifier = Modifier.testTag("stub.history")) },
                training = { _, _ -> },
                openSession = {},
                openBuilder = {},
            )
        compose.setContent {
            GpTheme(darkTheme = false) {
                MainScaffold(
                    appVersion = "0.1.0 (1)",
                    onSignOut = {},
                    initialTab = AppTab.Progress,
                    profile = profile,
                    progress = screens,
                ) {}
            }
        }
        compose.onNodeWithTag("open.history").performClick()
        compose.onNodeWithTag("stub.history").assertExists()
        // Тот же экзамен (обновился профиль) — экран остаётся.
        profile = profile.copy(loading = true)
        compose.waitForIdle()
        compose.onNodeWithTag("stub.history").assertExists()
        profile = profile.copy(user = profile.user!!.copy(activeExam = ActiveExam.TOEFL))
        compose.waitForIdle()
        compose.onNodeWithTag("stub.history").assertDoesNotExist()
        compose.onNodeWithTag("open.history").assertExists()
    }
}
