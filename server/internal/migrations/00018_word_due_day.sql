-- «Учить слова»: срок повторения — местный день человека, а не момент (ревью 10.12.2026, s2b п. 22 и 24).
--
-- Было: due_at — точное время прошлого занятия плюс N суток, «на сегодня» — due_at <= now. Кто вчера закончил в 09:07,
-- сегодня в 09:00 видел «0 слов на сегодня». Стало: due_on — дата в зоне человека, сутки начинаются в 04:00 по его
-- часам (как в Anki); «на сегодня» — due_on <= местный сегодняшний день. Зону занятие запоминает при старте
-- (word_sessions.time_zone), оценки в конце считаются по ней.
--
-- Расширение без поломки старого кода (он работает между миграцией и перезапуском и после отката):
-- - due_at остаётся: новый код пишет в него полночь UTC даты срока, поэтому старый код, читающий due_at <= now, после
--   отката ведёт себя почти так же (срок с полуночи UTC, а не с 04:00 по местным часам);
-- - старый код пишет только due_at — триггер ставит due_on по дате UTC этого момента. У записей нового кода дата UTC
--   due_at и есть due_on, поэтому триггер их не искажает;
-- - старый индекс по due_at остаётся для старого кода. Столбец due_at, триггер и индекс уходят следующей выкладкой.

-- +goose Up
ALTER TABLE user_words ADD COLUMN due_on date;
UPDATE user_words SET due_on = (due_at AT TIME ZONE 'UTC')::date WHERE due_at IS NOT NULL;

-- +goose StatementBegin
CREATE FUNCTION user_words_sync_due_on() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Новый код пишет due_on сам; триггер нужен только записям старого кода, который знает один due_at.
  IF NEW.due_at IS NULL THEN
    NEW.due_on := NULL;
  ELSIF TG_OP = 'INSERT' AND NEW.due_on IS NULL THEN
    NEW.due_on := (NEW.due_at AT TIME ZONE 'UTC')::date;
  ELSIF TG_OP = 'UPDATE' AND NEW.due_at IS DISTINCT FROM OLD.due_at AND NEW.due_on IS NOT DISTINCT FROM OLD.due_on THEN
    NEW.due_on := (NEW.due_at AT TIME ZONE 'UTC')::date;
  END IF;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER user_words_sync_due_on BEFORE INSERT OR UPDATE ON user_words
FOR EACH ROW EXECUTE FUNCTION user_words_sync_due_on();

-- У оценённого слова срок есть, у нового — нет (как due_at в CHECK таблицы).
ALTER TABLE user_words ADD CONSTRAINT user_words_due_on_check CHECK ((state = 'new') = (due_on IS NULL));

-- «Знакомые на сегодня» и их счётчик — по местному дню; word_id в индексе — счётчик «на сегодня» читается без строк.
CREATE INDEX user_words_due_on_idx ON user_words (user_id, exam_id, due_on) INCLUDE (word_id) WHERE state <> 'new';
-- Слова, начатые человеком или убранные «Уже знаю»: «новые слова» — это словарь без них (ревью s2b п. 24).
CREATE INDEX user_words_started_idx ON user_words (user_id, exam_id, word_id) WHERE state <> 'new' OR known_at IS NOT NULL;
-- Карточка слова — всегда массив значений (так пишет импорт): условие индекса ниже и все запросы словаря берут
-- jsonb_array_length, и не-массив ронял бы их на чтении, а теперь не запишется.
ALTER TABLE words ADD CONSTRAINT words_senses_array CHECK (jsonb_typeof(senses) = 'array');
-- Словарь занятий: одобренные слова с карточкой по рейтингу — условие проверяется при записи, а не на каждой строке
-- при чтении.
CREATE INDEX words_card_rank_idx ON words (exam_id, rank, id) WHERE status = 'approved' AND jsonb_array_length(senses) > 0;
-- Индекс читается без строк только при свежей карте видимости: строки слов меняются каждым концом занятия.
ALTER TABLE user_words SET (autovacuum_vacuum_scale_factor = 0.02);

-- Зона, в которой человек начал занятие: по ней считаются дни FSRS и срок слов в конце. Старый код зону не пишет —
-- UTC, как и у клиента, который зону не прислал.
ALTER TABLE word_sessions ADD COLUMN time_zone text NOT NULL DEFAULT 'UTC'
  CHECK (char_length(time_zone) BETWEEN 1 AND 100);
-- Номер формата снимка (words, steps): сервер читает снимок терпимо к новым полям, а несовместимую правку формата
-- отмечает новым номером — старый сервер после отката честно не прочтёт такое занятие, а не исказит его (s2b п. 23).
ALTER TABLE word_sessions ADD COLUMN format smallint NOT NULL DEFAULT 1 CHECK (format >= 1);
-- Итог занятия запоминается при первом конце: повтор конца отдаёт его, не читая снимок. Снимок (words, steps, ~9,5 КБ)
-- законченного занятия нужен только этому повтору и устройству, которое ещё не узнало о конце, поэтому через 90 дней
-- уборщик его стирает — иначе при целевой активности это гигабайты в год (ревью s2b п. 27). Ответы остаются: по ним
-- считаются минуты занятий в статистике.
ALTER TABLE word_sessions ADD COLUMN summary jsonb CHECK (summary IS NULL OR jsonb_typeof(summary) = 'object');
ALTER TABLE word_sessions ALTER COLUMN words DROP NOT NULL, ALTER COLUMN steps DROP NOT NULL;
ALTER TABLE word_sessions ADD CONSTRAINT word_sessions_snapshot_check
  CHECK ((words IS NULL) = (steps IS NULL) AND (words IS NOT NULL OR (finished_at IS NOT NULL AND summary IS NOT NULL)));
-- Уборщику — только законченные занятия со снимком: индекс худеет по мере уборки.
CREATE INDEX word_sessions_trim_idx ON word_sessions (finished_at) WHERE words IS NOT NULL AND finished_at IS NOT NULL;

-- +goose Down
-- Стёртые снимки не вернуть: такие занятия уходят (ответы — с ними), остальным возвращается прежний NOT NULL.
DELETE FROM word_sessions WHERE words IS NULL;
DROP INDEX word_sessions_trim_idx;
ALTER TABLE word_sessions DROP CONSTRAINT word_sessions_snapshot_check;
ALTER TABLE word_sessions ALTER COLUMN words SET NOT NULL, ALTER COLUMN steps SET NOT NULL;
ALTER TABLE word_sessions DROP COLUMN summary;
ALTER TABLE word_sessions DROP COLUMN format;
ALTER TABLE word_sessions DROP COLUMN time_zone;
ALTER TABLE user_words RESET (autovacuum_vacuum_scale_factor);
DROP INDEX words_card_rank_idx;
ALTER TABLE words DROP CONSTRAINT words_senses_array;
DROP INDEX user_words_started_idx;
DROP INDEX user_words_due_on_idx;
ALTER TABLE user_words DROP CONSTRAINT user_words_due_on_check;
DROP TRIGGER user_words_sync_due_on ON user_words;
DROP FUNCTION user_words_sync_due_on();
ALTER TABLE user_words DROP COLUMN due_on;
