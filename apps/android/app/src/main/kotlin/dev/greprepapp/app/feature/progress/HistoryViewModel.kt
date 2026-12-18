package dev.greprepapp.app.feature.progress

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.greprepapp.api.models.Exam
import dev.greprepapp.api.models.Section
import dev.greprepapp.api.models.TrainingHistoryItem
import dev.greprepapp.app.core.NetworkStatus
import dev.greprepapp.app.feature.shell.ShellRepository
import dev.greprepapp.app.feature.training.TrainingProblem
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
    ) : ViewModel() {
        data class UiState(
            val exam: Exam? = null,
            val section: Section? = null,
            /** Разделы фильтра — где есть задания (каталог тренировок главной). */
            val filters: List<Section> = emptyList(),
            /** Загруженные страницы; null — первой ещё нет. */
            val items: List<TrainingHistoryItem>? = null,
            val next: String? = null,
            /** Список показан от прежнего фильтра, пока грузится новый: кнопки «ещё» нет, экран занят. */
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
        private var away = false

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
                    mutableState.value = initial(exam, mutableState.value.section).copy(filters = filters(mutableState.value.section))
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
                    if (s.problem == TrainingProblem.Offline) load()
                }
            }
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

        /** Первая страница выбранного раздела заново: при входе, возврате на экран, смене фильтра и повторе. */
        fun load() {
            val exam = mutableState.value.exam ?: return
            val section = mutableState.value.section
            loading?.cancel()
            val zone = ZoneId.systemDefault()
            mutableState.update {
                it.copy(loading = true, loadingMore = false, moreProblem = null, today = LocalDate.now(clock.withZone(zone)), zone = zone)
            }
            loading =
                viewModelScope.launch {
                    val result = repository.history(exam, section, PAGE, cursor = null)
                    mutableState.update {
                        when (result) {
                            is ProgressResult.Ok -> {
                                it.copy(
                                    items = result.value.items,
                                    next = result.value.next,
                                    placeholder = false,
                                    loading = false,
                                    problem = null,
                                    retrying = false,
                                )
                            }

                            // Список прежнего фильтра под новой кнопкой обманывал бы: без него — «Нет сети» или отказ.
                            is ProgressResult.Failed -> {
                                it.copy(
                                    items = if (it.placeholder) null else it.items,
                                    next = if (it.placeholder) null else it.next,
                                    placeholder = false,
                                    loading = false,
                                    problem = result.problem,
                                    retrying = false,
                                )
                            }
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
         * веба); без сети новый не придёт — тогда строк прежнего фильтра нет, а есть «Нет сети».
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
            loading =
                viewModelScope.launch {
                    val result = repository.history(exam, s.section, PAGE, cursor)
                    mutableState.update {
                        when (result) {
                            is ProgressResult.Ok -> {
                                it.copy(
                                    items = it.items.orEmpty() + result.value.items,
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

        fun shown() {
            if (away) load()
            away = false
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
