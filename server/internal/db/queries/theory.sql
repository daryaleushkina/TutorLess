-- Теория по темам (internal/theory, greprep import-theory, GET /api/theory/{topicId}).

-- Импорты теории идут по очереди: проверка «изменилось ли» и запись не должны перемежаться с другим импортом.
-- name: LockTheoryImport :exec
SELECT pg_advisory_xact_lock(hashtext('theory_articles'));

-- Темы статей файла: статья без темы в базе — отказ всего файла, раздел нужен проверке мини-проверок.
-- name: TheoryTopics :many
SELECT id, exam_id, section FROM topics WHERE id = ANY (sqlc.arg(ids)::text[]) ORDER BY id;

-- Статья в базе: статус и изменилось ли содержимое. Нет строки — статья новая.
-- name: TheoryImportState :one
SELECT status, content IS DISTINCT FROM sqlc.arg(content)::jsonb AS changed
FROM theory_articles WHERE topic_id = sqlc.arg(topic_id);

-- Статус только повышается из draft в approved: одобренная и снятая остаются. Точный повтор ничего не пишет и не
-- двигает updated_at.
-- name: ImportTheoryArticle :execrows
INSERT INTO theory_articles (topic_id, content, status)
VALUES (sqlc.arg(topic_id), sqlc.arg(content), sqlc.arg(status))
ON CONFLICT (topic_id) DO UPDATE SET content = excluded.content,
  status = CASE WHEN theory_articles.status = 'draft' THEN excluded.status ELSE theory_articles.status END,
  updated_at = now()
WHERE theory_articles.content IS DISTINCT FROM excluded.content
  OR (theory_articles.status = 'draft' AND excluded.status = 'approved');

-- Одобренная статья темы вместе с названием и разделом темы — заголовок страницы и мини-проверок.
-- name: GetTheoryArticle :one
SELECT a.content, t.title_ru, t.title_en, t.section
FROM theory_articles a JOIN topics t ON t.id = a.topic_id
WHERE a.topic_id = $1 AND a.status = 'approved';

-- Темы с одобренной статьёй среди названных — признак hasTheory у заданий и тем «Что повторить», один запрос на ответ.
-- name: TopicsWithTheory :many
SELECT topic_id FROM theory_articles
WHERE status = 'approved' AND topic_id = ANY (sqlc.arg(topic_ids)::text[])
ORDER BY topic_id;
