-- name: UpsertRecall :execrows
INSERT INTO exam_recalls (id, exam_id, section, task_type, origin, completeness, topic_ru, body, answer_source,
                          exam_dates, reports, sources, note)
VALUES (sqlc.arg(id), sqlc.arg(exam_id), sqlc.arg(section), sqlc.arg(task_type), sqlc.arg(origin),
        sqlc.arg(completeness), sqlc.narg(topic_ru), sqlc.arg(body), sqlc.narg(answer_source),
        sqlc.arg(exam_dates)::date[], sqlc.arg(reports), sqlc.arg(sources), sqlc.narg(note))
ON CONFLICT (id) DO UPDATE
SET exam_id = EXCLUDED.exam_id, section = EXCLUDED.section, task_type = EXCLUDED.task_type,
    origin = EXCLUDED.origin, completeness = EXCLUDED.completeness, topic_ru = EXCLUDED.topic_ru,
    body = EXCLUDED.body, answer_source = EXCLUDED.answer_source, exam_dates = EXCLUDED.exam_dates,
    reports = EXCLUDED.reports, sources = EXCLUDED.sources, note = EXCLUDED.note, updated_at = now()
-- Точный повтор не трогает строку: число изменённых строк показывает, что поменялось.
WHERE (exam_recalls.exam_id, exam_recalls.section, exam_recalls.task_type, exam_recalls.origin,
       exam_recalls.completeness, exam_recalls.topic_ru, exam_recalls.body, exam_recalls.answer_source,
       exam_recalls.exam_dates, exam_recalls.reports, exam_recalls.sources, exam_recalls.note)
  IS DISTINCT FROM
      (EXCLUDED.exam_id, EXCLUDED.section, EXCLUDED.task_type, EXCLUDED.origin, EXCLUDED.completeness,
       EXCLUDED.topic_ru, EXCLUDED.body, EXCLUDED.answer_source, EXCLUDED.exam_dates, EXCLUDED.reports,
       EXCLUDED.sources, EXCLUDED.note);

-- name: DeleteRecallsMissing :execrows
DELETE FROM exam_recalls WHERE exam_id = sqlc.arg(exam_id) AND NOT (id = ANY (sqlc.arg(keep)::text[]));

-- name: RecallExamExists :one
SELECT EXISTS (SELECT 1 FROM exams WHERE id = $1);

