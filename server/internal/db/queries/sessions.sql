-- Время сессий — одними часами сервиса (@now), а не now() базы: создание, проверка срока и продление сверяются с тем
-- же временем, и тест с подменёнными часами проверяет протухание (ревью s1 качество п. 3).
-- name: CreateSession :exec
INSERT INTO sessions (token_hash, user_id, client_kind, created_at, last_seen_at, idle_expires_at, absolute_expires_at)
VALUES (@token_hash, @user_id, @client_kind, @now, @now, @idle_expires_at, @absolute_expires_at);

-- Сессия жива, пока не истёк простой: он не позже абсолютного срока (CHECK sessions_idle_within_absolute).
-- name: GetLiveSession :one
-- sqlc.embed: row.User — готовый db.User, новый столбец users не теряется в принципале запроса (ревью s1 качество п. 8).
SELECT s.token_hash, s.client_kind, s.last_seen_at, s.idle_expires_at, sqlc.embed(u)
FROM sessions s
JOIN users u ON u.id = s.user_id
WHERE s.token_hash = @token_hash
  AND s.idle_expires_at > @now;

-- Продление простоя — не дальше абсолютного срока. Параллельные запросы одной сессии видят старый last_seen_at
-- все разом; условие оставляет запись только первому.
-- name: TouchSession :execrows
UPDATE sessions
SET last_seen_at = @now,
    idle_expires_at = least(@idle_expires_at::timestamptz, absolute_expires_at)
WHERE token_hash = @token_hash
  AND last_seen_at < @seen_before::timestamptz;

-- name: DeleteSession :exec
DELETE FROM sessions WHERE token_hash = $1;

-- «Выйти на других устройствах»: все сессии аккаунта, кроме текущей.
-- name: DeleteOtherSessions :exec
DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2;

-- Истёкшие — по простою (индекс sessions_idle_expires_at_idx): абсолютный срок наступает не раньше.
-- name: DeleteExpiredSessions :execrows
DELETE FROM sessions WHERE idle_expires_at <= @now;
