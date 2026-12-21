package dev.greprepapp.app.feature.training

import dev.greprepapp.api.models.TrainingFinish
import dev.greprepapp.api.models.TrainingSession
import kotlinx.serialization.SerializationException
import java.time.Instant
import java.time.format.DateTimeParseException

/*
 * Тренировка с сервера на устройстве (GET /api/trainings/{id}): её открывают из истории «Прогресса» — законченную для
 * итога G8, незаконченную, чтобы продолжить (решение Даши 18.12.2026: как на вебе, apps/web/src/training/model.ts и
 * repository.ts). Здесь — чистые правила без диска и сети; их зовёт TrainingRepository.
 */

/**
 * Копия сессии сервера: ответы, которые до него дошли, и конец, если она закончена. Отправлять нечего — всё уже там.
 * SerializationException — ответ сервера не по договору (несколько форм ответа сразу, GivenAnswer.toRecordedAnswer).
 */
fun storedTraining(
    session: TrainingSession,
    startedAtMillis: Long,
): StoredTraining {
    checkContract(session)
    return StoredTraining(
        session = session,
        startedAtMillis = startedAtMillis,
        answers = session.items.mapNotNull { item -> item.answer?.toRecordedAnswer() }.associateBy { it.position },
        finish = session.finishedAt?.let { TrainingFinish(finishedAt = it, timedOut = session.timedOut ?: false) },
        finishSent = session.finishedAt != null,
    )
}

/**
 * Состав сессии по договору: задания есть, позиции — по порядку с нуля, ответ — на позицию своего задания. Генератор
 * этого не проверяет, а экран сессии и разбор держатся на позиции как на индексе.
 */
private fun checkContract(session: TrainingSession) {
    if (session.items.isEmpty()) throw SerializationException("training without items")
    session.items.forEachIndexed { index, item ->
        if (item.position != index) throw SerializationException("training item position ${item.position} at $index")
        val answer = item.answer
        if (answer != null &&
            answer.position != item.position
        ) {
            throw SerializationException("answer position ${answer.position} at ${item.position}")
        }
    }
}

/**
 * Начало сессии по часам устройства: startedAt сервера с поправкой serverNow − время получения ответа (договор,
 * TrainingSession.serverNow). Таймер «Проверки» считает устройство, и часы, которые спешат или отстают, иначе съели бы
 * или добавили время. Без serverNow (старый сервер) или с нечитаемым временем — startedAt как есть.
 */
fun deviceStartedAt(
    session: TrainingSession,
    receivedAtMillis: Long,
): Long {
    val started = parseMillis(session.startedAt) ?: return receivedAtMillis
    val serverNow = session.serverNow?.let(::parseMillis) ?: return started
    return started - (serverNow - receivedAtMillis)
}

/**
 * Взятая с сервера тренировка для устройства. Законченная — начало по часам сервера, как и её конец: иначе длительность
 * смешала бы двое часов. Незаконченная — по часам устройства (deviceStartedAt) и с первого вопроса без ответа, как на
 * устройстве, где на них отвечали.
 */
fun loadedTraining(
    session: TrainingSession,
    nowMillis: Long,
): StoredTraining {
    val finished = session.finishedAt != null
    val started = if (finished) parseMillis(session.startedAt) ?: nowMillis else deviceStartedAt(session, nowMillis)
    val loaded = storedTraining(session, started)
    val next = session.items.indexOfFirst { it.answer == null }
    return loaded.copy(position = if (next == -1) session.items.lastIndex.coerceAtLeast(0) else next, activeAtMillis = nowMillis)
}

/**
 * Слияние ответов сервера с незаконченной копией (#50, как reconcile веба): тренировку могли продолжить на другом
 * устройстве из истории. before — копия до запроса, local — сейчас (пока шёл запрос, человек мог ответить).
 * - Неотправленное здесь остаётся, если сервер на эту позицию не ответил.
 * - Где ответ есть на сервере, в «Практике» побеждает он: сервер хранит первый ответ и наш другой уже не примет. В
 *   «Проверке» — более поздний по answeredAt, как решает сервер; он отдаёт время до секунды, поэтому свой ответ, которого
 *   сервер ещё не рассудил, в ту же секунду или позже остаётся — дойдёт, и решит сервер.
 * - Позиция — первый вопрос без ответа, только если сервер принёс новое и копию не трогали, пока шёл запрос: обычное
 *   продолжение на этом же устройстве открывается там, где его оставили.
 * Сервер не принёс ничего нового — копия возвращается та же (без записи на диск).
 */
fun mergeServerAnswers(
    local: StoredTraining,
    server: StoredTraining,
    before: StoredTraining,
    nowMillis: Long,
): StoredTraining {
    val settled = local.position == before.position && local.answers == before.answers

    // Сервер рассудил только то, что ушло к нему до запроса и с тех пор не менялось.
    fun judged(position: Int) =
        position !in local.unsent && position !in before.unsent && before.answers[position] == local.answers[position]
    val answers = local.answers.toMutableMap()
    val taken = mutableSetOf<Int>()
    var brought = false
    for (remote in server.answers.values) {
        val own = answers[remote.position]
        if (own != null && own.meaning() == remote.meaning()) {
            // Тот же ответ уже на сервере. «Проверка» хранит последнюю версию по времени: свою в ту же секунду или позже
            // отправляем снова (сервер перепишет время), иначе более ранний ответ другого устройства мог бы её обойти.
            if (!local.isCheck || own.second() < remote.second()) taken += remote.position
            continue
        }
        if (own != null && local.isCheck && !judged(remote.position) && own.second() >= remote.second()) continue
        taken += remote.position
        answers[remote.position] = remote
        brought = true
    }
    val unsent = local.unsent - taken
    if (!brought) return if (unsent.size == local.unsent.size) local else local.copy(unsent = unsent)
    val next = local.session.items.indexOfFirst { answers[it.position] == null }
    val position =
        if (!settled) {
            local.position
        } else if (next == -1) {
            local.total - 1
        } else {
            next
        }
    return local.copy(answers = answers, unsent = unsent, position = position, activeAtMillis = nowMillis)
}

/**
 * Смысл ответа без времени: выбор (порядок вариантов не важен), число или дробь, предложение, «Не знаю», отметка.
 * Сравнивать записи целиком нельзя: сервер отдаёт answeredAt без миллисекунд, а устройство хранит их.
 */
private fun RecordedAnswer.meaning(): Any {
    val given = toGivenAnswer()
    return listOf(given.optionIds.sorted(), given.numericAnswer, given.sentenceId, given.dontKnow, given.flagged)
}

/** Время ответа с точностью, с какой его отдаёт сервер, — до целых секунд. Нечитаемое — самое раннее. */
private fun RecordedAnswer.second(): Long = parseMillis(answeredAt)?.let { Math.floorDiv(it, MILLIS_PER_SECOND) } ?: Long.MIN_VALUE

/** Когда с тренировкой работали последний раз — по часам устройства: начало или своя работа (activeAtMillis). */
fun StoredTraining.lastActivityMillis(): Long = maxOf(startedAtMillis, activeAtMillis)

private fun parseMillis(iso: String): Long? =
    try {
        Instant.parse(iso).toEpochMilli()
    } catch (_: DateTimeParseException) {
        null
    }

private const val MILLIS_PER_SECOND = 1000L
