-- Рекомендательные блокировки до конца транзакции — двухключевая форма Postgres (пространство, ключ): её ключи не
-- пересекаются с одноключевыми bigint и между пространствами. Пространства, ключи и порядок взятия — internal/dblock.

-- name: AdvisoryXactLock :exec
SELECT pg_advisory_xact_lock(sqlc.arg(space)::integer, hashtext(sqlc.arg(key)::text));

-- name: AdvisoryXactLockShared :exec
SELECT pg_advisory_xact_lock_shared(sqlc.arg(space)::integer, hashtext(sqlc.arg(key)::text));
