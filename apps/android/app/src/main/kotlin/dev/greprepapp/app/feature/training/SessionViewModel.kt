package dev.greprepapp.app.feature.training

import androidx.compose.ui.unit.IntOffset
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.greprepapp.api.models.Question
import dev.greprepapp.api.models.Section
import dev.greprepapp.api.models.TrainingMode
import dev.greprepapp.api.models.TrainingRequest
import dev.greprepapp.app.core.Ticker
import dev.greprepapp.app.feature.training.calculator.CalculatorTransfer
import dev.greprepapp.app.feature.training.calculator.CalculatorUi
import dev.greprepapp.app.feature.training.calculator.SessionCalculators
import dev.greprepapp.app.feature.training.calculator.pressCalculator
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Clock

/**
 * Сессия тренировки (макеты R3–R6, R9, R14, R15). «Практика»: выбрал → «Проверить» или «Не знаю» → разбор →
 * «Дальше». «Проверка»: таймер темпа экзамена, ответ сохраняется сразу при выборе, можно пропустить, отметить и
 * вернуться; после последнего вопроса — список вопросов и «Закончить»; время вышло — сессия кончается сама.
 * Всё живёт на устройстве (TrainingRepository) — без сети тренировка идёт так же.
 */
@HiltViewModel(assistedFactory = SessionViewModel.Factory::class)
class SessionViewModel
    @AssistedInject
    constructor(
        @Assisted private val trainingId: String,
        private val repository: TrainingRepository,
        private val clock: Clock,
        private val ticker: Ticker,
        private val calculators: SessionCalculators,
        private val network: dev.greprepapp.app.core.NetworkStatus,
    ) : ViewModel() {
        @AssistedFactory
        interface Factory {
            fun create(trainingId: String): SessionViewModel
        }

        /** То, что видно на экране сейчас. */
        data class Screen(
            val training: StoredTraining,
            val position: Int,
            /** Выбор на экране. В «Проверке» он же сохранённый ответ, в «Практике» — до «Проверить». */
            val response: Response,
            val remainingSeconds: Int?,
            /** Список вопросов «Проверки» — после последнего вопроса и по кнопке в шапке. */
            val overview: Boolean,
            /** Язык разбора; null — как интерфейс. */
            val english: Boolean?,
            /** Второй уровень разбора — «Почему не …?». */
            val whyNotOpen: Boolean,
            /** Отметки «вернуться», нажатые сейчас: на диск они попадают чуть позже. */
            val flags: Map<Int, Boolean> = emptyMap(),
            val frontier: Int = position,
            val pastExplanation: Boolean = false,
            val selectionLimitHit: Boolean = false,
        ) {
            val selection: List<String> get() = (response as? Response.Options)?.ids.orEmpty()

            val browsingPast: Boolean get() = !training.isCheck && position < frontier

            fun flaggedAt(position: Int): Boolean = flags[position] ?: (training.answer(position)?.flagged == true)

            val question: Question get() = training.question(position)
            val isLast: Boolean get() = position == training.total - 1

            /** «Практика»: ответ уже проверен — виден разбор. */
            val revealed: Boolean get() = !training.isCheck && training.answer(position) != null

            /** Калькулятор (R13) — только в Quant и только пока отвечают: до разбора, вне списка вопросов и итога, как у веба. */
            val calculatorAvailable: Boolean
                get() = training.session.section == Section.QUANT && !revealed && !overview && !training.isFinished
            val flagged: Boolean get() = flaggedAt(position)
            val canCheck: Boolean get() = response.isComplete(question)
            val missing: List<Int> get() = response.missingGroups(question)
            val keyboardGroup: dev.greprepapp.api.models.OptionGroup?
                get() =
                    if (question.groups.size ==
                        1
                    ) {
                        question.groups.firstOrNull()
                    } else {
                        question.groups.getOrNull(missing.firstOrNull() ?: 0)
                    }
            val result: TrainingResult? get() = if (training.isFinished) TrainingRules.result(training) else null
        }

        sealed interface UiState {
            data object Loading : UiState

            /** Тренировки нет на устройстве — её тянут с сервера (история «Прогресса»): экран говорит, что грузит. */
            data object Fetching : UiState

            /** Тренировки нет ни на устройстве, ни на сервере (стёрта при выходе, устарела, чужая). */
            data object Missing : UiState

            /** Тренировки нет на устройстве, а взять её с сервера не вышло: нет сети или сбой — с повтором. */
            data class Failed(
                val problem: TrainingProblem,
                val retrying: Boolean = false,
            ) : UiState

            data class Active(
                val screen: Screen,
            ) : UiState
        }

        private data class Local(
            val position: Int? = null,
            val response: Response = Response.Options(),
            val overview: Boolean = false,
            val english: Boolean? = null,
            val whyNotOpen: Boolean = false,
            val now: Long = 0,
            val flags: Map<Int, Boolean> = emptyMap(),
            val frontier: Int? = null,
            val drafts: Map<Int, Response> = emptyMap(),
            val visits: Map<Int, Int> = emptyMap(),
            val pastExplanation: Boolean = false,
            val selectionLimitHit: Boolean = false,
        )

        private val local = MutableStateFlow(Local(now = clock.millis()))
        private var shownAt = clock.millis()
        private var visitBaseMs = 0
        private var timer: Job? = null

        /** Повтор по «Что повторить» начался — экран переходит к нему (consumeRepeat). */
        private val repeatState = MutableStateFlow(RepeatState())
        val repeat: StateFlow<RepeatState> = repeatState

        data class RepeatState(
            val starting: Boolean = false,
            val problem: StartProblem? = null,
            val started: String? = null,
        )

        /** Как открылась тренировка, которой нет на устройстве (история «Прогресса» — с сервера). */
        private sealed interface Opening {
            data object Pending : Opening

            data object Fetching : Opening

            data object Done : Opening

            data class Failed(
                val problem: TrainingProblem,
                val retrying: Boolean = false,
            ) : Opening
        }

        private val opening = MutableStateFlow<Opening>(Opening.Pending)

        /** Пока экран открыт, уборка не стирает тренировку (взятую из истории — тоже). */
        private val release = repository.hold(trainingId)

        /**
         * Экран сразу после открытия. Отличается (кроме часов таймера) — человек уже выбирал, отвечал или листал: сверка с
         * сервером (#50) не уводит экран с вопроса, который он видит.
         */
        private var opened: Local? = null
        private val touched: Boolean
            get() = opened.let { it == null || local.value.copy(now = 0) != it.copy(now = 0) }

        val state: StateFlow<UiState> =
            combine(repository.training(trainingId), local, opening) { training, l, o ->
                when {
                    training != null -> UiState.Active(build(training, l))
                    o is Opening.Failed -> UiState.Failed(o.problem, o.retrying)
                    o == Opening.Pending -> UiState.Loading
                    o == Opening.Fetching -> UiState.Fetching
                    else -> UiState.Missing
                }
            }.stateIn(viewModelScope, SharingStarted.Eagerly, UiState.Loading)

        private fun build(
            training: StoredTraining,
            l: Local,
        ): Screen {
            val position = (l.position ?: training.position).coerceIn(0, training.total - 1)
            return Screen(
                training = training,
                position = position,
                response = if (l.position == null) initialResponse(training, position) else l.response,
                remainingSeconds = TrainingRules.remainingSeconds(training, l.now),
                overview = l.overview,
                english = l.english,
                whyNotOpen = l.whyNotOpen,
                flags = l.flags,
                frontier = l.frontier ?: training.position,
                pastExplanation = l.pastExplanation,
                selectionLimitHit = l.selectionLimitHit,
            )
        }

        /** Калькулятор этой сессии (R13): живёт до итога, как у веба. */
        val calculator: StateFlow<CalculatorUi> = calculators.of(trainingId)

        fun toggleCalculator() =
            calculators.update(trainingId) { if (it.open) it.copy(open = false) else it.copy(open = true, collapsed = false) }

        fun closeCalculator() = calculators.update(trainingId) { it.copy(open = false) }

        fun foldCalculator() = calculators.update(trainingId) { it.copy(collapsed = !it.collapsed) }

        fun calculatorKey(key: String) = calculators.update(trainingId) { it.copy(state = pressCalculator(it.state, key)) }

        fun moveCalculator(position: IntOffset) = calculators.update(trainingId) { it.copy(position = position) }

        /** Перенос в поле ответа (Transfer Display): число встаёт в поле, калькулятор закрывается, как у веба. */
        fun transferCalculator(text: String) {
            val question = screen()?.question ?: return
            calculators.update(trainingId) {
                it.copy(open = false, transfer = CalculatorTransfer((it.transfer?.id ?: 0) + 1, question.id, text))
            }
        }

        /** Поле ответа приняло перенос: событие разовое — второй раз оно поле не перезапишет (обзор кода 3б-2). */
        fun calculatorTransferred(id: Int) = calculators.update(trainingId) { if (it.transfer?.id == id) it.copy(transfer = null) else it }

        init {
            // Вход в тренировку — с закрытым калькулятором, как у веба (там открытость — состояние экрана); число и
            // память остаются до итога.
            calculators.update(trainingId) { it.copy(open = false, transfer = null) }
            viewModelScope.launch {
                // Итог тренировки: число и память калькулятора больше не нужны.
                repository.training(trainingId).filterNotNull().first { it.isFinished }
                calculators.clear(trainingId)
            }
            viewModelScope.launch {
                // Экран встаёт на вопрос, где человек остановился; у «Проверки» включается таймер.
                val training = repository.training(trainingId).filterNotNull().first()
                val position = training.position.coerceIn(0, training.total - 1)
                local.update { it.copy(position = position, response = initialResponse(training, position)) }
                opened = local.value
                shownAt = clock.millis()
                visitBaseMs = training.answer(position)?.elapsedMs ?: local.value.visits[position] ?: 0
                when {
                    !training.isCheck || training.isFinished -> Unit

                    // Открыли после срока: отвечать уже нельзя — закрыть по сроку без посещения, которое записало бы ответ
                    // сегодняшним временем; итог подтвердит сервер (closedByDeadline).
                    TrainingRules.remainingSeconds(
                        training,
                        clock.millis(),
                    ) == 0 -> repository.recordFinish(trainingId, timedOut = true, unattended = true)

                    else -> startTimer()
                }
            }
            viewModelScope.launch { open() }
            // Сеть вернулась, а тренировку взять с сервера не вышло — повтор сам, как обещает экран «Нет сети».
            viewModelScope.launch {
                network.isOnline.filter { it }.collect {
                    if ((opening.value as? Opening.Failed)?.problem == TrainingProblem.Offline) retryOpen()
                }
            }
        }

        /**
         * Тренировку открыли из истории, а на устройстве её нет — берём с сервера (решение Даши 18.12.2026, как веб).
         * Есть, но не закончена — один раз при открытии с сетью сверяем с сервером (#50): её могли продолжить на другом
         * устройстве. Сверка не уводит экран, если человек уже отвечал или листал, пока шёл запрос.
         */
        private suspend fun open() {
            val wasHere = repository.training(trainingId).first() != null
            if (!wasHere && opening.value !is Opening.Failed) opening.value = Opening.Fetching
            when (val result = repository.open(trainingId)) {
                is OpenResult.Ready -> {
                    opening.value = Opening.Done
                    // Только что начата здесь — на сервере ещё ничего нет: сверять нечего (лишний запрос на каждый старт).
                    val fresh = repository.takeJustStarted(trainingId)
                    if (!wasHere || fresh || result.training.isFinished || !network.isOnline.value) return
                    val before = result.training
                    val merged = repository.reconcile(trainingId) ?: return
                    if (merged.isFinished) return
                    // Позиция — к копии после сверки, только пока человек ничего не трогал. Ответ текущего вопроса — пока
                    // его не правили (листать список вопросов можно): иначе уход записал бы прежний выбор поверх ответа
                    // другого устройства.
                    val shown = local.value
                    val current = (shown.position ?: before.position).coerceIn(0, merged.total - 1)
                    val unedited = shown.position == null || shown.response == initialResponse(before, current)
                    val position = if (!touched) merged.position.coerceIn(0, merged.total - 1) else current
                    if (!touched || unedited) {
                        local.update {
                            it.copy(
                                position = position,
                                response = initialResponse(merged, position),
                                frontier = if (!touched) null else it.frontier,
                            )
                        }
                        if (!touched) opened = local.value
                        // Другой вопрос — новое посещение с этой минуты; тот же — посещение продолжается, время не сбрасывается.
                        if (position != current) {
                            shownAt = clock.millis()
                            visitBaseMs = merged.answer(position)?.elapsedMs ?: local.value.visits[position] ?: 0
                        }
                    }
                }

                OpenResult.Missing -> {
                    opening.value = Opening.Done
                }

                is OpenResult.Failed -> {
                    opening.value = Opening.Failed(result.problem)
                }
            }
        }

        /** «Попробовать снова» после отказа взять тренировку с сервера. */
        fun retryOpen() {
            val failed = opening.value as? Opening.Failed ?: return
            if (failed.retrying) return
            opening.value = failed.copy(retrying = true)
            viewModelScope.launch { open() }
        }

        override fun onCleared() {
            release()
        }

        private fun initialResponse(
            training: StoredTraining,
            position: Int,
        ): Response = training.answer(position)?.response ?: emptyResponse(training.question(position))

        private fun startTimer() {
            timer =
                viewModelScope.launch {
                    ticker.ticks().collect {
                        val now = clock.millis()
                        local.update { it.copy(now = now) }
                        // Остаток — по часам сейчас, а не по экрану: экран пересчитается чуть позже.
                        val training = screen()?.training ?: return@collect
                        if (training.isFinished) {
                            timer?.cancel()
                        } else if (TrainingRules.remainingSeconds(training, now) == 0) {
                            saveVisitTime()
                            repository.recordFinish(trainingId, timedOut = true)
                        }
                    }
                }
        }

        /**
         * Экран сейчас — из последних данных, а не из state: тот пересчитывается асинхронно, и действие сразу после
         * нажатия увидело бы прошлый выбор.
         */
        private fun screen(): Screen? = repository.trainings.value[trainingId]?.let { build(it, local.value) }

        private fun elapsed(): Int {
            val training = screen()?.training
            val limit = training?.session?.timeLimitSeconds
            val end =
                if (training?.isCheck == true &&
                    limit != null
                ) {
                    minOf(clock.millis(), training.startedAtMillis + limit * 1000L)
                } else {
                    clock.millis()
                }
            return (visitBaseMs + (end - shownAt).coerceAtLeast(0)).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
        }

        fun saveVisitTime() {
            val s = screen() ?: return
            if (s.training.isFinished) return
            if (s.training.isCheck) {
                save(s.position, s.response, s.flagged)
            } else if (!s.revealed) {
                local.update { it.copy(visits = it.visits + (s.position to elapsed())) }
            }
        }

        /** Сочетания клавиатуры для прежних вариантов; правило переключения принадлежит компоненту. */
        fun select(optionId: String) {
            val question = screen()?.question ?: return
            editResponse { it.toggle(question, optionId) }
        }

        fun editResponse(edit: ResponseEdit) {
            val s = screen() ?: return
            if (s.training.isFinished || s.revealed) return
            val change = edit(s.response)
            local.update { it.copy(response = change.response, selectionLimitHit = change.limitHit) }
            if (s.training.isCheck && !change.limitHit) save(s.position, change.response, flagged = s.flagged)
        }

        /** Новый ввод передаёт готовый ответ, переходы сессии не зависят от его вида. */
        fun respond(response: Response) = editResponse { ResponseChange(response) }

        /** «Практика»: «Проверить» — ответ записан, виден разбор. */
        fun check() {
            val s = screen() ?: return
            if (s.training.isCheck || s.revealed || !s.canCheck) return
            local.update { it.copy(whyNotOpen = false) }
            save(s.position, s.response, flagged = false)
        }

        /** «Практика»: «Не знаю» вместо пропуска — разбор сразу, а в «Что повторить» это ошибка. */
        fun dontKnow() {
            val s = screen() ?: return
            if (s.training.isCheck || s.revealed) return
            local.update { it.copy(response = Response.Options(), whyNotOpen = false) }
            repository.recordAnswer(trainingId, s.position, Response.Options(), dontKnow = true, elapsedMs = elapsed())
        }

        fun toggleFlag() {
            val s = screen() ?: return
            if (!s.training.isCheck || s.training.isFinished) return
            val flagged = !s.flagged
            local.update { it.copy(flags = it.flags + (s.position to flagged)) }
            save(s.position, s.response, flagged = flagged)
        }

        private fun save(
            position: Int,
            response: Response,
            flagged: Boolean,
        ) {
            repository.recordAnswer(trainingId, position, response, flagged = flagged, elapsedMs = elapsed())
        }

        /** «Дальше» и «Пропустить»: на последнем вопросе «Практика» заканчивается, «Проверка» — к списку. */
        fun next() {
            val s = screen() ?: return
            // В «Практике» дальше — только после разбора: пропуска там нет, есть «Не знаю».
            if (!s.training.isCheck && !s.revealed) return
            when {
                s.browsingPast -> go(s.frontier)
                !s.isLast -> go(s.position + 1)
                s.training.isCheck -> local.update { it.copy(overview = true) }
                else -> finish()
            }
        }

        fun previous() {
            val s = screen() ?: return
            if (s.position > 0) go(s.position - 1)
        }

        fun goTo(position: Int) = go(position)

        private fun go(position: Int) {
            val current = screen() ?: return
            val training = current.training
            if (position !in 0 until training.total) return
            if (!training.isCheck && position > current.frontier && !current.revealed) return
            saveVisitTime()
            val drafts = local.value.drafts + (current.position to current.response)
            val frontier = if (training.isCheck) position else maxOf(current.frontier, position)
            shownAt = clock.millis()
            visitBaseMs = training.answer(position)?.elapsedMs ?: local.value.visits[position] ?: 0
            local.update {
                it.copy(
                    position = position,
                    response = training.answer(position)?.response ?: drafts[position] ?: emptyResponse(training.question(position)),
                    frontier = frontier,
                    drafts = drafts,
                    pastExplanation = false,
                    selectionLimitHit = false,
                    overview = false,
                    whyNotOpen = false,
                )
            }
            if (training.isCheck || position == frontier) repository.recordPosition(trainingId, position)
        }

        fun openOverview() = local.update { it.copy(overview = true) }

        fun closeOverview() = local.update { it.copy(overview = false) }

        fun finish() {
            saveVisitTime()
            repository.recordFinish(trainingId, timedOut = false)
        }

        fun setEnglish(english: Boolean) = local.update { it.copy(english = english) }

        fun showPastExplanation() = local.update { it.copy(pastExplanation = true) }

        fun toggleWhyNot() = local.update { it.copy(whyNotOpen = !it.whyNotOpen) }

        /** «Повторить · N вопросов»: «Практика» по темам из «Что повторить». */
        fun repeatMistakes() {
            val s = screen() ?: return
            if (!s.training.isFinished || repeatState.value.starting) return
            startRepeat(TrainingRules.repeatRequest(s.training) ?: return)
        }

        fun repeatTopic(topicId: String) {
            val training = screen()?.training ?: return
            if (!training.isFinished) return
            val request = topicPracticeRequest(training, topicId) ?: return
            if (!repeatState.value.starting) startRepeat(request)
        }

        private fun startRepeat(request: TrainingRequest) {
            repeatState.value = RepeatState(starting = true)
            viewModelScope.launch {
                repeatState.value =
                    when (val started = repository.start(request)) {
                        is StartResult.Started -> {
                            RepeatState(started = started.trainingId)
                        }

                        StartResult.NoQuestions -> {
                            RepeatState(problem = StartProblem.NoQuestions)
                        }

                        is StartResult.Failed -> {
                            RepeatState(
                                problem =
                                    if (started.problem ==
                                        TrainingProblem.Offline
                                    ) {
                                        StartProblem.Offline
                                    } else {
                                        StartProblem.Failed
                                    },
                            )
                        }
                    }
            }
        }

        fun consumeRepeat() {
            repeatState.value = RepeatState()
        }
    }
