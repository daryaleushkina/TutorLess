package dev.greprepapp.app.feature.essay

import dev.greprepapp.api.ApiFailure
import dev.greprepapp.api.ApiResult
import dev.greprepapp.api.apiCall
import dev.greprepapp.api.apiCallIgnoringBody
import dev.greprepapp.api.apiCallNoContent
import dev.greprepapp.api.apis.EssaysApi
import dev.greprepapp.api.models.Essay
import dev.greprepapp.api.models.EssayBody
import dev.greprepapp.api.models.EssayEvaluate
import dev.greprepapp.api.models.EssayEvaluated
import dev.greprepapp.api.models.EssayList
import dev.greprepapp.api.models.EssayQuota
import dev.greprepapp.api.models.EssayRewriteRequest
import dev.greprepapp.api.models.EssayRewritten
import dev.greprepapp.api.models.EssayStart
import dev.greprepapp.api.models.EssayTopics
import dev.greprepapp.app.core.AppScope
import dev.greprepapp.app.core.IoDispatcher
import dev.greprepapp.app.core.report.ClientErrorReporter
import dev.greprepapp.app.core.session.SessionManager
import dev.greprepapp.app.core.session.SessionState
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.IOException
import java.time.Clock
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Qualifier
import javax.inject.Singleton

/**
 * Клиент эссе с долгим сроком ответа: оценка и проверка абзаца идут к модели синхронно, до 60 с на сервере (договор,
 * evaluateEssay). С обычным сроком 30 с телефон бросал бы ответ, который сервер всё равно доводит до конца.
 */
@Qualifier
@Retention(AnnotationRetention.BINARY)
annotation class EssayScoring

/** Чем кончилось действие с эссе — в тех словах, в которых экран выбирает текст (по коду договора, а не по message). */
enum class EssayProblem {
    /** Нет сети или сервер недоступен (прокси 502–504, обрыв). */
    Offline,

    /** Сбой без своего текста: «не получилось», повторить. */
    Failed,

    /**
     * Эссе нет: 404 с кодом договора not_found — чужое или удалено. 404 без кода (страница прокси, а не наш сервер) — это
     * Failed: эссе могло остаться, и его текст не стирается (как у веба, removeEssay и EssayScreen).
     */
    Missing,

    /** 409 no_essay_topics — «Темы скоро появятся». */
    NoTopics,

    /** 409 essay_read_only — эссе пробника не правится. */
    ReadOnly,

    /** 409 essay_not_scored — абзац проверяется только после оценки. */
    NotScored,

    /** 409 essay_evaluation_pending — оценка или проверка этого эссе уже идёт: ждать её, а не отправлять снова. */
    Pending,

    /**
     * 409 essay_evaluations_busy — у человека уже идут две оценки других эссе (#80): оценка этого не начата, ждать нечего —
     * окончательный отказ со своим текстом, а не ожидание, как у Pending.
     */
    Busy,

    /** 422 essay_too_short — меньше 50 слов; лимит не тратится. */
    TooShort,

    /** 422 essay_meta_text — в тексте пометки об оценке; лимит не тратится. */
    MetaText,

    /** 403 essay_limit_reached — оценки периода закончились. */
    LimitReached,

    /** 503 essay_scoring_unavailable — оценка выключена; текст сохранён. */
    ScoringUnavailable,

    /** 502 essay_scoring_failed — модель не ответила; оценка не потрачена. */
    ScoringFailed,
}

sealed interface EssayResult<out T> {
    data class Ok<T>(
        val value: T,
    ) : EssayResult<T>

    data class Failed(
        val problem: EssayProblem,
    ) : EssayResult<Nothing>
}

/**
 * Эссе с оценкой (X8–X10): темы, начало, черновик на устройстве и на сервере, оценка, проверка абзаца, «Мои эссе».
 * Остаток оценок приходит с темами, списком и каждой оценкой — экраны берут последний известный (quota) для текущего
 * входа: после выхода чужой остаток не показывается. Сохранение черновика идёт в области приложения: закрыл экран сразу
 * после буквы — текст всё равно уходит.
 */
@Singleton
class EssayRepository
    @Inject
    constructor(
        private val api: EssaysApi,
        @param:EssayScoring private val scoring: EssaysApi,
        private val drafts: EssayDraftStore,
        private val session: SessionManager,
        private val reporter: ClientErrorReporter,
        private val clock: Clock,
        @param:AppScope private val scope: CoroutineScope,
        @param:IoDispatcher private val io: CoroutineDispatcher,
    ) {
        private data class KnownQuota(
            val sessionId: Long,
            val quota: EssayQuota,
        )

        private val known = MutableStateFlow<KnownQuota?>(null)
        private val sending = Mutex()
        private val persisting = ConcurrentHashMap.newKeySet<String>()
        private val diskFailed = ConcurrentHashMap.newKeySet<String>()
        private val unreachable = ConcurrentHashMap.newKeySet<String>()
        private val unsafe = MutableStateFlow<Set<String>>(emptySet())
        private val deleted = MutableStateFlow<Set<String>>(emptySet())

        /**
         * Эссе, чей последний текст есть только в памяти: на диск не записался, а сервер недоступен (последняя отправка
         * не прошла). Надёжной копии нет — это показывается на экране, а не только в отчёте; запись на диск или принятая
         * сервером отправка снимают пометку.
         */
        val unsafeDrafts: StateFlow<Set<String>> = unsafe.asStateFlow()

        /**
         * Эссе, удалённые с этого устройства (#78): «Мои эссе» убирают их сразу, не дожидаясь нового списка, и не возвращают,
         * если список, запрошенный до удаления, пришёл после него.
         */
        val deletedEssays: StateFlow<Set<String>> = deleted.asStateFlow()

        /** Последний известный остаток оценок текущего входа; null — ещё не приходил. */
        val quota: Flow<EssayQuota?> =
            combine(known, session.state) { quota, state -> quota?.takeIf { (state as? SessionState.SignedIn)?.id == it.sessionId }?.quota }

        suspend fun topics(): EssayResult<EssayTopics> =
            call("topics", { api.listEssayTopics() }) { sessionId, topics ->
                know(sessionId, topics.quota)
                topics
            }

        suspend fun list(): EssayResult<EssayList> =
            call("list", { api.listEssays() }) { sessionId, list ->
                know(sessionId, list.quota)
                list
            }

        /**
         * Эссе с сервера — по часам устройства в момент получения (#79, essayOnDevice): по нему идёт таймер 30 минут. Эссе
         * нет (404 not_found — удалено с другого устройства): черновик больше никуда не уйдёт, а это личный текст — он
         * стирается с устройства, как у веба (EssayScreen, essayDrafts.remove). Так при открытии, при сверке перед оценкой
         * и в ожидании оценки.
         */
        suspend fun essay(essayId: String): EssayResult<Essay> {
            val sessionId = current() ?: return EssayResult.Failed(EssayProblem.Failed)
            val result = call("get", { api.getEssay(essayId) }) { _, essay -> essayOnDevice(essay, clock.instant()) }
            if (result == EssayResult.Failed(EssayProblem.Missing)) drop(sessionId, essayId)
            return result
        }

        /** Эссе с сервера и черновик устройства, прочитанные вместе (open). */
        data class Opened(
            val essay: Essay,
            val draft: EssayDraft?,
        )

        /**
         * Открыть эссе для письма: текст сервера и черновик устройства одним снимком, после отправки, которая уже в пути
         * (тот же замок, что у sendDraft). Ушли с эссе посреди сохранения и сразу открыли снова — иначе сервер отдал бы
         * прошлый текст, а ответ на сохранение тем временем стёр бы принятый черновик (#107): экран показал бы прошлое,
         * и следующая правка затёрла бы на сервере продолжение (внешнее ревью).
         */
        suspend fun open(essayId: String): EssayResult<Opened> =
            sending.withLock {
                when (val result = essay(essayId)) {
                    is EssayResult.Ok -> EssayResult.Ok(Opened(result.value, draft(essayId)))
                    is EssayResult.Failed -> result
                }
            }

        suspend fun start(request: EssayStart): EssayResult<Essay> =
            call("start", { api.startEssay(request) }) { _, essay -> essayOnDevice(essay, clock.instant()) }

        /**
         * Удалить эссе тренировки насовсем (#78, решение Даши 14.12.2026): на сервере, затем черновик на устройстве. 404
         * not_found — эссе уже удалено (с другого устройства): тоже удалено. Отказ (нет сети, идёт оценка — Pending, 404 без
         * кода договора) — черновик на месте.
         * Отправка черновика, которая в пути, после удаления получит 404 и черновик уже не вернёт (EssayDraftStore.markSent).
         * Запрос и уборка идут в области приложения: ушли с экрана, пока удаление в пути (пустой черновик удаляется без
         * окна), — черновик и «Мои эссе» всё равно узнают, чем кончилось.
         */
        suspend fun delete(essayId: String): EssayResult<Unit> = scope.async { deleteNow(essayId) }.await()

        private suspend fun deleteNow(essayId: String): EssayResult<Unit> {
            val sessionId = current() ?: return EssayResult.Failed(EssayProblem.Failed)
            val result = apiCallNoContent { api.deleteEssay(essayId) }
            if (result is ApiResult.Failed) {
                val problem = problem(sessionId, result.failure, "delete")
                if (problem != EssayProblem.Missing) return EssayResult.Failed(problem)
            }
            // Поздний ответ прошлого входа ничего не трогает: черновики и список — уже другого человека.
            if (!session.isCurrent(sessionId)) return EssayResult.Failed(EssayProblem.Failed)
            drop(sessionId, essayId)
            deleted.update { it + essayId }
            return EssayResult.Ok(Unit)
        }

        /**
         * Черновик на устройстве: набранное, но, возможно, ещё не отправленное. Только если черновики — этого человека
         * (ensureOwner: после 401 и нового входа токен другой); не подтвердилось — черновика как бы нет.
         */
        suspend fun draft(essayId: String): EssayDraft? {
            val sessionId = current() ?: return null
            if (session.ensureOwner(sessionId) is ApiResult.Failed) return null
            return withContext(io) { drafts.get(essayId) }
        }

        /**
         * Человек набрал текст: в память сразу (сохранение на сервер возьмёт именно его), на диск — следом, по одной записи
         * за раз: пока пишется прошлый текст, буквы копятся, и следующая запись берёт последний.
         */
        fun keepDraft(
            essayId: String,
            body: String,
            savedAtMillis: Long,
        ): Long? {
            val sessionId = current() ?: return null
            val mark = drafts.remember(essayId, body, savedAtMillis)
            if (!persisting.add(essayId)) return mark
            scope.launch(io) {
                persisting.remove(essayId)
                try {
                    session.writeIfCurrent(sessionId) { drafts.persist(essayId) }
                    diskFailed -= essayId
                } catch (failure: IOException) {
                    // Текст остаётся в памяти и уходит на сервер раз в две секунды; без диска потерять можно только хвост.
                    diskFailed += essayId
                    reporter.report("essay draft write failed: ${failure.javaClass.simpleName}", route = EssayDraftStore.ROUTE)
                }
                updateUnsafe(essayId)
            }
            return mark
        }

        private fun updateUnsafe(essayId: String) {
            val atRisk = essayId in diskFailed && essayId in unreachable
            unsafe.update { if (atRisk) it + essayId else it - essayId }
        }

        private fun forgetRisk(essayId: String) {
            diskFailed -= essayId
            unreachable -= essayId
            updateUnsafe(essayId)
        }

        /** Отправить черновик в фоне приложения: уход с экрана и сворачивание не отменяют отправку. */
        fun flush(essayId: String) {
            scope.launch { sendDraft(essayId) }
        }

        /**
         * Отправить последний набранный текст, если сервер его ещё не получил. Ok — у сервера тот же текст, что на экране:
         * после этого можно оценивать. По одному запросу за раз: поздний текст не обгоняет ранний в пути.
         */
        suspend fun sendDraft(essayId: String): EssayResult<Unit> =
            sending.withLock {
                val sessionId = current() ?: return@withLock EssayResult.Failed(EssayProblem.Failed)
                val owner = session.ensureOwner(sessionId)
                if (owner is ApiResult.Failed) {
                    return@withLock EssayResult.Failed(
                        if (owner.failure ==
                            ApiFailure.Offline
                        ) {
                            EssayProblem.Offline
                        } else {
                            EssayProblem.Failed
                        },
                    )
                }
                val draft = withContext(io) { drafts.startSending(essayId) }
                if (draft == null || !draft.unsent) return@withLock EssayResult.Ok(Unit)
                val body = EssayBody(draft.body, Instant.ofEpochMilli(draft.savedAtMillis).toString())
                // Условную запись (If-Match с версией) приложение пока не шлёт: без неё сервер пишет по-старому —
                // самый поздний текст по savedAt — и отвечает 204; 200 с версией бывает только с If-Match.
                when (val result = apiCallIgnoringBody { api.saveEssay(essayId, body) }) {
                    is ApiResult.Ok -> {
                        write(sessionId) { drafts.markSent(essayId, draft.savedAtMillis, draft.body) }
                        // Копия теперь на сервере.
                        unreachable -= essayId
                        updateUnsafe(essayId)
                        EssayResult.Ok(Unit)
                    }

                    is ApiResult.Failed -> {
                        val problem = problem(sessionId, result.failure, "save")
                        // Эссе не правится или его нет: черновик больше никуда не уйдёт.
                        if (problem == EssayProblem.ReadOnly || problem == EssayProblem.Missing) {
                            drop(sessionId, essayId)
                        } else {
                            unreachable += essayId
                            updateUnsafe(essayId)
                        }
                        EssayResult.Failed(problem)
                    }
                }
            }

        /** Оценка пришла не ответом на evaluate, а при ожидании (ответ потерялся): черновик оценённого эссе не нужен. */
        suspend fun forgetDraft(essayId: String) {
            val sessionId = current() ?: return
            drop(sessionId, essayId)
        }

        /** Черновик эссе, которое больше не пишется, — с устройства (только для входа, при котором ушёл запрос). */
        private suspend fun drop(
            sessionId: Long,
            essayId: String,
        ) {
            write(sessionId) { drafts.remove(essayId) }
            forgetRisk(essayId)
        }

        /** Оценка (X10). Удалась — черновик не нужен: оценённое эссе больше не пишется. */
        suspend fun evaluate(
            essayId: String,
            minutes: Int?,
        ): EssayResult<EssayEvaluated> {
            val result =
                call("evaluate", { scoring.evaluateEssay(essayId, EssayEvaluate(minutes)) }) { sessionId, evaluated ->
                    know(sessionId, evaluated.quota)
                    write(sessionId) { drafts.remove(essayId) }
                    evaluated
                }
            if (result is EssayResult.Ok) forgetRisk(essayId)
            if (result == EssayResult.Failed(EssayProblem.LimitReached)) refreshQuota()
            return result
        }

        /** Проверка переписанного абзаца: «было — стало» и новый текст эссе, без нового балла. */
        suspend fun rewrite(
            essayId: String,
            paragraph: Int,
            text: String,
        ): EssayResult<EssayRewritten> {
            val result =
                call("rewrite", { scoring.rewriteEssayParagraph(essayId, EssayRewriteRequest(paragraph, text)) }) { sessionId, rewritten ->
                    know(sessionId, rewritten.quota)
                    rewritten
                }
            if (result == EssayResult.Failed(EssayProblem.LimitReached)) refreshQuota()
            return result
        }

        /**
         * Свежий остаток: лимит кончился (нужна дата сброса) или оценка пришла не ответом, а ожиданием (ответ с остатком
         * потерялся). Не вышло — остаётся прежний.
         */
        suspend fun refreshQuota() {
            list()
        }

        private suspend fun <T : Any, R> call(
            what: String,
            request: suspend () -> retrofit2.Response<T>,
            onOk: suspend (Long, T) -> R,
        ): EssayResult<R> {
            val sessionId = current() ?: return EssayResult.Failed(EssayProblem.Failed)
            return when (val result = apiCall(request)) {
                is ApiResult.Ok -> {
                    // Поздний ответ прошлого входа не попадает на экран нового.
                    if (!session.isCurrent(
                            sessionId,
                        )
                    ) {
                        EssayResult.Failed(EssayProblem.Failed)
                    } else {
                        EssayResult.Ok(onOk(sessionId, result.value))
                    }
                }

                is ApiResult.Failed -> {
                    EssayResult.Failed(problem(sessionId, result.failure, what))
                }
            }
        }

        private fun problem(
            sessionId: Long,
            failure: ApiFailure,
            what: String,
        ): EssayProblem =
            when (failure) {
                ApiFailure.Offline -> {
                    EssayProblem.Offline
                }

                ApiFailure.Unauthorized -> {
                    session.handleUnauthorized(sessionId)
                    EssayProblem.Failed
                }

                is ApiFailure.Server -> {
                    CODES[failure.code] ?: run {
                        report(what, failure)
                        EssayProblem.Failed
                    }
                }

                is ApiFailure.Unexpected -> {
                    report(what, failure)
                    EssayProblem.Failed
                }
            }

        private fun report(
            what: String,
            failure: ApiFailure,
        ) {
            if (failure.isReportable) {
                reporter.report(
                    "essay $what: $failure",
                    route = EssayDraftStore.ROUTE,
                    requestId = failure.requestIdOrNull,
                )
            }
        }

        private fun know(
            sessionId: Long,
            quota: EssayQuota,
        ) {
            known.value = KnownQuota(sessionId, quota)
        }

        /** Запись черновика — только для того входа, при котором ушёл запрос; сбой диска — в отчёт, а не падение. */
        private suspend fun write(
            sessionId: Long,
            change: () -> Unit,
        ) {
            try {
                session.writeIfCurrent(sessionId, change)
            } catch (failure: IOException) {
                reporter.report("essay draft write failed: ${failure.javaClass.simpleName}", route = EssayDraftStore.ROUTE)
            }
        }

        private fun current(): Long? = (session.state.value as? SessionState.SignedIn)?.id

        private companion object {
            /** Коды договора с текстом на экране (api/openapi.yaml, Error.code). */
            val CODES =
                mapOf(
                    "not_found" to EssayProblem.Missing,
                    "no_essay_topics" to EssayProblem.NoTopics,
                    "essay_read_only" to EssayProblem.ReadOnly,
                    "essay_not_scored" to EssayProblem.NotScored,
                    "essay_evaluation_pending" to EssayProblem.Pending,
                    "essay_evaluations_busy" to EssayProblem.Busy,
                    "essay_too_short" to EssayProblem.TooShort,
                    "essay_meta_text" to EssayProblem.MetaText,
                    "essay_limit_reached" to EssayProblem.LimitReached,
                    "essay_scoring_unavailable" to EssayProblem.ScoringUnavailable,
                    "essay_scoring_failed" to EssayProblem.ScoringFailed,
                )
        }
    }
