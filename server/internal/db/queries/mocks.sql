-- Пробник GRE (макеты X1–X7): формы, попытки, части, ответы, эссе и таблицы балла (docs/SCORING.md).

-- Открытые формы — представление open_mock_forms (миграция 00024): проверена форма и все её задания; начатые попытки
-- доживают на своей версии раскладки.
-- name: ListMockForms :many
SELECT f.id, f.title FROM open_mock_forms f
WHERE f.exam_id = $1
ORDER BY f.position, f.id;

-- name: GetApprovedMockForm :one
SELECT f.id FROM open_mock_forms f WHERE f.id = $1;

-- Что нужно уметь показать клиенту, чтобы пройти меры охвата: типы, тексты, рисунки.
-- name: MockFormNeeds :one
SELECT coalesce(array_agg(DISTINCT q.question_type), '{}')::text[] AS question_types,
       coalesce(bool_or(q.passage_id IS NOT NULL), false)::boolean AS passage,
       coalesce(bool_or(q.figure_id IS NOT NULL), false)::boolean AS figure
FROM mock_form_items i JOIN questions q ON q.id = i.question_id
WHERE i.form_id = sqlc.arg(form_id) AND i.measure = ANY (sqlc.arg(measures)::text[]);

-- Свои попытки экзамена: незаконченная первой, потом новые сверху.
-- name: ListMockAttempts :many
SELECT a.id, a.form_id, a.scope, a.started_at, a.finished_at, a.abandoned, f.title,
       a.verbal_point, a.verbal_low, a.verbal_high, a.quant_point, a.quant_low, a.quant_high
FROM mock_attempts a JOIN mock_forms f ON f.id = a.form_id
WHERE a.user_id = sqlc.arg(user_id) AND f.exam_id = sqlc.arg(exam_id)
ORDER BY a.finished_at IS NULL DESC, a.started_at DESC, a.id DESC
LIMIT 50;

-- name: LockOpenMockAttempt :one
SELECT * FROM mock_attempts WHERE user_id = $1 AND finished_at IS NULL FOR UPDATE;

-- Новая попытка одним запросом: форма ещё открыта (проверена, все её задания проверены), попытка помнит действующие
-- таблицы экзамена, тему эссе и версию раскладки формы (миграция 00027, ревью s2b п. 32: раньше раскладка копировалась
-- в каждую попытку). Всё — из одного снимка базы: снятие задания или повторный импорт между проверкой и записью не
-- дадут попытке тему одной версии формы и раскладку другой. Нет строки — форма закрыта или нет действующих таблиц.
-- name: CreateMockAttempt :one
INSERT INTO mock_attempts (user_id, form_id, scope, scale, percentile_edition, essay_claim, essay_instructions, started_at, layout_id)
SELECT sqlc.arg(user_id), f.id, sqlc.arg(scope), s.id, e.id, f.essay_claim, f.essay_instructions, sqlc.arg(started_at), f.layout_id
FROM open_mock_forms f
JOIN score_scales s ON s.exam_id = f.exam_id AND s.active
JOIN score_percentile_editions e ON e.exam_id = f.exam_id AND e.active
WHERE f.id = sqlc.arg(form_id)
RETURNING *;

-- name: CreateMockPart :exec
INSERT INTO mock_parts (attempt_id, part, position, stage, time_limit_seconds) VALUES ($1, $2, $3, $4, $5);

-- Своя попытка; чужая не находится, как и несуществующая.
-- name: GetMockAttempt :one
SELECT sqlc.embed(a), f.title
FROM mock_attempts a JOIN mock_forms f ON f.id = a.form_id
WHERE a.id = $1 AND a.user_id = $2;

-- Та же под блокировкой: старт, ответы и закрытие частей одной попытки идут по очереди.
-- name: LockMockAttempt :one
SELECT sqlc.embed(a), f.title
FROM mock_attempts a JOIN mock_forms f ON f.id = a.form_id
WHERE a.id = $1 AND a.user_id = $2
FOR UPDATE OF a;

-- name: ListMockParts :many
SELECT * FROM mock_parts WHERE attempt_id = $1 ORDER BY position;

-- Изменения частей и попытки возвращают новую строку: попытка под блокировкой обновляется в памяти, а не
-- перечитывается (ревью s2b п. 30).
-- name: StartMockPart :one
UPDATE mock_parts SET started_at = sqlc.arg(started_at), deadline = sqlc.arg(deadline)
WHERE attempt_id = sqlc.arg(attempt_id) AND part = sqlc.arg(part) AND started_at IS NULL
RETURNING *;

-- Вопросы секции на её старте — из версии раскладки, запомненной попыткой.
-- name: CreateMockAnswers :execrows
INSERT INTO mock_answers (attempt_id, part, position, question_id)
SELECT a.id, sqlc.arg(part), i.position, i.question_id
FROM mock_attempts a JOIN mock_layout_items i ON i.layout_id = a.layout_id
WHERE a.id = sqlc.arg(attempt_id) AND i.measure = sqlc.arg(measure) AND i.stage = sqlc.arg(stage)
ORDER BY i.position;

-- name: SetMockPartStage :one
UPDATE mock_parts SET stage = $3 WHERE attempt_id = $1 AND part = $2 AND stage IS NULL
RETURNING *;

-- name: FinishMockPart :one
UPDATE mock_parts SET finished_at = sqlc.arg(finished_at), timed_out = sqlc.arg(timed_out)
WHERE attempt_id = sqlc.arg(attempt_id) AND part = sqlc.arg(part) AND started_at IS NOT NULL AND finished_at IS NULL
RETURNING *;

-- Конец попытки вместе с примерным баллом для списка попыток и «Прогресса» — одним оператором.
-- name: FinishMockAttempt :one
UPDATE mock_attempts
SET finished_at = sqlc.arg(finished_at), abandoned = sqlc.arg(abandoned),
    verbal_point = sqlc.narg(verbal_point), verbal_low = sqlc.narg(verbal_low), verbal_high = sqlc.narg(verbal_high),
    quant_point = sqlc.narg(quant_point), quant_low = sqlc.narg(quant_low), quant_high = sqlc.narg(quant_high)
WHERE id = sqlc.arg(id) AND finished_at IS NULL
RETURNING *;

-- Вопросы попытки с условием, ключом и разбором — по порядку частей и позиций.
-- Ответы попытки с тем, что нужно проверке ответа, правилам балла и возможностям клиента, — без разборов, рисунков и
-- тем (ревью s2b п. 30): их читают каждый ответ, автосохранение и опрос. Текст отрывка — только у «выделить
-- предложение»: остальным он для проверки не нужен. Вид с разборами — ListMockAnswers, когда попытка отдаётся клиенту.
-- name: ListMockAnswerKeys :many
SELECT a.part, a.position, a.question_id, a.option_ids, a.numeric_answer, a.sentence_id, a.flagged, a.answered_at,
       a.elapsed_ms, a.correct, q.question_type, q.body, q.answer, q.numeric_answer AS question_numeric_answer,
       p.body AS passage, (q.passage_id IS NOT NULL)::boolean AS has_passage,
       (q.figure_id IS NOT NULL)::boolean AS has_figure
FROM mock_answers a
JOIN mock_parts mp ON mp.attempt_id = a.attempt_id AND mp.part = a.part
JOIN questions q ON q.id = a.question_id
LEFT JOIN question_passages p ON p.id = q.passage_id AND q.question_type = 'select_in_passage'
WHERE a.attempt_id = $1
ORDER BY mp.position, a.position;

-- Задание и тема — sqlc.embed, как в ListTrainingItems (questionOf один на оба). Вид попытки для клиента: только
-- части с вопросами (вопросы части появляются при её старте).
-- name: ListMockAnswers :many
SELECT a.part, a.position, a.question_id, a.option_ids, a.numeric_answer, a.sentence_id, a.flagged, a.answered_at,
       a.elapsed_ms, a.correct, sqlc.embed(q), sqlc.embed(t), p.body AS passage, f.body AS figure
FROM mock_answers a
JOIN mock_parts mp ON mp.attempt_id = a.attempt_id AND mp.part = a.part
JOIN questions q ON q.id = a.question_id
JOIN topics t ON t.id = q.topic_id
LEFT JOIN question_passages p ON p.id = q.passage_id
LEFT JOIN question_figures f ON f.id = q.figure_id
WHERE a.attempt_id = $1
ORDER BY mp.position, a.position;

-- Пачка ответов секции одним запросом (ревью s2 качество п. 15): на позицию остаётся самый поздний по answered_at —
-- очередь без сети может прийти не по порядку. Один ответ на позицию в пачке оставляет сервис (как при записи по
-- очереди): UPDATE … FROM с двумя строками на одну позицию записал бы любую из них.
-- name: SaveMockAnswers :exec
UPDATE mock_answers m
SET option_ids = a.option_ids, numeric_answer = a.numeric_answer, sentence_id = a.sentence_id, flagged = a.flagged,
    answered_at = a.answered_at, elapsed_ms = a.elapsed_ms, correct = a.correct
FROM jsonb_to_recordset(sqlc.arg(answers)::jsonb) AS a (
  position smallint, option_ids text[], numeric_answer jsonb, sentence_id text, flagged boolean,
  answered_at timestamptz, elapsed_ms integer, correct boolean)
WHERE m.attempt_id = sqlc.arg(attempt_id) AND m.part = sqlc.arg(part) AND m.position = a.position
  AND (m.answered_at IS NULL OR m.answered_at <= a.answered_at);

-- name: GetMockEssay :one
SELECT * FROM mock_essays WHERE attempt_id = $1;

-- name: SaveMockEssay :one
-- Без If-Match (прежние клиенты): остаётся самый поздний текст по saved_at. Версия растёт только с новым текстом.
-- Нет строки — сохранение запоздало.
INSERT INTO mock_essays (attempt_id, body, saved_at) VALUES (@attempt_id, @body, @saved_at)
ON CONFLICT (attempt_id) DO UPDATE
SET body = excluded.body, saved_at = excluded.saved_at,
    revision = mock_essays.revision + (mock_essays.body IS DISTINCT FROM excluded.body)::int
WHERE mock_essays.saved_at <= excluded.saved_at
RETURNING revision, saved_at;

-- name: CreateMockEssayIfAbsent :one
-- If-Match "0": первый текст, только если другое устройство не успело записать свой. Нет строки — успело.
INSERT INTO mock_essays (attempt_id, body, saved_at) VALUES (@attempt_id, @body, @saved_at)
ON CONFLICT (attempt_id) DO NOTHING
RETURNING revision, saved_at;

-- name: SaveMockEssayIfMatch :one
-- С If-Match: правка той версии, что видел клиент (revisions — версии из заголовка, NULL — «*», любой записанный
-- текст). Нет строки — версия разошлась или текста ещё нет.
UPDATE mock_essays SET body = sqlc.arg(body), saved_at = GREATEST(saved_at, sqlc.arg(saved_at)),
                       revision = revision + (body IS DISTINCT FROM sqlc.arg(body))::int
WHERE attempt_id = sqlc.arg(attempt_id) AND (sqlc.narg(revisions)::bigint[] IS NULL OR revision = ANY(sqlc.narg(revisions)::bigint[]))
RETURNING revision, saved_at;

-- Части этой формы, которые человек уже начинал в прежних попытках: вопросы их мер знакомы. Мера части — mock.MeasureOf
-- в Go; начатая часть — та, где есть вопросы (их пишет старт части). По частям попытки, а не по ответам с заданиями и
-- темами (ревью s2b п. 34: 1198 → 71 буфер).
-- name: MockRepeatedParts :many
SELECT DISTINCT mp.part
FROM mock_attempts a
JOIN mock_parts mp ON mp.attempt_id = a.id AND mp.started_at IS NOT NULL
WHERE a.user_id = sqlc.arg(user_id) AND a.form_id = sqlc.arg(form_id)
  AND (a.started_at, a.id) < (sqlc.arg(started_at)::timestamptz, sqlc.arg(id)::uuid);

-- name: GetScoreScale :one
SELECT * FROM score_scales WHERE id = $1;

-- name: ListScoreConversions :many
SELECT measure, tier, raw, scaled FROM score_conversions WHERE scale = $1;

-- name: GetPercentileEdition :one
SELECT * FROM score_percentile_editions WHERE id = $1;

-- name: ListScorePercentiles :many
SELECT measure, score::integer AS score, percentile FROM score_percentiles
WHERE edition = $1 AND measure IN ('verbal', 'quant');

-- Форма пробника (greprep import-mock-form): строка формы и раскладка целиком. Раскладку начатых попыток это не
-- меняет — у них своя версия (SnapshotMockFormLayout). Статус только повышается из draft, как у заданий.
-- name: UpsertMockForm :execrows
INSERT INTO mock_forms (id, exam_id, title, position, status, essay_claim, essay_instructions)
VALUES (sqlc.arg(id), sqlc.arg(exam_id), sqlc.arg(title), sqlc.arg(position), sqlc.arg(status), sqlc.arg(essay_claim), sqlc.arg(essay_instructions))
ON CONFLICT (id) DO UPDATE SET exam_id = excluded.exam_id, title = excluded.title, position = excluded.position,
  essay_claim = excluded.essay_claim, essay_instructions = excluded.essay_instructions,
  status = CASE WHEN mock_forms.status = 'draft' THEN excluded.status ELSE mock_forms.status END,
  updated_at = now()
WHERE (mock_forms.exam_id, mock_forms.title, mock_forms.position, mock_forms.essay_claim, mock_forms.essay_instructions)
  IS DISTINCT FROM (excluded.exam_id, excluded.title, excluded.position, excluded.essay_claim, excluded.essay_instructions)
  OR (mock_forms.status = 'draft' AND excluded.status = 'approved');

-- name: ListMockFormItems :many
SELECT measure, stage, position, question_id FROM mock_form_items WHERE form_id = $1 ORDER BY measure, stage, position;

-- name: DeleteMockFormItems :exec
DELETE FROM mock_form_items WHERE form_id = $1;

-- name: InsertMockFormItem :exec
INSERT INTO mock_form_items (form_id, measure, stage, position, question_id) VALUES ($1, $2, $3, $4, $5);

-- Новая версия раскладки — если действующая раскладка формы отличается от её версии (или версии ещё нет); иначе
-- ничего. Версия неизменна: новые попытки берут новую, начатые доживают на своей.
-- name: SnapshotMockFormLayout :execrows
WITH changed AS (
  SELECT f.id FROM mock_forms f
  WHERE f.id = sqlc.arg(form_id) AND (f.layout_id IS NULL OR EXISTS (
    (SELECT measure, stage, position, question_id FROM mock_form_items WHERE form_id = f.id
     EXCEPT SELECT measure, stage, position, question_id FROM mock_layout_items WHERE layout_id = f.layout_id)
    UNION ALL
    (SELECT measure, stage, position, question_id FROM mock_layout_items WHERE layout_id = f.layout_id
     EXCEPT SELECT measure, stage, position, question_id FROM mock_form_items WHERE form_id = f.id)))
), layout AS (
  INSERT INTO mock_form_layouts (form_id) SELECT id FROM changed RETURNING id, form_id
), items AS (
  INSERT INTO mock_layout_items (layout_id, measure, stage, position, question_id)
  SELECT l.id, i.measure, i.stage, i.position, i.question_id
  FROM layout l JOIN mock_form_items i ON i.form_id = l.form_id
)
UPDATE mock_forms f SET layout_id = l.id FROM layout l WHERE f.id = l.form_id;

-- Статус формы напрямую — только для набора разработки (seed-dev возвращает, retire-dev-seed снимает).
-- name: SetMockFormStatus :execrows
UPDATE mock_forms SET status = sqlc.arg(status), updated_at = now() WHERE id = sqlc.arg(id) AND status <> sqlc.arg(status);

-- name: GetMockForm :one
SELECT * FROM mock_forms WHERE id = $1;
