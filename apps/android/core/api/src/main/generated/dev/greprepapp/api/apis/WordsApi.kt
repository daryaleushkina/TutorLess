package dev.greprepapp.api.apis

import dev.greprepapp.api.infrastructure.CollectionFormats.*
import retrofit2.http.*
import retrofit2.Response
import okhttp3.RequestBody
import okhttp3.ResponseBody
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

import dev.greprepapp.api.models.Error
import dev.greprepapp.api.models.Exam
import dev.greprepapp.api.models.Word
import dev.greprepapp.api.models.WordAnswerBatch
import dev.greprepapp.api.models.WordList
import dev.greprepapp.api.models.WordSession
import dev.greprepapp.api.models.WordSessionFinish
import dev.greprepapp.api.models.WordSessionRequest
import dev.greprepapp.api.models.WordSessionSummary
import dev.greprepapp.api.models.WordsToday

interface WordsApi {
    /**
     * POST api/words/sessions/{sessionId}/finish
     * Закончить занятие словами — итог (макет W17); оценки уходят в расписание
     * Первый вызов закрывает занятие и ставит оценку FSRS каждому слову с ответами: все задания слова верны с первой попытки и без подсказки — Good, хотя бы одно нет — Again; слово, до заданий которого не дошли или прошли не все без ошибок, не оценивается. Повторный вызов возвращает тот же итог и не оценивает снова — и после того, как снимок занятия стёрт (через 90 дней после конца). Конец — по часам устройства в пределах от начала до «сейчас» сервера. Чужое или несуществующее — 404.
     * Responses:
     *  - 200: Итог
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param sessionId 
     * @param wordSessionFinish 
     * @return [WordSessionSummary]
     */
    @POST("api/words/sessions/{sessionId}/finish")
    suspend fun finishWordSession(@Path("sessionId") sessionId: kotlin.String, @Body wordSessionFinish: WordSessionFinish): Response<WordSessionSummary>

    /**
     * GET api/words/{wordId}
     * Карточка одобренного слова своего экзамена
     * Платное содержимое доступно через права тренировок. Неодобренное слово, слово другого экзамена или неизвестный id — 404. Экзамен передаётся явно. Незаполненные поля отсутствуют, массивы могут быть пустыми. inStudy — слово уже в изучении у этого человека: добавлено кнопкой «Учить» или было в занятии; known — убрано из изучения кнопкой «Уже знаю» (тогда inStudy &#x3D; false).
     * Responses:
     *  - 200: Карточка слова
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param wordId 
     * @param exam 
     * @return [Word]
     */
    @GET("api/words/{wordId}")
    suspend fun getWord(@Path("wordId") wordId: kotlin.String, @Query("exam") exam: Exam): Response<Word>

    /**
     * GET api/words/audio/{audioKey}
     * Озвучка текста карточки — слова, определения или примера (MP3)
     * Ключ приходит в карточке (Word.audioKey, WordSense.definitionAudioKey и exampleAudioKey) и в карточках занятия; ключ — sha256 файла. Звук — платное содержимое, его отдаёт сервер вошедшему, доступ — права тренировок (решение Даши 09.12.2026). Ответ, как всё API, не кэшируется браузером (no-store): кэш HTTP не различает аккаунты одного браузера и отдал бы файл после выхода. Запас на устройстве держит клиент — в своём хранилище, за владельцем, и стирает при выходе. Ключ не у одобренного слова этого экзамена или неизвестный — 404.
     * Responses:
     *  - 200: Файл MP3
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param audioKey 
     * @param exam 
     * @return [ResponseBody]
     */
    @GET("api/words/audio/{audioKey}")
    suspend fun getWordAudio(@Path("audioKey") audioKey: kotlin.String, @Query("exam") exam: Exam): Response<ResponseBody>

    /**
     * GET api/words/sessions/{sessionId}
     * Своё занятие словами с ответами, которые дошли до сервера
     * Для устройства, на котором занятия нет (второе устройство, очищенное хранилище), и для сверки очереди. Чужое или несуществующее — 404 not_found. Занятие, законченное больше 90 дней назад, — тоже 404: его снимок (карточки и шаги) сервер стирает, итог по-прежнему отдаёт повтор finishWordSession.
     * Responses:
     *  - 200: Занятие и сохранённые попытки
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param sessionId 
     * @return [WordSession]
     */
    @GET("api/words/sessions/{sessionId}")
    suspend fun getWordSession(@Path("sessionId") sessionId: kotlin.String): Response<WordSession>

    /**
     * GET api/words
     * Одобренные слова экзамена по рейтингу
     * Доступ через те же права, что у тренировок; без прав — 403 до чтения слов. Поиск по началу lemma без учёта регистра, пробелы по краям q удаляются. Порядок — rank, затем id. Курсор связан с exam и q; при изменении поиска начать без after. Неизвестный exam, неверный limit или курсор — 400 bad_request.
     * Responses:
     *  - 200: Страница слов; отсутствие nextCursor означает конец списка
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param exam 
     * @param q  (optional)
     * @param limit  (optional, default to 50)
     * @param after  (optional)
     * @return [WordList]
     */
    @GET("api/words")
    suspend fun getWords(@Query("exam") exam: Exam, @Query("q") q: kotlin.String? = null, @Query("limit") limit: kotlin.Int? = 50, @Query("after") after: kotlin.String? = null): Response<WordList>

    /**
     * GET api/words/today
     * Сколько слов ждёт занятия (макет W1)
     * due — «N слов на сегодня»: знакомые слова, срок повторения которых наступил по местному дню человека (сутки начинаются в 04:00 по часам в зоне tz, как в Anki; без tz — UTC). newAvailable — новые слова, которые можно учить (одобренные, с карточкой, ещё не оценённые). queued — сколько из них добавлено кнопкой «Учить». Режим скрыт, если due и newAvailable — нули. Сроков и дат клиент не получает: расписание человеку не показывается (PRODUCT.md, «Словарь»). Доступ — права тренировок.
     * Responses:
     *  - 200: Счётчики слов
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param exam 
     * @param tz IANA-зона клиента из базы зон сервера, включая UTC; неизвестная зона или Local — 400 bad_request (optional)
     * @return [WordsToday]
     */
    @GET("api/words/today")
    suspend fun getWordsToday(@Query("exam") exam: Exam, @Query("tz") tz: kotlin.String? = null): Response<WordsToday>

    /**
     * POST api/words/{wordId}/learn
     * «Учить» на карточке — слово первым среди новых (макет W7, карточка словаря)
     * Добавленное слово приходит в следующем занятии раньше слов по рейтингу; добавленные между собой — по времени добавления. Повтор безопасен: время первого добавления не меняется. Слово, которое уже учится (было оценено в занятии), не меняется. Слово, убранное кнопкой «Уже знаю», возвращается в изучение и встаёт первым (решение Даши 07.12.2026); отметка «Уже знаю», поставленная раньше «Учить» и дошедшая из очереди устройства позже, его не убирает. Слово без карточки — 409 no_words, в очередь оно не встаёт: в занятие оно не пришло бы, пока карточку не импортируют. Неодобренное слово, слово другого экзамена или неизвестный id — 404. Доступ — права тренировок.
     * Responses:
     *  - 204: Слово в очереди на изучение
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param wordId 
     * @param exam 
     * @return [Unit]
     */
    @POST("api/words/{wordId}/learn")
    suspend fun learnWord(@Path("wordId") wordId: kotlin.String, @Query("exam") exam: Exam): Response<Unit>

    /**
     * POST api/words/sessions
     * Начать занятие «Учить слова» — карточки и все шаги с ключами сразу (макеты W9, W21)
     * Всё нужное приходит одним ответом, чтобы начатое занятие дожило без сети, как тренировка. Состав — до 5 знакомых слов, срок которых наступил (раньше срок — раньше), и до 5 новых: сначала добавленные кнопкой «Учить», потом по рейтингу. Только одобренные слова с карточкой. Слова чередуются: новое, знакомое, новое… Шаги одного слова идут через шаги других слов. Новое слово: intro → один шаг «узнать» → assemble_letters → write_meaning → один шаг «перевести»; знакомое: «узнать» → write_meaning → «перевести». Шаг, невозможный по карточке (нет примера со словом, синонимов, лишних вариантов), не выдаётся. Нет ни одного слова — 409 no_words. Доступ — права тренировок. Диктант и «сказать вслух» приходят только по флагам запроса (переключатели «Без звука» и «Без микрофона», макет W9), поэтому установленные клиенты их не получат. sound — письменный шаг чередуется по словам: write_meaning или dictation (решение Даши 09.12.2026), диктант — только у слова с озвучкой (WordCard.audioKey). microphone — последним шагом каждого слова speak. Зона tz запоминается в занятии: знакомые слова берутся по местному дню (сутки с 04:00, как в Anki), и оценки конца занятия считают дни и срок в ней же; без tz — UTC (клиенты, выпущенные до зоны). Повтор после обрыва связи — с тем же Idempotency-Key: слова не подбираются заново и не отмечаются начатыми ещё раз, приходит уже начатое занятие (201, тело — как у getWordSession сейчас, с попытками, которые уже дошли). Тот же ключ с другим запросом — 422 idempotency_key_reused.
     * Responses:
     *  - 201: Занятие создано
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param wordSessionRequest 
     * @param idempotencyKey Ключ намерения создать ресурс (IETF draft-ietf-httpapi-idempotency-key-header). Клиент делает новый UUID на каждое нажатие «Начать» и шлёт тот же ключ во всех повторах этого запроса — после обрыва связи, когда ответ не дошёл. Сервер помнит ключ сутки, отдельно у каждого человека и операции. Повтор с тем же ключом и тем же телом ничего не создаёт: приходит уже созданный ресурс — 201 и тело, как у его чтения (GET) в эту минуту. Одновременные запросы с одним ключом ждут первый и получают его ресурс. «То же тело» — те же байты: повтор шлёт сохранённый запрос как есть, а не собирает его заново (у старта тренировки в отпечатке ещё X-Training-Capabilities). Тот же ключ с другим телом или возможностями — 422 idempotency_key_reused. Запрос, закончившийся ошибкой, ключ не занимает: повтор выполняется заново. Без заголовка каждый запрос создаёт новый ресурс. Не UUID или нулевой UUID — 400 bad_request. (optional)
     * @param tz IANA-зона клиента из базы зон сервера, включая UTC; неизвестная зона или Local — 400 bad_request (optional)
     * @return [WordSession]
     */
    @POST("api/words/sessions")
    suspend fun startWordSession(@Body wordSessionRequest: WordSessionRequest, @Header("Idempotency-Key") idempotencyKey: kotlin.String? = null, @Query("tz") tz: kotlin.String? = null): Response<WordSession>

    /**
     * POST api/words/sessions/{sessionId}/answers
     * Ответы занятия словами, накопленные на устройстве (в том числе без сети)
     * Попытка — ответ на шаг; ошибка или «почти верно» возвращают шаг в конец занятия (клиент), и следующий ответ на тот же шаг — следующая попытка. Повторная отправка безопасна: попытка (position, attempt) заменяется более поздней по answeredAt, а не дублируется. Сервер сам проверяет ответ по ключу шага (api/conformance/word-answers.json) — клиенту для итога не верит. Время ответа — по часам устройства в пределах от начала занятия до «сейчас» сервера. В той же пачке — отметки «Уже знаю» (known): слово сразу убирается из изучения у человека, даже если занятие не закончат; повтор безопасен. Неверный ввод (шаг знакомства, позиция вне занятия, вариант не из списка, буквы или плашки не из шага, «Уже знаю» не на новом слове занятия, пустая пачка) — 400 bad_request, вся пачка не записывается. После завершения — 409 word_session_finished, кроме пачки из одних отметок «Уже знаю»: она принимается (занятие могли закончить на другом устройстве), итог занятия не меняет. Слово, убранное «Уже знаю» в другом занятии, при завершении этого не оценивается и в итоге — known. Чужое или несуществующее — 404.
     * Responses:
     *  - 204: Записано
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param sessionId 
     * @param wordAnswerBatch 
     * @return [Unit]
     */
    @POST("api/words/sessions/{sessionId}/answers")
    suspend fun submitWordAnswers(@Path("sessionId") sessionId: kotlin.String, @Body wordAnswerBatch: WordAnswerBatch): Response<Unit>

}
