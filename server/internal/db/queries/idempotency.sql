-- Ключ занимается первым в транзакции старта. Одновременный запрос с тем же ключом ждёт здесь, на первичном ключе,
-- commit или откат первого: после commit — 0 строк (ключ занят), после отката — вставляет свою строку и создаёт сам.
-- name: ClaimIdempotencyKey :execrows
INSERT INTO idempotency_keys (user_id, operation, key, request_hash)
VALUES ($1, $2, $3, $4)
ON CONFLICT (user_id, operation, key) DO NOTHING;

-- Отдельным оператором, а не в одном с INSERT: в READ COMMITTED снимок оператора взят до ожидания, и строку,
-- зафиксированную за это время, тот же оператор не увидел бы.
-- name: GetIdempotencyKey :one
SELECT request_hash, resource_id FROM idempotency_keys
WHERE user_id = $1 AND operation = $2 AND key = $3;

-- name: SetIdempotencyResource :execrows
UPDATE idempotency_keys SET resource_id = $4
WHERE user_id = $1 AND operation = $2 AND key = $3 AND resource_id IS NULL;

-- Повтор после обрыва приходит за минуты; сутки — с запасом, и таблица не растёт без конца.
-- name: DeleteOldIdempotencyKeys :execrows
DELETE FROM idempotency_keys WHERE created_at < now() - interval '24 hours';
