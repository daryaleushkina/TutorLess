-- name: LockRecallImport :exec
-- Импорты одного экзамена идут по очереди: иначе каждый удалит «лишнее», не видя записей другого.
SELECT pg_advisory_xact_lock(hashtext('exam_recalls:' || sqlc.arg(exam_id)::text));

-- name: UpsertRecalls :execrows
-- Весь набор — одним запросом: JSON-массив записей в форме Recall (internal/recalls). Пустая строка в
-- необязательном поле — NULL (пустых строк в таблице нет); массив дат JSON становится date[].
INSERT INTO exam_recalls (exam_id, id, section, task_type, origin, completeness, topic_ru, body, answer_source,
                          exam_dates, reports, sources, note)
SELECT sqlc.arg(exam_id)::text, r.id, r.section, r.task_type, r.origin, r.completeness, NULLIF(r.topic_ru, ''),
       r.body, NULLIF(r.answer_source, ''), r.exam_dates, r.reports, r.sources, NULLIF(r.note, '')
FROM jsonb_to_recordset(sqlc.arg(recalls)::jsonb)
     AS r(id text, section text, task_type text, origin text, completeness text, topic_ru text, body jsonb,
          answer_source text, exam_dates date[], reports integer, sources jsonb, note text)
ON CONFLICT (exam_id, id) DO UPDATE
SET section = EXCLUDED.section, task_type = EXCLUDED.task_type, origin = EXCLUDED.origin,
    completeness = EXCLUDED.completeness, topic_ru = EXCLUDED.topic_ru, body = EXCLUDED.body,
    answer_source = EXCLUDED.answer_source, exam_dates = EXCLUDED.exam_dates, reports = EXCLUDED.reports,
    sources = EXCLUDED.sources, note = EXCLUDED.note, updated_at = now()
WHERE (exam_recalls.section, exam_recalls.task_type, exam_recalls.origin, exam_recalls.completeness,
       exam_recalls.topic_ru, exam_recalls.body, exam_recalls.answer_source, exam_recalls.exam_dates,
       exam_recalls.reports, exam_recalls.sources, exam_recalls.note)
  IS DISTINCT FROM
      (EXCLUDED.section, EXCLUDED.task_type, EXCLUDED.origin, EXCLUDED.completeness, EXCLUDED.topic_ru,
       EXCLUDED.body, EXCLUDED.answer_source, EXCLUDED.exam_dates, EXCLUDED.reports, EXCLUDED.sources,
       EXCLUDED.note);

-- name: DeleteRecallsMissing :execrows
DELETE FROM exam_recalls WHERE exam_id = sqlc.arg(exam_id) AND NOT (id = ANY (sqlc.arg(keep)::text[]));

-- name: RecallExamExists :one
SELECT EXISTS (SELECT 1 FROM exams WHERE id = $1);
