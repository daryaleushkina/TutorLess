-- Теория GRE по темам (макет R18, решения Даши 07.12.2026): статья на тему заданий. Только новая таблица: старый
-- сервер её не видит, поэтому миграция применяется до выкладки без простоя.

-- +goose Up
-- Статья целиком — одним документом: её всегда читают целиком (GET /api/theory/{topicId}), а форму и правила
-- проверяет сервер при импорте (internal/theory.Validate, greprep import-theory). Людям видна только approved;
-- черновик ждёт проверки Даши, retired — снятая.
-- minutes — минуты чтения статьи отдельным столбцом (импорт пишет их вместе с content): их читает каждая тренировка
-- (ListTrainingItems, ссылка «Тема: … · теория N мин»), и ей незачем распаковывать документ, а значение вне договора
-- (TheoryArticle.minutes, целое 1–8) не ляжет даже ручным SQL — вместо 500 во всех тренировках темы при чтении.
CREATE TABLE theory_articles (
  topic_id   text        PRIMARY KEY REFERENCES topics (id),
  content    jsonb       NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  minutes    smallint    NOT NULL CHECK (minutes BETWEEN 1 AND 8),
  status     text        NOT NULL CHECK (status IN ('draft', 'approved', 'retired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE theory_articles;
