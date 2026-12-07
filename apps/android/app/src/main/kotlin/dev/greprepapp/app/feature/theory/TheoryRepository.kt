package dev.greprepapp.app.feature.theory

import dev.greprepapp.api.ApiFailure
import dev.greprepapp.api.ApiResult
import dev.greprepapp.api.apiCall
import dev.greprepapp.api.apis.TheoryApi
import dev.greprepapp.api.models.TheoryArticle
import dev.greprepapp.app.core.AppScope
import dev.greprepapp.app.core.IoDispatcher
import dev.greprepapp.app.core.report.ClientErrorReporter
import dev.greprepapp.app.core.session.SessionManager
import dev.greprepapp.app.core.session.SessionState
import dev.greprepapp.app.feature.training.TrainingProblem
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException
import java.time.Clock
import javax.inject.Inject
import javax.inject.Singleton

/** Что ответил сервер на статью. */
sealed interface TheoryFetch {
    data class Loaded(
        val article: TheoryArticle,
    ) : TheoryFetch

    /** Статьи нет: сняли или тема пропала. Копию на устройстве не показываем. */
    data object Missing : TheoryFetch

    data class Failed(
        val problem: TrainingProblem,
    ) : TheoryFetch
}

/**
 * Теория по теме (макет R18): GET /api/theory/{topicId} и копия на устройстве. Сеть — первой: статью могли
 * поправить; без сети экран показывает сохранённую копию. Запись на диск — только для того входа, при котором ушёл
 * запрос (writeIfCurrent): выход стирает теорию, и поздний ответ не возвращает её на диск.
 */
@Singleton
class TheoryRepository
    @Inject
    constructor(
        private val api: TheoryApi,
        private val store: TheoryStore,
        private val session: SessionManager,
        private val reporter: ClientErrorReporter,
        private val clock: Clock,
        @param:AppScope private val scope: CoroutineScope,
        @param:IoDispatcher private val io: CoroutineDispatcher,
    ) {
        private val prefetching = mutableSetOf<String>()

        init {
            // Минуты сохранённых статей нужны строке темы сразу, без запроса.
            scope.launch(io) { store.load() }
        }

        /** Минуты статей на устройстве — для строки «Тема: … · теория N мин». */
        val minutes: StateFlow<Map<String, Int>> = store.minutes

        /** Копия с устройства: экран открывается сразу, а без сети статья всё равно читается. */
        suspend fun cached(topicId: String): TheoryArticle? = withContext(io) { store.get(topicId) }

        suspend fun fetch(topicId: String): TheoryFetch {
            val id = (session.state.value as? SessionState.SignedIn)?.id ?: return TheoryFetch.Failed(TrainingProblem.Failed)
            return when (val result = apiCall { api.getTheory(topicId) }) {
                is ApiResult.Ok -> {
                    save(id, result.value)
                    TheoryFetch.Loaded(result.value)
                }

                is ApiResult.Failed -> {
                    val failure = result.failure
                    // Статьи нет или прав на платное больше нет: копия на устройстве не должна это пережить.
                    if (failure is ApiFailure.Server && failure.status in GONE) session.writeIfCurrent(id) { store.remove(topicId) }
                    when {
                        failure is ApiFailure.Server && failure.status == NOT_FOUND -> {
                            TheoryFetch.Missing
                        }

                        failure == ApiFailure.Unauthorized -> {
                            session.handleUnauthorized(id)
                            TheoryFetch.Failed(TrainingProblem.Failed)
                        }

                        else -> {
                            if (failure.isReportable) {
                                reporter.report("theory: $failure", route = TheoryStore.ROUTE, requestId = failure.requestIdOrNull)
                            }
                            TheoryFetch.Failed(if (failure == ApiFailure.Offline) TrainingProblem.Offline else TrainingProblem.Failed)
                        }
                    }
                }
            }
        }

        /**
         * Фоном, когда на экране ссылка на теорию: строка узнаёт минуты, а статья потом откроется и без сети. Статья
         * уже на устройстве или уже в пути — второй запрос не нужен. Неудача ничего не меняет: строка остаётся без
         * минут, а экран теории сам скажет, что не так.
         */
        fun prefetch(topicId: String) {
            synchronized(prefetching) {
                if (topicId in minutes.value || !prefetching.add(topicId)) return
            }
            scope.launch {
                try {
                    if (cached(topicId) == null) fetch(topicId)
                } finally {
                    synchronized(prefetching) { prefetching.remove(topicId) }
                }
            }
        }

        private suspend fun save(
            id: Long,
            article: TheoryArticle,
        ) {
            try {
                session.writeIfCurrent(id) { store.put(article, clock.millis()) }
            } catch (failure: IOException) {
                // Без копии статья всё равно на экране; без сети её просто не будет.
                reporter.report("theory cache write failed: ${failure.javaClass.simpleName}", route = TheoryStore.ROUTE)
            }
        }

        private companion object {
            const val NOT_FOUND = 404

            /** 404 — статьи нет или она снята; 403 — прав на платное больше нет. */
            val GONE = setOf(403, NOT_FOUND)
        }
    }
