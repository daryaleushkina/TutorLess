package dev.greprepapp.api.apis

import dev.greprepapp.api.infrastructure.CollectionFormats.*
import retrofit2.http.*
import retrofit2.Response
import okhttp3.RequestBody
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

import dev.greprepapp.api.models.AnswerBatch
import dev.greprepapp.api.models.Error
import dev.greprepapp.api.models.Exam
import dev.greprepapp.api.models.Home
import dev.greprepapp.api.models.Progress
import dev.greprepapp.api.models.ProgressCalendar
import dev.greprepapp.api.models.QuestionReport
import dev.greprepapp.api.models.QuestionType
import dev.greprepapp.api.models.Section
import dev.greprepapp.api.models.TrainingFinish
import dev.greprepapp.api.models.TrainingHistory
import dev.greprepapp.api.models.TrainingOptions
import dev.greprepapp.api.models.TrainingRequest
import dev.greprepapp.api.models.TrainingSession
import dev.greprepapp.api.models.TrainingSummary

interface TrainingsApi {
    /**
     * POST api/trainings/{trainingId}/finish
     * Закончить тренировку — итог и что повторить (макет R15)
     * Повторный вызов возвращает тот же итог.
     * Responses:
     *  - 200: Итог
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param trainingId 
     * @param trainingFinish 
     * @return [TrainingSummary]
     */
    @POST("api/trainings/{trainingId}/finish")
    suspend fun finishTraining(@Path("trainingId") trainingId: kotlin.String, @Body trainingFinish: TrainingFinish): Response<TrainingSummary>

    /**
     * GET api/home
     * Данные главной тренировки выбранного экзамена
     * Только данные текущего пользователя и exam. Без exam — активный экзамен аккаунта (User.activeExam, setActiveExam): клиент грузит главную вместе с getMe, не дожидаясь его, и сверяет Home.exam с activeExam; экзамен не выбран — 409 no_active_exam. Определения — решение техлида 11.10.2026. Ответы — сохранённые позиции training_items с answeredAt: повторная отправка и изменение ответа в «Проверке» не создают ещё одну попытку. «Не знаю» и пустой отправленный ответ считаются неверными; позиции без answeredAt не считаются. История учитывает и начатые, и завершённые тренировки, включая задания, впоследствии снятые с публикации. Нет доступа к тренировкам — 403 forbidden.
     * Responses:
     *  - 200: Статистика и параметры для запуска тренировки
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param tz IANA-зона клиента из базы зон сервера, включая UTC; неизвестная зона или Local — 400 bad_request
     * @param types Типы заданий, которые клиент умеет показывать. Если последний запрос содержит тип вне списка, lastTraining — null. Статистика разделов и недели общая; ошибки и слабый тип учитывают только доступные формы.
     * @param exam Экзамен главной; без него — активный экзамен аккаунта (optional)
     * @return [Home]
     */
    @GET("api/home")
    suspend fun getHome(@Query("tz") tz: kotlin.String, @Query("types") types: @JvmSuppressWildcards kotlin.collections.List<QuestionType>, @Query("exam") exam: Exam? = null): Response<Home>

    /**
     * GET api/progress
     * «Прогресс» выбранного экзамена — точность, её изменение и слабая тема (макет G1)
     * Только данные текущего пользователя и exam. Ответы считаются так же, как в getHome: сохранённые позиции training_items с answeredAt, «Не знаю» и пустой ответ — неверные, позиции без answeredAt не считаются, начатые и завершённые тренировки вместе, включая снятые с публикации задания. Типы в ответе — только из X-Training-Capabilities (без заголовка — четыре прежних): тип, которого нет в перечислении клиента, не ломает ему разбор ответа. Нет доступа к тренировкам — 403 forbidden.
     * Responses:
     *  - 200: Точность разделов и типов, недельный тренд и слабая тема
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param exam 
     * @param tz IANA-зона клиента из базы зон сервера, включая UTC; неизвестная зона или Local — 400 bad_request
     * @param types Типы заданий, которые клиент умеет показывать: слабая тема ищется только среди них, чтобы «Потренировать» запускало доступную тренировку. Точность разделов общая; список types ответа сужает X-Training-Capabilities, а не этот параметр.
     * @return [Progress]
     */
    @GET("api/progress")
    suspend fun getProgress(@Query("exam") exam: Exam, @Query("tz") tz: kotlin.String, @Query("types") types: @JvmSuppressWildcards kotlin.collections.List<QuestionType>): Response<Progress>

    /**
     * GET api/progress/calendar
     * Календарь месяца на «Прогрессе» — дни с занятиями и время (макет G1)
     * Пропуски не отмечаются (PRODUCT.md, «Статистика»): приходят только дни с ответами — в тренировках или в занятиях словами. Время считается так же, как WeekStats, но для календарного месяца в tz. Нет доступа к тренировкам — 403 forbidden.
     * Responses:
     *  - 200: Дни месяца с ответами и время занятий
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param exam 
     * @param tz IANA-зона клиента из базы зон сервера, включая UTC; неизвестная зона или Local — 400 bad_request
     * @param month Календарный месяц в tz, ГГГГ-ММ
     * @return [ProgressCalendar]
     */
    @GET("api/progress/calendar")
    suspend fun getProgressCalendar(@Query("exam") exam: Exam, @Query("tz") tz: kotlin.String, @Query("month") month: kotlin.String): Response<ProgressCalendar>

    /**
     * GET api/trainings/{trainingId}
     * Своя тренировка — продолжить с того же вопроса или посмотреть разбор
     * Чужая или несуществующая — 404 not_found, не 403, чтобы id чужих сессий не подтверждались.
     * Responses:
     *  - 200: Сессия с ответами, которые уже дошли до сервера
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param trainingId 
     * @return [TrainingSession]
     */
    @GET("api/trainings/{trainingId}")
    suspend fun getTraining(@Path("trainingId") trainingId: kotlin.String): Response<TrainingSession>

    /**
     * GET api/history
     * История тренировок выбранного экзамена, новые сверху (макеты G1 и G7)
     * Тренировки, где сохранён хотя бы один ответ или которые завершены; начатые и брошенные без ответа не показываются. Порядок — startedAt по убыванию, при совпадении — id по убыванию. Страница — limit строк; next — непрозрачный курсор следующей страницы, null — страниц больше нет. Курсор чужого запроса или испорченный — 400 bad_request. Тренировки, которые клиент не откроет (тип, текст или рисунок вне X-Training-Capabilities — getTraining ответил бы 409 unsupported_training), не показываются: в questionTypes не приходит незнакомое клиенту значение. Они отсеиваются до деления на страницы, так что страница полная, а курсор верен и при другом заголовке. Нет доступа к тренировкам — 403 forbidden.
     * Responses:
     *  - 200: Страница истории
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param exam 
     * @param section Только тренировки этого раздела (optional)
     * @param limit  (optional, default to 20)
     * @param cursor  (optional)
     * @return [TrainingHistory]
     */
    @GET("api/history")
    suspend fun getTrainingHistory(@Query("exam") exam: Exam, @Query("section") section: Section? = null, @Query("limit") limit: kotlin.Int? = 20, @Query("cursor") cursor: kotlin.String? = null): Response<TrainingHistory>

    /**
     * GET api/trainings/options
     * Что можно собрать в конструкторе тренировки (макеты R1, R2)
     * Типы заданий с темами и числом доступных заданий (пустую выборку не собрать), готовые наборы и прошлая тренировка — чтобы «Начать» было видно сразу. Только проверенные задания. Без exam — активный экзамен аккаунта, как у getHome (TrainingOptions.exam — какой взят); экзамен не выбран — 409 no_active_exam.
     * Responses:
     *  - 200: Варианты конструктора
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param types Типы заданий, которые клиент умеет показывать. Других сервер не присылает ни в списке, ни в наборах: новый тип на сервере не ломает уже установленные версии приложений.
     * @param exam Экзамен конструктора; без него — активный экзамен аккаунта (optional)
     * @return [TrainingOptions]
     */
    @GET("api/trainings/options")
    suspend fun getTrainingOptions(@Query("types") types: @JvmSuppressWildcards kotlin.collections.List<QuestionType>, @Query("exam") exam: Exam? = null): Response<TrainingOptions>

    /**
     * POST api/questions/{questionId}/reports
     * «Сообщить об ошибке» в задании — в очередь админки
     * reportId — UUID жалобы, созданный устройством. Повтор с тем же reportId у того же пользователя и теми же questionId, kind, text и trainingId возвращает 204 без новой записи. Изменение содержимого с тем же reportId — 409 report_id_conflict. Ключи разных пользователей независимы. Без reportId повтор той же открытой жалобы (задание, вид, текст) новой не создаёт, другой текст — новая жалоба.
     * Responses:
     *  - 204: Принято
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param questionId 
     * @param questionReport 
     * @return [Unit]
     */
    @POST("api/questions/{questionId}/reports")
    suspend fun reportQuestion(@Path("questionId") questionId: kotlin.String, @Body questionReport: QuestionReport): Response<Unit>

    /**
     * POST api/trainings
     * Начать тренировку — сессия со всеми заданиями и разборами сразу
     * Всё нужное для сессии приходит одним ответом, чтобы начатая тренировка дожила без сети (PRODUCT.md, «Operating Context»). Задания — только проверенные, сначала те, что человек ещё не решал. source&#x3D;mistakes оставляет только задания с последним неверным ответом самого человека, сохраняя фильтры exam, section, questionTypes, topicIds и difficulty. Нет ни одного подходящего — 409 no_questions. Нет доступа к тренировкам — 403 forbidden. Повтор после обрыва связи — с тем же Idempotency-Key: задания не подбираются заново и не помечаются виденными ещё раз, приходит уже начатая сессия (201, тело — как у getTraining сейчас, с ответами, которые уже дошли, и той же проверкой X-Training-Capabilities). Темы сравниваются после удаления повторов. Тот же ключ с другим запросом — 422 idempotency_key_reused.
     * Responses:
     *  - 201: Сессия создана
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param trainingRequest 
     * @param idempotencyKey Ключ намерения создать ресурс (IETF draft-ietf-httpapi-idempotency-key-header). Клиент делает новый UUID на каждое нажатие «Начать» и шлёт тот же ключ во всех повторах этого запроса — после обрыва связи, когда ответ не дошёл. Сервер помнит ключ сутки, отдельно у каждого человека и операции. Повтор с тем же ключом и тем же телом ничего не создаёт: приходит уже созданный ресурс — 201 и тело, как у его чтения (GET) в эту минуту. Одновременные запросы с одним ключом ждут первый и получают его ресурс. «То же тело» — те же байты: повтор шлёт сохранённый запрос как есть, а не собирает его заново (у старта тренировки в отпечатке ещё X-Training-Capabilities). Тот же ключ с другим телом или возможностями — 422 idempotency_key_reused. Запрос, закончившийся ошибкой, ключ не занимает: повтор выполняется заново. Без заголовка каждый запрос создаёт новый ресурс. Не UUID или нулевой UUID — 400 bad_request. (optional)
     * @return [TrainingSession]
     */
    @POST("api/trainings")
    suspend fun startTraining(@Body trainingRequest: TrainingRequest, @Header("Idempotency-Key") idempotencyKey: kotlin.String? = null): Response<TrainingSession>

    /**
     * POST api/trainings/{trainingId}/answers
     * Ответы, накопленные на устройстве (в том числе без сети)
     * Повторная отправка безопасна: ответ на позицию заменяется, а не дублируется. В «Практике» остаётся первый ответ (разбор уже показан), в «Проверке» — самый поздний по answeredAt (очередь без сети может прийти не по порядку). Сервер сам проверяет ответ по ключу — клиенту для статистики не верит. Пустой ответ без «Не знаю» (отметка без выбора, снятый выбор) хранится без проверки — «без ответа», не ошибка. После завершения сессии ответы не принимаются (409 training_finished).
     * Responses:
     *  - 204: Записано
     *  - 0: Любая ошибка — машинный код, текст для журнала, id запроса
     *
     * @param trainingId 
     * @param answerBatch 
     * @return [Unit]
     */
    @POST("api/trainings/{trainingId}/answers")
    suspend fun submitTrainingAnswers(@Path("trainingId") trainingId: kotlin.String, @Body answerBatch: AnswerBatch): Response<Unit>

}
