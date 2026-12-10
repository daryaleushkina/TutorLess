-- +goose Up
-- id_token, по которому уже вошли (родная кнопка Apple, Credential Manager Google). Каждый принимается один
-- раз: повтор перехваченного или задвоенного токена — отказ. Хранится SHA-256 токена до его срока (у Apple
-- ~10 минут, у Google час); чистит фоновая уборка сервера.
CREATE TABLE used_id_tokens (
  token_hash bytea       PRIMARY KEY CHECK (length(token_hash) = 32),
  expires_at timestamptz NOT NULL
);

-- +goose Down
DROP TABLE used_id_tokens;
