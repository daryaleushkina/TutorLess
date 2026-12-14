-- Сколько проверенных заданий в каждой теме по типу и сложности — для конструктора (макеты R1, R2). Счёт — на весь
-- экзамен, с признаками общего текста и рисунка: возможности клиента отбирает Go, поэтому один счёт экзамена
-- служит всем клиентам и держится в памяти, пока не сменится номер версии контента (ревью s2, скорость п. 6).
-- Строки темы идут подряд (ORDER BY t.position, t.id) — на этом стоит сборка списка тем в trainingTypes.
-- name: CountApprovedQuestions :many
SELECT t.section, q.question_type, t.id AS topic_id, t.title_ru, t.title_en, q.difficulty,
       (q.passage_id IS NOT NULL)::boolean AS has_passage, (q.figure_id IS NOT NULL)::boolean AS has_figure,
       count(*)::integer AS available
FROM questions q
JOIN topics t ON t.id = q.topic_id
-- Задания пробника в тренировки не попадают (решение Даши 07.12.2026).
WHERE q.status = 'approved' AND q.usage = 'training' AND t.exam_id = sqlc.arg(exam_id)
GROUP BY t.section, q.question_type, t.id, t.title_ru, t.title_en, t.position, q.difficulty, has_passage, has_figure
ORDER BY t.position, t.id;

-- Номер версии контента (миграция 00021): меняется в той же транзакции, что и любая запись заданий и тем.
-- name: GetContentVersion :one
SELECT version FROM content_version;

-- Последняя начатая тренировка для «Как в прошлый раз» (главная и конструктор): запрос, фактический размер (в том
-- числе до первого ответа) и может ли клиент её показать. Сначала одна строка по индексу (user_id, exam_id,
-- started_at), затем её позиции (не больше 50) с заданиями по первичному ключу — без чтения всей таблицы заданий.
-- В JSON запроса exam — из столбца строки: старый сервер мог записать запрос без него.
-- name: GetLastTraining :one
WITH last AS (
  SELECT id, request, exam_id FROM trainings
  WHERE user_id = sqlc.arg(user_id) AND exam_id = sqlc.arg(exam_id)
  ORDER BY started_at DESC, id DESC LIMIT 1
)
SELECT (last.request || jsonb_build_object('exam', last.exam_id))::jsonb AS request, items.size, items.compatible
FROM last
CROSS JOIN LATERAL (
  SELECT count(*)::integer AS size,
         coalesce(bool_and(question_fits(q.question_type, q.passage_id, q.figure_id, sqlc.arg(supported_types)::text[],
             sqlc.arg(with_passage)::boolean, sqlc.arg(with_figure)::boolean)), true)::boolean AS compatible
  FROM training_items i JOIN questions q ON q.id = i.question_id
  WHERE i.training_id = last.id
) items;

-- Подбор заданий: только проверенные, сначала те, что человек ещё не видел, внутри — случайно. Виденное — раздел
-- среди разделов строки состояния задания (user_question_state, миграция 00020), source=mistakes — последний
-- проверенный ответ в экзамене неверный. Строки человека по экзамену читаются один раз из первичного ключа (в нём
-- sections и last_correct) и соединяются хешем, а не ищутся на каждое задание банка; задания — из узкого
-- questions_approved_forms_idx.
-- name: PickQuestions :many
WITH mine AS MATERIALIZED (
  SELECT s.question_id, s.sections, s.last_correct FROM user_question_state s
  WHERE s.user_id = sqlc.arg(user_id) AND s.exam_id = sqlc.arg(exam_id)
)
SELECT q.id
FROM questions q
JOIN topics t ON t.id = q.topic_id
LEFT JOIN mine s ON s.question_id = q.id
WHERE q.status = 'approved' AND q.usage = 'training'
  AND (NOT sqlc.arg(mistakes_only)::boolean OR s.last_correct = false)
  AND t.exam_id = sqlc.arg(exam_id)
  AND t.section = sqlc.arg(section)
  AND question_fits(q.question_type, q.passage_id, q.figure_id, sqlc.arg(question_types)::text[],
                    sqlc.arg(with_passage)::boolean, sqlc.arg(with_figure)::boolean)
  AND (cardinality(sqlc.arg(topic_ids)::text[]) = 0 OR q.topic_id = ANY (sqlc.arg(topic_ids)::text[]))
  AND (sqlc.narg(difficulty)::text IS NULL OR q.difficulty = sqlc.narg(difficulty)::text)
ORDER BY coalesce(sqlc.arg(section)::text = ANY (s.sections), false), random()
LIMIT sqlc.arg(max_count)::integer;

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

-- theory_minutes — минуты чтения одобренной статьи теории темы, 0 — статьи нет: ссылка «Тема: … · теория N мин» из
-- разбора и тема «Что повторить» (hasTheory и theoryMinutes в договоре). Соединение по первичному ключу theory_articles
-- в том же запросе, а не отдельный запрос: ответ тренировки не получает лишнего обращения к базе. Минуты — столбцом
-- (1–8 держит сама таблица): документ статьи на каждое задание не распаковывается.
-- Задание и тема — sqlc.embed, как в ListMockAnswers: тренировка и пробник собирают задание одним questionOf из
-- db.Question, и новый столбец задания не выпадет из переходника (ревью s2 качество п. 3).
-- name: ListTrainingItems :many
SELECT i.position, i.question_id, i.option_ids, i.dont_know, i.flagged, i.answered_at, i.elapsed_ms, i.correct,
       i.numeric_answer, i.sentence_id, sqlc.embed(q), sqlc.embed(t), p.body AS passage, f.body AS figure,
       COALESCE(a.minutes, 0)::integer AS theory_minutes
FROM training_items i
JOIN questions q ON q.id = i.question_id
JOIN topics t ON t.id = q.topic_id
LEFT JOIN question_passages p ON p.id = q.passage_id
LEFT JOIN question_figures f ON f.id = q.figure_id
LEFT JOIN theory_articles a ON a.topic_id = t.id AND a.status = 'approved'
WHERE i.training_id = $1
ORDER BY i.position;

-- Ключи позиций для проверки пачки ответов (ревью s2, скорость п. 7): без разборов, рисунков и тем — ответ их не
-- читает, а ListTrainingItems отдавал их на каждую отправку (до 200 КБ). Текст отрывка нужен только «выделить
-- предложение» и только на отвечаемых позициях; есть ли текст и рисунок — для правила checkSession.
-- name: ListAnswerKeys :many
SELECT i.position, i.question_id, q.question_type, q.body, q.answer, q.numeric_answer AS question_numeric_answer,
       p.body AS passage, (q.passage_id IS NOT NULL)::boolean AS has_passage,
       (q.figure_id IS NOT NULL)::boolean AS has_figure
FROM training_items i
JOIN questions q ON q.id = i.question_id
LEFT JOIN question_passages p ON p.id = q.passage_id AND q.question_type = 'select_in_passage'
  AND i.position = ANY (sqlc.arg(positions)::smallint[])
WHERE i.training_id = sqlc.arg(training_id)
ORDER BY i.position;

-- Пачка ответов одним запросом (ревью s2, скорость п. 7): триггер сводок (миграция 00020) срабатывает один раз и
-- захватывает строки сводок в порядке ключа. На позицию — один ответ (выбирает Go, так же, как шли бы ответы по
-- очереди). keep_first — «Практика»: разбор уже показан, первый ответ не заменяется. Иначе остаётся самый поздний по
-- answered_at: очередь без сети может прийти не по порядку.
-- name: SaveTrainingAnswers :exec
UPDATE training_items i
SET option_ids = a.option_ids, numeric_answer = a.numeric_answer, sentence_id = a.sentence_id,
    dont_know = a.dont_know, flagged = a.flagged, answered_at = a.answered_at, elapsed_ms = a.elapsed_ms,
    correct = a.correct
FROM jsonb_to_recordset(sqlc.arg(answers)::jsonb) AS a (
  position smallint, option_ids text[], numeric_answer jsonb, sentence_id text, dont_know boolean, flagged boolean,
  answered_at timestamptz, elapsed_ms integer, correct boolean)
WHERE i.training_id = sqlc.arg(training_id) AND i.position = a.position
  AND (i.answered_at IS NULL OR (NOT sqlc.arg(keep_first)::boolean AND i.answered_at <= a.answered_at));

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

-- С report_id повтор отсекает уникальный индекс (user_id, report_id). Без ключа (старые клиенты) повтор той же
-- открытой жалобы — тот же человек, задание, вид и текст (NULL и пустой — одно и то же) — второй строки не даёт;
-- другой текст — новая жалоба. Одновременные повторы без ключа отсекает уникальный индекс открытых жалоб
-- (question_reports_open_unkeyed_idx, 00017) — поэтому ON CONFLICT без цели.
-- name: InsertQuestionReport :execrows
INSERT INTO question_reports (user_id, question_id, training_id, kind, text, report_id)
SELECT sqlc.narg(user_id)::uuid, sqlc.arg(question_id)::uuid, sqlc.narg(training_id)::uuid, sqlc.arg(kind)::text,
       sqlc.narg(text)::text, sqlc.narg(report_id)::uuid
WHERE sqlc.narg(report_id)::uuid IS NOT NULL OR NOT EXISTS (
  SELECT 1 FROM question_reports r
  WHERE r.user_id = sqlc.narg(user_id)::uuid AND r.question_id = sqlc.arg(question_id)::uuid
    AND r.kind = sqlc.arg(kind)::text AND coalesce(r.text, '') = coalesce(sqlc.narg(text)::text, '')
    AND r.report_id IS NULL AND r.resolved_at IS NULL
)
ON CONFLICT DO NOTHING;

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

-- Рекомендательная блокировка содержимого заданий на время транзакции (ключ — questionset.contentLockKey):
-- исключительная — у импорта пакета и seed-dev, разделяемая — у старта тренировки (questionset.ShareContentLock).
-- name: LockQuestionContent :exec
SELECT pg_advisory_xact_lock(sqlc.arg(key)::bigint);

-- name: ShareQuestionContent :exec
SELECT pg_advisory_xact_lock_shared(sqlc.arg(key)::bigint);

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

-- name: InsertPassageIfMissing :execrows
INSERT INTO question_passages(id, body) VALUES($1, $2) ON CONFLICT(id) DO NOTHING;

-- name: UpdateFigureIfChanged :execrows
UPDATE question_figures SET body = $2 WHERE id = $1 AND body IS DISTINCT FROM $2::jsonb;

-- name: InsertFigureIfMissing :execrows
INSERT INTO question_figures(id, body) VALUES($1, $2) ON CONFLICT(id) DO NOTHING;

-- name: UpsertPassage :exec
INSERT INTO question_passages(id, body) VALUES($1, $2)
ON CONFLICT(id) DO UPDATE SET body = excluded.body;

-- name: UpsertFigure :exec
INSERT INTO question_figures(id, body) VALUES($1, $2)
ON CONFLICT(id) DO UPDATE SET body = excluded.body;
