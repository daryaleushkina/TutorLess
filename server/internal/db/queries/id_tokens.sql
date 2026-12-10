-- Отметить id_token использованным; 0 строк — его уже предъявляли.
-- name: UseIDToken :execrows
INSERT INTO used_id_tokens (token_hash, expires_at)
VALUES ($1, $2)
ON CONFLICT (token_hash) DO NOTHING;

-- name: DeleteExpiredIDTokens :execrows
DELETE FROM used_id_tokens WHERE expires_at <= now();
