-- Теория по темам (internal/theory, greprep import-theory, GET /api/theory/{topicId}).

-- Импорты теории идут по очереди: проверка «изменилось ли» и запись не должны перемежаться с другим импортом.
-- name: LockTheoryImport :exec
SELECT pg_advisory_xact_lock(hashtext('theory_articles'));

-- Темы статей файла: статья без темы в базе — отказ всего файла, раздел нужен проверке мини-проверок.
-- name: TheoryTopics :many
SELECT id, exam_id, section FROM topics WHERE id = ANY (sqlc.arg(ids)::text[]) ORDER BY id;

-- Статья в базе: статус и изменилось ли содержимое (документ или минуты). Нет строки — статья новая.
-- name: TheoryImportState :one
SELECT status, (content IS DISTINCT FROM sqlc.arg(content)::jsonb OR minutes <> sqlc.arg(minutes)::smallint)::boolean AS changed
FROM theory_articles WHERE topic_id = sqlc.arg(topic_id);

-- Статус только повышается из draft в approved: одобренная и снятая остаются. Минуты пишутся вместе с документом
-- (минуты, поправленные ручным SQL, импорт возвращает к файлу). Точный повтор ничего не пишет и не двигает updated_at.
-- name: ImportTheoryArticle :execrows
INSERT INTO theory_articles (topic_id, content, minutes, status)
VALUES (sqlc.arg(topic_id), sqlc.arg(content), sqlc.arg(minutes), sqlc.arg(status))
ON CONFLICT (topic_id) DO UPDATE SET content = excluded.content, minutes = excluded.minutes,
  status = CASE WHEN theory_articles.status = 'draft' THEN excluded.status ELSE theory_articles.status END,
  updated_at = now()
WHERE theory_articles.content IS DISTINCT FROM excluded.content
  OR theory_articles.minutes <> excluded.minutes
  OR (theory_articles.status = 'draft' AND excluded.status = 'approved');

-- Одобренная статья темы вместе с названием и разделом темы — заголовок страницы и мини-проверок. Минуты — из
-- столбца, как у ссылок на статью (ListTrainingItems): страница и ссылка не расходятся.
-- name: GetTheoryArticle :one
SELECT a.content, a.minutes, t.title_ru, t.title_en, t.section
FROM theory_articles a JOIN topics t ON t.id = a.topic_id
WHERE a.topic_id = $1 AND a.status = 'approved';

-- Задания с теми же id, что у мини-проверок файла: id проверки должен быть своим — по id клиенты держат ответ и
-- жалобу, а задание с тем же id в тренировке выглядело бы той же проверкой.
-- name: QuestionsWithIDs :many
SELECT id FROM questions WHERE id = ANY (sqlc.arg(ids)::uuid[]) ORDER BY id;

-- Мини-проверки с теми же id в статьях других тем (статьи тем из файла импорт перепишет и не считаются).
-- name: TheoryChecksElsewhere :many
SELECT a.topic_id, (b.block -> 'question' ->> 'id')::text AS check_id
FROM theory_articles a
CROSS JOIN LATERAL jsonb_array_elements(a.content -> 'sections') AS s (section)
CROSS JOIN LATERAL jsonb_array_elements(s.section -> 'blocks') AS b (block)
WHERE b.block ->> 'kind' = 'check'
  AND a.topic_id <> ALL (sqlc.arg(topics)::text[])
  AND b.block -> 'question' ->> 'id' = ANY (sqlc.arg(ids)::text[])
ORDER BY a.topic_id, check_id;

-- Мини-проверки статей любого статуса с теми же id, что у заданий пакета (questionset.Apply): обратная сторона
-- QuestionsWithIDs. Импорт пакета берёт для неё и блокировку импорта теории (LockTheoryImport).
-- name: TheoryChecksWithIDs :many
SELECT a.topic_id, (b.block -> 'question' ->> 'id')::text AS check_id
FROM theory_articles a
CROSS JOIN LATERAL jsonb_array_elements(a.content -> 'sections') AS s (section)
CROSS JOIN LATERAL jsonb_array_elements(s.section -> 'blocks') AS b (block)
WHERE b.block ->> 'kind' = 'check'
  AND b.block -> 'question' ->> 'id' = ANY (sqlc.arg(ids)::text[])
ORDER BY a.topic_id, check_id;
