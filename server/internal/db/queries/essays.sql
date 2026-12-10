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
INSERT INTO essays (user_id, kind, topic_id, mock_attempt_id, claim, instructions, body, timed, started_at, saved_at)
VALUES (@user_id, @kind, @topic_id, @mock_attempt_id, @claim, @instructions, @body, @timed, @started_at, @saved_at)
RETURNING *;

-- name: GetEssay :one
SELECT * FROM essays WHERE id = $1 AND user_id = $2;

-- name: LockEssay :one
SELECT * FROM essays WHERE id = $1 AND user_id = $2 FOR UPDATE;

-- name: GetEssayByMockAttempt :one
SELECT * FROM essays WHERE mock_attempt_id = $1 AND user_id = $2;

-- name: SaveEssayBody :execrows
-- Остаётся самый поздний текст по saved_at: запоздавшее сохранение не затирает свежее.
UPDATE essays SET body = @body, saved_at = @saved_at
WHERE id = @id AND user_id = @user_id AND kind = 'training' AND saved_at <= @saved_at;

-- name: SetEssayBody :exec
UPDATE essays SET body = @body, saved_at = @saved_at WHERE id = @id;

-- name: ListEssays :many
-- «Мои эссе»: с последней оценкой, все эссе человека — и с пустым текстом на сервере: его текст может лежать
-- только на устройстве (писал без сети), и без строки в списке эссе не открыть (обзор 10.12.2026).
SELECT e.id, e.kind, e.claim, e.body, e.created_at,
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

-- name: LockUserForEssays :exec
-- Лимит считается и списывается под блокировкой строки человека: две вкладки не потратят одну оценку дважды
-- (docs/HANDOFF.md, «Лимит в Postgres»).
SELECT 1 FROM users WHERE id = $1 FOR UPDATE;

-- name: CountEssayEvaluations :one
-- Оценки периода: удачные и идущие сейчас; зависшая дольше срока вызова идущая не держит лимит.
SELECT count(*)::int FROM essay_evaluations
WHERE user_id = @user_id AND created_at >= @since
  AND (status = 'done' OR (status = 'pending' AND created_at > @pending_after));

-- name: EssayEvaluationPending :one
-- Идёт ли у эссе оценка этого вида: повтор после потерянного ответа не должен списать вторую.
SELECT EXISTS (
  SELECT 1 FROM essay_evaluations
  WHERE essay_id = @essay_id AND kind = @kind AND status = 'pending' AND created_at > @pending_after
)::boolean;

-- name: CountUserEssayLoad :one
-- Защита от расходов (проверка безопасности 10.12.2026): идущие оценки человека разом и его неудачные оценки за
-- сутки — неудача лимит не тратит, но модель за неё оплачена.
SELECT count(*) FILTER (WHERE status = 'pending' AND created_at > @pending_after)::int AS pending,
       count(*) FILTER (WHERE status = 'failed' AND created_at > @failed_after)::int AS failed
FROM essay_evaluations
WHERE user_id = @user_id AND created_at > LEAST(@pending_after, @failed_after);

-- name: GetActiveEssayCalibration :one
SELECT * FROM essay_calibrations WHERE active;

-- name: CreateEssayEvaluation :one
INSERT INTO essay_evaluations (essay_id, user_id, kind, status, model, prompt_version, locale, essay_body, minutes,
                               paragraph, before_text, after_text, created_at)
VALUES (@essay_id, @user_id, @kind, 'pending', @model, @prompt_version, @locale, @essay_body, @minutes,
        @paragraph, @before_text, @after_text, @created_at)
RETURNING id, created_at;

-- name: FinishEssayScore :one
UPDATE essay_evaluations
SET status = 'done', calibration_id = @calibration_id, expected = @expected, raw_score = @raw_score, point = @point,
    band_low = @band_low, band_high = @band_high, details = @details, tips = @tips,
    input_tokens = @input_tokens, output_tokens = @output_tokens, finished_at = @finished_at
WHERE id = @id AND status = 'pending'
RETURNING *;

-- name: FinishEssayRewrite :one
UPDATE essay_evaluations
SET status = 'done', paragraph = @paragraph, comment = @comment, applied = @applied, input_tokens = @input_tokens,
    output_tokens = @output_tokens, finished_at = @finished_at
WHERE id = @id AND status = 'pending'
RETURNING *;

-- name: FailEssayEvaluation :exec
-- Текст у неудачной попытки не храним: оценки нет, а копия эссе — лишние личные данные и рост базы.
UPDATE essay_evaluations
SET status = 'failed', essay_body = '', error = @error, input_tokens = @input_tokens, output_tokens = @output_tokens,
    finished_at = @finished_at
WHERE id = @id AND status = 'pending';

-- name: LatestEssayScore :one
SELECT * FROM essay_evaluations
WHERE essay_id = $1 AND kind = 'score' AND status = 'done'
ORDER BY created_at DESC
LIMIT 1;

-- name: ListEssayRewritesSince :many
-- Проверки абзацев с момента последней оценки (не раньше: проверка идёт только после оценки).
SELECT * FROM essay_evaluations
WHERE essay_id = @essay_id AND kind = 'rewrite' AND status = 'done' AND created_at >= @since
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
