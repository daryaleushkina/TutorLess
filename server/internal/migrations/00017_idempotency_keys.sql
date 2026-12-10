-- Ключи Idempotency-Key запусков (IETF draft-ietf-httpapi-idempotency-key-header). Клиент, не получивший ответа на
-- старт, повторяет его; без ключа в базе оставалась вторая тренировка, эссе или занятие — сирота, чьи задания уходят в
-- «виденные» и подменяют «Как в прошлый раз». Повтор с тем же ключом отдаёт уже созданное. Ключ нужен минуты, пока
-- клиент повторяет запрос, — фоновая уборка сервера удаляет ключи старше суток (индекс по created_at).

-- +goose Up
CREATE TABLE idempotency_keys (
  user_id      uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- operationId договора: ключ одной операции не мешает такому же ключу другой.
  operation    text        NOT NULL CHECK (operation IN ('startTraining', 'startEssay', 'startWordSession')),
  key          uuid        NOT NULL,
  -- SHA-256 канонического JSON тела: тот же ключ с другим телом — ошибка клиента, а не повтор.
  request_hash bytea       NOT NULL CHECK (length(request_hash) = 32),
  -- Созданный ресурс. Строка вставляется до него, чтобы одновременный повтор ждал на первичном ключе, а не создавал
  -- свой ресурс; id записывается в той же транзакции, поэтому NULL виден только ей самой. Внешнего ключа нет: ресурс
  -- лежит в одной из трёх таблиц по operation.
  resource_id  uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, operation, key)
);
CREATE INDEX idempotency_keys_created_at_idx ON idempotency_keys (created_at);

-- +goose Down
DROP TABLE idempotency_keys;
