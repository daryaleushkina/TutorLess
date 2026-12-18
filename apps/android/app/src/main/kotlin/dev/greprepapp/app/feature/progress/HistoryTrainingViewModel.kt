package dev.greprepapp.app.feature.progress

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.greprepapp.app.core.NetworkStatus
import dev.greprepapp.app.feature.training.OpenResult
import dev.greprepapp.app.feature.training.SessionViewModel
import dev.greprepapp.app.feature.training.StartProblem
import dev.greprepapp.app.feature.training.StartResult
import dev.greprepapp.app.feature.training.StoredTraining
import dev.greprepapp.app.feature.training.TrainingProblem
import dev.greprepapp.app.feature.training.TrainingRepository
import dev.greprepapp.app.feature.training.TrainingRules
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * Тренировка из истории (G8): итог законченной, как R15, — счёт, темы, «Повторить ошибки» — и все вопросы; вопрос
 * открывает разбор (решение Даши 05.12.2026). Тренировки может не быть на устройстве — её берут с сервера
 * (TrainingRepository.open). Незаконченную открывает сессия: экран сразу уходит туда (решение Даши 17.11.2026).
 */
@HiltViewModel(assistedFactory = HistoryTrainingViewModel.Factory::class)
class HistoryTrainingViewModel
    @AssistedInject
    constructor(
        @Assisted private val trainingId: String,
        private val repository: TrainingRepository,
        network: NetworkStatus,
        private val clock: java.time.Clock,
    ) : ViewModel() {
        @AssistedFactory
        interface Factory {
            fun create(trainingId: String): HistoryTrainingViewModel
        }

        sealed interface UiState {
            data object Loading : UiState

            data object Missing : UiState

            data class Failed(
                val problem: TrainingProblem,
                val retrying: Boolean = false,
            ) : UiState

            /** Не закончена ни здесь, ни на сервере: экран открывает сессию. */
            data object Unfinished : UiState

            /** today и zone — для «Сегодня, 14:20» в подписи: местный день устройства. */
            data class Ready(
                val training: StoredTraining,
                val today: java.time.LocalDate,
                val zone: java.time.ZoneId,
            ) : UiState
        }

        private val mutableState = MutableStateFlow<UiState>(UiState.Loading)
        val state: StateFlow<UiState> = mutableState.asStateFlow()
        private val repeatState = MutableStateFlow(SessionViewModel.RepeatState())
        val repeat: StateFlow<SessionViewModel.RepeatState> = repeatState.asStateFlow()

        /** Пока экран открыт (и разбор поверх него), уборка не стирает тренировку, взятую с сервера. */
        private val release = repository.hold(trainingId)

        init {
            viewModelScope.launch { open() }
            viewModelScope.launch {
                network.isOnline.filter { it }.collect {
                    if ((mutableState.value as? UiState.Failed)?.problem == TrainingProblem.Offline) open()
                }
            }
            // Ответы на устройстве могут поменяться (отправка, сверка): итог — по последней копии.
            viewModelScope.launch {
                repository.trainings.collect { all ->
                    val ready = mutableState.value as? UiState.Ready ?: return@collect
                    all[trainingId]?.takeIf { it != ready.training && it.isFinished }?.let {
                        mutableState.value =
                            ready.copy(
                                training = it,
                            )
                    }
                }
            }
        }

        private suspend fun open() {
            mutableState.value =
                when (val result = repository.open(trainingId, finished = true)) {
                    is OpenResult.Ready -> if (result.training.isFinished) ready(result.training) else UiState.Unfinished
                    OpenResult.Missing -> UiState.Missing
                    is OpenResult.Failed -> UiState.Failed(result.problem)
                }
        }

        private fun ready(training: StoredTraining): UiState.Ready {
            val zone = java.time.ZoneId.systemDefault()
            return UiState.Ready(training, java.time.LocalDate.now(clock.withZone(zone)), zone)
        }

        fun retry() {
            val failed = mutableState.value as? UiState.Failed ?: return
            if (failed.retrying) return
            mutableState.value = failed.copy(retrying = true)
            viewModelScope.launch { open() }
        }

        /** «Повторить ошибки»: новая «Практика» по темам ошибок, как в итоге R15 (TrainingRules.repeatRequest). */
        fun repeatMistakes() {
            val training = (mutableState.value as? UiState.Ready)?.training ?: return
            val request = TrainingRules.repeatRequest(training) ?: return
            if (repeatState.value.starting) return
            repeatState.value = SessionViewModel.RepeatState(starting = true)
            viewModelScope.launch {
                repeatState.value =
                    when (val started = repository.start(request)) {
                        is StartResult.Started -> {
                            SessionViewModel.RepeatState(started = started.trainingId)
                        }

                        StartResult.NoQuestions -> {
                            SessionViewModel.RepeatState(problem = StartProblem.NoQuestions)
                        }

                        is StartResult.Failed -> {
                            SessionViewModel.RepeatState(
                                problem = if (started.problem == TrainingProblem.Offline) StartProblem.Offline else StartProblem.Failed,
                            )
                        }
                    }
            }
        }

        fun consumeStarted() {
            repeatState.value = SessionViewModel.RepeatState()
        }

        override fun onCleared() {
            release()
        }
    }
