package dev.greprepapp.app.testing

import dev.greprepapp.api.apis.EssaysApi
import dev.greprepapp.api.models.Essay
import dev.greprepapp.api.models.EssayBody
import dev.greprepapp.api.models.EssayEvaluate
import dev.greprepapp.api.models.EssayEvaluated
import dev.greprepapp.api.models.EssayList
import dev.greprepapp.api.models.EssayRewriteRequest
import dev.greprepapp.api.models.EssayRewritten
import dev.greprepapp.api.models.EssaySaved
import dev.greprepapp.api.models.EssayStart
import dev.greprepapp.api.models.EssayTopics
import kotlinx.coroutines.CompletableDeferred
import retrofit2.Response

/** Договор эссе для модельных тестов: ответ на каждую операцию задаёт тест, запросы копятся. */
class FakeEssaysApi : EssaysApi {
    var topics: Reply<EssayTopics> = Reply.Ok(EssayFixtures.essayTopics)
    var list: Reply<EssayList> = Reply.Ok(EssayFixtures.list)
    val essays = mutableMapOf<String, Reply<Essay>>()
    var start: Reply<Essay> = Reply.Ok(EssayFixtures.writing.copy(body = "", words = 0))
    var save: Reply<EssaySaved> = Reply.Ok(EssaySaved(revision = 2))
    var evaluate: Reply<EssayEvaluated> =
        Reply.Ok(
            EssayEvaluated(EssayFixtures.evaluation, EssayFixtures.quota.copy(used = 4, remaining = 16)),
        )
    var rewrite: Reply<EssayRewritten> =
        Reply.Ok(EssayRewritten(EssayFixtures.rewrite, EssayFixtures.rewritten.body, EssayFixtures.quota.copy(used = 5, remaining = 15)))
    var delete: Reply<Unit> = Reply.Ok(Unit)

    val starts = mutableListOf<EssayStart>()
    val saves = mutableListOf<Pair<String, EssayBody>>()
    val evaluations = mutableListOf<Pair<String, EssayEvaluate>>()
    val rewrites = mutableListOf<Pair<String, EssayRewriteRequest>>()
    val deletes = mutableListOf<String>()
    var gets = 0

    /** Держит ответ удаления (запрос уже записан в deletes), пока тест не отпустит. */
    var deleteGate: CompletableDeferred<Unit>? = null

    /** Держит ответ оценки, пока тест не отпустит. */
    var evaluateGate: CompletableDeferred<Unit>? = null

    /** Держит ответ проверки абзаца, пока тест не отпустит. */
    var rewriteGate: CompletableDeferred<Unit>? = null

    /** Держит ответ сохранения (запрос уже записан в saves), пока тест не отпустит. */
    var saveGate: CompletableDeferred<Unit>? = null

    override suspend fun listEssayTopics(): Response<EssayTopics> = topics.toResponse()

    override suspend fun listEssays(): Response<EssayList> = list.toResponse()

    /** Держит ответ чтения эссе, пока тест не отпустит; эссе — каким оно было на сервере в момент запроса. */
    var getGate: CompletableDeferred<Unit>? = null

    override suspend fun getEssay(essayId: String): Response<Essay> {
        gets++
        val reply = essays[essayId] ?: Reply.Error(404, "not_found")
        getGate?.await()
        return reply.toResponse()
    }

    override suspend fun startEssay(
        essayStart: EssayStart,
        idempotencyKey: String?,
    ): Response<Essay> {
        starts += essayStart
        return start.toResponse()
    }

    override suspend fun saveEssay(
        essayId: String,
        essayBody: EssayBody,
        ifMatch: String?,
    ): Response<EssaySaved> {
        saves += essayId to essayBody
        saveGate?.await()
        return save.toResponse()
    }

    override suspend fun evaluateEssay(
        essayId: String,
        essayEvaluate: EssayEvaluate,
    ): Response<EssayEvaluated> {
        evaluations += essayId to essayEvaluate
        evaluateGate?.await()
        return evaluate.toResponse()
    }

    override suspend fun rewriteEssayParagraph(
        essayId: String,
        essayRewriteRequest: EssayRewriteRequest,
    ): Response<EssayRewritten> {
        rewrites += essayId to essayRewriteRequest
        rewriteGate?.await()
        return rewrite.toResponse()
    }

    override suspend fun deleteEssay(essayId: String): Response<Unit> {
        deletes += essayId
        deleteGate?.await()
        return delete.toResponse()
    }

    override suspend fun evaluateMockEssay(attemptId: String): Response<EssayEvaluated> = error("not used")
}
