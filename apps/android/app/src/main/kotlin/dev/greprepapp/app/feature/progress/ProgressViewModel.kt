package dev.greprepapp.app.feature.progress

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.greprepapp.api.models.Exam
import dev.greprepapp.api.models.Progress
import dev.greprepapp.api.models.ProgressCalendar
import dev.greprepapp.api.models.TrainingHistoryItem
import dev.greprepapp.app.core.AppForeground
import dev.greprepapp.app.core.NetworkStatus
import dev.greprepapp.app.feature.shell.ShellRepository
import dev.greprepapp.app.feature.training.TrainingProblem
import dev.greprepapp.app.feature.training.TrainingRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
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
import java.time.YearMonth
import java.time.ZoneId
import javax.inject.Inject

/**
 * «Прогресс» (G1 в стиле B): насколько человек готов (точность Verbal и Quant и её ход), где проседает (с
 * «Потренировать») и занимается ли регулярно (календарь, короткая история). Три запроса идут вместе; свежие данные — при
 * каждом возвращении на вкладку (shown), как у веба: после тренировки цифры уже другие. Уже показанное сбой не убирает —
 * сверху только тихая строка; отказ без данных держится до ответа повтора (#110), кнопка в это время «Загружаем…».
 */
@HiltViewModel
class ProgressViewModel
    @Inject
    constructor(
        private val repository: ProgressRepository,
        private val shell: ShellRepository,
        private val clock: Clock,
        network: NetworkStatus,
        trainings: TrainingRepository,
        foreground: AppForeground,
    ) : ViewModel() {
        /** Календарь пролистанного месяца (не текущего): грузится по стрелке. */
        data class Month(
            val month: YearMonth,
            val calendar: ProgressCalendar? = null,
            val problem: TrainingProblem? = null,
            val retrying: Boolean = false,
        )

        data class UiState(
            val exam: Exam? = null,
            val today: LocalDate,
            val zone: ZoneId,
            val progress: Progress? = null,
            val calendar: ProgressCalendar? = null,
            val history: List<TrainingHistoryItem>? = null,
            val loading: Boolean = true,
            val problem: TrainingProblem? = null,
            val retrying: Boolean = false,
            /** Пролистанный месяц; null — текущий (calendar). */
            val month: Month? = null,
            /** Месяц сменили стрелкой: диктор слышит новый месяц одной фразой (первый показ — нет). */
            val moved: Boolean = false,
        ) {
            /** Ответов ещё нет (G6): заголовок и одна строка. */
            val empty: Boolean get() = progress != null && ProgressRules.answeredSections(progress.sections).isEmpty()

            /**
             * Точность и история пришли — экран показывается; календарь, которого нет (новый месяц, отказ), показывает своё
             * состояние в своей карточке, а не прячет уже показанное.
             */
            val ready: Boolean get() = empty || (progress != null && history != null)
            val currentMonth: YearMonth get() = YearMonth.from(today)
        }

        private val mutableState = MutableStateFlow(initial(null))
        val state: StateFlow<UiState> = mutableState.asStateFlow()
        private var loading: Job? = null
        private var monthLoading: Job? = null
        private var away = false

        /** Пока экран скрыт, ответы дошли до сервера или приложение вернулось из фона — обновить при возвращении. */
        private var stale = false

        /** Месяцы, уже взятые по стрелке за этот показ экрана: листание туда-обратно не ждёт сеть. */
        private val months = mutableMapOf<YearMonth, ProgressCalendar>()

        private fun initial(exam: Exam?): UiState {
            val zone = ZoneId.systemDefault()
            return UiState(exam = exam, today = LocalDate.now(clock.withZone(zone)), zone = zone)
        }

        init {
            viewModelScope.launch {
                // Смена экзамена — другой прогресс: прежние цифры не показываются ни мгновения.
                shell.state.map { it.exam }.distinctUntilChanged().collect { exam ->
                    loading?.cancel()
                    monthLoading?.cancel()
                    months.clear()
                    mutableState.value = initial(exam)
                    load()
                }
            }
            viewModelScope.launch {
                network.isOnline.filter { it }.collect {
                    val s = mutableState.value
                    if (s.problem == TrainingProblem.Offline) load()
                    if (s.month?.problem == TrainingProblem.Offline) loadMonth(s.month.month)
                }
            }
            // Ответы из очереди дошли до сервера: цифры уже другие, а запрос мог уйти раньше них — заново. Скрытый экран
            // (тренировка поверх него) только помечается: десятки запросов за тренировку ему не нужны.
            viewModelScope.launch {
                trainings.serverChanges.collect {
                    months.clear()
                    if (away) {
                        stale = true
                    } else {
                        load(restart = true)
                        reloadShownMonth()
                    }
                }
            }
            // Приложение вернулось из фона: могли смениться сутки и прийти ответы с других устройств.
            viewModelScope.launch {
                foreground.events.collect {
                    months.clear()
                    if (away) stale = true else load()
                }
            }
        }

        /** restart — заново, даже если запрос уже идёт: его ответ мог устареть (очередь ответов, полночь). */
        fun load(restart: Boolean = false) {
            val exam = mutableState.value.exam ?: return
            if (loading?.isActive == true) {
                if (!restart) return
                loading?.cancel()
            }
            val zone = ZoneId.systemDefault()
            val today = LocalDate.now(clock.withZone(zone))
            // Другая зона — другие границы дней: взятые месяцы больше не верны.
            if (zone != mutableState.value.zone) months.clear()
            mutableState.update {
                // Сутки сменились — календарь заново с текущего месяца, а не с пролистанного. Сменился месяц или зона —
                // прежний календарь не показывается под новым заголовком, даже если новый не придёт.
                val sameMonth = YearMonth.from(today) == YearMonth.from(it.today) && zone == it.zone
                it.copy(
                    loading = true,
                    today = today,
                    zone = zone,
                    month = if (today == it.today && zone == it.zone) it.month else null,
                    calendar = if (sameMonth) it.calendar else null,
                )
            }
            loading =
                viewModelScope.launch {
                    val (progress, calendar, history) =
                        coroutineScope {
                            val progress = async { repository.progress(exam, zone) }
                            val calendar = async { repository.calendar(exam, zone, YearMonth.from(today)) }
                            val history = repository.history(exam, section = null, limit = HISTORY_LIMIT, cursor = null)
                            Triple(progress.await(), calendar.await(), history)
                        }
                    val problem =
                        listOf(progress, calendar, history)
                            .filterIsInstance<ProgressResult.Failed>()
                            .map { it.problem }
                            .let { problems -> problems.firstOrNull { it == TrainingProblem.Offline } ?: problems.firstOrNull() }
                    mutableState.update {
                        it.copy(
                            progress = (progress as? ProgressResult.Ok)?.value ?: it.progress,
                            calendar = (calendar as? ProgressResult.Ok)?.value ?: it.calendar,
                            history = (history as? ProgressResult.Ok)?.value?.items ?: it.history,
                            loading = false,
                            problem = problem,
                            retrying = false,
                        )
                    }
                }
        }

        /** «Попробовать снова»: кнопка показывает загрузку, а отказ держится, пока не придёт ответ (#110). */
        fun retry() {
            if (loading?.isActive == true) return
            mutableState.update { it.copy(retrying = true) }
            load()
        }

        /** Вкладка снова на экране после экрана поверх неё или другой вкладки; первый показ — не возврат. */
        fun shown() {
            if (away || stale) {
                load(restart = stale)
                if (stale) reloadShownMonth()
            }
            away = false
            stale = false
        }

        /** Пролистанный месяц заново: в него могли попасть ответы, ушедшие из очереди позже. */
        private fun reloadShownMonth() {
            mutableState.value.month?.let { loadMonth(it.month) }
        }

        fun left() {
            away = true
        }

        /** Стрелка месяца: назад — до месяца первого ответа, вперёд — до текущего. */
        fun showMonth(step: Int) {
            val s = mutableState.value
            val current = s.currentMonth
            val shown = s.month?.month ?: current
            val first = ProgressRules.parseMonth(s.month?.calendar?.firstMonth ?: s.calendar?.firstMonth)
            val (previous, next) = ProgressRules.monthBounds(shown, current, first)
            if ((step < 0 && !previous) || (step > 0 && !next)) return
            val target = shown.plusMonths(step.toLong())
            monthLoading?.cancel()
            if (target == current) {
                mutableState.update { it.copy(month = null, moved = true) }
                return
            }
            mutableState.update { it.copy(month = Month(target, months[target]), moved = true) }
            if (months[target] == null) loadMonth(target)
        }

        fun retryMonth() {
            val month = mutableState.value.month ?: return
            if (month.calendar != null || monthLoading?.isActive == true) return
            mutableState.update { it.copy(month = month.copy(retrying = true)) }
            loadMonth(month.month)
        }

        private fun loadMonth(month: YearMonth) {
            val exam = mutableState.value.exam ?: return
            val zone = mutableState.value.zone
            monthLoading?.cancel()
            monthLoading =
                viewModelScope.launch {
                    val result = repository.calendar(exam, zone, month)
                    if (result is ProgressResult.Ok) months[month] = result.value
                    mutableState.update {
                        if (it.month?.month != month) {
                            it
                        } else {
                            it.copy(
                                month =
                                    when (result) {
                                        is ProgressResult.Ok -> Month(month, result.value)
                                        is ProgressResult.Failed -> Month(month, problem = result.problem)
                                    },
                            )
                        }
                    }
                }
        }

        companion object {
            /** Короткая история G1; вся — экран G7 по ссылке «Вся история». */
            const val HISTORY_LIMIT = 3
        }
    }
