-- Нули остаются в ответе: справочник разделов не зависит от истории человека. Ответ — позиция с проверкой
-- сервера (correct не NULL): пустой ответ «Проверки» (отметка без выбора) — «без ответа», а не ошибка. Числа —
-- из сводки user_answer_stats (миграция 00020), а не проходом по истории.
-- name: GetHomeSections :many
SELECT s.section, coalesce(sum(u.total), 0)::integer AS total, coalesce(sum(u.correct), 0)::integer AS correct
FROM exam_sections s
LEFT JOIN user_answer_stats u ON u.user_id = sqlc.arg(user_id) AND u.exam_id = s.exam_id AND u.section = s.section
WHERE s.exam_id = sqlc.arg(exam_id)
GROUP BY s.section, s.position ORDER BY s.position;

-- Ошибки — задания, последний проверенный ответ на которые в тренировках экзамена неверный: строки состояния
-- заданий по частичному индексу user_question_state_mistakes_idx, а не сортировка всей истории. Строка состояния —
-- на экзамен и раздел тренировки; задание, положенное мимо API в тренировки двух разделов, считается по самому
-- позднему ответу из обоих, как в main (NOT EXISTS по первичному ключу).
-- name: CountHomeMistakes :one
SELECT count(*)::integer AS mistakes
FROM user_question_state s
JOIN questions q ON q.id = s.question_id AND q.status = 'approved'
WHERE s.user_id = sqlc.arg(user_id) AND s.exam_id = sqlc.arg(exam_id) AND s.last_correct = false
  AND q.question_type = ANY (sqlc.arg(supported_types)::text[])
  AND (sqlc.arg(with_passage)::boolean OR q.passage_id IS NULL)
  AND (sqlc.arg(with_figure)::boolean OR q.figure_id IS NULL)
  AND NOT EXISTS (
    SELECT 1 FROM user_question_state o
    WHERE o.user_id = s.user_id AND o.question_id = s.question_id AND o.exam_id = s.exam_id AND o.section <> s.section
      AND (o.last_answered_at, o.last_started_at, o.last_training_id)
        > (s.last_answered_at, s.last_started_at, s.last_training_id)
  );

-- Окно читает только тренировки с последним ответом в окне (индекс trainings_user_exam_answered_idx).
-- name: GetHomeWeakSpot :one
SELECT q.question_type, tr.section,
       (100.0 * count(*) FILTER (WHERE i.correct) / count(*))::double precision AS accuracy
FROM trainings tr
JOIN training_items i ON i.training_id = tr.id
JOIN questions q ON q.id = i.question_id
WHERE tr.user_id = sqlc.arg(user_id) AND tr.exam_id = sqlc.arg(exam_id)
  AND tr.last_answered_at >= sqlc.arg(since)::timestamptz
  AND q.question_type = ANY (sqlc.arg(supported_types)::text[])
  AND (sqlc.arg(with_passage)::boolean OR q.passage_id IS NULL)
  AND (sqlc.arg(with_figure)::boolean OR q.figure_id IS NULL)
  AND i.answered_at >= sqlc.arg(since)::timestamptz AND i.answered_at <= sqlc.arg(until)::timestamptz
  AND i.correct IS NOT NULL
GROUP BY q.question_type, tr.section
HAVING count(*) >= sqlc.arg(min_answers)::integer
  AND count(*) FILTER (WHERE i.correct) * 100 < count(*) * sqlc.arg(below_percent)::integer
ORDER BY accuracy, q.question_type LIMIT 1;
