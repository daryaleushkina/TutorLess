-- Рекомендательные блокировки до конца транзакции — двухключевая форма Postgres (пространство, ключ): её ключи не
-- пересекаются с одноключевыми bigint и между пространствами. Пространства, ключи и порядок взятия — internal/dblock.

-- name: AdvisoryXactLock :exec
SELECT pg_advisory_xact_lock(sqlc.arg(space)::integer, hashtext(sqlc.arg(key)::text));

-- name: AdvisoryXactLockShared :exec
SELECT pg_advisory_xact_lock_shared(sqlc.arg(space)::integer, hashtext(sqlc.arg(key)::text));

-- Переходные одноключевые замки прежней версии сервера (до internal/dblock): при выкладке blue-green старый процесс
-- ещё отвечает и берёт их, поэтому новый берёт их тоже, первыми. Убрать после того, как прежняя версия сойдёт с боя
-- (#119).

-- name: LegacyXactLockKey :exec
SELECT pg_advisory_xact_lock(sqlc.arg(key)::bigint);

-- name: LegacyXactLockKeyShared :exec
SELECT pg_advisory_xact_lock_shared(sqlc.arg(key)::bigint);

-- name: LegacyXactLockHashtext :exec
SELECT pg_advisory_xact_lock(hashtext(sqlc.arg(key)::text));

-- name: LegacyXactLockHashtextExtended :exec
SELECT pg_advisory_xact_lock(hashtextextended(sqlc.arg(key)::text, 0));
