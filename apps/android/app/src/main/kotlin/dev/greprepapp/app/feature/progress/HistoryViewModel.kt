package dev.greprepapp.app.feature.progress

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.greprepapp.api.models.Exam
import dev.greprepapp.api.models.Section
import dev.greprepapp.api.models.TrainingHistoryItem
import dev.greprepapp.app.core.AppForeground
import dev.greprepapp.app.core.NetworkStatus
import dev.greprepapp.app.feature.shell.ShellRepository
import dev.greprepapp.app.feature.training.TrainingProblem
import dev.greprepapp.app.feature.training.TrainingRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Clock
import java.time.LocalDate
import java.time.ZoneId
import javax.inject.Inject

/**
 * «Вся история» (G7): все тренировки активного экзамена по дням, новые сверху, с фильтром по разделу. Старые
 * догружаются кнопкой «Показать ещё» по 20 (решение Даши 05.12.2026, для Android — 18.12.2026): лента без конца прятала
 * бы конец списка, а кнопка оставляет его видимым и управляемым. Раздел фильтра живёт в SavedStateHandle.
 *
 * Обновление (возврат на экран, ответы дошли до сервера, приложение из фона) перезапрашивает все уже загруженные
 * страницы по порядку, как TanStack Query у веба: догруженное не пропадает, тренировка, из которой вернулись, на месте.
 */
@HiltViewModel
class HistoryViewModel
    @Inject
    constructor(
        private val repository: ProgressRepository,
        private val shell: ShellRepository,
        private val clock: Clock,
        private val savedState: SavedStateHandle,
        private val network: NetworkStatus,
        trainings: TrainingRepository,
        foreground: AppForeground,
    ) : ViewModel() {
        data class UiState(
            val exam: Exam? = null,
            val section: Section? = null,
            /** Разделы фильтра — где есть задания (каталог тренировок главной). */
            val filters: List<Section> = emptyList(),
            /** Загруженные страницы; null — первой ещё нет. */
            val items: List<TrainingHistoryItem>? = null,
            /** Сколько страниц загружено: столько же перезапрашивает обновление. */
            val pages: Int = 0,
            val next: String? = null,
            /** Список показан от прежнего фильтра, пока грузится новый: строки не открываются, экран занят. */
            val placeholder: Boolean = false,
            val loading: Boolean = true,
            val problem: TrainingProblem? = null,
            val retrying: Boolean = false,
            val loadingMore: Boolean = false,
            val moreProblem: TrainingProblem? = null,
            val today: LocalDate,
            val zone: ZoneId,
        )

        private val mutableState = MutableStateFlow(initial(null, savedState.get<String>(SECTION)?.let(Section::decode)))
        val state: StateFlow<UiState> = mutableState.asStateFlow()
        private var loading: Job? = null

        /** «Показать ещё» — своё задание: повтор первой страницы не ждёт его и не глотается им. */
        private var more: Job? = null
        private var away = false

        /** Пока экран скрыт, ответы дошли до сервера или приложение вернулось из фона — обновить при возвращении. */
        private var stale = false

        private fun initial(
            exam: Exam?,
            section: Section?,
        ): UiState {
            val zone = ZoneId.systemDefault()
            return UiState(exam = exam, section = section, today = LocalDate.now(clock.withZone(zone)), zone = zone)
        }

        init {
            viewModelScope.launch {
                shell.state.map { it.exam }.distinctUntilChanged().collect { exam ->
                    loading?.cancel()
                    more?.cancel()
                    // Другой экзамен — другие разделы: фильтр прежнего экзамена не переносится.
                    val previous = mutableState.value.exam
                    val section = if (previous != null && previous != exam) null else mutableState.value.section
                    if (section == null) savedState[SECTION] = null
                    mutableState.value = initial(exam, section).copy(filters = filters(section))
                    load()
                }
            }
            viewModelScope.launch {
                shell.state.map { it.options }.distinctUntilChanged().collect {
                    mutableState.update { it.copy(filters = filters(it.section)) }
                }
            }
            viewModelScope.launch {
                network.isOnline.filter { it }.collect {
                    val s = mutableState.value
                    when {
                        s.problem == TrainingProblem.Offline -> load()

                        // Обещание «более ранние загрузятся, когда она появится» — догрузка сама.
                        s.moreProblem == TrainingProblem.Offline -> loadMore()
                    }
                }
            }
            // Скрытый экран (тренировка поверх него) после каждого ответа только помечается: обновится при возвращении.
            viewModelScope.launch { trainings.serverChanges.collect { if (away) stale = true else load() } }
            viewModelScope.launch { foreground.events.collect { if (away) stale = true else load() } }
        }

        private fun filters(section: Section?): List<Section> {
            val options = shell.state.value.options
            val sections =
                options
                    ?.types
                    ?.filter { type -> type.topics.any { it.available.easy + it.available.medium + it.available.hard > 0 } }
                    ?.map { it.section }
                    .orEmpty()
            return ProgressRules.historyFilters(sections, section)
        }

        /**
         * Загруженный диапазон выбранного раздела заново — столько страниц, сколько уже было (не меньше одной): при входе,
         * возврате на экран, смене фильтра и повторе. Список заменяется, когда пришли все; отказ оставляет прежний.
         */
        fun load() {
            val exam = mutableState.value.exam ?: return
            val section = mutableState.value.section
            val pages = mutableState.value.pages.coerceAtLeast(1)
            loading?.cancel()
            // Обновление заменяет весь загруженный диапазон — догрузка поверх прежнего списка больше не нужна.
            more?.cancel()
            val zone = ZoneId.systemDefault()
            mutableState.update {
                it.copy(loading = true, loadingMore = false, moreProblem = null, today = LocalDate.now(clock.withZone(zone)), zone = zone)
            }
            loading =
                viewModelScope.launch {
                    val items = mutableListOf<TrainingHistoryItem>()
                    var cursor: String? = null
                    var loaded = 0
                    var problem: TrainingProblem? = null
                    while (loaded < pages) {
                        when (val result = repository.history(exam, section, PAGE, cursor)) {
                            is ProgressResult.Ok -> {
                                items += result.value.items
                                cursor = result.value.next
                                loaded++
                            }

                            is ProgressResult.Failed -> {
                                problem = result.problem
                                break
                            }
                        }
                        if (cursor == null) break
                    }
                    mutableState.update {
                        if (problem == null) {
                            it.copy(
                                items = items,
                                pages = loaded,
                                next = cursor,
                                placeholder = false,
                                loading = false,
                                problem = null,
                                retrying = false,
                            )
                        } else {
                            // Список прежнего фильтра под новой кнопкой обманывал бы: без него — «Нет сети» или отказ.
                            it.copy(
                                items = if (it.placeholder) null else it.items,
                                next = if (it.placeholder) null else it.next,
                                pages = if (it.placeholder) 0 else it.pages,
                                placeholder = false,
                                loading = false,
                                problem = problem,
                                retrying = false,
                            )
                        }
                    }
                }
        }

        fun retry() {
            if (loading?.isActive == true) return
            mutableState.update { it.copy(retrying = true) }
            load()
        }

        /**
         * Фильтр «Все · Verbal · Quant». Прежний список остаётся под «занято», пока грузится новый (как keepPreviousData у
         * веба); без сети новый не придёт — тогда строк прежнего фильтра нет, а есть «Нет сети». Новый фильтр — с первой
         * страницы.
         */
        fun select(section: Section?) {
            val s = mutableState.value
            if (section == s.section) return
            savedState[SECTION] = section?.value
            val online = network.isOnline.value
            mutableState.update {
                it.copy(
                    section = section,
                    filters = filters(section),
                    items = if (online) it.items else null,
                    placeholder = online && it.items != null,
                    pages = 0,
                    next = null,
                    problem = null,
                )
            }
            load()
        }

        /** «Показать ещё»: загруженное остаётся на экране; отказ — строка над кнопкой, кнопка повторяет. */
        fun loadMore() {
            val s = mutableState.value
            val exam = s.exam ?: return
            val cursor = s.next ?: return
            if (s.loadingMore || s.loading || s.placeholder) return
            mutableState.update { it.copy(loadingMore = true, moreProblem = null) }
            more =
                viewModelScope.launch {
                    val result = repository.history(exam, s.section, PAGE, cursor)
                    mutableState.update {
                        when (result) {
                            is ProgressResult.Ok -> {
                                it.copy(
                                    items = it.items.orEmpty() + result.value.items,
                                    pages = it.pages + 1,
                                    next = result.value.next,
                                    loadingMore = false,
                                )
                            }

                            is ProgressResult.Failed -> {
                                it.copy(loadingMore = false, moreProblem = result.problem)
                            }
                        }
                    }
                }
        }

        /** Местная полночь при открытом экране: «Сегодня» и «Вчера» — уже про другие дни; сеть не нужна. */
        fun dayChanged() {
            val zone = ZoneId.systemDefault()
            mutableState.update { it.copy(today = LocalDate.now(clock.withZone(zone)), zone = zone) }
        }

        fun shown() {
            if (away || stale) load()
            away = false
            stale = false
        }

        fun left() {
            away = true
        }

        companion object {
            /** Страница «Показать ещё» (решение Даши 05.12.2026). */
            const val PAGE = 20
            private const val SECTION = "progress.history.section"
        }
    }
