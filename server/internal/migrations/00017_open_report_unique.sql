-- Открытая жалоба без report_id (старые клиенты) — одна на человека, задание, вид и текст: двойное нажатие и
-- одновременные повторы не множат очередь проверки. Гарантия — в базе: проверка перед вставкой гонку двух
-- одновременных запросов не ловит. Текст до 2000 знаков в индекс не помещается целиком — по его md5.

-- +goose Up
-- Миграция идёт при работающем прежнем сервере: без замка его вставка между DELETE и CREATE UNIQUE INDEX оставила бы
-- дубль, и индекс (а с ним выкладка) упал бы. SHARE ROW EXCLUSIVE запрещает запись до конца транзакции миграции,
-- чтение не трогает; таблица маленькая, ждут доли секунды.
LOCK TABLE question_reports IN SHARE ROW EXCLUSIVE MODE;
DELETE FROM question_reports r
USING question_reports keep
WHERE r.report_id IS NULL AND keep.report_id IS NULL
  AND r.resolved_at IS NULL AND keep.resolved_at IS NULL
  AND r.user_id = keep.user_id AND r.question_id = keep.question_id AND r.kind = keep.kind
  AND coalesce(r.text, '') = coalesce(keep.text, '')
  AND r.id > keep.id;
CREATE UNIQUE INDEX question_reports_open_unkeyed_idx
  ON question_reports (user_id, question_id, kind, md5(coalesce(text, '')))
  WHERE report_id IS NULL AND resolved_at IS NULL;

-- +goose Down
DROP INDEX question_reports_open_unkeyed_idx;
