-- Задания экзамена со слов сдававших: внутренняя справочная таблица, ученикам не показывается (решение Даши
-- 07.12.2026). Это чужие тексты (ETS), поэтому их нет ни в API, ни в тренировках: по ним изучают темы и форму и
-- пишут свои задания по аналогии (AGENTS.md, «Контент заданий»). Собирает и склеивает повторы приватный
-- репозиторий контента (recalls/), сюда весь набор экзамена приходит командой import-recalls.

-- +goose Up
CREATE TABLE exam_recalls (
  -- Ключ сборщика: одно и то же задание при повторном сборе получает тот же ключ. Уникален внутри экзамена.
  id           text        NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  exam_id      text        NOT NULL,
  section      text        NOT NULL,
  -- Тип задания экзамена: text_completion, quantitative_comparison, email, listen_repeat…
  task_type    text        NOT NULL CHECK (task_type ~ '^[a-z][a-z0-9_]{0,63}$'),
  -- reported — вспомнили после настоящего экзамена; official — пример ETS; prep — прогноз или пробник школы.
  origin       text        NOT NULL CHECK (origin IN ('reported', 'official', 'prep')),
  seen_on_exam boolean     NOT NULL GENERATED ALWAYS AS (origin = 'reported') STORED,
  -- full — условие целиком; partial — часть условия или слова; topic — только тема.
  completeness text        NOT NULL CHECK (completeness IN ('full', 'partial', 'topic')),
  topic_ru     text        CHECK (char_length(topic_ru) BETWEEN 1 AND 300),
  -- Задание как в источнике (условие, варианты, текст, перевод); форма зависит от типа.
  body         jsonb       NOT NULL CHECK (jsonb_typeof(body) = 'object' AND octet_length(body::text) <= 262144),
  -- Ответ, как его дал источник, — без проверки и без гарантии.
  answer_source text       CHECK (char_length(answer_source) BETWEEN 1 AND 1000),
  -- Даты экзаменов, на которых задание вспоминали; пусто, если источник даты не назвал.
  exam_dates   date[]      NOT NULL DEFAULT '{}' CHECK (cardinality(exam_dates) <= 500 AND (cardinality(exam_dates) = 0 OR array_ndims(exam_dates) = 1)),
  -- Сколько раз задание вспоминали (страниц и дат вместе) — мера уверенности, а не гарантия.
  reports      integer     NOT NULL CHECK (reports BETWEEN 1 AND 100000),
  -- Откуда: [{"url", "name", "region", "lang", "posted"}].
  sources      jsonb       NOT NULL CHECK (jsonb_typeof(sources) = 'array' AND jsonb_array_length(sources) BETWEEN 1 AND 500),
  note         text        CHECK (char_length(note) BETWEEN 1 AND 4000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  -- Ключ — пара (экзамен, id): импорт одного экзамена не задевает строки другого, даже если id экзаменов
  -- вложены друг в друга (toefl и toefl-essentials). Префикс экзамена в id — для чтения глазами.
  PRIMARY KEY (exam_id, id),
  FOREIGN KEY (exam_id, section) REFERENCES exam_sections (exam_id, section),
  CHECK (starts_with(id, exam_id || '-'))
);
CREATE INDEX exam_recalls_type_idx ON exam_recalls (exam_id, section, task_type);
COMMENT ON TABLE exam_recalls IS 'Задания со слов сдававших. Внутренняя справка: ученикам не показывать.';
COMMENT ON COLUMN exam_recalls.seen_on_exam IS 'Кажется, было на настоящем экзамене — со слов сдававших, без гарантий.';

-- +goose Down
DROP TABLE exam_recalls;
