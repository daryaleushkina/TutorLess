package dev.greprepapp.app.feature.progress

import dev.greprepapp.api.ApiFailure
import dev.greprepapp.api.ApiResult
import dev.greprepapp.api.apiCall
import dev.greprepapp.api.apis.TrainingsApi
import dev.greprepapp.api.models.Exam
import dev.greprepapp.api.models.Progress
import dev.greprepapp.api.models.ProgressCalendar
import dev.greprepapp.api.models.Section
import dev.greprepapp.api.models.TrainingHistory
import dev.greprepapp.app.core.report.ClientErrorReporter
import dev.greprepapp.app.core.session.SessionManager
import dev.greprepapp.app.core.session.SessionState
import dev.greprepapp.app.feature.training.TrainingProblem
import dev.greprepapp.app.feature.training.TrainingRepository
import retrofit2.Response
import java.time.YearMonth
import java.time.ZoneId
import javax.inject.Inject
import javax.inject.Singleton

/** Ответ «Прогресса»: данные или почему их нет — нет сети или сбой (тексты разные). */
sealed interface ProgressResult<out T> {
    data class Ok<T>(
        val value: T,
    ) : ProgressResult<T>

    data class Failed(
        val problem: TrainingProblem,
    ) : ProgressResult<Nothing>
}

/**
 * «Прогресс» (G1), календарь месяца и история тренировок (G7) — только с сервера: считать их на устройстве не из чего
 * (ответы с других устройств и прошлых входов здесь не лежат). Зона — устройства, как у главной: от неё недели, дни
 * календаря и «Сегодня» истории.
 */
@Singleton
class ProgressRepository
    @Inject
    constructor(
        private val api: TrainingsApi,
        private val session: SessionManager,
        private val reporter: ClientErrorReporter,
    ) {
        suspend fun progress(
            exam: Exam,
            zone: ZoneId,
        ): ProgressResult<Progress> = call("progress") { api.getProgress(exam = exam, tz = zone.id, types = TrainingRepository.SUPPORTED) }

        suspend fun calendar(
            exam: Exam,
            zone: ZoneId,
            month: YearMonth,
        ): ProgressResult<ProgressCalendar> =
            call("calendar") { api.getProgressCalendar(exam = exam, tz = zone.id, month = month.toString()) }

        suspend fun history(
            exam: Exam,
            section: Section?,
            limit: Int,
            cursor: String?,
        ): ProgressResult<TrainingHistory> =
            call("history") { api.getTrainingHistory(exam = exam, section = section, limit = limit, cursor = cursor) }

        private suspend fun <T : Any> call(
            what: String,
            request: suspend () -> Response<T>,
        ): ProgressResult<T> {
            val id = (session.state.value as? SessionState.SignedIn)?.id ?: return ProgressResult.Failed(TrainingProblem.Failed)
            return when (val result = apiCall(request)) {
                is ApiResult.Ok -> {
                    // Поздний ответ прошлого входа не показывается: это данные другого человека.
                    if (session.isCurrent(id)) ProgressResult.Ok(result.value) else ProgressResult.Failed(TrainingProblem.Failed)
                }

                is ApiResult.Failed -> {
                    val failure = result.failure
                    when {
                        failure == ApiFailure.Unauthorized -> {
                            session.handleUnauthorized(id)
                        }

                        failure.isReportable -> {
                            reporter.report(
                                "progress $what: $failure",
                                route = ROUTE,
                                requestId = failure.requestIdOrNull,
                            )
                        }

                        // 4xx — запрос не по договору, это наш баг, а не «нет сети». 403 — нет доступа к тренировкам, не баг.
                        failure is ApiFailure.Server && failure.status != FORBIDDEN -> {
                            reporter.report(
                                "progress $what rejected: ${failure.code}",
                                route = ROUTE,
                                requestId = failure.requestId,
                            )
                        }
                    }
                    ProgressResult.Failed(if (failure == ApiFailure.Offline) TrainingProblem.Offline else TrainingProblem.Failed)
                }
            }
        }

        private companion object {
            const val ROUTE = "progress"
            const val FORBIDDEN = 403
        }
    }
