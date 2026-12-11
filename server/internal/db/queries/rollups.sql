-- Пересборка сводок статистики ответов с нуля (миграция 00020, greprep rebuild-stats): по строке на сводку — сколько
-- её строк расходилось с пересчётом и исправлено. Одна транзакция; запись ответов ждёт её конца.
-- name: RebuildAnswerRollups :many
SELECT r.rollup::text AS rollup, r.diverged::bigint AS diverged FROM rebuild_answer_rollups(true) r;

-- Разделяемый замок сводок (миграция 00020, lock_answer_rollups) — первым оператором транзакции, которая захватывает
-- строку тренировки или занятия, а потом пишет ответы: иначе она держала бы строку и ждала замок в триггере, а
-- пересборка — держала замок и ждала строку (взаимная блокировка, ревью).
-- name: ShareAnswerRollups :exec
SELECT pg_advisory_xact_lock_shared(73001, 0);
