package dev.greprepapp.app.feature.training

import dev.greprepapp.api.models.GivenAnswer
import dev.greprepapp.api.models.TrainingFinish
import dev.greprepapp.api.models.TrainingMode
import dev.greprepapp.api.models.TrainingSession
import dev.greprepapp.app.testing.Fixtures
import kotlinx.serialization.SerializationException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Test
import java.time.Instant

/** Тренировка с сервера на устройстве и слияние ответов двух устройств (#50, те же правила, что у веба). */
class ServerTrainingTest {
    private val started = "2026-12-17T10:00:00Z"
    private val startedMillis = Instant.parse(started).toEpochMilli()

    private fun given(
        position: Int,
        vararg ids: String,
        at: String = "2026-12-17T10:01:00Z",
        flagged: Boolean = false,
    ) = GivenAnswer(position, ids.toList(), dontKnow = false, flagged = flagged, answeredAt = at, elapsedMs = 1_000)

    private fun session(
        mode: TrainingMode = TrainingMode.PRACTICE,
        answers: Map<Int, GivenAnswer> = emptyMap(),
        finishedAt: String? = null,
        serverNow: String? = null,
    ): TrainingSession {
        val base = Fixtures.session(Fixtures.tc1, Fixtures.se, Fixtures.tc1.copy(id = "00000000-0000-4000-8000-000000000098"), mode = mode)
        return base.copy(
            startedAt = started,
            serverNow = serverNow,
            finishedAt = finishedAt,
            timedOut = if (finishedAt != null) false else null,
            items = base.items.map { it.copy(answer = answers[it.position]) },
        )
    }

    private fun local(
        session: TrainingSession,
        answers: Map<Int, RecordedAnswer> = emptyMap(),
        unsent: Set<Int> = emptySet(),
        position: Int = 0,
    ) = StoredTraining(
        session =
            session.copy(
                items =
                    session.items.map {
                        it.copy(answer = null)
                    },
            ),
        startedAtMillis = startedMillis,
        answers = answers,
        unsent = unsent,
        position = position,
    )

    @Test
    fun `server copy carries the answers and the end, nothing to send`() {
        val stored = storedTraining(session(answers = mapOf(1 to given(1, "A", "C")), finishedAt = "2026-12-17T10:12:00Z"), startedMillis)
        assertEquals(setOf(1), stored.answers.keys)
        assertEquals(Response.Options(listOf("A", "C")), stored.answers.getValue(1).response)
        assertEquals(TrainingFinish("2026-12-17T10:12:00Z", timedOut = false), stored.finish)
        assertEquals(true, stored.finishSent)
        assertEquals(emptySet<Int>(), stored.unsent)
    }

    @Test
    fun `an answer with several forms is not by contract`() {
        val broken = given(0, "A").copy(sentenceId = "s1")
        assertThrows(SerializationException::class.java) { storedTraining(session(answers = mapOf(0 to broken)), startedMillis) }
    }

    @Test
    fun `device start is corrected by server clock, without serverNow it is as is`() {
        // Сервер считает, что сейчас 10:05, а у устройства 10:06 — часы устройства спешат на минуту.
        val received = Instant.parse("2026-12-17T10:06:00Z").toEpochMilli()
        assertEquals(startedMillis + 60_000, deviceStartedAt(session(serverNow = "2026-12-17T10:05:00Z"), received))
        assertEquals(startedMillis, deviceStartedAt(session(), received))
        assertEquals(received, deviceStartedAt(session().copy(startedAt = "вчера"), received))
    }

    @Test
    fun `loaded unfinished opens at the first question without an answer, finished keeps the server start`() {
        val now = Instant.parse("2026-12-17T11:00:00Z").toEpochMilli()
        val unfinished = loadedTraining(session(answers = mapOf(0 to given(0, "A"))), now)
        assertEquals(1, unfinished.position)
        assertEquals(now, unfinished.activeAtMillis)
        val all = loadedTraining(session(answers = (0..2).associateWith { given(it, "A") }), now)
        assertEquals(2, all.position)
        val finished = loadedTraining(session(finishedAt = "2026-12-17T10:12:00Z", serverNow = "2026-12-17T10:30:00Z"), now)
        assertEquals(startedMillis, finished.startedAtMillis)
    }

    @Test
    fun `practice - the server answer wins, own unanswered positions stay unsent`() {
        val s = session()
        val before = local(s, mapOf(2 to given(2, "B").toRecordedAnswer()), unsent = setOf(2))
        val server = storedTraining(session(answers = mapOf(0 to given(0, "A"), 1 to given(1, "A", "C"))), startedMillis)
        val merged = mergeServerAnswers(before, server, before, nowMillis = 99)
        assertEquals(setOf(0, 1, 2), merged.answers.keys)
        assertEquals(setOf(2), merged.unsent)
        // Сервер принёс новое, копию не трогали — позиция на первом вопросе без ответа; ответы есть на все — последний.
        assertEquals(2, merged.position)
        assertEquals(99, merged.activeAtMillis)
    }

    @Test
    fun `practice - a different own answer gives way to the server one, the same is not sent again`() {
        val s = session()
        val own = local(s, mapOf(0 to given(0, "B").toRecordedAnswer(), 1 to given(1, "A", "C").toRecordedAnswer()), unsent = setOf(0, 1))
        val server =
            storedTraining(
                session(answers = mapOf(0 to given(0, "A", at = "2026-12-17T10:00:30Z"), 1 to given(1, "C", "A"))),
                startedMillis,
            )
        val merged = mergeServerAnswers(own, server, own, nowMillis = 99)
        assertEquals(Response.Options(listOf("A")), merged.answers.getValue(0).response)
        assertEquals(emptySet<Int>(), merged.unsent)
    }

    @Test
    fun `nothing new from the server - the same copy, no write`() {
        val s = session()
        val own = local(s, mapOf(0 to given(0, "A").toRecordedAnswer()), position = 1)
        val server = storedTraining(session(answers = mapOf(0 to given(0, "A"))), startedMillis)
        assertSame(own, mergeServerAnswers(own, server, own, nowMillis = 99))
        // То же, но наш ответ ещё в очереди: сервер его уже знает — из очереди прочь, остальное как было.
        val queued = own.copy(unsent = setOf(0))
        assertEquals(queued.copy(unsent = emptySet()), mergeServerAnswers(queued, server, queued, nowMillis = 99))
    }

    @Test
    fun `position stays when the copy changed while the request was in flight`() {
        val s = session()
        val before = local(s, position = 0)
        val now = before.copy(answers = mapOf(2 to given(2, "B").toRecordedAnswer()), unsent = setOf(2), position = 2)
        val server = storedTraining(session(answers = mapOf(0 to given(0, "A"))), startedMillis)
        val merged = mergeServerAnswers(now, server, before, nowMillis = 99)
        assertEquals(2, merged.position)
        assertEquals(setOf(0, 2), merged.answers.keys)
    }

    @Test
    fun `check - the later answer by time wins, an unjudged own answer in the same second stays`() {
        val s = session(mode = TrainingMode.CHECK)
        // Свой ответ отправлен до запроса и не менялся — сервер его рассудил: его ответ главнее, даже если наш позже.
        val judged = local(s, mapOf(0 to given(0, "B", at = "2026-12-17T10:05:00.500Z").toRecordedAnswer()))
        val server =
            storedTraining(
                session(mode = TrainingMode.CHECK, answers = mapOf(0 to given(0, "C", at = "2026-12-17T10:04:00Z"))),
                startedMillis,
            )
        assertEquals(Response.Options(listOf("C")), mergeServerAnswers(judged, server, judged, 99).answers.getValue(0).response)
        // Свой ещё в очереди и в ту же секунду, что у сервера, — остаётся и уйдёт: рассудит сервер.
        val pending = local(s, mapOf(0 to given(0, "B", at = "2026-12-17T10:04:00.700Z").toRecordedAnswer()), unsent = setOf(0))
        val kept = mergeServerAnswers(pending, server, pending, 99)
        assertEquals(Response.Options(listOf("B")), kept.answers.getValue(0).response)
        assertEquals(setOf(0), kept.unsent)
        // Свой в очереди, но раньше серверного — сервер уже хранит более поздний.
        val earlier = local(s, mapOf(0 to given(0, "B", at = "2026-12-17T10:03:00Z").toRecordedAnswer()), unsent = setOf(0))
        val taken = mergeServerAnswers(earlier, server, earlier, 99)
        assertEquals(Response.Options(listOf("C")), taken.answers.getValue(0).response)
        assertEquals(emptySet<Int>(), taken.unsent)
    }

    @Test
    fun `check - the same answer in the same second or later is sent again, earlier is dropped from the queue`() {
        val s = session(mode = TrainingMode.CHECK)
        val server =
            storedTraining(
                session(mode = TrainingMode.CHECK, answers = mapOf(0 to given(0, "A", at = "2026-12-17T10:04:00Z"))),
                startedMillis,
            )
        val same = local(s, mapOf(0 to given(0, "A", at = "2026-12-17T10:04:00.400Z").toRecordedAnswer()), unsent = setOf(0))
        assertEquals(setOf(0), mergeServerAnswers(same, server, same, 99).unsent)
        val older = local(s, mapOf(0 to given(0, "A", at = "2026-12-17T10:03:59Z").toRecordedAnswer()), unsent = setOf(0))
        assertEquals(emptySet<Int>(), mergeServerAnswers(older, server, older, 99).unsent)
    }

    @Test
    fun `last activity counts only device clock - start and own work, not server answer times`() {
        val s = session()
        // Ответ другого устройства по часам сервера «в будущем» для отстающих часов устройства — не в счёт.
        val t = local(s, mapOf(0 to given(0, "A", at = "2026-12-17T23:30:00Z").toRecordedAnswer()))
        assertEquals(startedMillis, t.lastActivityMillis())
        assertEquals(startedMillis + 3_600_000, t.copy(activeAtMillis = startedMillis + 3_600_000).lastActivityMillis())
    }

    @Test
    fun `a session out of contract is refused before it reaches the device`() {
        assertThrows(SerializationException::class.java) { storedTraining(session().copy(items = emptyList()), startedMillis) }
        val shuffled = session().let { it.copy(items = it.items.reversed()) }
        assertThrows(SerializationException::class.java) { storedTraining(shuffled, startedMillis) }
        val misplaced = session(answers = mapOf(0 to given(2, "A")))
        assertThrows(SerializationException::class.java) { storedTraining(misplaced, startedMillis) }
    }
}
