-- Сколько проверенных заданий в каждой теме по типу и сложности — для конструктора (макеты R1, R2).
-- name: CountApprovedQuestions :many
SELECT t.section, q.question_type, t.id AS topic_id, t.title_ru, t.title_en, q.difficulty, count(*)::integer AS available
FROM questions q
JOIN topics t ON t.id = q.topic_id
WHERE q.status = 'approved' AND t.exam_id = sqlc.arg(exam_id) AND q.question_type = ANY (sqlc.arg(supported_types)::text[])
  AND (sqlc.arg(with_passage)::boolean OR q.passage_id IS NULL)
  AND (sqlc.arg(with_figure)::boolean OR q.figure_id IS NULL)
GROUP BY t.section, q.question_type, t.id, t.title_ru, t.title_en, t.position, q.difficulty
ORDER BY t.position, t.id;

-- name: GetLastTrainingRequest :one
-- Старый сервер после миграции ещё пишет JSON без exam; источником истины остаётся столбец строки.
SELECT (request || jsonb_build_object('exam', exam_id))::jsonb AS request,
  NOT EXISTS (SELECT 1 FROM training_items i JOIN questions q ON q.id = i.question_id
    WHERE i.training_id = trainings.id AND NOT (q.question_type = ANY (sqlc.arg(supported_types)::text[])
  AND (sqlc.arg(with_passage)::boolean OR q.passage_id IS NULL)
  AND (sqlc.arg(with_figure)::boolean OR q.figure_id IS NULL))) AS compatible
FROM trainings WHERE user_id = sqlc.arg(user_id) AND exam_id = sqlc.arg(exam_id) ORDER BY started_at DESC, id DESC LIMIT 1;

-- Подбор заданий: только проверенные, сначала те, что человек ещё не видел, внутри — случайно. Виденное —
-- по тренировкам самого человека (индекс по user_id), а не по всем показам задания всем людям.
-- FOR SHARE OF q держит выбранные задания до конца транзакции StartTraining (вставка training_items и чтение
-- условий, текстов и рисунков): он конфликтует с FOR UPDATE импорта пакета (LockImportQuestions). Либо импорт
-- ждёт тренировку и видит задание уже использованным, либо подбор ждёт импорт и перепроверяет условия отбора
-- на новой версии строки — тренировка не получит задание, у которого между подбором и вставкой сменились
-- тип, тема или ключ. Совместим с FOR SHARE и FOR KEY SHARE других тренировок.
-- name: PickQuestions :many
WITH seen AS (
  SELECT DISTINCT i.question_id
  FROM trainings tr
  JOIN training_items i ON i.training_id = tr.id
  WHERE tr.user_id = sqlc.arg(user_id)
), latest AS (
  SELECT DISTINCT ON (i.question_id) i.question_id, i.correct
  FROM trainings tr JOIN training_items i ON i.training_id = tr.id
  WHERE sqlc.arg(mistakes_only)::boolean
    AND tr.user_id = sqlc.arg(user_id) AND tr.exam_id = sqlc.arg(exam_id) AND i.answered_at IS NOT NULL
  ORDER BY i.question_id, i.answered_at DESC, tr.started_at DESC, tr.id DESC
)
SELECT q.id
FROM questions q
JOIN topics t ON t.id = q.topic_id
LEFT JOIN seen s ON s.question_id = q.id
LEFT JOIN latest l ON l.question_id = q.id
WHERE q.status = 'approved'
  AND (NOT sqlc.arg(mistakes_only)::boolean OR l.correct = false)
  AND t.exam_id = sqlc.arg(exam_id)
  AND t.section = sqlc.arg(section)
  AND q.question_type = ANY (sqlc.arg(question_types)::text[])
  AND (sqlc.arg(with_passage)::boolean OR q.passage_id IS NULL)
  AND (sqlc.arg(with_figure)::boolean OR q.figure_id IS NULL)
  AND (cardinality(sqlc.arg(topic_ids)::text[]) = 0 OR q.topic_id = ANY (sqlc.arg(topic_ids)::text[]))
  AND (sqlc.narg(difficulty)::text IS NULL OR q.difficulty = sqlc.narg(difficulty)::text)
ORDER BY s.question_id IS NOT NULL, random()
LIMIT sqlc.arg(max_count)::integer
FOR SHARE OF q;

-- name: CreateTraining :one
INSERT INTO trainings (user_id, mode, section, question_types, request, time_limit_seconds, started_at, exam_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
RETURNING *;

-- name: CreateTrainingItems :exec
INSERT INTO training_items (training_id, position, question_id)
SELECT sqlc.arg(training_id), (p.ord - 1)::smallint, p.question_id
FROM unnest(sqlc.arg(question_ids)::uuid[]) WITH ORDINALITY AS p (question_id, ord);

-- Своя тренировка; чужая не находится, как и несуществующая.
-- name: GetTraining :one
SELECT * FROM trainings WHERE id = $1 AND user_id = $2;

-- Та же, но под блокировкой: ответы и завершение одной тренировки идут по очереди.
-- name: LockTraining :one
SELECT * FROM trainings WHERE id = $1 AND user_id = $2 FOR UPDATE;

-- name: ListTrainingItems :many
SELECT i.position, i.question_id, i.option_ids, i.dont_know, i.flagged, i.answered_at, i.elapsed_ms, i.correct,
       q.question_type, q.difficulty, q.body, q.answer, q.explanation, q.numeric_answer AS question_numeric_answer,
       p.body AS passage, f.body AS figure, i.numeric_answer, i.sentence_id,
       t.id AS topic_id, t.section, t.title_ru, t.title_en
FROM training_items i
JOIN questions q ON q.id = i.question_id
JOIN topics t ON t.id = q.topic_id
LEFT JOIN question_passages p ON p.id = q.passage_id
LEFT JOIN question_figures f ON f.id = q.figure_id
WHERE i.training_id = $1
ORDER BY i.position;

-- Ответ на позицию. keep_first — «Практика»: разбор уже показан, первый ответ не заменяется. Иначе
-- остаётся самый поздний по answered_at: очередь без сети может прийти не по порядку.
-- name: SaveTrainingAnswer :execrows
UPDATE training_items
SET option_ids = sqlc.arg(option_ids),
    numeric_answer = sqlc.narg(numeric_answer),
    sentence_id = sqlc.narg(sentence_id),
    dont_know = sqlc.arg(dont_know),
    flagged = sqlc.arg(flagged),
    answered_at = sqlc.arg(answered_at),
    elapsed_ms = sqlc.arg(elapsed_ms),
    correct = sqlc.arg(correct)
WHERE training_id = sqlc.arg(training_id)
  AND position = sqlc.arg(position)
  AND (answered_at IS NULL OR (NOT sqlc.arg(keep_first)::boolean AND answered_at <= sqlc.arg(answered_at)));

-- name: FinishTraining :exec
UPDATE trainings SET finished_at = $2, timed_out = $3 WHERE id = $1 AND finished_at IS NULL;

-- Жаловаться можно на проверенное задание или на то, что было в своей тренировке (его могли снять потом).
-- name: QuestionReportable :one
SELECT EXISTS (
  SELECT 1 FROM questions q
  WHERE q.id = sqlc.arg(question_id)
    AND (q.status = 'approved' OR EXISTS (
      SELECT 1 FROM training_items i
      JOIN trainings tr ON tr.id = i.training_id
      WHERE i.question_id = q.id AND tr.user_id = sqlc.arg(user_id)
    ))
);

-- name: TrainingHasQuestion :one
SELECT EXISTS (SELECT 1 FROM training_items WHERE training_id = $1 AND question_id = $2);

-- name: GetQuestionReport :one
SELECT question_id, training_id, kind, text FROM question_reports
WHERE user_id = $1 AND report_id = $2;

-- Без report_id NULL не конфликтует; одновременные повторы с ключом вставят только одну запись.
-- name: InsertQuestionReport :execrows
INSERT INTO question_reports (user_id, question_id, training_id, kind, text, report_id)
VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (user_id, report_id) DO NOTHING;

-- Набор для разработки (greprep seed-dev) и тестов; в бой контент приходит через админку.
-- name: UpsertTopic :exec
INSERT INTO topics (id, section, title_ru, title_en, position, exam_id) VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (id) DO UPDATE SET section = excluded.section, title_ru = excluded.title_ru,
  title_en = excluded.title_en, position = excluded.position, exam_id = excluded.exam_id;

-- name: UpsertQuestion :exec
INSERT INTO questions (id, question_type, topic_id, difficulty, status, body, answer, explanation, numeric_answer, passage_id, figure_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
ON CONFLICT (id) DO UPDATE SET question_type = excluded.question_type, topic_id = excluded.topic_id,
  difficulty = excluded.difficulty, status = excluded.status, body = excluded.body, answer = excluded.answer,
  explanation = excluded.explanation, numeric_answer = excluded.numeric_answer,
  passage_id = excluded.passage_id, figure_id = excluded.figure_id, updated_at = now();

-- Пакет заданий из приватного репозитория контента (greprep import-questions). Что можно менять, решает
-- questionset.Apply до записи (черновой импорт не трогает видимое людям, использованное в тренировках не
-- меняется никогда); здесь статус только повышается из draft, approved и retired остаются. Точный повтор
-- строку не трогает (0 строк, updated_at прежний).
-- name: ImportQuestion :execrows
INSERT INTO questions (id, question_type, topic_id, difficulty, status, body, answer, explanation, numeric_answer, passage_id, figure_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
ON CONFLICT (id) DO UPDATE SET question_type = excluded.question_type, topic_id = excluded.topic_id,
  difficulty = excluded.difficulty, body = excluded.body, answer = excluded.answer,
  explanation = excluded.explanation, numeric_answer = excluded.numeric_answer,
  passage_id = excluded.passage_id, figure_id = excluded.figure_id,
  status = CASE WHEN questions.status = 'draft' THEN excluded.status ELSE questions.status END,
  updated_at = now()
WHERE (questions.question_type, questions.topic_id, questions.difficulty, questions.body, questions.answer,
    questions.explanation, questions.numeric_answer, questions.passage_id, questions.figure_id)
  IS DISTINCT FROM (excluded.question_type, excluded.topic_id, excluded.difficulty, excluded.body, excluded.answer,
    excluded.explanation, excluded.numeric_answer, excluded.passage_id, excluded.figure_id)
  OR (questions.status = 'draft' AND excluded.status = 'approved');

-- Первым оператором импорта: блокирует задания пакета и все задания на его текстах и рисунках. FOR UPDATE
-- конфликтует с FOR KEY SHARE, который берёт вставка training_items (внешний ключ): новая тренировка с этими
-- заданиями ждёт импорт, а импорт — уже начатую вставку. Проверки «уже в тренировках» идут следующими
-- операторами: в READ COMMITTED новый оператор видит закоммиченное за время ожидания, а этот — нет.
-- name: LockImportQuestions :many
SELECT id FROM questions
WHERE id = ANY (sqlc.arg(ids)::uuid[]) OR passage_id = ANY (sqlc.arg(passage_ids)::text[])
  OR figure_id = ANY (sqlc.arg(figure_ids)::text[])
ORDER BY id
FOR UPDATE;

-- Задание пакета в базе: статус, изменилось ли содержимое и было ли оно в тренировках (тогда его ответы
-- проверены по этому ключу, а прошлые тренировки показывают этот текст). Нет строки — задание новое.
-- name: QuestionImportState :one
SELECT status,
  (question_type, topic_id, difficulty, body, answer, explanation, numeric_answer, passage_id, figure_id)
    IS DISTINCT FROM (sqlc.arg(question_type)::text, sqlc.arg(topic_id)::text, sqlc.arg(difficulty)::text,
      sqlc.arg(body)::jsonb, sqlc.arg(answer)::text[], sqlc.arg(explanation)::jsonb, sqlc.narg(numeric_answer)::jsonb,
      sqlc.narg(passage_id)::text, sqlc.narg(figure_id)::text) AS changed,
  EXISTS (SELECT 1 FROM training_items i WHERE i.question_id = questions.id) AS used
FROM questions WHERE id = sqlc.arg(id);

-- Задания на общем тексте или рисунке — чтобы решить, можно ли его править (questionset.Apply).
-- name: MaterialQuestions :many
SELECT q.id, q.status, EXISTS (SELECT 1 FROM training_items i WHERE i.question_id = q.id) AS used
FROM questions q
WHERE q.passage_id = sqlc.narg(passage_id)::text OR q.figure_id = sqlc.narg(figure_id)::text
ORDER BY q.id;

-- name: GetTopic :one
SELECT * FROM topics WHERE id = $1;

-- Есть ли у темы задания, которые люди видят или видели (не черновики): тогда её название и место — уже не
-- черновик.
-- name: TopicHasShownQuestions :one
SELECT EXISTS (SELECT 1 FROM questions WHERE topic_id = $1 AND status <> 'draft');

-- Снять задания с показа (greprep retire-dev-seed, retire-questions). Удалять нельзя — на задания ссылаются ответы.
-- name: RetireQuestions :execrows
UPDATE questions SET status = 'retired', updated_at = now()
WHERE id = ANY (sqlc.arg(ids)::uuid[]) AND status <> 'retired';

-- id, которых нет в базе: retire-questions с опечаткой — ошибка, а не тихий ноль.
-- name: MissingQuestions :many
SELECT u.id::uuid AS id FROM unnest(sqlc.arg(ids)::uuid[]) AS u(id)
WHERE NOT EXISTS (SELECT 1 FROM questions q WHERE q.id = u.id)
ORDER BY u.id;

-- name: GetTopicSection :one
SELECT section FROM topics WHERE id = $1;

-- Весь выбор проверяется до подбора заданий: чужая или неизвестная тема — 400, а не пустая тренировка.
-- name: TrainingSelectionValid :one
SELECT (COALESCE(EXISTS (
  SELECT 1 FROM exam_sections s WHERE s.exam_id = sqlc.arg(exam_id) AND s.section = sqlc.arg(section)
) AND (
  SELECT count(*)::integer FROM topics t
  WHERE t.id = ANY (sqlc.arg(topic_ids)::text[])
    AND t.exam_id = sqlc.arg(exam_id) AND t.section = sqlc.arg(section)
) = cardinality(sqlc.arg(topic_ids)::text[]), false))::boolean AS valid;

-- Пакет заданий: текст и рисунок обновляются, только если изменились, и запрос говорит об этом — правку
-- проверяет questionset.Apply (MaterialQuestions) в той же транзакции.
-- name: UpdatePassageIfChanged :execrows
UPDATE question_passages SET body = $2 WHERE id = $1 AND body IS DISTINCT FROM $2::jsonb;

-- name: InsertPassageIfMissing :exec
INSERT INTO question_passages(id, body) VALUES($1, $2) ON CONFLICT(id) DO NOTHING;

-- name: UpdateFigureIfChanged :execrows
UPDATE question_figures SET body = $2 WHERE id = $1 AND body IS DISTINCT FROM $2::jsonb;

-- name: InsertFigureIfMissing :exec
INSERT INTO question_figures(id, body) VALUES($1, $2) ON CONFLICT(id) DO NOTHING;

-- name: UpsertPassage :exec
INSERT INTO question_passages(id, body) VALUES($1, $2)
ON CONFLICT(id) DO UPDATE SET body = excluded.body;

-- name: UpsertFigure :exec
INSERT INTO question_figures(id, body) VALUES($1, $2)
ON CONFLICT(id) DO UPDATE SET body = excluded.body;
