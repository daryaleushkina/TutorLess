-- Дни и время занятий в окне [window_start, window_end): неделя главной и месяц «Прогресса» считаются
-- одним запросом, чтобы правила WeekStats.minutes не разошлись. day_starts — начала местных суток окна по
-- порядку; номер суток ответа — width_bucket, то есть 1 для первых суток окна. day_minutes — минуты каждых
-- суток из days, в том же порядке.
-- Сессия — тренировка или занятие словами (решение Даши 07.12.2026: время слов входит в минуты дня и недели).
-- У занятия словами лимита нет, попытка — отдельный ответ; source разделяет сессии двух таблиц.
-- Предыдущий ответ и израсходованный лимит читаются до фильтра окна: иначе начало окна обнуляет сессию.
-- Время считается по каждому сохранению (и пустому ответу «Проверки» — человек занимался), а answers —
-- только настоящие ответы (correct не NULL), как на главной.
-- Сессии с ответом в окне ищутся по отрезку [first_answered_at, last_answered_at] (миграция 00020, индекс
-- *_user_exam_answered_idx): последний ответ не раньше начала окна, первый — раньше конца. EXISTS остаётся —
-- отрезок может накрыть окно, ни одним ответом в него не попав.
-- name: GetActivity :one
WITH answers AS (
  SELECT 'training'::text AS source, tr.id, tr.started_at, tr.time_limit_seconds, i.position::integer AS position,
         0 AS attempt, i.answered_at, i.correct IS NOT NULL AS answer
  FROM trainings tr JOIN training_items i ON i.training_id = tr.id
  WHERE tr.user_id = sqlc.arg(user_id) AND tr.exam_id = sqlc.arg(exam_id)
    AND tr.last_answered_at >= sqlc.arg(window_start)::timestamptz
    AND tr.first_answered_at < sqlc.arg(window_end)::timestamptz
    AND i.answered_at < sqlc.arg(window_end)::timestamptz
    AND EXISTS (
      SELECT 1 FROM training_items recent WHERE recent.training_id = tr.id
        AND recent.answered_at >= sqlc.arg(window_start)::timestamptz
        AND recent.answered_at < sqlc.arg(window_end)::timestamptz
    )
  UNION ALL
  SELECT 'words'::text, ws.id, ws.started_at, NULL::integer, a.position::integer, a.attempt::integer, a.answered_at, TRUE
  FROM word_sessions ws JOIN word_session_answers a ON a.session_id = ws.id
  WHERE ws.user_id = sqlc.arg(user_id) AND ws.exam_id = sqlc.arg(exam_id)
    AND ws.last_answered_at >= sqlc.arg(window_start)::timestamptz
    AND ws.first_answered_at < sqlc.arg(window_end)::timestamptz
    AND a.answered_at < sqlc.arg(window_end)::timestamptz
    AND EXISTS (
      SELECT 1 FROM word_session_answers recent WHERE recent.session_id = ws.id
        AND recent.answered_at >= sqlc.arg(window_start)::timestamptz
        AND recent.answered_at < sqlc.arg(window_end)::timestamptz
    )
), intervals AS (
  SELECT *, lag(answered_at) OVER (PARTITION BY source, id ORDER BY answered_at, position, attempt) AS previous_answer
  FROM answers
), activity AS (
  SELECT *, greatest(0, least(sqlc.arg(max_gap_seconds)::integer,
      extract(epoch FROM answered_at - coalesce(previous_answer, started_at)))) AS active_seconds,
    CASE WHEN previous_answer IS NULL AND started_at < sqlc.arg(window_start)::timestamptz THEN 0
      ELSE greatest(0, least(sqlc.arg(max_gap_seconds)::integer,
        extract(epoch FROM answered_at - greatest(coalesce(previous_answer, started_at), sqlc.arg(window_start)::timestamptz))))
    END AS window_seconds
  FROM intervals
), consumption AS (
  SELECT *, coalesce(sum(active_seconds) OVER (
    PARTITION BY source, id ORDER BY answered_at, position, attempt ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
  ), 0) AS spent_before
  FROM activity
), windowed AS (
  -- Сутки ответа (номер width_bucket, 1 — первые сутки окна) и их начало: минуты дня считаются теми же
  -- правилами, только окно — эти местные сутки (CalendarDay.minutes).
  SELECT *, (sqlc.arg(day_starts)::timestamptz[])[width_bucket(answered_at, sqlc.arg(day_starts)::timestamptz[])] AS day_start,
    width_bucket(answered_at, sqlc.arg(day_starts)::timestamptz[]) AS day
  FROM consumption
  WHERE answered_at >= sqlc.arg(window_start)::timestamptz
), daily AS (
  SELECT *, CASE WHEN previous_answer IS NULL AND started_at < day_start THEN 0
      ELSE greatest(0, least(sqlc.arg(max_gap_seconds)::integer,
        extract(epoch FROM answered_at - greatest(coalesce(previous_answer, started_at), day_start))))
    END AS day_seconds
  FROM windowed
), counted AS (
  -- active_seconds - window_seconds — расход текущего интервала до окна; он тоже уменьшает остаток лимита.
  SELECT day, answer,
    greatest(0, least(window_seconds,
      coalesce(time_limit_seconds - spent_before - (active_seconds - window_seconds), window_seconds))) AS seconds,
    greatest(0, least(day_seconds,
      coalesce(time_limit_seconds - spent_before - (active_seconds - day_seconds), day_seconds))) AS day_seconds
  FROM daily
), per_day AS (
  SELECT day, floor(sum(day_seconds) / 60)::integer AS minutes FROM counted GROUP BY day
)
SELECT coalesce((SELECT array_agg(day ORDER BY day) FROM per_day), '{}')::integer[] AS days,
       coalesce((SELECT array_agg(minutes ORDER BY day) FROM per_day), '{}')::integer[] AS day_minutes,
       (SELECT count(*) FILTER (WHERE answer) FROM counted)::integer AS answers,
       (SELECT floor(coalesce(sum(seconds), 0) / 60) FROM counted)::integer AS minutes;
