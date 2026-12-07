package dev.greprepapp.app.feature.theory

import dev.greprepapp.api.ApiFailure
import dev.greprepapp.api.ApiResult
import dev.greprepapp.api.apiCall
import dev.greprepapp.api.apis.TheoryApi
import dev.greprepapp.api.models.TheoryArticle
import dev.greprepapp.app.core.IoDispatcher
import dev.greprepapp.app.core.report.ClientErrorReporter
import dev.greprepapp.app.core.session.SessionManager
import dev.greprepapp.app.core.session.SessionState
import dev.greprepapp.app.feature.training.TrainingProblem
import kotlinx.coroutines.CoroutineDispatcher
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

    /** 403 — прав на платное больше нет: все копии стёрты, и уже открытую статью экран тоже убирает. */
    data object Closed : TheoryFetch

    data class Failed(
        val problem: TrainingProblem,
    ) : TheoryFetch
}

/**
 * Теория по теме (макет R18): GET /api/theory/{topicId} и копия на устройстве. Сеть — первой: статью могли
 * поправить, снять или закрыть; копию экран показывает только без сети (как Apple, решение по обзору безопасности
 * 07.12.2026). Запись на диск — только для того входа, при котором ушёл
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
        @param:IoDispatcher private val io: CoroutineDispatcher,
    ) {
        /** Копия с устройства: без сети статья всё равно читается. */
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
                    // Статьи нет — копия этой темы не должна это пережить. 403 — прав на платное нет у всего аккаунта
                    // (сервер отвечает им из проверки роли, до статьи): стираются все копии, а не только этой темы.
                    if (failure is ApiFailure.Server && failure.status == NOT_FOUND) forget(id) { store.remove(topicId) }
                    if (failure is ApiFailure.Server && failure.status == FORBIDDEN) forget(id) { store.clear() }
                    when {
                        failure is ApiFailure.Server && failure.status == NOT_FOUND -> {
                            TheoryFetch.Missing
                        }

                        failure is ApiFailure.Server && failure.status == FORBIDDEN -> {
                            TheoryFetch.Closed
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

        /** Не стёрлась копия (диск) — экран всё равно закроет статью; сбой — в отчёт, а не падение приложения. */
        private suspend fun forget(
            id: Long,
            wipe: () -> Unit,
        ) {
            try {
                session.writeIfCurrent(id) { wipe() }
            } catch (failure: IOException) {
                reporter.report("theory cache wipe failed: ${failure.javaClass.simpleName}", route = TheoryStore.ROUTE)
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
            /** Статьи нет или она снята. */
            const val NOT_FOUND = 404

            /** Прав на платное больше нет. */
            const val FORBIDDEN = 403
        }
    }
