-- Уборка переходного прежних сборок (#119) — «вторая выкладка» миграций 00018, 00025, 00027 и реестра замков dblock.
-- Сборка, которой оно было нужно (71fab628 и раньше), сошла с боя: после неё в бою были b717268e и ba4fbe9b, и обе эти
-- объекты не читают и не пишут (запросы перечисляют столбцы, попытка пробника хранит id версии раскладки). Откат сервера
-- ниже b717268e после этой миграции не поднимется — docs/HANDOFF.md, «Грабли».
-- Удаление столбца в Postgres — правка каталога без перезаписи таблицы; блокировку DDL ждёт не дольше lock_timeout
-- запуска миграций (migrations.Configure).

-- +goose Up
-- Все блокировки — сразу, в том режиме, который понадобится, и без ожидания. Удаление по одному брало бы их по ходу
-- (и повышало бы режим): живой сервер, трогающий те же таблицы в другом порядке (старт пробника: questions →
-- mock_attempts, его правка — наоборот; слова и слова ученика), встал бы с миграцией во взаимную блокировку, и Postgres
-- мог бы прервать запрос человека. Удаление триггеров — и триггеров внешних ключей при DROP TABLE — берёт ACCESS
-- EXCLUSIVE у questions и mock_attempts; удаление столбцов и представления — тоже. Занято хоть что-то — сразу отказ
-- 55P03, миграция откатывается и повторяется через паузу (migrations.Up), никто не ждёт за ней в очереди. Сама уборка —
-- правки каталога, блокировки держатся миллисекунды.
LOCK TABLE questions, mock_attempts, mock_attempt_items, user_words, learnable_words, words IN ACCESS EXCLUSIVE MODE NOWAIT;

-- Раскладка пробника — неизменяемые версии (00027): копии раскладки в попытках и триггер, ставивший версию попытке без
-- layout_id, нужны были только прежней сборке.
-- Копии читала только прежняя сборка, нынешняя берёт раскладку из версии (согласие Даши 15.12.2026).
-- squawk-ignore ban-drop-table
DROP TABLE mock_attempt_items;
DROP TRIGGER mock_attempts_layout_default ON mock_attempts;
-- Функция триггера для попыток прежней сборки без layout_id (согласие Даши 15.12.2026).
-- squawk-ignore ban-drop-function
DROP FUNCTION mock_attempt_layout_default();

-- Срок слова — только местный день due_on (00018, 00028).
-- Столбец due_at писала только прежняя сборка (согласие Даши 15.12.2026).
-- squawk-ignore ban-drop-column
ALTER TABLE user_words DROP COLUMN due_at;

-- Озвучка слова — в word_audio (00011). learnable_words (00025) — SELECT w.*, а Postgres фиксирует столбцы
-- представления при создании: пересоздаётся вокруг удаления audio_key.
-- Представление тут же создаётся заново в той же транзакции (согласие Даши 15.12.2026).
-- squawk-ignore ban-drop-view
DROP VIEW learnable_words;
-- Столбец audio_key читала только прежняя сборка (согласие Даши 15.12.2026).
-- squawk-ignore ban-drop-column
ALTER TABLE words DROP COLUMN audio_key;
CREATE VIEW learnable_words AS
SELECT w.* FROM words w WHERE w.status = 'approved' AND jsonb_array_length(w.senses) > 0;

-- +goose Down
DROP VIEW learnable_words;
ALTER TABLE words ADD COLUMN audio_key text CHECK (char_length(audio_key) BETWEEN 1 AND 512);
CREATE VIEW learnable_words AS
SELECT w.* FROM words w WHERE w.status = 'approved' AND jsonb_array_length(w.senses) > 0;

-- Сборка 00028 срок due_at не читает; столбец возвращается со сроком из due_on, как его заполняет откат 00028.
ALTER TABLE user_words ADD COLUMN due_at timestamptz;
UPDATE user_words SET due_at = due_on::timestamp AT TIME ZONE 'UTC' WHERE due_on IS NOT NULL;

CREATE TABLE mock_attempt_items (
  attempt_id  uuid     NOT NULL REFERENCES mock_attempts (id) ON DELETE CASCADE,
  measure     text     NOT NULL CHECK (measure IN ('verbal', 'quant')),
  stage       text     NOT NULL CHECK (stage IN ('s1', 'easy', 'medium', 'hard')),
  position    smallint NOT NULL CHECK (position BETWEEN 0 AND 14),
  question_id uuid     NOT NULL REFERENCES questions (id),
  PRIMARY KEY (attempt_id, measure, stage, position),
  UNIQUE (attempt_id, question_id)
);
-- Прежняя сборка читает раскладку попытки из копий — вернуть их из версий.
INSERT INTO mock_attempt_items (attempt_id, measure, stage, position, question_id)
SELECT a.id, i.measure, i.stage, i.position, i.question_id
FROM mock_attempts a JOIN mock_layout_items i ON i.layout_id = a.layout_id;
-- +goose StatementBegin
CREATE FUNCTION mock_attempt_layout_default() RETURNS trigger LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF NEW.layout_id IS NULL THEN
    SELECT f.layout_id INTO NEW.layout_id FROM mock_forms f WHERE f.id = NEW.form_id;
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER mock_attempts_layout_default BEFORE INSERT ON mock_attempts
  FOR EACH ROW EXECUTE FUNCTION mock_attempt_layout_default();
