-- Теория GRE по темам (макет R18, решения Даши 07.12.2026): статья на тему заданий. Только новая таблица: старый
-- сервер её не видит, поэтому миграция применяется до выкладки без простоя.

-- +goose Up
-- Статья целиком — одним документом: её всегда читают целиком (GET /api/theory/{topicId}), а форму и правила
-- проверяет сервер при импорте (internal/theory.Validate, greprep import-theory). Людям видна только approved;
-- черновик ждёт проверки Даши, retired — снятая.
CREATE TABLE theory_articles (
  topic_id   text        PRIMARY KEY REFERENCES topics (id),
  content    jsonb       NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  status     text        NOT NULL CHECK (status IN ('draft', 'approved', 'retired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE theory_articles;
