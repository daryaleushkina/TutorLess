-- «Учить слова»: счётчики, состав занятия, ответы, расписание FSRS. Слово годится для занятия, только если оно
-- одобрено и у него есть карточка (хотя бы одно значение).

-- name: GetWordsToday :one
SELECT
  (SELECT count(*) FROM user_words uw JOIN words w ON w.id = uw.word_id
   WHERE uw.user_id = sqlc.arg(user_id) AND uw.exam_id = sqlc.arg(exam_id) AND uw.state <> 'new'
     AND uw.due_at <= sqlc.arg(now)::timestamptz AND w.status = 'approved' AND jsonb_array_length(w.senses) > 0)::integer AS due,
  (SELECT count(*) FROM words w
   WHERE w.exam_id = sqlc.arg(exam_id) AND w.status = 'approved' AND jsonb_array_length(w.senses) > 0
     AND NOT EXISTS (SELECT 1 FROM user_words uw WHERE uw.user_id = sqlc.arg(user_id) AND uw.word_id = w.id
                     AND (uw.state <> 'new' OR uw.known_at IS NOT NULL)))::integer AS new_available,
  (SELECT count(*) FROM user_words uw JOIN words w ON w.id = uw.word_id
   WHERE uw.user_id = sqlc.arg(user_id) AND uw.exam_id = sqlc.arg(exam_id) AND uw.state = 'new' AND uw.queued_at IS NOT NULL
     AND w.status = 'approved' AND jsonb_array_length(w.senses) > 0)::integer AS queued;

-- Знакомые на занятие: срок наступил, раньше срок — первыми.
-- name: ListDueWords :many
SELECT w.id, w.lemma, w.part_of_speech, w.ipa, w.audio_key, w.senses, w.synonyms, w.antonyms
FROM user_words uw JOIN words w ON w.id = uw.word_id
WHERE uw.user_id = sqlc.arg(user_id) AND uw.exam_id = sqlc.arg(exam_id) AND uw.state <> 'new'
  AND uw.due_at <= sqlc.arg(now)::timestamptz AND w.status = 'approved' AND jsonb_array_length(w.senses) > 0
ORDER BY uw.due_at, w.rank, w.id
LIMIT sqlc.arg(max_count)::integer;

-- Новые на занятие: добавленные кнопкой «Учить» — первыми, по времени добавления; потом по рейтингу. Слово, уже
-- бывшее в брошенном занятии без оценки, остаётся новым; убранное «Уже знаю» не приходит.
-- name: ListNewWords :many
SELECT w.id, w.lemma, w.part_of_speech, w.ipa, w.audio_key, w.senses, w.synonyms, w.antonyms
FROM words w
LEFT JOIN user_words uw ON uw.user_id = sqlc.arg(user_id) AND uw.word_id = w.id
WHERE w.exam_id = sqlc.arg(exam_id) AND w.status = 'approved' AND jsonb_array_length(w.senses) > 0
  AND (uw.word_id IS NULL OR (uw.state = 'new' AND uw.known_at IS NULL))
ORDER BY uw.queued_at ASC NULLS LAST, w.rank, w.id
LIMIT sqlc.arg(max_count)::integer;

-- Другие слова экзамена для лишних вариантов: случайная выборка, чтобы занятия не повторяли одни и те же.
-- name: ListWordPool :many
SELECT id, lemma, part_of_speech, ipa, audio_key, senses, synonyms, antonyms
FROM words
WHERE exam_id = sqlc.arg(exam_id) AND status = 'approved' AND jsonb_array_length(senses) > 0
ORDER BY random()
LIMIT sqlc.arg(pool_size)::integer;

-- Новые слова занятия теперь «в изучении»; время первого показа не перезаписывается. Строки берутся по порядку id —
-- как в завершении занятия и отметках «Уже знаю»: иначе старт и конец двух занятий с общими словами могли бы
-- заблокировать друг друга.
-- name: IntroduceWords :exec
INSERT INTO user_words (user_id, word_id, exam_id, introduced_at)
SELECT sqlc.arg(user_id), w.id, w.exam_id, sqlc.arg(at)::timestamptz FROM words w WHERE w.id = ANY (sqlc.arg(word_ids)::uuid[])
ORDER BY w.id
ON CONFLICT (user_id, word_id) DO UPDATE SET introduced_at = coalesce(user_words.introduced_at, EXCLUDED.introduced_at);

-- «Учить»: слово встаёт в очередь новых. Повтор не сдвигает время; оценённое слово не меняется; убранное «Уже
-- знаю» возвращается (у него очереди нет — CHECK таблицы).
-- name: QueueWord :exec
INSERT INTO user_words (user_id, word_id, exam_id, queued_at)
VALUES (sqlc.arg(user_id), sqlc.arg(word_id), sqlc.arg(exam_id), sqlc.arg(at)::timestamptz)
ON CONFLICT (user_id, word_id) DO UPDATE SET queued_at = EXCLUDED.queued_at, known_at = NULL
WHERE user_words.state = 'new' AND user_words.queued_at IS NULL;

-- Слово у человека: учится (строка есть, «Уже знаю» нет) или убрано «Уже знаю». Агрегат — всегда одна строка.
-- name: WordStudy :one
SELECT (count(*) FILTER (WHERE known_at IS NULL) > 0)::boolean AS in_study,
       (count(*) FILTER (WHERE known_at IS NOT NULL) > 0)::boolean AS known
FROM user_words WHERE user_id = sqlc.arg(user_id) AND word_id = sqlc.arg(word_id);

-- «Уже знаю» в занятии; повтор не сдвигает время отметки.
-- name: SaveWordSessionKnown :exec
INSERT INTO word_session_known (session_id, word_id, marked_at)
VALUES (sqlc.arg(session_id), sqlc.arg(word_id), sqlc.arg(marked_at))
ON CONFLICT (session_id, word_id) DO NOTHING;

-- «Уже знаю» у человека: слово убирается из изучения. Отметка из очереди устройства, пришедшая после «Учить»
-- (очередь новее отметки), слово не убирает; оценённое слово не меняется.
-- name: MarkUserWordKnown :exec
INSERT INTO user_words (user_id, word_id, exam_id, known_at)
VALUES (sqlc.arg(user_id), sqlc.arg(word_id), sqlc.arg(exam_id), sqlc.arg(marked_at)::timestamptz)
ON CONFLICT (user_id, word_id) DO UPDATE SET known_at = coalesce(user_words.known_at, EXCLUDED.known_at), queued_at = NULL
WHERE user_words.state = 'new' AND (user_words.queued_at IS NULL OR user_words.queued_at <= sqlc.arg(marked_at)::timestamptz);

-- name: ListWordSessionKnown :many
SELECT word_id, marked_at FROM word_session_known WHERE session_id = sqlc.arg(session_id);

-- name: CreateWordSession :one
INSERT INTO word_sessions (user_id, exam_id, started_at, words, steps)
VALUES (sqlc.arg(user_id), sqlc.arg(exam_id), sqlc.arg(started_at), sqlc.arg(words), sqlc.arg(steps))
RETURNING *;

-- Своё занятие; чужое не находится, как и несуществующее.
-- name: GetWordSession :one
SELECT * FROM word_sessions WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id);

-- Та же, но под блокировкой: ответы и завершение одного занятия идут по очереди — ответ либо в итоге, либо
-- отклонён.
-- name: LockWordSession :one
SELECT * FROM word_sessions WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id) FOR UPDATE;

-- name: ListWordSessionAnswers :many
SELECT position, attempt, value, correct, almost, hinted, answered_at
FROM word_session_answers WHERE session_id = sqlc.arg(session_id)
ORDER BY position, attempt;

-- Попытка заменяется более поздней по времени ответа: очередь без сети может прийти не по порядку.
-- name: SaveWordAnswer :exec
INSERT INTO word_session_answers (session_id, position, attempt, value, correct, almost, hinted, answered_at)
VALUES (sqlc.arg(session_id), sqlc.arg(position), sqlc.arg(attempt), sqlc.arg(value), sqlc.arg(correct),
        sqlc.arg(almost), sqlc.arg(hinted), sqlc.arg(answered_at))
ON CONFLICT (session_id, position, attempt) DO UPDATE
SET value = EXCLUDED.value, correct = EXCLUDED.correct, almost = EXCLUDED.almost, hinted = EXCLUDED.hinted,
    answered_at = EXCLUDED.answered_at
WHERE word_session_answers.answered_at <= EXCLUDED.answered_at;

-- name: FinishWordSession :exec
UPDATE word_sessions SET finished_at = sqlc.arg(finished_at) WHERE id = sqlc.arg(id) AND finished_at IS NULL;

-- name: LockUserWord :one
SELECT * FROM user_words WHERE user_id = sqlc.arg(user_id) AND word_id = sqlc.arg(word_id) FOR UPDATE;

-- Оценка слова: память FSRS после повторения.
-- name: SaveUserWordReview :exec
INSERT INTO user_words (user_id, word_id, exam_id, state, stability, difficulty, due_at, reps, lapses, last_review_at, introduced_at)
VALUES (sqlc.arg(user_id), sqlc.arg(word_id), sqlc.arg(exam_id), sqlc.arg(state), sqlc.arg(stability), sqlc.arg(difficulty),
        sqlc.arg(due_at), sqlc.arg(reps), sqlc.arg(lapses), sqlc.arg(last_review_at), sqlc.arg(last_review_at))
ON CONFLICT (user_id, word_id) DO UPDATE
SET state = EXCLUDED.state, stability = EXCLUDED.stability, difficulty = EXCLUDED.difficulty, due_at = EXCLUDED.due_at,
    reps = EXCLUDED.reps, lapses = EXCLUDED.lapses, last_review_at = EXCLUDED.last_review_at,
    introduced_at = coalesce(user_words.introduced_at, EXCLUDED.introduced_at);
