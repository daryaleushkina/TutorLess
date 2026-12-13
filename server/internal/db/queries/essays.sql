-- Эссе с оценкой (X8–X10, internal/essay, service/essays.go).

-- name: SuggestEssayTopics :many
-- Сначала темы, на которые человек ещё не писал, внутри — в случайном порядке.
SELECT t.id, t.claim, t.instructions
FROM essay_topics t
WHERE t.exam_id = @exam_id AND t.status = 'approved'
ORDER BY EXISTS (SELECT 1 FROM essays e WHERE e.user_id = @user_id AND e.topic_id = t.id), random()
LIMIT @lim;

-- name: GetApprovedEssayTopic :one
SELECT id, claim, instructions FROM essay_topics WHERE id = $1 AND status = 'approved';

-- name: CreateEssay :one
INSERT INTO essays (user_id, kind, topic_id, mock_attempt_id, claim, instructions, body, words, timed, started_at, saved_at)
VALUES (@user_id, @kind, @topic_id, @mock_attempt_id, @claim, @instructions, @body, @words, @timed, @started_at, @saved_at)
RETURNING *;

-- name: GetEssay :one
SELECT * FROM essays WHERE id = $1 AND user_id = $2;

-- name: LockEssay :one
SELECT * FROM essays WHERE id = $1 AND user_id = $2 FOR UPDATE;

-- name: GetEssayByMockAttempt :one
SELECT * FROM essays WHERE mock_attempt_id = $1 AND user_id = $2;

-- name: SaveEssayBody :one
-- Без If-Match (прежние клиенты): остаётся самый поздний текст по saved_at, запоздавшее сохранение не затирает
-- свежее. Версия растёт только с новым текстом. Нет строки — сохранение запоздало.
UPDATE essays SET body = @body, words = @words, saved_at = @saved_at,
                  revision = revision + (body IS DISTINCT FROM @body)::int
WHERE id = @id AND user_id = @user_id AND kind = 'training' AND saved_at <= @saved_at
RETURNING revision, saved_at;

-- name: SaveEssayBodyIfMatch :one
-- С If-Match: правка той версии, что видел клиент (revisions — версии из заголовка, NULL — «*», любая). Порядок — по
-- версии, а не по часам устройств; отметка сохранения назад не идёт. Нет строки — версия разошлась.
UPDATE essays SET body = @body, words = @words, saved_at = GREATEST(saved_at, @saved_at),
                  revision = revision + (body IS DISTINCT FROM @body)::int
WHERE id = @id AND user_id = @user_id AND kind = 'training'
  AND (sqlc.narg(revisions)::bigint[] IS NULL OR revision = ANY(sqlc.narg(revisions)::bigint[]))
RETURNING revision, saved_at;

-- name: SetEssayBody :one
-- Текст после проверки абзаца — новая версия.
UPDATE essays SET body = @body, words = @words, saved_at = @saved_at,
                  revision = revision + (body IS DISTINCT FROM @body)::int
WHERE id = @id
RETURNING revision;

-- name: ListEssaysWithoutWords :many
-- Уборщик: строки без числа слов (до 00019 или после правки старым кодом); считает их сервер тем же правилом, что
-- клиенты (essay.CountWords).
SELECT id, body FROM essays WHERE words IS NULL LIMIT 500;

-- name: SetEssayWords :execrows
-- Только если текст тот же, что прочитан: правка между чтением и записью получила своё число сама.
UPDATE essays SET words = @words WHERE id = @id AND body = @body AND words IS NULL;

-- name: ListEssays :many
-- «Мои эссе»: с последней оценкой, все эссе человека — и с пустым текстом на сервере: его текст может лежать
-- только на устройстве (писал без сети), и без строки в списке эссе не открыть (обзор 10.12.2026).
-- Текст читается только у строки без числа слов (до 00019): число слов — столбец (ревью s2b п. 9).
SELECT e.id, e.kind, e.claim, e.words, (CASE WHEN e.words IS NULL THEN e.body ELSE '' END)::text AS legacy_body, e.created_at,
       s.band_low, s.band_high, s.point, s.finished_at AS evaluated_at,
       EXISTS (SELECT 1 FROM essay_evaluations p
               WHERE p.essay_id = e.id AND p.status = 'pending' AND p.created_at > @pending_after)::boolean AS evaluating
FROM essays e
LEFT JOIN LATERAL (
  SELECT v.band_low, v.band_high, v.point, v.finished_at
  FROM essay_evaluations v
  WHERE v.essay_id = e.id AND v.kind = 'score' AND v.status = 'done'
  ORDER BY v.created_at DESC
  LIMIT 1
) s ON true
WHERE e.user_id = @user_id
ORDER BY e.created_at DESC
LIMIT 200;

-- name: CountEssayEvaluations :one
-- Оценки периода: удачные и идущие сейчас; зависшая дольше срока вызова идущая не держит лимит.
SELECT count(*)::int FROM essay_evaluations
WHERE user_id = @user_id AND created_at >= @since
  AND (status = 'done' OR (status = 'pending' AND created_at > @pending_after));

-- name: EssayEvaluationPending :one
-- Идёт ли у эссе оценка этого вида: повтор после потерянного ответа не должен списать вторую.
SELECT EXISTS (
  SELECT 1 FROM essay_evaluations
  WHERE essay_id = @essay_id::uuid AND kind = @kind AND status = 'pending' AND created_at > @pending_after
)::boolean;

-- name: EssayEvaluating :one
-- Идёт ли у эссе любая оценка (балл или абзац) — одним запросом для getEssay.
SELECT EXISTS (
  SELECT 1 FROM essay_evaluations
  WHERE essay_id = @essay_id::uuid AND status = 'pending' AND created_at > @pending_after
)::boolean;

-- name: CountUserEssayLoad :one
-- Защита от расходов (проверка безопасности 10.12.2026): идущие оценки человека разом и неудачи по ответу модели на
-- его текст за сутки (user_fault) — неудача лимит не тратит, но модель за неё оплачена. Сбой или срок провайдера и
-- брошенная оценка человека не запирают: от них — общий предохранитель (ревью s2b п. 5, внешнее ревью).
SELECT count(*) FILTER (WHERE status = 'pending' AND created_at > @pending_after)::int AS pending,
       count(*) FILTER (WHERE status = 'failed' AND user_fault AND created_at > @failed_after)::int AS failed
FROM essay_evaluations
WHERE user_id = @user_id AND created_at > LEAST(@pending_after, @failed_after);

-- name: EssaySpend :one
-- Общий потолок трат (решение Даши 10.12.2026): цена оценок с начала суток и месяца (UTC) и идущие оценки — за ними
-- держится их худшая цена (reserve_micros), пока настоящая не известна.
SELECT coalesce(sum(cost_micros) FILTER (WHERE created_at >= @day_start), 0)::bigint AS day_micros,
       coalesce(sum(cost_micros) FILTER (WHERE created_at >= @month_start), 0)::bigint AS month_micros,
       coalesce(sum(reserve_micros) FILTER (WHERE status = 'pending' AND created_at > @pending_after), 0)::bigint AS pending_micros
FROM essay_evaluations
WHERE created_at >= LEAST(@month_start, @pending_after);

-- name: GetActiveEssayCalibration :one
SELECT * FROM essay_calibrations WHERE active;

-- name: CreateEssayEvaluation :one
INSERT INTO essay_evaluations (essay_id, user_id, kind, status, model, prompt_version, locale, essay_body, minutes,
                               paragraph, before_text, after_text, ignored_fragments, reserve_micros, created_at)
VALUES (@essay_id::uuid, @user_id, @kind, 'pending', @model, @prompt_version, @locale, @essay_body, @minutes,
        @paragraph, @before_text, @after_text, @ignored_fragments, @reserve_micros, @created_at)
RETURNING id, created_at;

-- name: FinishEssayScore :one
UPDATE essay_evaluations
SET status = 'done', calibration_id = @calibration_id, expected = @expected, raw_score = @raw_score, point = @point,
    band_low = @band_low, band_high = @band_high, details = @details, tips = @tips,
    input_tokens = @input_tokens, cache_read_tokens = @cache_read_tokens, cache_write_tokens = @cache_write_tokens,
    output_tokens = @output_tokens, cost_micros = @cost_micros, finished_at = @finished_at
WHERE id = @id AND status = 'pending'
RETURNING *;

-- name: FinishEssayRewrite :one
UPDATE essay_evaluations
SET status = 'done', paragraph = @paragraph, comment = @comment, applied = @applied, input_tokens = @input_tokens,
    cache_read_tokens = @cache_read_tokens, cache_write_tokens = @cache_write_tokens, output_tokens = @output_tokens,
    cost_micros = @cost_micros, finished_at = @finished_at
WHERE id = @id AND status = 'pending'
RETURNING *;

-- name: FailEssayEvaluation :exec
-- Текст у неудачной попытки не храним — ни копию эссе, ни абзацы «было — стало»: оценки нет, а это лишние личные
-- данные и рост базы (ревью s2b п. 14).
UPDATE essay_evaluations
SET status = 'failed', essay_body = '', before_text = CASE WHEN before_text IS NULL THEN NULL ELSE '' END,
    after_text = CASE WHEN after_text IS NULL THEN NULL ELSE '' END, error = @error, input_tokens = @input_tokens,
    cache_read_tokens = @cache_read_tokens, cache_write_tokens = @cache_write_tokens, output_tokens = @output_tokens,
    cost_micros = @cost_micros, user_fault = @user_fault, finished_at = @finished_at
WHERE id = @id AND status = 'pending';

-- name: FailAbandonedEssayEvaluations :execrows
-- Уборщик: оценка, брошенная остановкой процесса (выкладка, падение), закрывается неудачей, тексты стираются. Её цена
-- неизвестна — вызов мог быть выполнен и оплачен, поэтому записывается резерв (потолок трат не недосчитывает); это не
-- вина человека, в его предел неудач она не идёт (ревью s2b п. 1, внешнее ревью).
UPDATE essay_evaluations
SET status = 'failed', essay_body = '', before_text = CASE WHEN before_text IS NULL THEN NULL ELSE '' END,
    after_text = CASE WHEN after_text IS NULL THEN NULL ELSE '' END, cost_micros = reserve_micros,
    error = 'interrupted: the server stopped during the evaluation', finished_at = now()
WHERE status = 'pending' AND created_at < @before;

-- name: LatestEssayScore :one
SELECT * FROM essay_evaluations
WHERE essay_id = $1::uuid AND kind = 'score' AND status = 'done'
ORDER BY created_at DESC
LIMIT 1;

-- name: ListEssayRewritesSince :many
-- Проверки абзацев с момента последней оценки (не раньше: проверка идёт только после оценки).
SELECT * FROM essay_evaluations
WHERE essay_id = @essay_id::uuid AND kind = 'rewrite' AND status = 'done' AND created_at >= @since
ORDER BY created_at
LIMIT 200;

-- name: GetMockEssayForScoring :one
-- Эссе законченной попытки человека: тема попытки, текст и начата ли часть эссе.
SELECT a.id, a.finished_at, a.essay_claim, a.essay_instructions, p.started_at AS essay_started_at,
       coalesce(m.body, '')::text AS body
FROM mock_attempts a
LEFT JOIN mock_parts p ON p.attempt_id = a.id AND p.part = 'essay'
LEFT JOIN mock_essays m ON m.attempt_id = a.id
WHERE a.id = $1 AND a.user_id = $2;

-- name: GetMockEssayBand :one
-- Оценка эссе пробника для экрана итога (MockEssayResult).
SELECT e.id, v.band_low, v.band_high, v.point
FROM essays e
JOIN essay_evaluations v ON v.essay_id = e.id AND v.kind = 'score' AND v.status = 'done'
WHERE e.mock_attempt_id = $1 AND e.user_id = $2
ORDER BY v.created_at DESC
LIMIT 1;

-- name: ListEssayTopicsForImport :many
SELECT id, exam_id, claim, instructions, position, status FROM essay_topics WHERE id = ANY(@ids::text[]);

-- name: LockEssayTopicsImport :exec
SELECT pg_advisory_xact_lock(hashtext('essay_topics_import'));

-- name: UpsertEssayTopic :execrows
-- Статус решает импорт (essaytopics.Apply); точный повтор строку не трогает.
INSERT INTO essay_topics (id, exam_id, claim, instructions, position, status)
VALUES (@id, @exam_id, @claim, @instructions, @position, @status)
ON CONFLICT (id) DO UPDATE
SET exam_id = excluded.exam_id, claim = excluded.claim, instructions = excluded.instructions,
    position = excluded.position, status = excluded.status, updated_at = now()
WHERE (essay_topics.exam_id, essay_topics.claim, essay_topics.instructions, essay_topics.position, essay_topics.status)
      IS DISTINCT FROM (excluded.exam_id, excluded.claim, excluded.instructions, excluded.position, excluded.status);

-- name: ScrubEssayEvaluations :exec
-- Перед удалением эссе (#78): у его оценок стираются все тексты — эссе, советы, абзацы, комментарий, ответ модели и
-- вырезанные фрагменты. Остаются человек, вид, статус, время и цена: на них держатся лимит периода и потолок трат.
-- Пустые значения вместо NULL там, где их требуют проверки таблицы (готовая оценка — советы, проверка абзаца — абзацы).
UPDATE essay_evaluations
SET essay_body = '', details = NULL, tips = CASE WHEN tips IS NULL THEN NULL ELSE '[]'::jsonb END,
    before_text = CASE WHEN before_text IS NULL THEN NULL ELSE '' END,
    after_text = CASE WHEN after_text IS NULL THEN NULL ELSE '' END,
    comment = CASE WHEN comment IS NULL THEN NULL ELSE '' END,
    ignored_fragments = '{}', error = NULL
WHERE essay_id = @essay_id::uuid;

-- name: DeleteTrainingEssay :execrows
-- Эссе тренировки человека; оценки теряют ссылку на эссе (ON DELETE SET NULL), их тексты стёрты ScrubEssayEvaluations.
DELETE FROM essays WHERE id = @id AND user_id = @user_id AND kind = 'training';
