-- Задания, темы, тексты и рисунки как контент: импорт пакета (questionset, greprep import-questions), набор разработки
-- (seed-dev) и снятие с показа. Запросы тренировок — trainings.sql (ревью s2 качество п. 16).
--
-- Кортеж «содержимое задания» (question_type, topic_id, difficulty, body, answer, explanation, numeric_answer,
-- passage_id, figure_id) повторён в ImportQuestion дважды и в QuestionImportState; что он покрывает все столбцы
-- questions, кроме id, status, usage и отметок времени, проверяет questionset.TestContentTupleCoversQuestionColumns.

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
INSERT INTO questions (id, question_type, topic_id, difficulty, status, body, answer, explanation, numeric_answer, passage_id, figure_id, usage)
VALUES (sqlc.arg(id), sqlc.arg(question_type), sqlc.arg(topic_id), sqlc.arg(difficulty), sqlc.arg(status), sqlc.arg(body),
        sqlc.arg(answer), sqlc.arg(explanation), sqlc.narg(numeric_answer), sqlc.narg(passage_id), sqlc.narg(figure_id),
        sqlc.arg(usage))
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

-- Задание пакета в базе: статус, изменилось ли содержимое и было ли оно в тренировках (тогда его ответы
-- проверены по этому ключу, а прошлые тренировки показывают этот текст). Нет строки — задание новое.
-- name: QuestionImportState :one
SELECT status,
  (question_type, topic_id, difficulty, body, answer, explanation, numeric_answer, passage_id, figure_id)
    IS DISTINCT FROM (sqlc.arg(question_type)::text, sqlc.arg(topic_id)::text, sqlc.arg(difficulty)::text,
      sqlc.arg(body)::jsonb, sqlc.arg(answer)::text[], sqlc.arg(explanation)::jsonb, sqlc.narg(numeric_answer)::jsonb,
      sqlc.narg(passage_id)::text, sqlc.narg(figure_id)::text) AS changed,
  (EXISTS (SELECT 1 FROM training_items i WHERE i.question_id = questions.id)
    OR EXISTS (SELECT 1 FROM mock_answers a WHERE a.question_id = questions.id))::boolean AS used,
  usage
FROM questions WHERE id = sqlc.arg(id);

-- Задания на общем тексте или рисунке — чтобы решить, можно ли его править (questionset.Apply).
-- name: MaterialQuestions :many
SELECT q.id, q.status,
  (EXISTS (SELECT 1 FROM training_items i WHERE i.question_id = q.id)
    OR EXISTS (SELECT 1 FROM mock_answers a WHERE a.question_id = q.id))::boolean AS used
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

-- Пакет заданий: текст и рисунок обновляются, только если изменились, и запрос говорит об этом — правку
-- проверяет questionset.Apply (MaterialQuestions) в той же транзакции.
-- name: UpdatePassageIfChanged :execrows
UPDATE question_passages SET body = $2 WHERE id = $1 AND body IS DISTINCT FROM $2::jsonb;

-- name: InsertPassageIfMissing :execrows
INSERT INTO question_passages(id, body) VALUES($1, $2) ON CONFLICT(id) DO NOTHING;

-- name: UpdateFigureIfChanged :execrows
UPDATE question_figures SET body = $2 WHERE id = $1 AND body IS DISTINCT FROM $2::jsonb;

-- name: InsertFigureIfMissing :execrows
INSERT INTO question_figures(id, body) VALUES($1, $2) ON CONFLICT(id) DO NOTHING;
