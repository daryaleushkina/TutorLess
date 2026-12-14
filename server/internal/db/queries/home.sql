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
-- заданий по частичному индексу user_question_state_mistakes_idx, а не сортировка всей истории; формы заданий — из
-- узкого questions_approved_forms_idx.
-- name: CountHomeMistakes :one
SELECT count(*)::integer AS mistakes
FROM user_question_state s
JOIN questions q ON q.id = s.question_id AND q.status = 'approved'
WHERE s.user_id = sqlc.arg(user_id) AND s.exam_id = sqlc.arg(exam_id) AND s.last_correct = false
  AND question_fits(q.question_type, q.passage_id, q.figure_id, sqlc.arg(supported_types)::text[],
                    sqlc.arg(with_passage)::boolean, sqlc.arg(with_figure)::boolean);

-- Окно читает только тренировки с последним ответом в окне (индекс trainings_user_exam_answered_idx). Ничью решает
-- порядок типов договора (type_order, как в «Прогрессе»), затем раздел побайтово — не сортировка базы: главная и
-- «Прогресс» выбирают слабое место одинаково и детерминированно.
-- name: GetHomeWeakSpot :one
SELECT q.question_type, tr.section,
       (100.0 * count(*) FILTER (WHERE i.correct) / count(*))::double precision AS accuracy
FROM trainings tr
JOIN training_items i ON i.training_id = tr.id
JOIN questions q ON q.id = i.question_id
WHERE tr.user_id = sqlc.arg(user_id) AND tr.exam_id = sqlc.arg(exam_id)
  AND tr.last_answered_at >= sqlc.arg(since)::timestamptz
  AND question_fits(q.question_type, q.passage_id, q.figure_id, sqlc.arg(supported_types)::text[],
                    sqlc.arg(with_passage)::boolean, sqlc.arg(with_figure)::boolean)
  AND i.answered_at >= sqlc.arg(since)::timestamptz AND i.answered_at <= sqlc.arg(until)::timestamptz
  AND i.correct IS NOT NULL
GROUP BY q.question_type, tr.section
HAVING count(*) >= sqlc.arg(min_answers)::integer
  AND count(*) FILTER (WHERE i.correct) * 100 < count(*) * sqlc.arg(below_percent)::integer
ORDER BY accuracy, array_position(sqlc.arg(type_order)::text[], q.question_type), tr.section COLLATE "C" LIMIT 1;
