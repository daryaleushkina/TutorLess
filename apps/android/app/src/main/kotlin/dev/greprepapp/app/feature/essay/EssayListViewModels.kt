package dev.greprepapp.app.feature.essay

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.greprepapp.api.models.EssayList
import dev.greprepapp.api.models.EssayStart
import dev.greprepapp.api.models.EssayTopics
import dev.greprepapp.app.core.NetworkStatus
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * Раздел «Эссе» во вкладке «Экзамен»: карточка тренировки с остатком оценок и «Мои эссе». Список перезапрашивается при
 * каждом возвращении на вкладку (shown): эссе могли оценить, пока человек был на экране письма, а сервер — довести оценку,
 * с экрана которой ушли.
 */
@HiltViewModel
class EssayHomeViewModel
    @Inject
    constructor(
        private val repository: EssayRepository,
        network: NetworkStatus,
    ) : ViewModel() {
        data class UiState(
            val list: EssayList? = null,
            val loading: Boolean = true,
            val problem: EssayProblem? = null,
        )

        private val mutableState = MutableStateFlow(UiState())
        val state: StateFlow<UiState> = mutableState.asStateFlow()
        private var loading: Job? = null
        private var away = false

        init {
            load()
            viewModelScope.launch {
                network.isOnline.filter { it }.collect { if (mutableState.value.problem == EssayProblem.Offline) load() }
            }
            // Эссе удалили (#78) — из списка сразу, не дожидаясь нового с сервера (он придёт при возврате на вкладку).
            viewModelScope.launch {
                repository.deletedEssays.collect { gone -> mutableState.update { it.copy(list = it.list?.without(gone)) } }
            }
        }

        fun load() {
            if (loading?.isActive == true) return
            mutableState.update { it.copy(loading = true) }
            loading =
                viewModelScope.launch {
                    when (val result = repository.list()) {
                        // Список, запрошенный до удаления, мог прийти после него: удалённое в нём не показывается.
                        is EssayResult.Ok -> {
                            mutableState.value = UiState(list = result.value.without(repository.deletedEssays.value), loading = false)
                        }

                        // Уже показанный список сбой не убирает: его только не удалось освежить.
                        is EssayResult.Failed -> {
                            mutableState.update { it.copy(loading = false, problem = result.problem) }
                        }
                    }
                }
        }

        /** Вкладка снова на экране после экрана поверх неё; первый показ — не возврат. */
        fun shown() {
            if (away) load()
            away = false
        }

        fun left() {
            away = true
        }

        private fun EssayList.without(gone: Set<String>): EssayList =
            if (items.none { it.id in gone }) this else copy(items = items.filterNot { it.id in gone })
    }

/**
 * Выбор темы (макет X8): три темы сервера, «Случайная тема», своя тема со ссылкой на пул ETS и таймер 30 минут —
 * по умолчанию включён (решение Даши 09.12.2026). Таймер, своя тема и инструкция лежат и в SavedStateHandle: набранное
 * утверждение переживает смерть процесса.
 */
@HiltViewModel
class EssayTopicsViewModel
    @Inject
    constructor(
        private val repository: EssayRepository,
        network: NetworkStatus,
        private val savedState: SavedStateHandle,
    ) : ViewModel() {
        /** Чем начинают эссе: темой из списка, случайной или своей. */
        sealed interface Start {
            data class Topic(
                val id: String,
            ) : Start

            data object Random : Start

            data object Own : Start
        }

        data class UiState(
            val topics: EssayTopics? = null,
            val loading: Boolean = true,
            val problem: EssayProblem? = null,
            val timed: Boolean = true,
            val claim: String = "",
            val instructions: String = "",
            val starting: Start? = null,
            val startProblem: Pair<Start, EssayProblem>? = null,
            /** Эссе начато: экран открывает письмо и сбрасывает событие. */
            val started: String? = null,
        )

        private val mutableState =
            MutableStateFlow(
                UiState(
                    timed = savedState[TIMED] ?: true,
                    claim = savedState[CLAIM] ?: "",
                    instructions = savedState[INSTRUCTIONS] ?: "",
                ),
            )
        val state: StateFlow<UiState> = mutableState.asStateFlow()
        private var loading: Job? = null

        init {
            load()
            viewModelScope.launch {
                network.isOnline.filter { it }.collect { if (mutableState.value.problem == EssayProblem.Offline) load() }
            }
        }

        fun load() {
            if (loading?.isActive == true) return
            mutableState.update { it.copy(loading = true) }
            loading =
                viewModelScope.launch {
                    when (val result = repository.topics()) {
                        is EssayResult.Ok -> mutableState.update { it.copy(topics = result.value, loading = false, problem = null) }
                        is EssayResult.Failed -> mutableState.update { it.copy(loading = false, problem = result.problem) }
                    }
                }
        }

        fun setTimed(timed: Boolean) {
            mutableState.update { it.copy(timed = timed) }
            savedState[TIMED] = timed
        }

        fun setClaim(claim: String) {
            val value = claim.take(CLAIM_MAX)
            mutableState.update { it.copy(claim = value, startProblem = null) }
            savedState[CLAIM] = value
        }

        fun setInstructions(instructions: String) {
            val value = instructions.take(CLAIM_MAX)
            mutableState.update { it.copy(instructions = value) }
            savedState[INSTRUCTIONS] = value
        }

        fun start(how: Start) {
            val s = mutableState.value
            if (s.starting != null) return
            val request =
                when (how) {
                    is Start.Topic -> {
                        EssayStart(timed = s.timed, topicId = how.id)
                    }

                    Start.Random -> {
                        EssayStart(timed = s.timed, random = true)
                    }

                    Start.Own -> {
                        val claim = s.claim.trim().takeIf { it.isNotEmpty() } ?: return
                        EssayStart(timed = s.timed, claim = claim, instructions = s.instructions.trim().takeIf { it.isNotEmpty() })
                    }
                }
            mutableState.update { it.copy(starting = how, startProblem = null) }
            viewModelScope.launch {
                when (val result = repository.start(request)) {
                    is EssayResult.Ok -> {
                        // Своя тема ушла в эссе: в следующий раз поле пустое.
                        if (how == Start.Own) {
                            savedState[CLAIM] = ""
                            savedState[INSTRUCTIONS] = ""
                        }
                        mutableState.update {
                            it.copy(
                                starting = null,
                                started = result.value.id,
                                claim = if (how == Start.Own) "" else it.claim,
                                instructions = if (how == Start.Own) "" else it.instructions,
                            )
                        }
                    }

                    is EssayResult.Failed -> {
                        mutableState.update { it.copy(starting = null, startProblem = how to result.problem) }
                    }
                }
            }
        }

        fun consumeStarted() = mutableState.update { it.copy(started = null) }

        private companion object {
            const val TIMED = "essay.topics.timed"
            const val CLAIM = "essay.topics.claim"
            const val INSTRUCTIONS = "essay.topics.instructions"

            /** Своя тема и инструкция — до 1000 знаков (договор, EssayStart). */
            const val CLAIM_MAX = 1000
        }
    }
