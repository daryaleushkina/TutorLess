-- Эссе с оценкой (X8–X10; решения Даши 08–10.12.2026, PRODUCT.md «Эссе», docs/SCORING.md §4): свои темы,
-- эссе тренировки и пробника, оценки моделью и версии калибровки. Только новые таблицы: старый сервер их не
-- видит, поэтому миграция применяется до выкладки без простоя.

-- +goose Up
-- Свои темы «Analyze an Issue»: утверждение и инструкция в формате ETS. Темы ETS в приложении не показываем —
-- ETS их не лицензирует (решение Даши 10.12.2026); свою тему человек может вставить сам (essays.topic_id NULL).
CREATE TABLE essay_topics (
  id           text        PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  exam_id      text        NOT NULL REFERENCES exams (id),
  claim        text        NOT NULL CHECK (char_length(claim) BETWEEN 1 AND 1000),
  instructions text        NOT NULL CHECK (char_length(instructions) BETWEEN 1 AND 1000),
  position     integer     NOT NULL CHECK (position >= 0),
  status       text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Калибровка — данные с версией, а не код: балл = intercept + slope × expected модели, полоса ± half_width
-- (docs/SCORING.md §4). Новая подгонка (контрольный прогон, пары бета-пользователей) — новая строка, а оценка
-- помнит, по какой версии её считали. Активна одна версия.
CREATE TABLE essay_calibrations (
  id             text             PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9.-]{0,63}$'),
  model          text             NOT NULL CHECK (char_length(model) BETWEEN 1 AND 100),
  prompt_version text             NOT NULL CHECK (char_length(prompt_version) BETWEEN 1 AND 100),
  intercept      double precision NOT NULL,
  slope          double precision NOT NULL CHECK (slope > 0),
  -- Не уже ±0,5 (решение Даши 08.12.2026).
  half_width     double precision NOT NULL CHECK (half_width >= 0.5 AND half_width <= 3),
  source         text             NOT NULL CHECK (char_length(source) BETWEEN 1 AND 1000),
  active         boolean          NOT NULL DEFAULT false,
  created_at     timestamptz      NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX essay_calibrations_active_idx ON essay_calibrations ((true)) WHERE active;

-- v1 — пробная оценка 09.12.2026 (TutorLess-content, research/essay-scores/trial/REPORT.md): 72 эссе с баллом
-- экзаменатора ETS, Claude Sonnet 5.5, промпт issue-rubric-v1; с исключением по одному QWK 0,91, полоса ±0,5 с
-- концами наружу накрывает 89 %.
INSERT INTO essay_calibrations (id, model, prompt_version, intercept, slope, half_width, source, active) VALUES
  ('v1-sonnet-5-5', 'claude-sonnet-5-5', 'issue-rubric-v1', -1.135, 1.491, 0.5,
   'TutorLess-content research/essay-scores/trial, 72 ETS-rated essays, 09.12.2026', true);

-- Эссе человека: тренировка (своя тема из essay_topics или вставленная) или эссе пробника, снятое для оценки.
-- Текст правится и после оценки (переписанный абзац); оценка хранит тот текст, который оценивала.
CREATE TABLE essays (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind            text        NOT NULL CHECK (kind IN ('training', 'mock')),
  topic_id        text        REFERENCES essay_topics (id),
  mock_attempt_id uuid        UNIQUE REFERENCES mock_attempts (id) ON DELETE CASCADE,
  claim           text        NOT NULL CHECK (char_length(claim) BETWEEN 1 AND 2000),
  instructions    text        NOT NULL CHECK (char_length(instructions) BETWEEN 1 AND 2000),
  body            text        NOT NULL DEFAULT '' CHECK (char_length(body) <= 20000),
  -- Таймер тренировки по желанию (решение Даши 09.12.2026); в пробнике всегда 30 минут.
  timed           boolean     NOT NULL,
  started_at      timestamptz NOT NULL,
  saved_at        timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'mock') = (mock_attempt_id IS NOT NULL)),
  CHECK (kind = 'training' OR topic_id IS NULL)
);
CREATE INDEX essays_user_idx ON essays (user_id, created_at DESC);

-- Оценка эссе (kind score) или проверка переписанного абзаца (kind rewrite). Обе идут в лимит 20 за период
-- (решение Даши 09.12.2026); pending — вызов модели идёт, failed — не удалось и в лимит не идёт.
CREATE TABLE essay_evaluations (
  id               uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
  essay_id         uuid             NOT NULL REFERENCES essays (id) ON DELETE CASCADE,
  -- Владелец — копией: лимит считается по человеку одним индексом, без соединения с essays.
  user_id          uuid             NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind             text             NOT NULL CHECK (kind IN ('score', 'rewrite')),
  status           text             NOT NULL CHECK (status IN ('pending', 'done', 'failed')),
  model            text             NOT NULL CHECK (char_length(model) BETWEEN 1 AND 100),
  prompt_version   text             NOT NULL CHECK (char_length(prompt_version) BETWEEN 1 AND 100),
  locale           text             NOT NULL CHECK (locale IN ('ru', 'en')),
  -- Текст, который оценивали: советы ссылаются на его абзацы, а эссе потом правится.
  essay_body       text             NOT NULL CHECK (char_length(essay_body) <= 20000),
  minutes          smallint         CHECK (minutes BETWEEN 0 AND 1440),
  calibration_id   text             REFERENCES essay_calibrations (id),
  expected         double precision CHECK (expected BETWEEN 0 AND 6),
  raw_score        smallint         CHECK (raw_score BETWEEN 0 AND 6),
  point            double precision CHECK (point BETWEEN 0 AND 6),
  band_low         double precision CHECK (band_low BETWEEN 0 AND 6),
  band_high        double precision CHECK (band_high BETWEEN 0 AND 6),
  -- Ответ модели целиком (обоснование, признаки) — для разбора спорных оценок; наружу не отдаётся.
  details          jsonb            CHECK (details IS NULL OR jsonb_typeof(details) = 'object'),
  tips             jsonb            CHECK (tips IS NULL OR jsonb_typeof(tips) = 'array'),
  paragraph        smallint         CHECK (paragraph BETWEEN 0 AND 199),
  before_text      text             CHECK (char_length(before_text) <= 20000),
  after_text       text             CHECK (char_length(after_text) <= 20000),
  comment          text             CHECK (char_length(comment) <= 4000),
  applied          text             CHECK (applied IN ('yes', 'partly', 'no')),
  input_tokens     integer          CHECK (input_tokens >= 0),
  output_tokens    integer          CHECK (output_tokens >= 0),
  error            text             CHECK (char_length(error) <= 2000),
  created_at       timestamptz      NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  CHECK (status <> 'done' OR finished_at IS NOT NULL),
  CHECK (kind <> 'score' OR status <> 'done' OR (expected IS NOT NULL AND point IS NOT NULL AND tips IS NOT NULL
                                                 AND band_low IS NOT NULL AND band_high IS NOT NULL
                                                 AND calibration_id IS NOT NULL)),
  CHECK (kind <> 'rewrite' OR (paragraph IS NOT NULL AND before_text IS NOT NULL AND after_text IS NOT NULL)),
  CHECK (kind <> 'rewrite' OR status <> 'done' OR (comment IS NOT NULL AND applied IS NOT NULL))
);
CREATE INDEX essay_evaluations_essay_idx ON essay_evaluations (essay_id, created_at DESC);
CREATE INDEX essay_evaluations_quota_idx ON essay_evaluations (user_id, created_at) WHERE status <> 'failed';

-- +goose Down
DROP TABLE essay_evaluations;
DROP TABLE essays;
DROP TABLE essay_calibrations;
DROP TABLE essay_topics;
