-- «Учить слова»: счётчики, состав занятия, ответы, расписание FSRS. Слово годится для занятия, только если оно
-- одобрено и у него есть карточка (хотя бы одно значение).

-- Срок — местный день человека (сутки с 04:00 по его часам): «на сегодня» — due_on не позже сегодняшнего местного
-- дня, его считает сервер по зоне клиента (ревью 10.12.2026, s2b п. 22). Счётчики — по частичным индексам
-- (00017): начатые слова человека и карточки словаря читаются без строк таблиц, а «новые» — это карточки словаря
-- без начатых, а не анти-соединение всего словаря с каждым словом человека (s2b п. 24).
-- name: GetWordsToday :one
WITH cards AS (
  SELECT c.id FROM words c WHERE c.exam_id = sqlc.arg(exam_id) AND c.status = 'approved' AND jsonb_array_length(c.senses) > 0
)
SELECT
  (SELECT count(*) FROM user_words uw
   WHERE uw.user_id = sqlc.arg(user_id) AND uw.exam_id = sqlc.arg(exam_id) AND uw.state <> 'new'
     AND uw.due_on <= sqlc.arg(today)::date AND uw.word_id IN (SELECT id FROM cards))::integer AS due,
  ((SELECT count(*) FROM cards)
   - (SELECT count(*) FROM user_words uw
      WHERE uw.user_id = sqlc.arg(user_id) AND uw.exam_id = sqlc.arg(exam_id) AND (uw.state <> 'new' OR uw.known_at IS NOT NULL)
        AND uw.word_id IN (SELECT id FROM cards)))::integer AS new_available,
  (SELECT count(*) FROM user_words uw
   WHERE uw.user_id = sqlc.arg(user_id) AND uw.exam_id = sqlc.arg(exam_id) AND uw.state = 'new' AND uw.queued_at IS NOT NULL
     AND uw.word_id IN (SELECT id FROM cards))::integer AS queued;

-- Знакомые на занятие: срок наступил, раньше срок — первыми.
-- name: ListDueWords :many
SELECT w.id, w.lemma, w.part_of_speech, w.ipa, w.senses, w.synonyms, w.antonyms
FROM user_words uw JOIN words w ON w.id = uw.word_id
WHERE uw.user_id = sqlc.arg(user_id) AND uw.exam_id = sqlc.arg(exam_id) AND uw.state <> 'new'
  AND uw.due_on <= sqlc.arg(today)::date AND w.status = 'approved' AND jsonb_array_length(w.senses) > 0
ORDER BY uw.due_on, w.rank, w.id
LIMIT sqlc.arg(max_count)::integer;

-- Новые на занятие, первая часть: добавленные кнопкой «Учить» — по времени добавления. Убранное «Уже знаю» не
-- приходит (у него очереди нет — CHECK таблицы).
-- name: ListQueuedWords :many
SELECT w.id, w.lemma, w.part_of_speech, w.ipa, w.senses, w.synonyms, w.antonyms
FROM user_words uw JOIN words w ON w.id = uw.word_id
WHERE uw.user_id = sqlc.arg(user_id) AND uw.exam_id = sqlc.arg(exam_id) AND uw.state = 'new' AND uw.queued_at IS NOT NULL
  AND w.status = 'approved' AND jsonb_array_length(w.senses) > 0
ORDER BY uw.queued_at, w.rank, w.id
LIMIT sqlc.arg(max_count)::integer;

-- Новые на занятие, вторая часть: не начатые по рейтингу. Слово, бывшее в брошенном занятии без оценки, остаётся
-- новым. MATERIALIZED — нарочно: без него планировщик проверяет каждое слово рейтинга отдельным поиском, и у
-- прошедшего весь верх рейтинга это тысячи страниц (ревью s2b п. 24, замер 12 706 буферов против ~100).
-- name: ListUnstartedWords :many
WITH started AS MATERIALIZED (
  SELECT d.word_id FROM user_words d
  WHERE d.user_id = sqlc.arg(user_id) AND d.exam_id = sqlc.arg(exam_id) AND (d.state <> 'new' OR d.known_at IS NOT NULL)
), pick AS (
  SELECT c.id, c.rank FROM words c
  WHERE c.exam_id = sqlc.arg(exam_id) AND c.status = 'approved' AND jsonb_array_length(c.senses) > 0
    AND NOT EXISTS (SELECT 1 FROM started s WHERE s.word_id = c.id)
  ORDER BY c.rank, c.id
  LIMIT sqlc.arg(max_count)::integer
)
SELECT w.id, w.lemma, w.part_of_speech, w.ipa, w.senses, w.synonyms, w.antonyms
FROM pick p JOIN words w ON w.id = p.id
ORDER BY p.rank, p.id;

-- Другие слова экзамена для лишних вариантов: случайная выборка, чтобы занятия не повторяли одни и те же. Случайные
-- id — по индексу карточек без чтения строк, строки — только отобранных.
-- name: ListWordPool :many
SELECT w.id, w.lemma, w.part_of_speech, w.ipa, w.senses, w.synonyms, w.antonyms
FROM words w
WHERE w.id IN (
  SELECT c.id FROM words c
  WHERE c.exam_id = sqlc.arg(exam_id) AND c.status = 'approved' AND jsonb_array_length(c.senses) > 0
  ORDER BY random()
  LIMIT sqlc.arg(pool_size)::integer
);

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
INSERT INTO word_sessions (user_id, exam_id, started_at, time_zone, format, words, steps)
VALUES (sqlc.arg(user_id), sqlc.arg(exam_id), sqlc.arg(started_at), sqlc.arg(time_zone), sqlc.arg(format), sqlc.arg(words), sqlc.arg(steps))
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
-- Пакетом (pgx.Batch): вся пачка ответов — один круг к базе.
-- name: SaveWordAnswer :batchexec
INSERT INTO word_session_answers (session_id, position, attempt, value, correct, almost, hinted, answered_at)
VALUES (sqlc.arg(session_id), sqlc.arg(position), sqlc.arg(attempt), sqlc.arg(value), sqlc.arg(correct),
        sqlc.arg(almost), sqlc.arg(hinted), sqlc.arg(answered_at))
ON CONFLICT (session_id, position, attempt) DO UPDATE
SET value = EXCLUDED.value, correct = EXCLUDED.correct, almost = EXCLUDED.almost, hinted = EXCLUDED.hinted,
    answered_at = EXCLUDED.answered_at
WHERE word_session_answers.answered_at <= EXCLUDED.answered_at;

-- name: FinishWordSession :exec
UPDATE word_sessions SET finished_at = sqlc.arg(finished_at), summary = sqlc.arg(summary)
WHERE id = sqlc.arg(id) AND finished_at IS NULL;

-- Уборка: снимок законченного больше 90 дней назад занятия стирается, итог остаётся (00017). Пачками по 1000, чтобы
-- не держать блокировки долго; уборщик зовёт, пока есть что стирать.
-- name: TrimOldWordSessions :execrows
UPDATE word_sessions SET words = NULL, steps = NULL
WHERE id IN (
  SELECT id FROM word_sessions
  WHERE finished_at < sqlc.arg(before)::timestamptz AND words IS NOT NULL AND finished_at IS NOT NULL AND summary IS NOT NULL
  LIMIT 1000
);

-- Строки слов занятия — одним запросом и по порядку id (блокировки берутся в порядке выдачи): так же, как старт
-- (IntroduceWords) и отметки «Уже знаю», иначе два занятия с общими словами могли бы взять их навстречу друг другу.
-- name: LockUserWords :many
SELECT * FROM user_words WHERE user_id = sqlc.arg(user_id) AND word_id = ANY (sqlc.arg(word_ids)::uuid[])
ORDER BY word_id
FOR UPDATE;

-- Оценка слова: память FSRS после повторения. due_at — полночь UTC дня срока: его читает только старый код (откат
-- выкладки), а триггер 00017 получает из него ту же дату и due_on не трогает.
-- Пакетом (pgx.Batch): оценки всех слов занятия — один круг к базе.
-- name: SaveUserWordReview :batchexec
INSERT INTO user_words (user_id, word_id, exam_id, state, stability, difficulty, due_on, due_at, reps, lapses, last_review_at, introduced_at)
VALUES (sqlc.arg(user_id), sqlc.arg(word_id), sqlc.arg(exam_id), sqlc.arg(state), sqlc.arg(stability), sqlc.arg(difficulty),
        sqlc.arg(due_on)::date, sqlc.arg(due_on)::date::timestamp AT TIME ZONE 'UTC', sqlc.arg(reps), sqlc.arg(lapses),
        sqlc.arg(last_review_at), sqlc.arg(last_review_at))
ON CONFLICT (user_id, word_id) DO UPDATE
SET state = EXCLUDED.state, stability = EXCLUDED.stability, difficulty = EXCLUDED.difficulty, due_on = EXCLUDED.due_on,
    due_at = EXCLUDED.due_at,
    reps = EXCLUDED.reps, lapses = EXCLUDED.lapses, last_review_at = EXCLUDED.last_review_at,
    introduced_at = coalesce(user_words.introduced_at, EXCLUDED.introduced_at);
