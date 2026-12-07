-- «Учить слова» (решения Даши 07.12.2026): состояние слова у человека для расписания FSRS, занятия и ответы.
-- Только новые таблицы: старый сервер их не видит, поэтому миграция применяется до выкладки без простоя.

-- +goose Up
-- Слово у человека. Строка появляется по кнопке «Учить» (queued_at) или когда слово впервые попало в занятие
-- (introduced_at); state = 'new' — расписания ещё нет. known_at — «Уже знаю» на знакомстве (решение Даши 07.12.2026):
-- слово убрано из изучения без проверки, «Учить» его возвращает. После первой оценки — память FSRS: стабильность (дни),
-- сложность 1–10, срок, счётчики. exam_id — экзамен слова, для индексов «на сегодня» без соединения со словарём.
CREATE TABLE user_words (
  user_id        uuid             NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  word_id        uuid             NOT NULL REFERENCES words (id),
  exam_id        text             NOT NULL REFERENCES exams (id),
  state          text             NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'learning', 'review', 'relearning')),
  stability      double precision CHECK (stability > 0),
  difficulty     double precision CHECK (difficulty BETWEEN 1 AND 10),
  due_at         timestamptz,
  reps           integer          NOT NULL DEFAULT 0 CHECK (reps >= 0),
  lapses         integer          NOT NULL DEFAULT 0 CHECK (lapses >= 0),
  last_review_at timestamptz,
  queued_at      timestamptz,
  introduced_at  timestamptz,
  known_at       timestamptz,
  PRIMARY KEY (user_id, word_id),
  -- «Уже знаю» — только у нового слова и не в очереди: «Учить» снимает отметку, отметка снимает очередь.
  CHECK (known_at IS NULL OR (state = 'new' AND queued_at IS NULL)),
  -- У нового слова памяти нет, у оценённого она полная: половинчатое состояние FSRS не прочитает.
  CHECK (
    (state = 'new' AND stability IS NULL AND difficulty IS NULL AND due_at IS NULL AND last_review_at IS NULL AND reps = 0 AND lapses = 0)
    OR (state <> 'new' AND stability IS NOT NULL AND difficulty IS NOT NULL AND due_at IS NOT NULL AND last_review_at IS NOT NULL AND reps > 0)
  )
);
-- «Знакомые на сегодня»: срок наступил, раньше срок — раньше в занятии.
CREATE INDEX user_words_due_idx ON user_words (user_id, exam_id, due_at) WHERE state <> 'new';
-- «Учить» с карточки: добавленные слова идут первыми среди новых, по времени добавления.
CREATE INDEX user_words_queued_idx ON user_words (user_id, exam_id, queued_at) WHERE state = 'new' AND queued_at IS NOT NULL;

-- Занятие словами — целиком, как тренировка: снимок карточек и шаги с ключами, чтобы начатое дожило без сети и
-- не менялось от правки словаря. Состав и проверку задаёт сервер (internal/wordlearn).
CREATE TABLE word_sessions (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  exam_id     text        NOT NULL REFERENCES exams (id),
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz CHECK (finished_at >= started_at),
  words       jsonb       NOT NULL CHECK (jsonb_typeof(words) = 'array' AND jsonb_array_length(words) BETWEEN 1 AND 10),
  steps       jsonb       NOT NULL CHECK (jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) BETWEEN 1 AND 50)
);
-- Календарь и неделя главной читают занятия человека по экзамену.
CREATE INDEX word_sessions_user_exam_started_idx ON word_sessions (user_id, exam_id, started_at DESC);

-- Попытка ответа на шаг. Ошибка возвращает шаг в конец занятия — это следующая попытка того же шага. Верность
-- ставит сервер: correct — засчитано, almost — «почти верно» (одна опечатка), hinted — с подсказкой буквы.
CREATE TABLE word_session_answers (
  session_id  uuid        NOT NULL REFERENCES word_sessions (id) ON DELETE CASCADE,
  position    smallint    NOT NULL CHECK (position BETWEEN 0 AND 49),
  attempt     smallint    NOT NULL CHECK (attempt BETWEEN 1 AND 100),
  value       text        NOT NULL CHECK (char_length(value) <= 512),
  correct     boolean     NOT NULL,
  almost      boolean     NOT NULL DEFAULT false,
  hinted      boolean     NOT NULL DEFAULT false,
  answered_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, position, attempt),
  CHECK (NOT (correct AND almost))
);

-- Отметки «Уже знаю» занятия: другое устройство, продолжившее занятие, пропускает шаги этих слов, а итог пишет
-- «уже знали». Отметка у человека (user_words.known_at) ставится в той же транзакции.
CREATE TABLE word_session_known (
  session_id uuid        NOT NULL REFERENCES word_sessions (id) ON DELETE CASCADE,
  word_id    uuid        NOT NULL REFERENCES words (id),
  marked_at  timestamptz NOT NULL,
  PRIMARY KEY (session_id, word_id)
);

-- +goose Down
DROP TABLE word_session_known;
DROP TABLE word_session_answers;
DROP TABLE word_sessions;
DROP TABLE user_words;
