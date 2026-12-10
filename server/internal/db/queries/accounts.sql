-- name: GetUser :one
SELECT * FROM users WHERE id = $1;

-- name: CreateUser :one
INSERT INTO users (name, role, locale) VALUES ($1, $2, $3) RETURNING *;

-- name: GetUserByIdentity :one
SELECT u.*
FROM identities i
JOIN users u ON u.id = i.user_id
WHERE i.provider = $1 AND i.subject = $2;

-- name: CreateIdentity :exec
INSERT INTO identities (provider, subject, user_id) VALUES ($1, $2, $3);

-- name: ListIdentities :many
SELECT provider, created_at FROM identities
WHERE user_id = $1 AND provider <> 'dev'
ORDER BY created_at;

-- name: SetUserRole :exec
UPDATE users SET role = $2 WHERE id = $1;

-- name: SetUserLocale :exec
UPDATE users SET locale = sqlc.arg(locale)::text WHERE id = sqlc.arg(user_id);

-- Дела одного человека в одной области идут по очереди (рекомендательная блокировка до конца транзакции): старт
-- пробника («mock-attempts»: двойное «Start» не создаёт две попытки), резерв оценки эссе («essays»: две вкладки не
-- потратят одну оценку дважды). Строку users не блокирует: FOR UPDATE на ней ждал бы любую вставку со ссылкой на
-- человека — вход, занятие словами (ревью s2b п. 35).
-- name: LockUserScope :exec
SELECT pg_advisory_xact_lock(hashtextextended(sqlc.arg(scope)::text || ':' || sqlc.arg(user_id)::uuid::text, 0));

-- Общая для всех очередь в области (общий потолок трат эссе — «essay-budget»).
-- name: LockScope :exec
SELECT pg_advisory_xact_lock(hashtextextended(sqlc.arg(scope)::text, 0));
