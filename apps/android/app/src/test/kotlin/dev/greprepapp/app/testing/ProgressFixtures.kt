package dev.greprepapp.app.testing

import dev.greprepapp.api.models.AnswerCounts
import dev.greprepapp.api.models.CalendarDay
import dev.greprepapp.api.models.LocalizedText
import dev.greprepapp.api.models.Progress
import dev.greprepapp.api.models.ProgressCalendar
import dev.greprepapp.api.models.ProgressSection
import dev.greprepapp.api.models.ProgressType
import dev.greprepapp.api.models.ProgressWeek
import dev.greprepapp.api.models.QuestionType
import dev.greprepapp.api.models.Section
import dev.greprepapp.api.models.TrainingFinish
import dev.greprepapp.api.models.TrainingHistory
import dev.greprepapp.api.models.TrainingHistoryItem
import dev.greprepapp.api.models.TrainingMode
import dev.greprepapp.api.models.WeakTopic
import dev.greprepapp.app.feature.training.RecordedAnswer
import dev.greprepapp.app.feature.training.Response
import dev.greprepapp.app.feature.training.StoredTraining
import java.time.LocalDate
import java.time.ZoneId

/** «Прогресс» (G1, G7, G8): данные как у человека, который занимается полтора месяца, — для снимков и сценариев. */
object ProgressFixtures {
    val zone: ZoneId = ZoneId.of("Europe/Moscow")
    val today: LocalDate = LocalDate.of(2026, 12, 17)

    private val mondays = (0L until 8L).map { LocalDate.of(2026, 10, 26).plusWeeks(it).toString() }

    private fun weeks(vararg points: Pair<Int, Int>) =
        mondays.zip(points.toList()) { start, (total, correct) -> ProgressWeek(start, total, correct) }

    // Неделя без ответов (0 из 0) — разрыв линии, а не ноль.
    val verbal =
        ProgressSection(
            section = Section.VERBAL,
            total = 120,
            correct = 82,
            before = AnswerCounts(total = 100, correct = 64),
            weeks = weeks(40 to 24, 55 to 34, 0 to 0, 70 to 45, 85 to 56, 100 to 67, 110 to 74, 120 to 82),
        )
    val quant =
        ProgressSection(
            section = Section.QUANT,
            total = 96,
            correct = 59,
            before = AnswerCounts(total = 80, correct = 50),
            weeks = weeks(0 to 0, 0 to 0, 20 to 11, 35 to 20, 50 to 29, 0 to 0, 80 to 48, 96 to 59),
        )
    val weak =
        WeakTopic(
            topicId = "cause-effect",
            title = LocalizedText(ru = "Причина и следствие", en = "Cause and effect"),
            section = Section.VERBAL,
            questionType = QuestionType.SENTENCE_EQUIVALENCE,
            total = 12,
            accuracy = 41.7,
        )
    val progress =
        Progress(
            sections = listOf(verbal, quant, ProgressSection(Section.ESSAY, 0, 0, AnswerCounts(0, 0), emptyList())),
            types =
                listOf(
                    ProgressType(Section.VERBAL, QuestionType.TEXT_COMPLETION, 50, 38),
                    ProgressType(Section.VERBAL, QuestionType.SENTENCE_EQUIVALENCE, 40, 22),
                    ProgressType(Section.VERBAL, QuestionType.SELECT_IN_PASSAGE, 30, 22),
                    ProgressType(Section.QUANT, QuestionType.QUANTITATIVE_COMPARISON, 46, 25),
                    ProgressType(Section.QUANT, QuestionType.MULTIPLE_CHOICE, 30, 20),
                    ProgressType(Section.QUANT, QuestionType.NUMERIC_ENTRY, 20, 14),
                ),
            weakTopic = weak,
        )

    /** Ответов ещё нет (G6). */
    val empty =
        Progress(
            sections = listOf(ProgressSection(Section.VERBAL, 0, 0, AnswerCounts(0, 0), emptyList())),
            types = emptyList(),
            weakTopic = null,
        )

    val calendar =
        ProgressCalendar(
            month = "2026-12",
            days =
                listOf(1 to 10, 3 to 30, 4 to 52, 8 to 5, 9 to 20, 10 to 0, 15 to 61, 16 to 25, 17 to 12).map { (day, minutes) ->
                    CalendarDay(day, minutes)
                },
            minutes = 215,
            firstMonth = "2026-10",
        )

    private fun item(
        id: Int,
        startedAt: String,
        section: Section,
        types: Set<QuestionType>,
        mode: TrainingMode = TrainingMode.PRACTICE,
        size: Int = 10,
        answered: Int = size,
        correct: Int,
        finishedAt: String? = startedAt,
        durationSeconds: Int? = 720,
    ) = TrainingHistoryItem(
        id = "22222222-0000-4000-8000-%012d".format(id),
        section = section,
        questionTypes = types,
        mode = mode,
        startedAt = startedAt,
        propertySize = size,
        answered = answered,
        correct = correct,
        resumable = finishedAt == null,
        finishedAt = finishedAt,
        durationSeconds = if (finishedAt == null) null else durationSeconds,
    )

    val history =
        listOf(
            item(1, "2026-12-17T11:20:00Z", Section.VERBAL, setOf(QuestionType.TEXT_COMPLETION), correct = 8),
            item(
                2,
                "2026-12-17T06:05:00Z",
                Section.QUANT,
                setOf(QuestionType.QUANTITATIVE_COMPARISON),
                TrainingMode.CHECK,
                answered = 4,
                correct = 2,
                finishedAt = null,
            ),
            item(
                3,
                "2026-12-16T17:40:00Z",
                Section.VERBAL,
                setOf(QuestionType.SENTENCE_EQUIVALENCE, QuestionType.TEXT_COMPLETION),
                size = 6,
                correct = 5,
                durationSeconds = 410,
            ),
        )

    /** Первая страница «Всей истории»: три дня и курсор следующей. */
    val historyPage =
        TrainingHistory(
            items =
                history +
                    listOf(
                        item(
                            4,
                            "2026-12-15T15:00:00Z",
                            Section.QUANT,
                            setOf(QuestionType.NUMERIC_ENTRY),
                            TrainingMode.CHECK,
                            size = 12,
                            correct = 9,
                            durationSeconds = 1_020,
                        ),
                        item(5, "2026-12-15T08:10:00Z", Section.VERBAL, setOf(QuestionType.SELECT_IN_PASSAGE), correct = 6),
                        item(
                            6,
                            "2025-12-30T10:00:00Z",
                            Section.QUANT,
                            setOf(QuestionType.MULTIPLE_CHOICE),
                            size = 8,
                            correct = 7,
                            durationSeconds = 4_200,
                        ),
                    ),
            next = "cursor-2",
        )

    private fun answer(
        position: Int,
        vararg ids: String,
    ) = RecordedAnswer(
        position,
        Response.Options(ids.toList()),
        dontKnow = false,
        flagged = false,
        answeredAt = "2026-12-17T11:25:00Z",
        elapsedMs = 30_000,
    )

    /** Законченная «Практика»: первый вопрос верно, второй неверно, третий без ответа. */
    val finished: StoredTraining =
        Fixtures
            .session(
                Fixtures.tc1,
                Fixtures.se,
                Fixtures.tc1.copy(id = "00000000-0000-4000-8000-000000000099", topicId = "cause-effect", topicTitle = Fixtures.cause),
            ).let { session ->
                StoredTraining(
                    session = session.copy(id = "22222222-0000-4000-8000-000000000001", startedAt = "2026-12-17T11:20:00Z"),
                    startedAtMillis =
                        java.time.Instant
                            .parse("2026-12-17T11:20:00Z")
                            .toEpochMilli(),
                    answers = mapOf(0 to answer(0, "A"), 1 to answer(1, "B", "C")),
                    finish = TrainingFinish(finishedAt = "2026-12-17T11:32:00Z", timedOut = false),
                    finishSent = true,
                )
            }
}
