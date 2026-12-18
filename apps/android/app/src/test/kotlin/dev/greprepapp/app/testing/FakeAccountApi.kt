package dev.greprepapp.app.testing

import dev.greprepapp.api.apis.AccountApi
import dev.greprepapp.api.models.ActiveExam
import dev.greprepapp.api.models.ExamChoice
import dev.greprepapp.api.models.LocaleChoice
import dev.greprepapp.api.models.User
import kotlinx.coroutines.CompletableDeferred

/** /me, смена экзамена и языка — как у сервера: выбор сохраняется и возвращается в ответе. */
class FakeAccountApi : AccountApi {
    var user = session().user.copy(activeExam = ActiveExam.GRE)
    var read: Reply<User>? = null
    var change: Reply<User>? = null
    var gate: CompletableDeferred<Unit>? = null
    val exams = mutableListOf<ExamChoice>()
    val locales = mutableListOf<LocaleChoice>()

    override suspend fun getMe() = (read ?: Reply.Ok(user)).toResponse()

    override suspend fun setActiveExam(examChoice: ExamChoice): retrofit2.Response<User> {
        exams += examChoice
        gate?.await()
        user = user.copy(activeExam = ActiveExam.decode(examChoice.exam.value))
        return (change ?: Reply.Ok(user)).toResponse()
    }

    override suspend fun setLocale(localeChoice: LocaleChoice): retrofit2.Response<User> {
        locales += localeChoice
        gate?.await()
        user = user.copy(locale = localeChoice.locale)
        return (change ?: Reply.Ok(user)).toResponse()
    }
}
