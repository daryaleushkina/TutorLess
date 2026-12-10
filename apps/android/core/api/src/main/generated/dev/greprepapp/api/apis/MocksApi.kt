package dev.greprepapp.api.apis

import dev.greprepapp.api.infrastructure.CollectionFormats.*
import retrofit2.http.*
import retrofit2.Response
import okhttp3.RequestBody
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

import dev.greprepapp.api.models.Error
import dev.greprepapp.api.models.EssayEvaluated
import dev.greprepapp.api.models.EssaySaved
import dev.greprepapp.api.models.Exam
import dev.greprepapp.api.models.MockAnswerBatch
import dev.greprepapp.api.models.MockAttempt
import dev.greprepapp.api.models.MockCatalog
import dev.greprepapp.api.models.MockEssay
import dev.greprepapp.api.models.MockPartFinish
import dev.greprepapp.api.models.MockPartName
import dev.greprepapp.api.models.MockResult
import dev.greprepapp.api.models.MockStart

interface MocksApi {
    /**
     * POST api/mocks/attempts/{attemptId}/abandon
     * Закончить пробник досрочно — оставшиеся части не проходятся
     * Мера без обеих секций остаётся без балла (docs/SCORING.md, §6). Повтор безопасен.
     * Responses:
     *  - 200: Законченная попытка
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param attemptId 
     * @return [MockAttempt]
     */
    @POST("api/mocks/attempts/{attemptId}/abandon")
    suspend fun abandonMockAttempt(@Path("attemptId") attemptId: kotlin.String): Response<MockAttempt>

    /**
     * POST api/mocks/attempts/{attemptId}/essay/evaluate
     * Оценить эссе законченного пробника моделью (X10) — идёт в лимит оценок
     * Только у законченной попытки (иначе 409 mock_in_progress) с начатой частью эссе. Оценка снимает текст эссе пробника в «Мои эссе» и идёт в лимит, как оценка тренировки (решение Даши 09.12.2026). Повтор отдаёт уже поставленную оценку и лимит не трогает. Отказы — как у evaluateEssay.
     * Responses:
     *  - 200: Оценка и остаток лимита
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param attemptId 
     * @return [EssayEvaluated]
     */
    @POST("api/mocks/attempts/{attemptId}/essay/evaluate")
    suspend fun evaluateMockEssay(@Path("attemptId") attemptId: kotlin.String): Response<EssayEvaluated>

    /**
     * POST api/mocks/attempts/{attemptId}/parts/{part}/finish
     * Закрыть часть; после первой секции меры сервер выбирает вариант второй
     * Вариант второй секции — по числу верных в первой (docs/SCORING.md, §1). Повтор безопасен. Последняя часть охвата заканчивает попытку.
     * Responses:
     *  - 200: Попытка после закрытия части
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param attemptId 
     * @param part 
     * @param mockPartFinish 
     * @return [MockAttempt]
     */
    @POST("api/mocks/attempts/{attemptId}/parts/{part}/finish")
    suspend fun finishMockPart(@Path("attemptId") attemptId: kotlin.String, @Path("part") part: MockPartName, @Body mockPartFinish: MockPartFinish): Response<MockAttempt>

    /**
     * GET api/mocks/attempts/{attemptId}
     * Своя попытка — продолжить с той же части и того же вопроса
     * Чужая или несуществующая — 404 not_found. Часть, время которой вышло больше двух минут назад, сервер закрывает сам («вышло время»): устройство, которое отвечало без сети, успевает дослать очередь.
     * Responses:
     *  - 200: Попытка
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param attemptId 
     * @return [MockAttempt]
     */
    @GET("api/mocks/attempts/{attemptId}")
    suspend fun getMockAttempt(@Path("attemptId") attemptId: kotlin.String): Response<MockAttempt>

    /**
     * GET api/mocks/attempts/{attemptId}/result
     * Итог пробника — верные, примерный балл с диапазоном и перцентилями (макет X7)
     * Только у законченной попытки; незаконченная — 409 mock_in_progress. Балл — наша оценка, не официальная (docs/SCORING.md). Мера без балла — с причиной withheld.
     * Responses:
     *  - 200: Итог
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param attemptId 
     * @return [MockResult]
     */
    @GET("api/mocks/attempts/{attemptId}/result")
    suspend fun getMockResult(@Path("attemptId") attemptId: kotlin.String): Response<MockResult>

    /**
     * GET api/mocks
     * Пробники экзамена — формы, свои попытки и незаконченная попытка (макет X1)
     * Только проверенные формы. Задания пробника отдельные от тренировок: в тренировки и их счётчики не попадают (решение Даши 07.12.2026). Нет доступа — 403 forbidden.
     * Responses:
     *  - 200: Формы и попытки
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param exam 
     * @return [MockCatalog]
     */
    @GET("api/mocks")
    suspend fun listMocks(@Query("exam") exam: Exam): Response<MockCatalog>

    /**
     * PUT api/mocks/attempts/{attemptId}/essay
     * Автосохранение текста эссе (макет X3)
     * С If-Match — правка той версии, что видел клиент (MockEssayPart.revision; \&quot;0\&quot; — текста на сервере ещё нет): другое устройство успело записать свою — 412 essay_revision_conflict, текст не записан. Без If-Match остаётся самый поздний текст по savedAt. Только пока часть эссе идёт; закрыта — 409 mock_part_finished. Текст, набранный после конца времени, не засчитывается: ответ — с прежней версией.
     * Responses:
     *  - 200: Сохранено с If-Match — версия текста на сервере для следующего If-Match
     *  - 204: Сохранено без If-Match — как до версий: установленные приложения ждут 204, а версия им не нужна
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param attemptId 
     * @param mockEssay 
     * @param ifMatch Условная запись (RFC 9110 §13.1.1): версия текста, на которой основана правка, — revision в кавычках, как entity-tag (\&quot;7\&quot;). Сравнение строгое; W/ не совпадает ни с чем, * — любая записанная версия. Не совпала — 412 essay_revision_conflict. (optional)
     * @return [EssaySaved]
     */
    @PUT("api/mocks/attempts/{attemptId}/essay")
    suspend fun saveMockEssay(@Path("attemptId") attemptId: kotlin.String, @Body mockEssay: MockEssay, @Header("If-Match") ifMatch: kotlin.String? = null): Response<EssaySaved>

    /**
     * POST api/mocks/attempts
     * Начать пробник — весь, только эссе или одну меру целиком (макет X2)
     * Незаконченная попытка человека с той же формой и охватом, где ещё не начата ни одна часть, возвращается как есть (двойное нажатие «Start»). Иначе незаконченная попытка бросается: у человека одна незаконченная попытка. Клиент должен уметь показать все задания формы (X-Training-Capabilities) — иначе 409 unsupported_training. Нет такой проверенной формы — 404 not_found.
     * Responses:
     *  - 201: Попытка создана или возвращена незаконченная той же формы
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param mockStart 
     * @return [MockAttempt]
     */
    @POST("api/mocks/attempts")
    suspend fun startMockAttempt(@Body mockStart: MockStart): Response<MockAttempt>

    /**
     * POST api/mocks/attempts/{attemptId}/parts/{part}/start
     * Запустить таймер части — «The timer starts when you press Start» (макеты X2, X6)
     * Только следующая по порядку часть: прежние закрыты (прежнюю с вышедшим временем сервер закрывает сам). Повторный вызов для уже идущей части ничего не меняет. Не та часть — 409 mock_part_order; попытка закончена — 409 mock_finished.
     * Responses:
     *  - 200: Попытка с идущей частью — вопросы секции или тема эссе и дедлайн
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param attemptId 
     * @param part 
     * @return [MockAttempt]
     */
    @POST("api/mocks/attempts/{attemptId}/parts/{part}/start")
    suspend fun startMockPart(@Path("attemptId") attemptId: kotlin.String, @Path("part") part: MockPartName): Response<MockAttempt>

    /**
     * POST api/mocks/attempts/{attemptId}/parts/{part}/answers
     * Ответы секции, накопленные на устройстве (в том числе без сети)
     * Повтор безопасен: остаётся самый поздний ответ по answeredAt. answeredAt — время сервера по поправке клиента (serverNow); ответ позже дедлайна больше чем на 5 секунд не засчитывается и молча пропускается. Сервер проверяет ответ сам. Часть закрыта — 409 mock_part_finished; не начата — 409 mock_part_order.
     * Responses:
     *  - 204: Записано
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param attemptId 
     * @param part 
     * @param mockAnswerBatch 
     * @return [Unit]
     */
    @POST("api/mocks/attempts/{attemptId}/parts/{part}/answers")
    suspend fun submitMockAnswers(@Path("attemptId") attemptId: kotlin.String, @Path("part") part: MockPartName, @Body mockAnswerBatch: MockAnswerBatch): Response<Unit>

}
