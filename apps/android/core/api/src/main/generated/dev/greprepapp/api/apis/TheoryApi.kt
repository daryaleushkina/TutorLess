package dev.greprepapp.api.apis

import dev.greprepapp.api.infrastructure.CollectionFormats.*
import retrofit2.http.*
import retrofit2.Response
import okhttp3.RequestBody
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

import dev.greprepapp.api.models.Error
import dev.greprepapp.api.models.TheoryArticle

interface TheoryApi {
    /**
     * GET api/theory/{topicId}
     * Теория по теме — страница из ссылки на тему в разборе и из «Что повторить» в итоге (макет R18)
     * Только одобренная статья. Темы нет, у темы нет статьи, статья — черновик или снята — 404 not_found; ссылку клиент показывает только при hasTheory &#x3D; true у задания или темы итога. Платный контент: права тренировок, без прав — 403 до чтения статьи. Заголовок страницы — название темы (title), внизу — «Потренировать» по topicId и section. Мини-проверки (блоки check) — задания в том же виде, что в тренировке, с ключом и разбором: ответ проверяется на устройстве и в статистику не идёт. Приходят только проверки типов из X-Training-Capabilities (без заголовка — четыре прежних типа), поэтому раздел может прийти и без проверки.
     * Responses:
     *  - 200: Статья теории
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param topicId 
     * @return [TheoryArticle]
     */
    @GET("api/theory/{topicId}")
    suspend fun getTheory(@Path("topicId") topicId: kotlin.String): Response<TheoryArticle>

}
