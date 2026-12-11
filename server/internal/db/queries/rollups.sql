-- Пересборка сводок статистики ответов с нуля (миграция 00020, greprep rebuild-stats): по строке на сводку — сколько
-- её строк расходилось с пересчётом и исправлено. Одна транзакция; запись ответов ждёт её конца.
-- name: RebuildAnswerRollups :many
SELECT r.rollup::text AS rollup, r.diverged::bigint AS diverged FROM rebuild_answer_rollups(true) r;
