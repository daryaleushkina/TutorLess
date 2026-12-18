package dev.greprepapp.app.flow

import dev.greprepapp.api.ApiJson
import dev.greprepapp.api.models.AnswerBatch
import dev.greprepapp.api.models.DevSignIn
import dev.greprepapp.api.models.Essay
import dev.greprepapp.api.models.EssayBand
import dev.greprepapp.api.models.EssayBody
import dev.greprepapp.api.models.EssayEvaluate
import dev.greprepapp.api.models.EssayEvaluated
import dev.greprepapp.api.models.EssayKind
import dev.greprepapp.api.models.EssayList
import dev.greprepapp.api.models.EssayQuota
import dev.greprepapp.api.models.EssayRewrite
import dev.greprepapp.api.models.EssayRewriteApplied
import dev.greprepapp.api.models.EssayRewriteRequest
import dev.greprepapp.api.models.EssayRewritten
import dev.greprepapp.api.models.EssaySaved
import dev.greprepapp.api.models.EssayScore
import dev.greprepapp.api.models.EssayStart
import dev.greprepapp.api.models.EssaySummary
import dev.greprepapp.api.models.EssayTip
import dev.greprepapp.api.models.EssayTipKind
import dev.greprepapp.api.models.EssayTopics
import dev.greprepapp.api.models.QuestionReport
import dev.greprepapp.api.models.Session
import dev.greprepapp.api.models.TheoryArticle
import dev.greprepapp.api.models.TrainingFinish
import dev.greprepapp.api.models.TrainingOptions
import dev.greprepapp.api.models.TrainingRequest
import dev.greprepapp.api.models.TrainingSession
import dev.greprepapp.api.models.TrainingSummary
import dev.greprepapp.app.testing.EssayFixtures
import dev.greprepapp.app.testing.Fixtures
import dev.greprepapp.app.testing.session
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import java.math.BigDecimal
import java.time.Duration
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/**
 * Подменный сервер для сценариев через интерфейс: ведёт себя как сервер Go по договору — вход подменой
 * выдаёт токен, «Сегодня» без действующего токена отвечает 401, выход гасит токен. Можно «уронить» сеть
 * (прокси отвечает 503 — для приложения это «нет сети»).
 */
class FakeServer(
    private val clock: () -> Instant = Instant::now,
) {
    private val server = MockWebServer()
    private val issued = AtomicInteger()
    private val valid = CopyOnWriteArrayList<String>()

    val signedOutTokens = CopyOnWriteArrayList<String>()
    val clientErrors = CopyOnWriteArrayList<String>()

    @Volatile var down = false

    @Volatile var user = session().user.copy(activeExam = dev.greprepapp.api.models.ActiveExam.GRE)

    @Volatile var localeStatus = 200

    @Volatile var examStatus = 200

    @Volatile var examGate: java.util.concurrent.CountDownLatch? = null

    @Volatile var home =
        dev.greprepapp.api.models
            .Home(
                null,
                emptyList(),
                0,
                null,
                dev.greprepapp.api.models
                    .WeekStats(0, 0, 0),
                exam = dev.greprepapp.api.models.Exam.GRE,
            )
    val examChanges = CopyOnWriteArrayList<dev.greprepapp.api.models.ExamChoice>()
    val localeChanges = CopyOnWriteArrayList<dev.greprepapp.api.models.LocaleChoice>()
    val requests = CopyOnWriteArrayList<RecordedRequest>()
    val exams =
        dev.greprepapp.api.models.ExamList(
            listOf(
                dev.greprepapp.api.models.ExamInfo(
                    dev.greprepapp.api.models.Exam.GRE,
                    listOf(
                        dev.greprepapp.api.models.Section.VERBAL,
                        dev.greprepapp.api.models.Section.QUANT,
                        dev.greprepapp.api.models.Section.ESSAY,
                    ),
                ),
                dev.greprepapp.api.models.ExamInfo(
                    dev.greprepapp.api.models.Exam.TOEFL,
                    listOf(
                        dev.greprepapp.api.models.Section.READING,
                        dev.greprepapp.api.models.Section.LISTENING,
                        dev.greprepapp.api.models.Section.WRITING,
                        dev.greprepapp.api.models.Section.SPEAKING,
                    ),
                ),
            ),
        )

    // Тренировки: что выдать и что пришло.
    @Volatile var trainingOptions: TrainingOptions = Fixtures.options(listOf(Fixtures.timedPreset))

    @Volatile var nextSession: TrainingSession = Fixtures.session(Fixtures.tc1, Fixtures.se)

    val starts = CopyOnWriteArrayList<TrainingRequest>()
    val answers = CopyOnWriteArrayList<AnswerBatch>()
    val finishes = CopyOnWriteArrayList<TrainingFinish>()
    val reports = CopyOnWriteArrayList<QuestionReport>()
    private val trainings = ConcurrentHashMap<String, TrainingSession>()

    // «Прогресс» (G1, G7): что отдать; запросы истории и тренировок — в requests.
    @Volatile var progress = dev.greprepapp.app.testing.ProgressFixtures.progress

    @Volatile var calendar = dev.greprepapp.app.testing.ProgressFixtures.calendar

    @Volatile var history = dev.greprepapp.app.testing.ProgressFixtures.historyPage

    /** Тренировка, начатая или законченная на другом устройстве: GET /api/trainings/{id} отдаст её с ответами. */
    fun putTraining(session: TrainingSession) {
        trainings[session.id] = session
    }

    /** Статьи теории по id темы; нет статьи — 404, как у сервера. */
    val theory = ConcurrentHashMap<String, TheoryArticle>()

    /** Права на платное закрыты: теория отвечает 403, как сервер из проверки роли. */
    @Volatile var theoryClosed = false

    // Эссе (X8–X10): темы, эссе по id, остаток оценок и что пришло.
    @Volatile var essayTopics: EssayTopics = EssayFixtures.essayTopics

    @Volatile var essayQuota: EssayQuota = EssayFixtures.quota
    val essays = ConcurrentHashMap<String, Essay>()
    val essayStarts = CopyOnWriteArrayList<EssayStart>()
    val essaySaves = CopyOnWriteArrayList<EssayBody>()
    val essayEvaluations = CopyOnWriteArrayList<EssayEvaluate>()
    val essayRewrites = CopyOnWriteArrayList<EssayRewriteRequest>()
    val essayDeletes = CopyOnWriteArrayList<String>()

    /**
     * Часы сервера отстают от часов телефона на столько (#79): startedAt и serverNow эссе — по ним, а таймер на телефоне
     * всё равно идёт от начала по своим часам.
     */
    @Volatile var essayClockSkew: Duration = Duration.ZERO

    /** Следующая оценка или проверка абзаца отвечает этой ошибкой (статус и код договора), дальше — как обычно. */
    @Volatile var essayFailure: Pair<Int, String>? = null

    /** Держит ответ оценки, пока тест не отпустит: видно «Читаем эссе…». */
    @Volatile var essayGate: java.util.concurrent.CountDownLatch? = null

    /**
     * Следующая оценка или проверка доводится до конца, а ответ теряется по дороге (обрыв соединения): телефон видит «нет
     * сети», а на сервере результат уже есть — как после ухода в метро посреди «Читаем эссе…».
     */
    @Volatile var essayLoseResponse = false
    private val essayCounter = AtomicInteger()

    val url get() = server.url("/")

    fun close() = server.close()

    init {
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = handle(request)
            }
        server.start()
    }

    /** Сессия, выданная раньше (вход уже сохранён на устройстве). */
    fun issue(token: String) {
        valid += token
    }

    /** Сессия истекла или вышли на другом устройстве. */
    fun expire(token: String) {
        valid -= token
    }

    private fun handle(request: RecordedRequest): MockResponse {
        requests += request
        if (down) {
            return MockResponse
                .Builder()
                .code(503)
                .body("Service Unavailable")
                .build()
        }
        val token = request.headers["Authorization"]?.removePrefix("Bearer ")
        val path = request.target.substringBefore('?')
        if (path.startsWith("/api/trainings") || path.startsWith("/api/questions/")) {
            return if (token != null && token in valid) trainings(path, request) else error(401, "unauthorized")
        }
        if (path.startsWith("/api/essays")) {
            return if (token != null && token in valid) essays(path, request) else error(401, "unauthorized")
        }
        if (path.startsWith("/api/progress") || path == "/api/history") {
            if (token == null || token !in valid) return error(401, "unauthorized")
            return when (path) {
                "/api/progress" -> {
                    json(
                        200,
                        ApiJson.encodeToString(
                            dev.greprepapp.api.models.Progress
                                .serializer(),
                            progress,
                        ),
                    )
                }

                "/api/progress/calendar" -> {
                    json(
                        200,
                        ApiJson.encodeToString(
                            dev.greprepapp.api.models.ProgressCalendar
                                .serializer(),
                            calendar,
                        ),
                    )
                }

                else -> {
                    // Как сервер: фильтр по разделу.
                    val section =
                        request.target
                            .substringAfter("section=", "")
                            .substringBefore('&')
                            .ifEmpty { null }
                    val page =
                        if (section ==
                            null
                        ) {
                            history
                        } else {
                            history.copy(items = history.items.filter { it.section.value == section }, next = null)
                        }
                    json(
                        200,
                        ApiJson.encodeToString(
                            dev.greprepapp.api.models.TrainingHistory
                                .serializer(),
                            page,
                        ),
                    )
                }
            }
        }
        if (path.startsWith("/api/theory/")) {
            if (token == null || token !in valid) return error(401, "unauthorized")
            if (theoryClosed) return error(403, "forbidden")
            val article = theory[path.removePrefix("/api/theory/")] ?: return error(404, "not_found")
            return json(200, ApiJson.encodeToString(TheoryArticle.serializer(), article))
        }
        return when (path) {
            "/api/auth/dev" -> {
                val body = ApiJson.decodeFromString(DevSignIn.serializer(), request.body!!.utf8())
                val fresh = "tok-${body.name}-${issued.incrementAndGet()}"
                valid += fresh
                json(200, ApiJson.encodeToString(Session.serializer(), session(fresh).copy(user = user)))
            }

            "/api/exams" -> {
                json(
                    200,
                    ApiJson.encodeToString(
                        dev.greprepapp.api.models.ExamList
                            .serializer(),
                        exams,
                    ),
                )
            }

            "/api/me" -> {
                if (token in
                    valid
                ) {
                    json(
                        200,
                        ApiJson.encodeToString(
                            dev.greprepapp.api.models.User
                                .serializer(),
                            user,
                        ),
                    )
                } else {
                    error(401, "unauthorized")
                }
            }

            "/api/me/exam" -> {
                val choice =
                    ApiJson.decodeFromString(
                        dev.greprepapp.api.models.ExamChoice
                            .serializer(),
                        request.body!!.utf8(),
                    )
                examChanges += choice
                examGate?.await()
                if (examStatus != 200) {
                    error(examStatus, "internal")
                } else {
                    user =
                        user.copy(
                            activeExam =
                                dev.greprepapp.api.models.ActiveExam
                                    .decode(choice.exam.value),
                        )
                    json(
                        200,
                        ApiJson.encodeToString(
                            dev.greprepapp.api.models.User
                                .serializer(),
                            user,
                        ),
                    )
                }
            }

            "/api/me/locale" -> {
                val choice =
                    ApiJson.decodeFromString(
                        dev.greprepapp.api.models.LocaleChoice
                            .serializer(),
                        request.body!!.utf8(),
                    )
                localeChanges += choice
                if (localeStatus != 200) {
                    error(localeStatus, "internal")
                } else {
                    user = user.copy(locale = choice.locale)
                    json(
                        200,
                        ApiJson.encodeToString(
                            dev.greprepapp.api.models.User
                                .serializer(),
                            user,
                        ),
                    )
                }
            }

            "/api/home" -> {
                if (token in
                    valid
                ) {
                    // Как сервер: ответ называет экзамен, по которому собран.
                    val exam =
                        if (request.target.contains("exam=toefl")) {
                            dev.greprepapp.api.models.Exam.TOEFL
                        } else {
                            dev.greprepapp.api.models.Exam.GRE
                        }
                    json(
                        200,
                        ApiJson.encodeToString(
                            dev.greprepapp.api.models.Home
                                .serializer(),
                            home.copy(exam = exam),
                        ),
                    )
                } else {
                    error(401, "unauthorized")
                }
            }

            "/api/auth/logout" -> {
                if (token != null) {
                    valid -= token
                    signedOutTokens += token
                }
                MockResponse.Builder().code(204).build()
            }

            "/api/client-errors" -> {
                clientErrors += request.body!!.utf8()
                MockResponse.Builder().code(204).build()
            }

            else -> {
                error(404, "not_found")
            }
        }
    }

    /** Тренировки по договору: варианты, начало, ответы, конец, жалобы. */
    private fun trainings(
        path: String,
        request: RecordedRequest,
    ): MockResponse {
        val body = request.body?.utf8().orEmpty()
        return when {
            path == "/api/trainings/options" -> {
                json(
                    200,
                    ApiJson.encodeToString(
                        TrainingOptions.serializer(),
                        if (request.target.contains(
                                "exam=toefl",
                            )
                        ) {
                            trainingOptions.copy(exam = dev.greprepapp.api.models.Exam.TOEFL, types = emptyList(), presets = emptyList())
                        } else {
                            trainingOptions
                        },
                    ),
                )
            }

            path == "/api/trainings" -> {
                starts += ApiJson.decodeFromString(TrainingRequest.serializer(), body)
                val training = nextSession
                trainings[training.id] = training
                json(201, ApiJson.encodeToString(TrainingSession.serializer(), training))
            }

            path.endsWith("/answers") -> {
                val batch = ApiJson.decodeFromString(AnswerBatch.serializer(), body)
                val training = trainings[path.removePrefix("/api/trainings/").substringBefore('/')] ?: nextSession
                if (batch.answers.any { answer ->
                        training.items.firstOrNull { it.position == answer.position }?.question?.let {
                            !acceptsAnswer(it, answer)
                        } ?: true
                    }
                ) {
                    error(400, "bad_answer")
                } else {
                    answers += batch
                    MockResponse.Builder().code(204).build()
                }
            }

            path.endsWith("/finish") -> {
                finishes += ApiJson.decodeFromString(TrainingFinish.serializer(), body)
                json(200, ApiJson.encodeToString(TrainingSummary.serializer(), TrainingSummary(0, 1, 0, 0, emptyList())))
            }

            path.endsWith("/reports") -> {
                reports += ApiJson.decodeFromString(QuestionReport.serializer(), body)
                MockResponse.Builder().code(204).build()
            }

            request.method == "GET" && path.startsWith("/api/trainings/") -> {
                trainings[path.removePrefix("/api/trainings/")]?.let { json(200, ApiJson.encodeToString(TrainingSession.serializer(), it)) }
                    ?: error(404, "not_found")
            }

            else -> {
                error(404, "not_found")
            }
        }
    }

    /**
     * Эссе по договору — как сервер с подменой модели (server/internal/essay/fake.go): советы цитируют первый и последний
     * абзацы, полоса — по длине текста; меньше 50 слов — 422, лимит исчерпан — 403; оценка и проверка тратят по одной.
     */
    private fun essays(
        path: String,
        request: RecordedRequest,
    ): MockResponse {
        val body = request.body?.utf8().orEmpty()
        val id = path.removePrefix("/api/essays/").substringBefore('/')
        return when {
            path == "/api/essays/topics" -> {
                json(200, ApiJson.encodeToString(EssayTopics.serializer(), essayTopics.copy(quota = essayQuota)))
            }

            path == "/api/essays" && request.method == "GET" -> {
                val items =
                    essays.values.sortedByDescending { it.startedAt }.map {
                        EssaySummary(
                            it.id,
                            it.kind,
                            it.claim,
                            it.startedAt,
                            words(it.body),
                            evaluating = it.evaluating,
                            band = it.evaluation?.band,
                            evaluatedAt = it.evaluation?.createdAt,
                        )
                    }
                json(200, ApiJson.encodeToString(EssayList.serializer(), EssayList(items, essayQuota)))
            }

            path == "/api/essays" -> {
                val start = ApiJson.decodeFromString(EssayStart.serializer(), body)
                essayStarts += start
                val topic =
                    when {
                        start.topicId != null -> essayTopics.topics.firstOrNull { it.id == start.topicId } ?: return error(404, "not_found")
                        start.random == true -> essayTopics.topics.firstOrNull() ?: return error(409, "no_essay_topics")
                        else -> null
                    }
                val now = serverClock().toString()
                // Как сервер: начальная отметка сохранения — на нижней границе (сутки до начала), чтобы отстающие часы
                // телефона не проиграли ей первые сохранения.
                val lowest = serverClock().minusSeconds(SAVE_SKEW_SECONDS).toString()
                val essay =
                    Essay(
                        id = "00000000-0000-0000-0000-%012d".format(essayCounter.incrementAndGet()),
                        kind = EssayKind.TRAINING,
                        claim = topic?.claim ?: start.claim!!.trim(),
                        instructions =
                            topic?.instructions ?: start.instructions?.trim()?.takeIf { it.isNotEmpty() } ?: EssayFixtures.INSTRUCTIONS,
                        body = "",
                        timed = start.timed,
                        startedAt = now,
                        savedAt = lowest,
                        words = 0,
                        evaluating = false,
                        rewrites = emptyList(),
                        topicId = topic?.id,
                    )
                essays[essay.id] = essay
                json(201, ApiJson.encodeToString(Essay.serializer(), essay.copy(serverNow = now)))
            }

            // Удалить эссе тренировки (#78): пробник не удаляется, во время оценки — нельзя, чужого или удалённого нет.
            request.method == "DELETE" -> {
                essayDeletes += id
                val essay = essays[id] ?: return error(404, "not_found")
                if (essay.kind == EssayKind.MOCK) return error(409, "essay_read_only")
                if (essay.evaluating) return error(409, "essay_evaluation_pending")
                essays.remove(id)
                MockResponse.Builder().code(204).build()
            }

            path.endsWith("/body") -> {
                val essay = essays[id] ?: return error(404, "not_found")
                if (essay.kind == EssayKind.MOCK) return error(409, "essay_read_only")
                val save = ApiJson.decodeFromString(EssayBody.serializer(), body)
                essaySaves += save
                // Остаётся самый поздний по savedAt, как у сервера.
                if (save.savedAt >=
                    essay.savedAt
                ) {
                    // Версия растёт, только если текст другой (как у сервера, ревью s2b п. 4).
                    val revision = (essay.revision ?: 1) + if (save.body != essay.body) 1 else 0
                    essays[id] = essay.copy(body = save.body, savedAt = save.savedAt, words = words(save.body), revision = revision)
                }
                // Как сервер: без If-Match — 204 без тела, с ним — 200 с версией.
                if (request.headers["If-Match"] == null) {
                    MockResponse.Builder().code(204).build()
                } else {
                    val saved = essays.getValue(id)
                    json(
                        200,
                        ApiJson.encodeToString(
                            EssaySaved.serializer(),
                            EssaySaved(revision = saved.revision ?: 1, savedAt = saved.savedAt),
                        ),
                    )
                }
            }

            path.endsWith("/evaluate") -> {
                val essay = essays[id] ?: return error(404, "not_found")
                essayEvaluations += ApiJson.decodeFromString(EssayEvaluate.serializer(), body)
                // Оценка этого эссе уже идёт — сервер отказывает и лимит не трогает.
                if (essay.evaluating) return error(409, "essay_evaluation_pending")
                essayGate?.await()
                essayFailure?.let { (status, code) ->
                    essayFailure = null
                    return error(status, code)
                }
                if (words(essay.body) < MIN_WORDS) return error(422, "essay_too_short")
                if (essayQuota.remaining == 0) return error(403, "essay_limit_reached")
                // Минуты — только с таймером (решение Даши 10.12.2026).
                val minutes = ApiJson.decodeFromString(EssayEvaluate.serializer(), body).minutes?.takeIf { essay.timed }
                val evaluation = evaluate(essay, minutes)
                spend()
                essays[id] = essay.copy(evaluation = evaluation, rewrites = emptyList())
                lost(json(200, ApiJson.encodeToString(EssayEvaluated.serializer(), EssayEvaluated(evaluation, essayQuota))))
            }

            path.endsWith("/rewrites") -> {
                val essay = essays[id] ?: return error(404, "not_found")
                val ask = ApiJson.decodeFromString(EssayRewriteRequest.serializer(), body)
                essayRewrites += ask
                if (essay.evaluating) return error(409, "essay_evaluation_pending")
                essayFailure?.let { (status, code) ->
                    essayFailure = null
                    return error(status, code)
                }
                if (essay.evaluation == null) return error(409, "essay_not_scored")
                val paragraphs = paragraphs(essay.body).toMutableList()
                val after = ask.text.trim()
                if (ask.paragraph >= paragraphs.size || after.isEmpty() || '\n' in after) return error(400, "bad_request")
                // Тот же абзац (с точностью до пробелов) — не правка: 400, оценка не тратится.
                if (after.split(Regex("\\s+")) == paragraphs[ask.paragraph].split(Regex("\\s+"))) return error(400, "bad_request")
                if (essayQuota.remaining == 0) return error(403, "essay_limit_reached")
                val before = paragraphs[ask.paragraph]
                paragraphs[ask.paragraph] = after
                val rewrite =
                    EssayRewrite(
                        id = "00000000-0000-0000-0000-%012d".format(essayCounter.incrementAndGet()),
                        paragraph = ask.paragraph,
                        before = before,
                        after = after,
                        comment = if (before == after) "Абзац не изменился." else "Теперь пример конкретный. Проверьте ещё раз артикли.",
                        applied = if (before == after) EssayRewriteApplied.NO else EssayRewriteApplied.YES,
                        createdAt = clock().toString(),
                    )
                spend()
                val text = paragraphs.joinToString("\n\n")
                essays[id] = essay.copy(body = text, rewrites = essay.rewrites + rewrite)
                lost(json(200, ApiJson.encodeToString(EssayRewritten.serializer(), EssayRewritten(rewrite, text, essayQuota))))
            }

            else -> {
                // Как сервер: часы сервера в момент ответа — по ним телефон приводит начало эссе к своим часам (#79).
                essays[id]?.let { json(200, ApiJson.encodeToString(Essay.serializer(), it.copy(serverNow = serverClock().toString()))) }
                    ?: error(404, "not_found")
            }
        }
    }

    private fun serverClock(): Instant = clock().minus(essayClockSkew)

    /** Ответ, который не доходит: соединение рвётся до первого байта, а результат на «сервере» уже записан. */
    private fun lost(response: MockResponse): MockResponse {
        if (!essayLoseResponse) return response
        essayLoseResponse = false
        return response
            .newBuilder()
            .onResponseStart(mockwebserver3.SocketEffect.CloseSocket())
            .build()
    }

    private fun spend() {
        essayQuota = essayQuota.copy(used = essayQuota.used + 1, remaining = essayQuota.remaining - 1)
    }

    private fun evaluate(
        essay: Essay,
        minutes: Int?,
    ): EssayScore {
        val parts = paragraphs(essay.body)
        val first = parts.first().split(' ')
        val last = parts.last().split(' ')
        val count = words(essay.body)
        val band =
            if (count < LONG_ESSAY) {
                EssayBand(BigDecimal("2.5"), BigDecimal("3.5"), BigDecimal("3"))
            } else {
                EssayBand(BigDecimal("3.5"), BigDecimal("4.5"), BigDecimal("4"))
            }
        return EssayScore(
            id = "00000000-0000-0000-0000-%012d".format(essayCounter.incrementAndGet()),
            essayId = essay.id,
            createdAt = clock().toString(),
            body = essay.body,
            words = count,
            band = band,
            tips =
                listOf(
                    EssayTip(
                        EssayTipKind.ARGUMENT,
                        "Пример общий, а не конкретный",
                        last.take(6).joinToString(" "),
                        "Назовите один город.",
                        parts.lastIndex,
                        0,
                    ),
                    EssayTip(
                        EssayTipKind.COHERENCE,
                        "Вывод повторяет вступление",
                        first.take(5).joinToString(" "),
                        "Закончите выводом.",
                        0,
                        0,
                    ),
                    EssayTip(EssayTipKind.LANGUAGE, "Пропущен артикль", first.drop(1).take(3).joinToString(" "), "Нужен артикль.", 0, 2),
                ),
            overTime = minutes != null && minutes > TIMED_MINUTES,
            minutes = minutes,
        )
    }

    private fun paragraphs(text: String) = text.split('\n').map { it.trim() }.filter { it.isNotEmpty() }

    private fun words(text: String) = text.split(Regex("[^\\p{L}\\p{Nd}'’-]+")).count { it.trim('\'', '’', '-').isNotEmpty() }

    private fun json(
        code: Int,
        body: String,
    ) = MockResponse
        .Builder()
        .code(code)
        .addHeader("Content-Type", "application/json")
        .addHeader("X-Request-Id", "req-fake")
        .body(body)
        .build()

    private fun error(
        code: Int,
        machine: String,
    ) = json(code, """{"code":"$machine","message":"fake","requestId":"req-fake"}""")

    private companion object {
        const val MIN_WORDS = 50
        const val LONG_ESSAY = 200
        const val TIMED_MINUTES = 30
        const val SAVE_SKEW_SECONDS = 24 * 60 * 60L
    }
}
