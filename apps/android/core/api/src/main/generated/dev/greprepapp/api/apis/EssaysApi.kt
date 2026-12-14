package dev.greprepapp.api.apis

import dev.greprepapp.api.infrastructure.CollectionFormats.*
import retrofit2.http.*
import retrofit2.Response
import okhttp3.RequestBody
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

import dev.greprepapp.api.models.Error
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

interface EssaysApi {
    /**
     * DELETE api/essays/{essayId}
     * Удалить эссе тренировки из «Моих эссе» насовсем — с текстом, оценкой и советами
     * Текст эссе — личные данные человека (#78). Удаляются эссе, его текст и всё, что модель о нём написала; потраченные оценки остаются в лимите периода, а их цена — в потолке трат. Права тренировок не нужны: своё эссе удаляет любой вошедший, и после того, как права кончились (смотреть и писать — с правами). Эссе пробника принадлежит попытке и не удаляется — 409 essay_read_only; идёт оценка или проверка абзаца — 409 essay_evaluation_pending (удалить после неё). Чужого или уже удалённого эссе нет — 404: клиент считает его удалённым.
     * Responses:
     *  - 204: Удалено
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param essayId 
     * @return [Unit]
     */
    @DELETE("api/essays/{essayId}")
    suspend fun deleteEssay(@Path("essayId") essayId: kotlin.String): Response<Unit>

    /**
     * POST api/essays/{essayId}/evaluate
     * Отправить эссе на оценку (макет X10) — идёт в лимит оценок
     * Модель ставит балл по рубрике, калибровка переводит его в полосу, отдельный вызов даёт три совета. Ответ — за 10–30 с. До модели: меньше 50 слов — 422 essay_too_short, служебные пометки об оценке в тексте — 422 essay_meta_text; лимит исчерпан — 403 essay_limit_reached; оценка выключена — 503 essay_scoring_unavailable; модель не ответила — 502 essay_scoring_failed; оценка этого эссе уже идёт — 409 essay_evaluation_pending; у человека уже идут две оценки других эссе — 409 essay_evaluations_busy (окончательный отказ: оценка этого эссе не начата, повторить после тех); пять неудач за сутки — 503 essay_scoring_unavailable до следующих суток. Ни один отказ лимит не тратит. Тот же текст, что уже оценён, — та же оценка, без модели и без списания. Оборвалось соединение — сервер доводит оценку, она видна в getEssay, а пока идёт — Essay.evaluating; повтор после потерянного ответа — не evaluate, а ожидание getEssay.
     * Responses:
     *  - 200: Оценка и остаток лимита
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param essayId 
     * @param essayEvaluate 
     * @return [EssayEvaluated]
     */
    @POST("api/essays/{essayId}/evaluate")
    suspend fun evaluateEssay(@Path("essayId") essayId: kotlin.String, @Body essayEvaluate: EssayEvaluate): Response<EssayEvaluated>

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
     * GET api/essays/{essayId}
     * Эссе с последней оценкой и проверенными после неё абзацами
     * Чужое эссе — 404, как несуществующее.
     * Responses:
     *  - 200: Эссе
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param essayId 
     * @return [Essay]
     */
    @GET("api/essays/{essayId}")
    suspend fun getEssay(@Path("essayId") essayId: kotlin.String): Response<Essay>

    /**
     * GET api/essays/topics
     * Три темы на выбор для тренировки эссе (макет X8) и остаток лимита
     * Свои темы в формате ETS: сначала те, на которые человек ещё не писал, в случайном порядке. Темы ETS в приложении не показываются — ETS их не лицензирует; poolUrl ведёт на её пул, тему оттуда человек вставляет сам (решение Даши 10.12.2026).
     * Responses:
     *  - 200: Темы
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @return [EssayTopics]
     */
    @GET("api/essays/topics")
    suspend fun listEssayTopics(): Response<EssayTopics>

    /**
     * GET api/essays
     * «Мои эссе» — от новых к старым, с полосой оценки, и остаток лимита
     * 
     * Responses:
     *  - 200: Список
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @return [EssayList]
     */
    @GET("api/essays")
    suspend fun listEssays(): Response<EssayList>

    /**
     * POST api/essays/{essayId}/rewrites
     * Проверить переписанный абзац — «было — стало» и комментарий, без нового балла; идёт в лимит
     * Только после оценки (иначе 409 essay_not_scored). Абзац — номер в текущем тексте эссе (абзацы — непустые строки); тот же текст, что был, — 400. Новый абзац заменяет старый в тексте эссе. Отказы лимита и модели — как у evaluateEssay, проверка этого эссе уже идёт — 409 essay_evaluation_pending, идут две оценки других эссе — 409 essay_evaluations_busy.
     * Responses:
     *  - 200: Проверка, новый текст эссе и остаток лимита
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param essayId 
     * @param essayRewriteRequest 
     * @return [EssayRewritten]
     */
    @POST("api/essays/{essayId}/rewrites")
    suspend fun rewriteEssayParagraph(@Path("essayId") essayId: kotlin.String, @Body essayRewriteRequest: EssayRewriteRequest): Response<EssayRewritten>

    /**
     * PUT api/essays/{essayId}/body
     * Автосохранение текста эссе тренировки
     * С If-Match — правка той версии, что видел клиент (Essay.revision): другое устройство успело записать свою — 412 essay_revision_conflict, текст не записан; клиент берёт эссе заново и предлагает выбрать версию (решение Даши 10.12.2026). Сохранения одного устройства идут по одному: следующее — с версией из ответа предыдущего. Без If-Match остаётся самый поздний текст по savedAt. Эссе пробника здесь не правится — 409 essay_read_only.
     * Responses:
     *  - 200: Сохранено с If-Match — версия текста на сервере для следующего If-Match
     *  - 204: Сохранено без If-Match — как до версий: установленные приложения ждут 204, а версия им не нужна
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param essayId 
     * @param essayBody 
     * @param ifMatch Условная запись (RFC 9110 §13.1.1): версия текста, на которой основана правка, — revision в кавычках, как entity-tag (\&quot;7\&quot;). Сравнение строгое; W/ не совпадает ни с чем, * — любая записанная версия. Не совпала — 412 essay_revision_conflict. (optional)
     * @return [EssaySaved]
     */
    @PUT("api/essays/{essayId}/body")
    suspend fun saveEssay(@Path("essayId") essayId: kotlin.String, @Body essayBody: EssayBody, @Header("If-Match") ifMatch: kotlin.String? = null): Response<EssaySaved>

    /**
     * POST api/essays
     * Начать эссе тренировки (макет X9) — по теме из списка, случайной или своей
     * Ровно одно из topicId, random: true или claim (своя тема; instructions по желанию, без неё — общая инструкция ETS «agree or disagree»). Иначе 400. Нет одобренных тем — 409 no_essay_topics. Повтор после обрыва связи — с тем же Idempotency-Key: второе эссе не создаётся, приходит уже начатое (201, тело — как у getEssay сейчас, с сохранённым текстом и оценкой, если она была), даже если тему с тех пор сняли. Тот же ключ с другим запросом — 422 idempotency_key_reused.
     * Responses:
     *  - 201: Новое эссе
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param essayStart 
     * @param idempotencyKey Ключ намерения создать ресурс (IETF draft-ietf-httpapi-idempotency-key-header). Клиент делает новый UUID на каждое нажатие «Начать» и шлёт тот же ключ во всех повторах этого запроса — после обрыва связи, когда ответ не дошёл. Сервер помнит ключ сутки, отдельно у каждого человека и операции. Повтор с тем же ключом и тем же телом ничего не создаёт: приходит уже созданный ресурс — 201 и тело, как у его чтения (GET) в эту минуту. Одновременные запросы с одним ключом ждут первый и получают его ресурс. «То же тело» — те же байты: повтор шлёт сохранённый запрос как есть, а не собирает его заново (у старта тренировки в отпечатке ещё X-Training-Capabilities). Тот же ключ с другим телом или возможностями — 422 idempotency_key_reused. Запрос, закончившийся ошибкой, ключ не занимает: повтор выполняется заново. Без заголовка каждый запрос создаёт новый ресурс. Не UUID или нулевой UUID — 400 bad_request. (optional)
     * @return [Essay]
     */
    @POST("api/essays")
    suspend fun startEssay(@Body essayStart: EssayStart, @Header("Idempotency-Key") idempotencyKey: kotlin.String? = null): Response<Essay>

}
