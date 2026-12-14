package dev.greprepapp.app.snapshots

import android.graphics.Bitmap
import android.view.View
import android.view.ViewGroup
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.captureScreenRoboImage
import dev.greprepapp.app.core.session.SignOutReason
import dev.greprepapp.app.feature.shell.AppTab
import dev.greprepapp.app.feature.shell.MainScaffold
import dev.greprepapp.app.feature.shell.SettingsScreen
import dev.greprepapp.app.feature.signin.SignInContent
import dev.greprepapp.app.feature.signin.SignInViewModel
import dev.greprepapp.app.testing.createAppComposeRule
import dev.greprepapp.design.GpTheme
import org.junit.Rule

/** Общее для снимков: съёмка через правило Compose, экраны входа и оболочки с готовым состоянием. */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class, com.github.takahirom.roborazzi.ExperimentalRoborazziApi::class)
abstract class SnapshotBase(
    private val theme: String,
) {
    private var capturingLarge = false

    @get:Rule val compose = createAppComposeRule()

    /**
     * Снять экран. Часы Compose стоят — крутилка загрузки и пульсация не делают кадр каждый раз другим.
     *
     * Robolectric изредка отдаёт кадр, в котором окно ещё не нарисовано (однотонный фон активности): так было
     * с экраном входа в длинной серии снимков, хотя сам экран в тех же условиях на месте (SignInLargeFontTest,
     * сценарии AppFlowTest). Такой кадр не принимается: экран собирается заново, до трёх попыток; пустой и
     * после них — тест падает, а не записывает пустой эталон.
     */
    protected fun snap(
        name: String,
        large: Boolean = false,
        systemFontScale: Float = 1f,
        beforeCapture: (() -> Unit)? = null,
        /**
         * Окно платформы поверх экрана (AlertDialog): кадр собирает Roborazzi из всех окон — по их gravity и с затемнением
         * под окном (FLAG_DIM_BEHIND), как на устройстве. Кадр правила Compose клал окно диалога в левый верхний угол без
         * затемнения. Шторки рисуют своё затемнение сами и на весь экран — им это не нужно.
         */
        dialog: Boolean = false,
        content: @Composable () -> Unit,
    ) {
        capturingLarge = large
        var attempt by mutableIntStateOf(0)
        compose.mainClock.autoAdvance = false
        compose.setContent {
            // Системный масштаб шрифта — через LocalDensity, а не RuntimeEnvironment.setFontScale: тот меняет
            // конфигурацию всего процесса и задевает следующие тесты.
            val density = LocalDensity.current
            key(attempt) {
                CompositionLocalProvider(
                    LocalDensity provides Density(density.density, systemFontScale),
                    androidx.compose.ui.platform.LocalInspectionMode provides true,
                ) {
                    // Нажатие перед кадром не должно записать временный ripple: сценарии проверяют реальное нажатие,
                    // а эталон — устойчивое состояние экрана после него.
                    if (beforeCapture != null) {
                        CompositionLocalProvider(androidx.compose.material3.LocalRippleConfiguration provides null) {
                            GpTheme(darkTheme = theme == "dark", largeText = large) { content() }
                        }
                    } else {
                        GpTheme(darkTheme = theme == "dark", largeText = large) { content() }
                    }
                }
            }
        }
        repeat(ATTEMPTS) {
            compose.mainClock.advanceTimeBy(FRAME_TIME)
            compose.waitForIdle()
            if (beforeCapture != null) {
                // ScrollTo ожидает кадры; на время действия отпускаем тестовые часы.
                compose.mainClock.autoAdvance = true
                beforeCapture()
                compose.waitForIdle()
                compose.mainClock.autoAdvance = false
                compose.mainClock.advanceTimeBy(FRAME_TIME)
                compose.waitForIdle()
            }
            redrawIfSeveralWindows()
            val frame = compose.onRoot().captureToImage().asAndroidBitmap()
            if (!frame.isSingleColor()) {
                if (dialog) {
                    captureScreenRoboImage("src/test/snapshots/$name-$theme.png")
                } else {
                    frame.captureRoboImage("src/test/snapshots/$name-$theme.png")
                }
                return
            }
            attempt++
            // Новый экран собирается на ближайшем кадре: применить его сейчас, чтобы отсчёт FRAME_TIME шёл от собранного
            // экрана, как в первой попытке (setContent собирает сразу). Иначе бесконечная анимация — крутилка «Читаем
            // эссе…» — начиналась бы на кадр позже и снималась под другим углом, чем эталон (#118: пустой первый кадр
            // бывает под нагрузкой полного прогона).
            compose.mainClock.advanceTimeByFrame()
        }
        error("$name-$theme: окно так и не нарисовалось за $ATTEMPTS попытки")
    }

    @Composable
    protected fun SignIn(
        state: SignInViewModel.UiState = SignInViewModel.UiState(),
        reason: SignOutReason? = null,
    ) = SignInContent(state, reason, showsDevelopmentSignIn = false, onProvider = {}, onDevelopment = {})

    @Composable
    protected fun Home(
        state: dev.greprepapp.app.feature.shell.ShellState = ShellFixtures.first,
        tab: AppTab = AppTab.Training,
        action: dev.greprepapp.app.feature.shell.HomeAction =
            dev.greprepapp.app.feature.shell
                .HomeAction(),
        active: dev.greprepapp.app.feature.training.ContinueTraining? = null,
    ) = MainScaffold(
        appVersion = "0.1.0 (1)",
        onSignOut = {},
        initialTab = tab,
        profile = state,
        // Вкладка «Экзамен» GRE — раздел «Эссе» (X1 без пробника); у TOEFL — заглушка, как в MainScreen.
        essays = if (state.exam == dev.greprepapp.api.models.Exam.GRE) EssayScreens.examEssays else null,
    ) {
        dev.greprepapp.app.feature.shell
            .TrainingHome(state, action, active, {}, {}, {}, {})
    }

    @Composable
    protected fun Settings() {
        if (dev.greprepapp.design.Gp.isWide) {
            MainScaffold(
                appVersion = "0.1.0 (1)",
                onSignOut = {},
                profile = ShellFixtures.first,
                theme =
                    dev.greprepapp.app.core.theme.ThemeState(
                        theme =
                            if (theme ==
                                "dark"
                            ) {
                                dev.greprepapp.app.core.theme.AppTheme.Dark
                            } else {
                                dev.greprepapp.app.core.theme.AppTheme.Light
                            },
                        restoring = false,
                        largeText = capturingLarge,
                    ),
            ) {}
        } else {
            SettingsScreen(
                appVersion = "0.1.0 (1)",
                onSignOut = {},
                onBack = {},
                profile = ShellFixtures.first,
                theme =
                    dev.greprepapp.app.core.theme.ThemeState(
                        theme =
                            if (theme ==
                                "dark"
                            ) {
                                dev.greprepapp.app.core.theme.AppTheme.Dark
                            } else {
                                dev.greprepapp.app.core.theme.AppTheme.Light
                            },
                        restoring = false,
                        largeText = capturingLarge,
                    ),
            )
        }
    }

    /**
     * Кадр из нескольких окон (шторка, диалог) Robolectric 4.17 снимает аппаратно: pixelCopy в режиме hardware,
     * настоящий HWUI. Нативные объекты прошлых экранов освобождает Cleaner после сборки мусора, когда она случится,
     * и первый такой кадр в JVM изредка выходил без содержимого окна активности — под шторкой один фон, а программная
     * отрисовка того же окна была целой. TabletSnapshotTest после снимков правки эссе падал в 6 прогонах из 15; сборка
     * мусора прямо перед кадром не помогала (падение в 1 прогоне из 5). Перед таким кадром все окна заново пишут
     * display list — 10 прогонов из 10 зелёные. Однооконные кадры этого не делают.
     */
    private fun redrawIfSeveralWindows() {
        val roots = compose.onAllNodes(isRoot()).fetchSemanticsNodes().mapNotNull { it.root as? ViewRootForTest }
        if (roots.size < 2) return
        compose.runOnIdle {
            roots.forEach { root ->
                root.invalidateDescendants()
                invalidateTree(root.view.rootView)
            }
        }
        compose.waitForIdle()
    }

    private fun invalidateTree(view: View) {
        view.invalidate()
        if (view is ViewGroup) for (index in 0 until view.childCount) invalidateTree(view.getChildAt(index))
    }

    private fun Bitmap.isSingleColor(): Boolean {
        val first = getPixel(0, 0)
        val step = SAMPLE_STEP
        for (y in 0 until height step step) {
            for (x in 0 until width step step) {
                if (getPixel(x, y) != first) return false
            }
        }
        return true
    }

    protected companion object {
        const val FRAME_TIME = 300L
        const val ATTEMPTS = 3
        const val SAMPLE_STEP = 16
    }
}
