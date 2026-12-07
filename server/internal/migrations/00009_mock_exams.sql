-- Пробник GRE (макеты X1–X7, PRODUCT.md «Пробный экзамен», docs/SCORING.md): формы, попытки и таблицы балла.
-- У пробника свои задания — в тренировках они не встречаются, иначе балл завышен у тех, кто их уже решал
-- (решение Даши 07.12.2026). Таблица пересчёта и перцентили — данные с версией, а не код (docs/SCORING.md, §2 и §5):
-- новое издание ETS или калибровка по бете — новая версия рядом, а попытка помнит, по какой её считали.

-- +goose Up
ALTER TABLE questions ADD COLUMN usage text NOT NULL DEFAULT 'training' CHECK (usage IN ('training', 'mock'));
DROP INDEX questions_approved_idx;
CREATE INDEX questions_approved_idx ON questions (question_type, topic_id) WHERE status = 'approved' AND usage = 'training';

CREATE TABLE mock_forms (
  id                 text        PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  exam_id            text        NOT NULL REFERENCES exams (id),
  -- Название как на экзамене: «Practice Test 1». Порядок в списке (X1) — position.
  title              text        NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  position           integer     NOT NULL CHECK (position >= 0),
  status             text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
  -- Тема эссе Analyze an Issue: утверждение и инструкция ETS к нему.
  essay_claim        text        NOT NULL CHECK (char_length(essay_claim) BETWEEN 1 AND 2000),
  essay_instructions text        NOT NULL CHECK (char_length(essay_instructions) BETWEEN 1 AND 2000),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (exam_id, position)
);

-- Раскладка формы: первая секция меры (s1) и три варианта второй (easy, medium, hard). Задание входит ровно в
-- одну форму и одно место: формы не делят задания, иначе повтор второй формы — уже знакомые вопросы.
CREATE TABLE mock_form_items (
  form_id     text     NOT NULL REFERENCES mock_forms (id),
  measure     text     NOT NULL CHECK (measure IN ('verbal', 'quant')),
  stage       text     NOT NULL CHECK (stage IN ('s1', 'easy', 'medium', 'hard')),
  position    smallint NOT NULL CHECK (position BETWEEN 0 AND 14),
  question_id uuid     NOT NULL UNIQUE REFERENCES questions (id),
  PRIMARY KEY (form_id, measure, stage, position)
);

-- Таблица пересчёта «верных из 27» в 130–170 по ступени второй секции. Стартовая — неофициальная таблица
-- сообщества для POWERPREP 1 (docs/SCORING.md, §2); до калибровки по проверенным баллам беты сдвиг формы — 0.
CREATE TABLE score_scales (
  id                text        PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  exam_id           text        NOT NULL REFERENCES exams (id),
  source            text        NOT NULL CHECK (char_length(source) BETWEEN 1 AND 1000),
  -- Полуширина 80-процентного диапазона до калибровки: Verbal ±8, Quant ±7 (docs/SCORING.md, §3).
  half_width_verbal smallint    NOT NULL CHECK (half_width_verbal BETWEEN 1 AND 40),
  half_width_quant  smallint    NOT NULL CHECK (half_width_quant BETWEEN 1 AND 40),
  active            boolean     NOT NULL DEFAULT false,
  loaded_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX score_scales_active_idx ON score_scales (exam_id) WHERE active;

CREATE TABLE score_conversions (
  scale   text     NOT NULL REFERENCES score_scales (id),
  measure text     NOT NULL CHECK (measure IN ('verbal', 'quant')),
  tier    text     NOT NULL CHECK (tier IN ('easy', 'medium', 'hard')),
  raw     smallint NOT NULL CHECK (raw BETWEEN 0 AND 27),
  scaled  smallint NOT NULL CHECK (scaled BETWEEN 130 AND 170),
  PRIMARY KEY (scale, measure, tier, raw)
);

-- Перцентили ETS: доля сдававших ниже балла. Издание обновляется раз в год; на экране — его окно.
CREATE TABLE score_percentile_editions (
  id           text        PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  exam_id      text        NOT NULL REFERENCES exams (id),
  window_start date        NOT NULL,
  window_end   date        NOT NULL CHECK (window_end > window_start),
  source_url   text        NOT NULL CHECK (char_length(source_url) BETWEEN 1 AND 1000),
  active       boolean     NOT NULL DEFAULT false,
  loaded_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX score_percentile_editions_active_idx ON score_percentile_editions (exam_id) WHERE active;

CREATE TABLE score_percentiles (
  edition    text         NOT NULL REFERENCES score_percentile_editions (id),
  measure    text         NOT NULL CHECK (measure IN ('verbal', 'quant', 'essay')),
  score      numeric(4,1) NOT NULL CHECK (score BETWEEN 0 AND 170),
  -- NULL — пустая ячейка ETS, на экране «< 1».
  percentile smallint     CHECK (percentile BETWEEN 0 AND 100),
  PRIMARY KEY (edition, measure, score)
);

-- Раскладка формы, запомненная попыткой при создании: повторный импорт формы (исправили задание, переставили
-- вопросы) не меняет вторую секцию уже начатых попыток и не ломает её старт.
CREATE TABLE mock_attempt_items (
  attempt_id  uuid     NOT NULL,
  measure     text     NOT NULL CHECK (measure IN ('verbal', 'quant')),
  stage       text     NOT NULL CHECK (stage IN ('s1', 'easy', 'medium', 'hard')),
  position    smallint NOT NULL CHECK (position BETWEEN 0 AND 14),
  question_id uuid     NOT NULL REFERENCES questions (id),
  PRIMARY KEY (attempt_id, measure, stage, position),
  UNIQUE (attempt_id, question_id)
);

-- Попытка пробника. scope: full — все пять частей; essay, verbal, quant — одна часть или одна мера целиком.
-- Повтор формы («вопросы уже знакомы») считается по мерам из прежних попыток, а не хранится: человек мог пройти
-- раньше только Verbal этой формы, и тогда Quant для него новый.
CREATE TABLE mock_attempts (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  form_id            text        NOT NULL REFERENCES mock_forms (id),
  scope              text        NOT NULL CHECK (scope IN ('full', 'essay', 'verbal', 'quant')),
  scale              text        NOT NULL REFERENCES score_scales (id),
  percentile_edition text        NOT NULL REFERENCES score_percentile_editions (id),
  -- Тема эссе на момент создания: исправление темы в форме не подменяет задание уже начатой попытки.
  essay_claim        text        NOT NULL CHECK (char_length(essay_claim) BETWEEN 1 AND 2000),
  essay_instructions text        NOT NULL CHECK (char_length(essay_instructions) BETWEEN 1 AND 2000),
  started_at         timestamptz NOT NULL,
  finished_at        timestamptz,
  -- Брошена: человек начал другую попытку или закрыл эту, не пройдя части. Балла за меру без обеих секций нет.
  abandoned          boolean     NOT NULL DEFAULT false,
  -- Примерный балл, посчитанный при конце попытки, — для списка попыток (X1) и «Прогресса» без пересчёта.
  -- NULL — балла нет (docs/SCORING.md, §6) или он спрятан за «всё равно показать». Экран итога считает заново.
  verbal_point       smallint    CHECK (verbal_point BETWEEN 130 AND 170),
  verbal_low         smallint    CHECK (verbal_low BETWEEN 130 AND 170),
  verbal_high        smallint    CHECK (verbal_high BETWEEN 130 AND 170),
  quant_point        smallint    CHECK (quant_point BETWEEN 130 AND 170),
  quant_low          smallint    CHECK (quant_low BETWEEN 130 AND 170),
  quant_high         smallint    CHECK (quant_high BETWEEN 130 AND 170),
  CHECK ((verbal_point IS NULL) = (verbal_low IS NULL) AND (verbal_point IS NULL) = (verbal_high IS NULL)),
  CHECK ((quant_point IS NULL) = (quant_low IS NULL) AND (quant_point IS NULL) = (quant_high IS NULL)),
  CHECK (finished_at IS NOT NULL OR (verbal_point IS NULL AND quant_point IS NULL))
);
CREATE INDEX mock_attempts_user_idx ON mock_attempts (user_id, started_at DESC);
-- Одна незаконченная попытка на человека: вкладка «Экзамен» предлагает продолжить именно её.
CREATE UNIQUE INDEX mock_attempts_open_idx ON mock_attempts (user_id) WHERE finished_at IS NULL;

ALTER TABLE mock_attempt_items ADD FOREIGN KEY (attempt_id) REFERENCES mock_attempts (id) ON DELETE CASCADE;

-- Часть попытки. Таймер — по серверу: deadline = started_at + лимит; часы устройства не продлевают время.
-- stage второй секции меры — NULL, пока не закрыта первая (маршрут по числу верных, docs/SCORING.md, §1).
CREATE TABLE mock_parts (
  attempt_id         uuid        NOT NULL REFERENCES mock_attempts (id) ON DELETE CASCADE,
  part               text        NOT NULL CHECK (part IN ('essay', 'verbal1', 'verbal2', 'quant1', 'quant2')),
  position           smallint    NOT NULL CHECK (position BETWEEN 0 AND 4),
  stage              text        CHECK (stage IN ('s1', 'easy', 'medium', 'hard')),
  time_limit_seconds integer     NOT NULL CHECK (time_limit_seconds > 0),
  started_at         timestamptz,
  deadline           timestamptz,
  finished_at        timestamptz,
  timed_out          boolean     NOT NULL DEFAULT false,
  PRIMARY KEY (attempt_id, part),
  UNIQUE (attempt_id, position),
  CHECK ((started_at IS NULL) = (deadline IS NULL)),
  CHECK (finished_at IS NULL OR started_at IS NOT NULL)
);

-- Вопросы части — снимок формы на старте части: правка формы потом не меняет начатые и пройденные попытки.
CREATE TABLE mock_answers (
  attempt_id     uuid        NOT NULL,
  part           text        NOT NULL,
  position       smallint    NOT NULL CHECK (position BETWEEN 0 AND 14),
  question_id    uuid        NOT NULL REFERENCES questions (id),
  option_ids     text[]      NOT NULL DEFAULT '{}' CHECK (cardinality(option_ids) <= 10),
  numeric_answer jsonb,
  sentence_id    text,
  flagged        boolean     NOT NULL DEFAULT false,
  answered_at    timestamptz,
  elapsed_ms     integer     CHECK (elapsed_ms BETWEEN 0 AND 86400000),
  correct        boolean,
  PRIMARY KEY (attempt_id, part, position),
  UNIQUE (attempt_id, question_id),
  FOREIGN KEY (attempt_id, part) REFERENCES mock_parts (attempt_id, part) ON DELETE CASCADE
);
CREATE INDEX mock_answers_question_idx ON mock_answers (question_id);

-- Текст эссе — автосохранение во время части; оценка моделью — позже (решение Даши 07.12.2026, задача X8–X10).
CREATE TABLE mock_essays (
  attempt_id uuid        PRIMARY KEY REFERENCES mock_attempts (id) ON DELETE CASCADE,
  body       text        NOT NULL CHECK (char_length(body) <= 20000),
  saved_at   timestamptz NOT NULL
);

INSERT INTO score_scales (id, exam_id, source, half_width_verbal, half_width_quant, active) VALUES
  ('pp1-community', 'gre',
   'Неофициальная таблица сообщества GregMat для POWERPREP 1 (docs/SCORING.md, §2): https://docs.google.com/spreadsheets/d/1JZkqMMp-WB6O8LG7665aCiOT2CX_wQK16jeZzxKVruE/edit',
   8, 7, true);

INSERT INTO score_percentile_editions (id, exam_id, window_start, window_end, source_url, active) VALUES
  ('ets-2026-27', 'gre', '2022-07-01', '2025-06-30', 'https://www.ets.org/pdfs/gre/gre-guide-table-1a.pdf', true);

INSERT INTO score_conversions (scale, measure, tier, raw, scaled) VALUES
  ('pp1-community', 'quant', 'easy', 0, 130),
  ('pp1-community', 'quant', 'easy', 1, 130),
  ('pp1-community', 'quant', 'easy', 2, 130),
  ('pp1-community', 'verbal', 'easy', 0, 130),
  ('pp1-community', 'verbal', 'easy', 1, 130),
  ('pp1-community', 'verbal', 'easy', 2, 130),
  ('pp1-community', 'quant', 'easy', 3, 131),
  ('pp1-community', 'verbal', 'easy', 3, 131),
  ('pp1-community', 'quant', 'easy', 4, 134),
  ('pp1-community', 'quant', 'medium', 4, 136),
  ('pp1-community', 'verbal', 'easy', 4, 134),
  ('pp1-community', 'quant', 'easy', 5, 136),
  ('pp1-community', 'quant', 'medium', 5, 138),
  ('pp1-community', 'verbal', 'easy', 5, 136),
  ('pp1-community', 'verbal', 'medium', 5, 141),
  ('pp1-community', 'quant', 'easy', 6, 138),
  ('pp1-community', 'quant', 'medium', 6, 140),
  ('pp1-community', 'verbal', 'easy', 6, 138),
  ('pp1-community', 'verbal', 'medium', 6, 143),
  ('pp1-community', 'quant', 'easy', 7, 139),
  ('pp1-community', 'quant', 'medium', 7, 141),
  ('pp1-community', 'verbal', 'easy', 7, 140),
  ('pp1-community', 'verbal', 'medium', 7, 144),
  ('pp1-community', 'quant', 'easy', 8, 141),
  ('pp1-community', 'quant', 'medium', 8, 143),
  ('pp1-community', 'quant', 'hard', 8, 146),
  ('pp1-community', 'verbal', 'easy', 8, 142),
  ('pp1-community', 'verbal', 'medium', 8, 146),
  ('pp1-community', 'quant', 'easy', 9, 142),
  ('pp1-community', 'quant', 'medium', 9, 144),
  ('pp1-community', 'quant', 'hard', 9, 147),
  ('pp1-community', 'verbal', 'easy', 9, 143),
  ('pp1-community', 'verbal', 'medium', 9, 147),
  ('pp1-community', 'verbal', 'hard', 9, 149),
  ('pp1-community', 'quant', 'easy', 10, 143),
  ('pp1-community', 'quant', 'medium', 10, 145),
  ('pp1-community', 'quant', 'hard', 10, 148),
  ('pp1-community', 'verbal', 'easy', 10, 145),
  ('pp1-community', 'verbal', 'medium', 10, 149),
  ('pp1-community', 'verbal', 'hard', 10, 150),
  ('pp1-community', 'quant', 'easy', 11, 144),
  ('pp1-community', 'quant', 'medium', 11, 146),
  ('pp1-community', 'quant', 'hard', 11, 149),
  ('pp1-community', 'verbal', 'easy', 11, 146),
  ('pp1-community', 'verbal', 'medium', 11, 150),
  ('pp1-community', 'verbal', 'hard', 11, 152),
  ('pp1-community', 'quant', 'easy', 12, 145),
  ('pp1-community', 'quant', 'medium', 12, 147),
  ('pp1-community', 'quant', 'hard', 12, 150),
  ('pp1-community', 'verbal', 'easy', 12, 147),
  ('pp1-community', 'verbal', 'medium', 12, 151),
  ('pp1-community', 'verbal', 'hard', 12, 153),
  ('pp1-community', 'quant', 'easy', 13, 146),
  ('pp1-community', 'quant', 'medium', 13, 148),
  ('pp1-community', 'quant', 'hard', 13, 151),
  ('pp1-community', 'verbal', 'easy', 13, 148),
  ('pp1-community', 'verbal', 'medium', 13, 153),
  ('pp1-community', 'verbal', 'hard', 13, 154),
  ('pp1-community', 'quant', 'easy', 14, 147),
  ('pp1-community', 'quant', 'medium', 14, 149),
  ('pp1-community', 'quant', 'hard', 14, 152),
  ('pp1-community', 'verbal', 'easy', 14, 150),
  ('pp1-community', 'verbal', 'medium', 14, 153),
  ('pp1-community', 'verbal', 'hard', 14, 155),
  ('pp1-community', 'quant', 'easy', 15, 148),
  ('pp1-community', 'quant', 'medium', 15, 150),
  ('pp1-community', 'quant', 'hard', 15, 153),
  ('pp1-community', 'verbal', 'easy', 15, 151),
  ('pp1-community', 'verbal', 'medium', 15, 154),
  ('pp1-community', 'verbal', 'hard', 15, 156),
  ('pp1-community', 'quant', 'easy', 16, 149),
  ('pp1-community', 'quant', 'medium', 16, 151),
  ('pp1-community', 'quant', 'hard', 16, 154),
  ('pp1-community', 'verbal', 'easy', 16, 152),
  ('pp1-community', 'verbal', 'medium', 16, 155),
  ('pp1-community', 'verbal', 'hard', 16, 157),
  ('pp1-community', 'quant', 'easy', 17, 150),
  ('pp1-community', 'quant', 'medium', 17, 152),
  ('pp1-community', 'quant', 'hard', 17, 155),
  ('pp1-community', 'verbal', 'easy', 17, 153),
  ('pp1-community', 'verbal', 'medium', 17, 156),
  ('pp1-community', 'verbal', 'hard', 17, 158),
  ('pp1-community', 'quant', 'easy', 18, 151),
  ('pp1-community', 'quant', 'medium', 18, 153),
  ('pp1-community', 'quant', 'hard', 18, 156),
  ('pp1-community', 'verbal', 'easy', 18, 154),
  ('pp1-community', 'verbal', 'medium', 18, 157),
  ('pp1-community', 'verbal', 'hard', 18, 160),
  ('pp1-community', 'quant', 'medium', 19, 154),
  ('pp1-community', 'quant', 'hard', 19, 157),
  ('pp1-community', 'verbal', 'easy', 19, 155),
  ('pp1-community', 'verbal', 'medium', 19, 159),
  ('pp1-community', 'verbal', 'hard', 19, 161),
  ('pp1-community', 'quant', 'medium', 20, 156),
  ('pp1-community', 'quant', 'hard', 20, 158),
  ('pp1-community', 'verbal', 'medium', 20, 160),
  ('pp1-community', 'verbal', 'hard', 20, 162),
  ('pp1-community', 'quant', 'medium', 21, 157),
  ('pp1-community', 'quant', 'hard', 21, 160),
  ('pp1-community', 'verbal', 'medium', 21, 161),
  ('pp1-community', 'verbal', 'hard', 21, 163),
  ('pp1-community', 'quant', 'medium', 22, 158),
  ('pp1-community', 'quant', 'hard', 22, 161),
  ('pp1-community', 'verbal', 'medium', 22, 162),
  ('pp1-community', 'verbal', 'hard', 22, 165),
  ('pp1-community', 'quant', 'hard', 23, 162),
  ('pp1-community', 'verbal', 'medium', 23, 164),
  ('pp1-community', 'verbal', 'hard', 23, 166),
  ('pp1-community', 'quant', 'hard', 24, 164),
  ('pp1-community', 'verbal', 'hard', 24, 168),
  ('pp1-community', 'quant', 'hard', 25, 166),
  ('pp1-community', 'verbal', 'hard', 25, 169),
  ('pp1-community', 'quant', 'hard', 26, 168),
  ('pp1-community', 'verbal', 'hard', 26, 170),
  ('pp1-community', 'quant', 'hard', 27, 170),
  ('pp1-community', 'verbal', 'hard', 27, 170);

INSERT INTO score_percentiles (edition, measure, score, percentile) VALUES
  ('ets-2026-27', 'verbal', 170, 99),
  ('ets-2026-27', 'quant', 170, 89),
  ('ets-2026-27', 'verbal', 156, 68),
  ('ets-2026-27', 'quant', 156, 39),
  ('ets-2026-27', 'verbal', 142, 14),
  ('ets-2026-27', 'quant', 142, 7),
  ('ets-2026-27', 'verbal', 169, 99),
  ('ets-2026-27', 'quant', 169, 85),
  ('ets-2026-27', 'verbal', 155, 64),
  ('ets-2026-27', 'quant', 155, 37),
  ('ets-2026-27', 'verbal', 141, 11),
  ('ets-2026-27', 'quant', 141, 6),
  ('ets-2026-27', 'verbal', 168, 98),
  ('ets-2026-27', 'quant', 168, 80),
  ('ets-2026-27', 'verbal', 154, 59),
  ('ets-2026-27', 'quant', 154, 34),
  ('ets-2026-27', 'verbal', 140, 10),
  ('ets-2026-27', 'quant', 140, 5),
  ('ets-2026-27', 'verbal', 167, 97),
  ('ets-2026-27', 'quant', 167, 75),
  ('ets-2026-27', 'verbal', 153, 54),
  ('ets-2026-27', 'quant', 153, 31),
  ('ets-2026-27', 'verbal', 139, 8),
  ('ets-2026-27', 'quant', 139, 4),
  ('ets-2026-27', 'verbal', 166, 96),
  ('ets-2026-27', 'quant', 166, 72),
  ('ets-2026-27', 'verbal', 152, 48),
  ('ets-2026-27', 'quant', 152, 29),
  ('ets-2026-27', 'verbal', 138, 6),
  ('ets-2026-27', 'quant', 138, 3),
  ('ets-2026-27', 'verbal', 165, 95),
  ('ets-2026-27', 'quant', 165, 67),
  ('ets-2026-27', 'verbal', 151, 43),
  ('ets-2026-27', 'quant', 151, 26),
  ('ets-2026-27', 'verbal', 137, 5),
  ('ets-2026-27', 'quant', 137, 2),
  ('ets-2026-27', 'verbal', 164, 93),
  ('ets-2026-27', 'quant', 164, 63),
  ('ets-2026-27', 'verbal', 150, 39),
  ('ets-2026-27', 'quant', 150, 23),
  ('ets-2026-27', 'verbal', 136, 4),
  ('ets-2026-27', 'quant', 136, 2),
  ('ets-2026-27', 'verbal', 163, 90),
  ('ets-2026-27', 'quant', 163, 60),
  ('ets-2026-27', 'verbal', 149, 34),
  ('ets-2026-27', 'quant', 149, 21),
  ('ets-2026-27', 'verbal', 135, 3),
  ('ets-2026-27', 'quant', 135, 1),
  ('ets-2026-27', 'verbal', 162, 88),
  ('ets-2026-27', 'quant', 162, 57),
  ('ets-2026-27', 'verbal', 148, 30),
  ('ets-2026-27', 'quant', 148, 19),
  ('ets-2026-27', 'verbal', 134, 2),
  ('ets-2026-27', 'quant', 134, 1),
  ('ets-2026-27', 'verbal', 161, 85),
  ('ets-2026-27', 'quant', 161, 53),
  ('ets-2026-27', 'verbal', 147, 27),
  ('ets-2026-27', 'quant', 147, 16),
  ('ets-2026-27', 'verbal', 133, 2),
  ('ets-2026-27', 'quant', 133, 1),
  ('ets-2026-27', 'verbal', 160, 82),
  ('ets-2026-27', 'quant', 160, 50),
  ('ets-2026-27', 'verbal', 146, 24),
  ('ets-2026-27', 'quant', 146, 14),
  ('ets-2026-27', 'verbal', 132, 1),
  ('ets-2026-27', 'quant', 132, NULL),
  ('ets-2026-27', 'verbal', 159, 79),
  ('ets-2026-27', 'quant', 159, 47),
  ('ets-2026-27', 'verbal', 145, 21),
  ('ets-2026-27', 'quant', 145, 12),
  ('ets-2026-27', 'verbal', 131, 1),
  ('ets-2026-27', 'quant', 131, NULL),
  ('ets-2026-27', 'verbal', 158, 76),
  ('ets-2026-27', 'quant', 158, 45),
  ('ets-2026-27', 'verbal', 144, 18),
  ('ets-2026-27', 'quant', 144, 10),
  ('ets-2026-27', 'verbal', 130, NULL),
  ('ets-2026-27', 'quant', 130, NULL),
  ('ets-2026-27', 'verbal', 157, 72),
  ('ets-2026-27', 'quant', 157, 42),
  ('ets-2026-27', 'verbal', 143, 16),
  ('ets-2026-27', 'quant', 143, 9),
  ('ets-2026-27', 'essay', 6.0, 99),
  ('ets-2026-27', 'essay', 5.5, 98),
  ('ets-2026-27', 'essay', 5.0, 93),
  ('ets-2026-27', 'essay', 4.5, 85),
  ('ets-2026-27', 'essay', 4.0, 63),
  ('ets-2026-27', 'essay', 3.5, 40),
  ('ets-2026-27', 'essay', 3.0, 16),
  ('ets-2026-27', 'essay', 2.5, 7),
  ('ets-2026-27', 'essay', 2.0, 3),
  ('ets-2026-27', 'essay', 1.5, 1),
  ('ets-2026-27', 'essay', 1.0, 1);

-- +goose Down
-- Без столбца usage задания пробника молча попали бы в тренировки.
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM questions WHERE usage = 'mock') THEN
    RAISE EXCEPTION 'mock exams rollback: mock questions would leak into trainings; retire or delete them first';
  END IF;
END $$;
-- +goose StatementEnd
DROP TABLE mock_essays;
DROP TABLE mock_answers;
DROP TABLE mock_parts;
DROP TABLE mock_attempt_items;
DROP TABLE mock_attempts;
DROP TABLE score_percentiles;
DROP TABLE score_percentile_editions;
DROP TABLE score_conversions;
DROP TABLE score_scales;
DROP TABLE mock_form_items;
DROP TABLE mock_forms;
DROP INDEX questions_approved_idx;
CREATE INDEX questions_approved_idx ON questions (question_type, topic_id) WHERE status = 'approved';
ALTER TABLE questions DROP COLUMN usage;
