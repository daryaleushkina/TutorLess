-- Простой сессии никогда не позже абсолютного срока: код держит это везде (config запрещает SESSION_IDLE больше
-- SESSION_ABSOLUTE, создание берёт min, продление — least), теперь держит и база. Тогда живость и чистка смотрят
-- только idle_expires_at, а индекс — по нему: прежний индекс по absolute_expires_at условию с OR не служил.

-- +goose Up
UPDATE sessions SET idle_expires_at = absolute_expires_at WHERE idle_expires_at > absolute_expires_at;
-- NOT VALID + VALIDATE: проверка существующих строк без замка, запрещающего запись (ADD CONSTRAINT берёт его только
-- на миг); таблица маленькая, но так правильно для любой.
ALTER TABLE sessions ADD CONSTRAINT sessions_idle_within_absolute CHECK (idle_expires_at <= absolute_expires_at) NOT VALID;
ALTER TABLE sessions VALIDATE CONSTRAINT sessions_idle_within_absolute;
DROP INDEX sessions_absolute_expires_at_idx;
CREATE INDEX sessions_idle_expires_at_idx ON sessions (idle_expires_at);

-- +goose Down
DROP INDEX sessions_idle_expires_at_idx;
CREATE INDEX sessions_absolute_expires_at_idx ON sessions (absolute_expires_at);
ALTER TABLE sessions DROP CONSTRAINT sessions_idle_within_absolute;
