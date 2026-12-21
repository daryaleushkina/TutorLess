package dev.greprepapp.app.feature.training

import dev.greprepapp.api.ApiFailure
import dev.greprepapp.api.ApiResult
import dev.greprepapp.api.apiCall
import dev.greprepapp.api.apiCallNoContent
import dev.greprepapp.api.apis.TrainingsApi
import dev.greprepapp.api.models.AnswerBatch
import dev.greprepapp.api.models.GivenAnswer
import dev.greprepapp.api.models.QuestionReport
import dev.greprepapp.api.models.QuestionType
import dev.greprepapp.api.models.TrainingFinish
import dev.greprepapp.api.models.TrainingOptions
import dev.greprepapp.api.models.TrainingRequest
import dev.greprepapp.app.core.AppForeground
import dev.greprepapp.app.core.AppScope
import dev.greprepapp.app.core.IoDispatcher
import dev.greprepapp.app.core.NetworkStatus
import dev.greprepapp.app.core.report.ClientErrorReporter
import dev.greprepapp.app.core.session.SessionManager
import dev.greprepapp.app.core.session.SessionState
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.IOException
import java.time.Clock
import java.time.Instant
import javax.inject.Inject
import javax.inject.Singleton

/** Почему не получилось: нет сети — одно, наш сбой — другое (тексты разные). */
enum class TrainingProblem { Offline, Failed }

/** Тренировка для экрана: с устройства или взятая с сервера (история «Прогресса»). */
sealed interface OpenResult {
    data class Ready(
        val training: StoredTraining,
    ) : OpenResult

    /** Ни на устройстве, ни на сервере (404, 409 — чужая, удалена или её не показать этой версии). */
    data object Missing : OpenResult

    data class Failed(
        val problem: TrainingProblem,
    ) : OpenResult
}

sealed interface StartResult {
    data class Started(
        val trainingId: String,
    ) : StartResult

    /** Под выбор нет ни одного проверенного задания. */
    data object NoQuestions : StartResult

    data class Failed(
        val problem: TrainingProblem,
    ) : StartResult
}

/**
 * Тренировки: начать (нужна сеть — сессия скачивается целиком), отвечать и закончить (без сети тоже), отправить
 * накопленное. Очередь отправки: сначала ответы каждой тренировки, потом её конец, потом жалобы; отправляется
 * сразу после действия, при появлении сети, при возврате в приложение и после входа.
 *
 * Всё, что пишется на устройство, пишется только для того входа, при котором началось (writeIfCurrent): выход
 * стирает тренировки, и поздний ответ сервера не возвращает их на диск.
 */
@Singleton
class TrainingRepository
    @Inject
    constructor(
        private val api: TrainingsApi,
        private val store: TrainingStore,
        private val session: SessionManager,
        private val reporter: ClientErrorReporter,
        private val clock: Clock,
        network: NetworkStatus,
        foreground: AppForeground,
        @param:AppScope private val scope: CoroutineScope,
        @param:IoDispatcher private val io: CoroutineDispatcher,
    ) {
        private val edits = Mutex()
        private val syncing = Mutex()

        private val sentChanges = MutableSharedFlow<Unit>(extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)

        /**
         * Ответы или конец тренировки дошли до сервера: его статистика и история уже другие («Прогресс» перезапрашивает
         * их, как веб помечает устаревшими после очереди ответов).
         */
        val serverChanges: SharedFlow<Unit> = sentChanges.asSharedFlow()

        /** Только что начатые здесь: первое открытие их сессии не сверяется с сервером — там ещё ничего нет. */
        private val justStarted = java.util.Collections.newSetFromMap(java.util.concurrent.ConcurrentHashMap<String, Boolean>())

        /** Первое открытие тренировки сразу после «Начать» на этом устройстве (одноразово): сверка (#50) не нужна. */
        fun takeJustStarted(trainingId: String): Boolean = justStarted.remove(trainingId)

        /** Тренировки открытых экранов (сколько экранов держат): уборка их не стирает, пока экран не закрыт. */
        private val held = java.util.concurrent.ConcurrentHashMap<String, Int>()

        @Volatile private var syncAgain = false

        val trainings: StateFlow<Map<String, StoredTraining>> = store.visible

        /** Незаконченная тренировка для «Продолжить» на главной — самая свежая. */
        val active: Flow<StoredTraining?> =
            trainings
                .map { all ->
                    all.values
                        .filterNot { it.isFinished || isExpired(it) }
                        // Тот же порядок, что у уборки: «Продолжить» — та, с которой работали последней.
                        .maxWithOrNull(compareBy<StoredTraining> { it.lastActivityMillis() }.thenBy { it.creationOrder })
                }.distinctUntilChanged()

        /** «Проверка», у которой вышло время, пока экрана не было: её закончит ближайшая отправка. */
        private fun isExpired(t: StoredTraining): Boolean = TrainingRules.remainingSeconds(t, clock.millis()) == 0

        init {
            scope.launch(io) { load() }
            scope.launch { network.isOnline.filter { it }.collect { requestSync() } }
            scope.launch { foreground.events.collect { requestSync() } }
            scope.launch { session.state.filter { it is SessionState.SignedIn }.collect { requestSync() } }
        }

        private fun load() {
            // Не прочиталось — в отчёт: в файле могли быть ответы, которые так и не дошли до сервера.
            store.load().forEach { reason -> reporter.report("training file unreadable: $reason", route = ROUTE) }
        }

        /** Тренировка с устройства; первое значение — после чтения с диска, так что null — её правда нет. */
        fun training(id: String): Flow<StoredTraining?> =
            flow {
                withContext(io) { load() }
                currentSession()?.let { session.ensureOwner(it) }
                emitAll(trainings.map { it[id] }.distinctUntilChanged())
            }

        private fun currentSession(): Long? = (session.state.value as? SessionState.SignedIn)?.id

        /**
         * Экран держит тренировку, пока открыт (итог из истории G8, разбор, сессия): взятая с сервера старая тренировка
         * иначе ушла бы с устройства при ближайшей уборке — тренировок на устройстве остаётся немного (KEEP_FINISHED).
         * Возвращает «отпустить».
         */
        fun hold(trainingId: String): () -> Unit {
            held.merge(trainingId, 1, Int::plus)
            var released = false
            return {
                if (!released) {
                    released = true
                    held.computeIfPresent(trainingId) { _, count -> (count - 1).takeIf { it > 0 } }
                }
            }
        }

        /**
         * Тренировка для экрана. Есть на устройстве — она; нужна законченная (итог G8), а здесь не закончена — её могли
         * закончить на другом устройстве: сервер говорит «закончена» — берём его ответы и конец (неотправленное здесь он
         * уже не примет, 409 training_finished). Нет на устройстве — берём с сервера (решение Даши 18.12.2026, как веб).
         */
        suspend fun open(
            trainingId: String,
            finished: Boolean = false,
        ): OpenResult {
            val sessionId = currentSession() ?: return OpenResult.Failed(TrainingProblem.Failed)
            withContext(io) { load() }
            // Копия на устройстве — только для подтверждённого владельца: до этого хранилище прячет тренировки (#25).
            val owner = session.ensureOwner(sessionId)
            if (owner is ApiResult.Failed) return OpenResult.Failed(owner.failure.problem())
            val local = trainings.value[trainingId]
            // Отклонённая сервером копия (409 training_finished) и закрытая здесь по сроку без экрана итогом не считаются:
            // тренировку могли закончить на другом устройстве по-другому — итог у сервера.
            if (local != null && !local.unconfirmed() && (!finished || local.isFinished)) return OpenResult.Ready(local)
            val fetched =
                when (val result = fetch(trainingId, sessionId)) {
                    is Fetched.Ok -> {
                        result.session
                    }

                    // Своя копия есть, а сервер её не знает или не показывает — остаётся своя.
                    Fetched.Missing -> {
                        return if (local != null && !(finished && local.unconfirmed())) OpenResult.Ready(local) else OpenResult.Missing
                    }

                    // Без сети своя копия лучше, чем ничего, если её можно показать этому экрану.
                    is Fetched.Failed -> {
                        return if (local != null &&
                            (!finished || local.isFinished)
                        ) {
                            OpenResult.Ready(local)
                        } else {
                            OpenResult.Failed(result.problem)
                        }
                    }
                }
            val now = clock.millis()
            val server =
                try {
                    loadedTraining(fetched, now)
                } catch (bad: kotlinx.serialization.SerializationException) {
                    reporter.report("training load decode: ${bad.message}", route = ROUTE)
                    return OpenResult.Failed(TrainingProblem.Failed)
                }
            var result: StoredTraining? = null
            edits.withLock {
                val current = trainings.value[trainingId]
                val next =
                    when {
                        current == null -> closedIfExpired(server.copy(creationOrder = nextCreationOrder()))

                        current.rejected -> closedIfExpired(server.copy(creationOrder = current.creationOrder))

                        current.closedByDeadline && server.isFinished -> server.copy(creationOrder = current.creationOrder)

                        // Пока шёл запрос, тренировка закончилась здесь, или не закончена и там: её локальные ответы главнее.
                        current.isFinished || !server.isFinished -> current

                        else -> server.copy(creationOrder = current.creationOrder)
                    }
                result = next
                if (next != current) write(sessionId) { store.put(next) }
            }
            val opened = checkNotNull(result)
            if (opened.finish != null && !opened.finishSent) requestSync()
            return OpenResult.Ready(opened)
        }

        /**
         * «Проверка» из истории, у которой время уже вышло: закрывается по своему сроку, как finishExpired, — без
         * посещения экрана, которое записало бы ответ сегодняшним временем. Конец уйдёт на сервер очередью.
         */
        private fun closedIfExpired(t: StoredTraining): StoredTraining {
            if (t.isFinished || TrainingRules.remainingSeconds(t, clock.millis()) != 0) return t
            val limit = t.session.timeLimitSeconds ?: return t
            val end = Instant.ofEpochMilli(t.startedAtMillis).plusSeconds(limit.toLong()).toString()
            return t.copy(finish = TrainingFinish(end, timedOut = true), finishSent = false, closedByDeadline = true)
        }

        private fun StoredTraining.unconfirmed(): Boolean = rejected || closedByDeadline

        private fun ApiFailure.problem(): TrainingProblem =
            if (this ==
                ApiFailure.Offline
            ) {
                TrainingProblem.Offline
            } else {
                TrainingProblem.Failed
            }

        /**
         * #50: незаконченную копию на устройстве открыли снова, а тренировку могли продолжить на другом устройстве из
         * истории. Один раз при открытии сессии с сетью ответы сервера сливаются с копией (mergeServerAnswers); сервер
         * говорит «закончена» — его конец и ответы. Фоновая сверка ничего не бросает: тренировки нет здесь или она
         * закончена, нет сети, 404 или 409, сбой сервера (он уже в отчёте) — копия остаётся как была. Возвращает копию
         * после сверки или null.
         */
        suspend fun reconcile(trainingId: String): StoredTraining? {
            val sessionId = currentSession() ?: return null
            withContext(io) { load() }
            if (session.ensureOwner(sessionId) is ApiResult.Failed) return null
            val before = trainings.value[trainingId]?.takeUnless { it.isFinished } ?: return null
            val fetched = (fetch(trainingId, sessionId) as? Fetched.Ok)?.session ?: return null
            val now = clock.millis()
            val server =
                try {
                    // Законченная там — начало и конец по часам сервера; иначе начало остаётся по часам этого устройства.
                    if (fetched.finishedAt != null) loadedTraining(fetched, now) else storedTraining(fetched, before.startedAtMillis)
                } catch (bad: kotlinx.serialization.SerializationException) {
                    reporter.report("training reconcile decode: ${bad.message}", route = ROUTE)
                    return null
                }
            if (server.total != before.total) {
                // Та же тренировка с другим числом заданий — ответ не по договору; сливать по позициям нельзя.
                reporter.report("training reconcile: ${server.total} items on server, ${before.total} here", route = ROUTE)
                return null
            }
            var result: StoredTraining? = null
            edits.withLock {
                val current = trainings.value[trainingId] ?: return null
                val next =
                    when {
                        current.isFinished -> current
                        server.isFinished -> server.copy(creationOrder = current.creationOrder)
                        else -> mergeServerAnswers(current, server, before, now)
                    }
                result = next
                if (next != current) write(sessionId) { store.put(next) }
            }
            return result
        }

        private sealed interface Fetched {
            data class Ok(
                val session: dev.greprepapp.api.models.TrainingSession,
            ) : Fetched

            data object Missing : Fetched

            data class Failed(
                val problem: TrainingProblem,
            ) : Fetched
        }

        /** Сессия с сервера для текущего входа. 404 и 409 — Missing; 401 — выход на вход; сбой сервера — в отчёт. */
        private suspend fun fetch(
            trainingId: String,
            sessionId: Long,
        ): Fetched {
            val owner = session.ensureOwner(sessionId)
            if (owner is ApiResult.Failed) return Fetched.Failed(owner.failure.problem())
            val result = apiCall { api.getTraining(trainingId) }
            if (!session.isCurrent(sessionId)) return Fetched.Failed(TrainingProblem.Failed)
            return when (result) {
                is ApiResult.Ok -> {
                    Fetched.Ok(result.value)
                }

                is ApiResult.Failed -> {
                    val failure = result.failure
                    if (failure is ApiFailure.Server && failure.status in TRAINING_GONE) {
                        Fetched.Missing
                    } else {
                        handle(failure, sessionId, "load")
                        Fetched.Failed(failure.problem())
                    }
                }
            }
        }

        private fun nextCreationOrder(): Long =
            (
                store.trainings.value.values
                    .maxOfOrNull { it.creationOrder } ?: 0
            ) + 1

        suspend fun options(exam: dev.greprepapp.api.models.Exam = dev.greprepapp.api.models.Exam.GRE): ApiResult<TrainingOptions> {
            val id = currentSession()
            val result = apiCall { api.getTrainingOptions(exam = exam, types = SUPPORTED) }
            if (result is ApiResult.Failed && id != null) handle(result.failure, id, "options")
            return result
        }

        /** Начать: сессия со всеми заданиями и разборами ложится на устройство целиком. */
        suspend fun start(request: TrainingRequest): StartResult {
            val id = currentSession() ?: return StartResult.Failed(TrainingProblem.Failed)
            val owner = session.ensureOwner(id)
            if (owner is ApiResult.Failed) {
                return StartResult.Failed(if (owner.failure == ApiFailure.Offline) TrainingProblem.Offline else TrainingProblem.Failed)
            }
            return when (val result = apiCall { api.startTraining(request) }) {
                is ApiResult.Ok -> {
                    val stored = StoredTraining(session = result.value, startedAtMillis = clock.millis())
                    val saved =
                        edits.withLock {
                            write(id) {
                                store.put(stored.copy(creationOrder = nextCreationOrder()))
                                prune()
                            }
                        }
                    if (saved) justStarted += stored.id
                    if (saved) StartResult.Started(stored.id) else StartResult.Failed(TrainingProblem.Failed)
                }

                is ApiResult.Failed -> {
                    val failure = result.failure
                    if (failure is ApiFailure.Server && failure.code == NO_QUESTIONS) {
                        StartResult.NoQuestions
                    } else {
                        handle(failure, id, "start")
                        StartResult.Failed(if (failure == ApiFailure.Offline) TrainingProblem.Offline else TrainingProblem.Failed)
                    }
                }
            }
        }

        /**
         * Действие человека — в области приложения, а не экрана: закрыл тренировку сразу после нажатия — запись
         * всё равно доходит. Старт без диспетчеризации: до первой приостановки код идёт в порядке нажатий, и очередь
         * к замку правок (честный Mutex) — тоже.
         */
        private fun durable(block: suspend () -> Unit) {
            scope.launch(start = CoroutineStart.UNDISPATCHED) { block() }
        }

        fun recordAnswer(
            trainingId: String,
            position: Int,
            response: Response,
            dontKnow: Boolean = false,
            flagged: Boolean = false,
            elapsedMs: Int = 0,
        ) = durable { answer(trainingId, position, response, dontKnow, flagged, elapsedMs) }

        fun recordPosition(
            trainingId: String,
            position: Int,
        ) = durable { moveTo(trainingId, position) }

        fun recordFinish(
            trainingId: String,
            timedOut: Boolean,
            unattended: Boolean = false,
        ) = durable { finish(trainingId, timedOut, unattended) }

        fun recordReport(
            questionId: String,
            report: QuestionReport,
        ): Deferred<Boolean> = scope.async(start = CoroutineStart.UNDISPATCHED) { report(questionId, report) }

        /** Ответ на позицию: ложится на устройство и встаёт в очередь отправки. */
        suspend fun answer(
            trainingId: String,
            position: Int,
            response: Response,
            dontKnow: Boolean = false,
            flagged: Boolean = false,
            elapsedMs: Int = 0,
        ) {
            val given =
                RecordedAnswer(
                    position = position,
                    response = response,
                    dontKnow = dontKnow,
                    flagged = flagged,
                    answeredAt = clock.instant().toString(),
                    elapsedMs = elapsedMs.coerceIn(0, MAX_ELAPSED_MS),
                )
            edit(trainingId) { t ->
                if (t.isFinished || position !in 0 until t.total) {
                    t
                } else {
                    t.copy(
                        answers = t.answers + (position to given),
                        unsent = if (t.rejected) emptySet() else t.unsent + position,
                        activeAtMillis = clock.millis(),
                    )
                }
            }
            requestSync()
        }

        /** Где человек остановился — чтобы «Продолжить» открыло тот же вопрос. */
        suspend fun moveTo(
            trainingId: String,
            position: Int,
        ) {
            edit(trainingId) { t -> if (position in 0 until t.total) t.copy(position = position) else t }
        }

        /**
         * Конец тренировки. Время «Проверки» вышло — конец в её срок, а не сейчас, как у веба: длительность не растёт от
         * того, когда открыли экран. unattended — закрыта по сроку без того, чтобы на неё смотрели (открыли после срока):
         * итог тогда подтверждает сервер (closedByDeadline).
         */
        suspend fun finish(
            trainingId: String,
            timedOut: Boolean,
            unattended: Boolean = false,
        ) {
            val now = clock.millis()
            edit(trainingId) { t ->
                if (t.isFinished) {
                    t
                } else {
                    // Срок — только у «Проверки» с лимитом; вышел он (или сессия сама кончилась по времени) — конец в срок.
                    val deadline =
                        t.session.timeLimitSeconds
                            ?.takeIf { t.isCheck && (timedOut || TrainingRules.remainingSeconds(t, now) == 0) }
                            ?.let { Instant.ofEpochMilli(t.startedAtMillis).plusSeconds(it.toLong()) }
                    val expired = deadline != null
                    val end = deadline ?: Instant.ofEpochMilli(now)
                    t.copy(
                        finish = TrainingFinish(finishedAt = end.toString(), timedOut = expired || timedOut),
                        finishSent = t.rejected,
                        closedByDeadline = unattended,
                    )
                }
            }
            requestSync()
        }

        /** «Сообщить об ошибке»: без сети жалоба ждёт в очереди. */
        suspend fun report(
            questionId: String,
            report: QuestionReport,
        ): Boolean {
            val id = currentSession() ?: return false
            val saved =
                edits.withLock {
                    try {
                        // Проверка владельца нужна отправке, а запись в очередь — даже без /me и сети.
                        session.writeIfCurrent(id) { store.putReports(store.reports.value + PendingReport(questionId, report)) }
                    } catch (failure: IOException) {
                        reporter.report("training report write failed: ${failure.javaClass.simpleName}", route = ROUTE)
                        false
                    }
                }
            if (saved) requestSync()
            return saved
        }

        private suspend fun edit(
            trainingId: String,
            sessionId: Long? = currentSession(),
            change: (StoredTraining) -> StoredTraining,
        ) {
            val id = sessionId ?: return
            edits.withLock {
                val current = withContext(io) { store.get(trainingId) } ?: return
                val next = change(current)
                if (next != current) write(id) { store.put(next) }
            }
        }

        /** Запись для входа id; не записалось на диск — в отчёт (в памяти изменение уже есть). */
        private suspend fun write(
            id: Long,
            block: () -> Unit,
        ): Boolean =
            try {
                session.writeIfCurrent(id, block)
            } catch (failure: IOException) {
                // Только класс: в тексте ошибки — путь к файлу.
                reporter.report("training write failed: ${failure.javaClass.simpleName}", route = ROUTE)
                true
            }

        /**
         * Уборка: старые законченные и отправленные — прочь, последние несколько остаются для разбора. Брошенные
         * незаконченные — прочь, когда их ответы дошли до сервера: продолжить на главной можно только ту, с которой
         * работали последней (начали, взяли из истории или отвечали), а остальные открываются из истории снова — с
         * сервера. Тренировки открытых экранов (hold) не трогаются.
         */
        private fun prune() {
            val all =
                store.trainings.value.values
                    .filterNot { held.containsKey(it.id) }
            all
                .filter { it.isFinished && it.isSynced }
                .sortedWith(compareByDescending<StoredTraining> { it.startedAtMillis }.thenByDescending { it.creationOrder })
                .drop(KEEP_FINISHED)
                .forEach { store.remove(it.id) }
            // Порядок запуска хранится в файле: порядок карты после чтения файлов не гарантирован.
            val unfinished =
                store.trainings.value.values
                    .filterNot { it.isFinished }
                    .sortedWith(compareByDescending<StoredTraining> { it.lastActivityMillis() }.thenByDescending { it.creationOrder })
            unfinished.drop(1).filter { it.unsent.isEmpty() && !held.containsKey(it.id) }.forEach { store.remove(it.id) }
        }

        fun requestSync() {
            scope.launch(io) { sync() }
        }

        /**
         * Отправить всё накопленное. Одновременно идёт одна отправка; просьба во время неё — ещё один круг после.
         * Нет сети или сервер не в себе — круг обрывается и повторится по следующему поводу.
         */
        suspend fun sync() {
            while (true) {
                if (!syncing.tryLock()) {
                    syncAgain = true
                    return
                }
                try {
                    do {
                        syncAgain = false
                        syncOnce()
                    } while (syncAgain)
                } finally {
                    syncing.unlock()
                }
                // Просьба могла прийти между последней проверкой и снятием замка — тогда ещё круг.
                if (!syncAgain) return
            }
        }

        private suspend fun syncOnce() {
            val id = currentSession() ?: return
            withContext(io) { load() }
            if (session.ensureOwner(id) is ApiResult.Failed) return
            finishExpired()
            var changed = false
            try {
                for (t in store.trainings.value.values
                    .sortedBy { it.startedAtMillis }) {
                    val sending = !t.rejected && t.unsent.isNotEmpty()
                    when (sendAnswers(t, id)) {
                        Sent.Stop -> return
                        Sent.Later -> continue
                        Sent.Done -> if (sending) changed = true
                    }
                    val fresh = store.trainings.value[t.id] ?: continue
                    if (fresh.finish != null && !fresh.finishSent && fresh.unsent.isEmpty()) {
                        when (sendFinish(fresh, id)) {
                            Sent.Stop -> return
                            Sent.Done -> changed = true
                            Sent.Later -> Unit
                        }
                    }
                }
                sendReports(id)
                edits.withLock { write(id) { prune() } }
            } finally {
                if (changed && session.isCurrent(id)) sentChanges.tryEmit(Unit)
            }
        }

        /** «Проверка», у которой вышло время без экрана (приложение закрыли), заканчивается на её же сроке. */
        private suspend fun finishExpired() {
            store.trainings.value.values.filter { !it.isFinished && isExpired(it) }.forEach { t ->
                val limit = t.session.timeLimitSeconds ?: return@forEach
                val end = Instant.ofEpochMilli(t.startedAtMillis).plusSeconds(limit.toLong()).toString()
                edit(
                    t.id,
                ) { cur -> if (cur.isFinished) cur else cur.copy(finish = TrainingFinish(end, timedOut = true), closedByDeadline = true) }
            }
        }

        /** Чем кончилась отправка: дошло (или выброшено как наш баг), отложить эту и идти дальше, прервать круг. */
        private enum class Sent { Done, Later, Stop }

        private suspend fun sendAnswers(
            t: StoredTraining,
            id: Long,
        ): Sent {
            if (t.rejected || t.unsent.isEmpty()) return Sent.Done
            val sent = t.unsent.sorted().mapNotNull { t.answers[it]?.toGivenAnswer() }
            return sendAnswerBatch(t.id, sent, id)
        }

        private suspend fun sendAnswerBatch(
            trainingId: String,
            sent: List<GivenAnswer>,
            id: Long,
        ): Sent {
            val result = apiCallNoContent { api.submitTrainingAnswers(trainingId, AnswerBatch(sent)) }
            if (!session.isCurrent(id)) return Sent.Stop
            val failure = (result as? ApiResult.Failed)?.failure as? ApiFailure.Server
            if (failure?.status in TRAINING_GONE) {
                reporter.report("training rejected: ${failure?.code}", route = ROUTE, requestId = failure?.requestId)
                edit(trainingId, id) { it.copy(unsent = emptySet(), finishSent = true, rejected = true) }
                return Sent.Later
            }
            if (sent.size > 1 && failure != null && (failure.status == 422 || (failure.status == 400 && failure.code == "bad_request"))) {
                var outcome = Sent.Done
                for (answer in sent) {
                    when (sendAnswerBatch(trainingId, listOf(answer), id)) {
                        Sent.Stop -> {
                            return Sent.Stop
                        }

                        Sent.Later -> {
                            if (store.trainings.value[trainingId]?.rejected == true) return Sent.Later
                            outcome = Sent.Later
                        }

                        Sent.Done -> {
                            continue
                        }
                    }
                }
                return outcome
            }
            return settle(result, id, "answers") {
                // Убрать из очереди только то, что не поменялось, пока ответ летел: новый ответ «Проверки» уйдёт следом.
                edit(trainingId, id) { cur -> cur.copy(unsent = cur.unsent.filterNot { cur.answers[it]?.toGivenAnswer() in sent }.toSet()) }
            }
        }

        private suspend fun sendFinish(
            t: StoredTraining,
            id: Long,
        ): Sent {
            val finish = t.finish ?: return Sent.Done
            val result = apiCall { api.finishTraining(t.id, finish) }
            if (!session.isCurrent(id)) return Sent.Stop
            return settle(result, id, "finish") { edit(t.id, id) { it.copy(finishSent = true) } }
        }

        private suspend fun sendReports(id: Long) {
            for (pending in store.reports.value) {
                val result = apiCallNoContent { api.reportQuestion(pending.questionId, pending.report.copy(reportId = pending.reportId)) }
                if (!session.isCurrent(id)) return
                val sent =
                    settle(result, id, "report") {
                        edits.withLock { write(id) { store.putReports(store.reports.value - pending) } }
                    }
                if (sent == Sent.Stop) return
            }
        }

        /**
         * Итог отправки. Успех — done. Отказ, который не пройдёт и потом (400, 404, 409, 410, 422), — наш баг
         * (клиент и сервер разошлись): в отчёт и тоже done, иначе очередь застрянет навсегда. Нет сети и конец
         * входа — круг прервать. 5xx и отказы, которые могут пройти позже (403 — подписка вернётся, 408, 429),
         * — эту отложить, остальные отправлять: одна сломанная тренировка не держит очередь.
         */
        private suspend fun <T> settle(
            result: ApiResult<T>,
            id: Long,
            what: String,
            done: suspend () -> Unit,
        ): Sent =
            when (result) {
                is ApiResult.Ok -> {
                    done()
                    Sent.Done
                }

                is ApiResult.Failed -> {
                    val failure = result.failure
                    handle(failure, id, what)
                    when {
                        failure == ApiFailure.Offline || failure == ApiFailure.Unauthorized -> {
                            Sent.Stop
                        }

                        failure is ApiFailure.Server && failure.status in PERMANENT -> {
                            reporter.report("training $what rejected: ${failure.code}", route = ROUTE, requestId = failure.requestId)
                            done()
                            Sent.Done
                        }

                        else -> {
                            Sent.Later
                        }
                    }
                }
            }

        private fun handle(
            failure: ApiFailure,
            id: Long,
            what: String,
        ) {
            when {
                failure == ApiFailure.Unauthorized -> session.handleUnauthorized(id)
                failure.isReportable -> reporter.report("training $what: $failure", route = ROUTE, requestId = failure.requestIdOrNull)
            }
        }

        companion object {
            /** Типы, которые приложение умеет показывать: о других сервер не расскажет (договор, options). */
            val SUPPORTED: List<QuestionType> =
                listOf(
                    QuestionType.TEXT_COMPLETION,
                    QuestionType.SENTENCE_EQUIVALENCE,
                    QuestionType.QUANTITATIVE_COMPARISON,
                    QuestionType.MULTIPLE_CHOICE,
                    QuestionType.MULTIPLE_CHOICE_MULTI,
                    QuestionType.NUMERIC_ENTRY,
                    QuestionType.SELECT_IN_PASSAGE,
                )
            val CAPABILITIES: String = SUPPORTED.joinToString(",") { it.value } + ",passage,figure"
            private const val NO_QUESTIONS = "no_questions"
            private const val KEEP_FINISHED = 3
            private const val MAX_ELAPSED_MS = 86_400_000

            /** Отказы, которые при повторе не пройдут: запрос не по договору. */
            private val PERMANENT = setOf(400, 404, 409, 410, 422)
            private val TRAINING_GONE = setOf(404, 409, 410)
            private const val ROUTE = "training"
        }
    }
