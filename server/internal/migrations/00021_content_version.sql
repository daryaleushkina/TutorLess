-- Номер версии контента для кэша конструктора (ревью s2, скорость п. 6; решение Даши 11.12.2026). Конструктор на
-- каждом открытии пересчитывал все одобренные задания экзамена (Seq Scan questions, 771 страница на синтетике). Теперь
-- сервер держит этот счёт в памяти, пока номер не сменился: любой оператор над заданиями или темами — импорт, снятие с
-- показа, seed-dev, правка руками — меняет номер в той же транзакции, поэтому кэш не бывает старше базы. Задания
-- пишутся редко (импорт пакета), так что строка номера не становится узким местом.

-- +goose Up
-- Сначала дождаться идущего импорта (замок содержимого questionset.contentLockKey, 0x7475746f72), затем темы раньше
-- заданий — в том же порядке, в каком их пишет импорт: триггеры ниже не встанут поперёк импорта.
SELECT pg_advisory_xact_lock(500186771314);
LOCK TABLE topics, questions IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE content_version (
  id      boolean PRIMARY KEY DEFAULT true CHECK (id),
  version bigint  NOT NULL
);
INSERT INTO content_version (id, version) VALUES (true, 1);

-- +goose StatementBegin
CREATE FUNCTION bump_content_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE content_version SET version = version + 1;
  RETURN NULL;
END $$;
-- +goose StatementEnd

CREATE TRIGGER questions_content_version AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON questions
  FOR EACH STATEMENT EXECUTE FUNCTION bump_content_version();
CREATE TRIGGER topics_content_version AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON topics
  FOR EACH STATEMENT EXECUTE FUNCTION bump_content_version();

-- +goose Down
DROP TRIGGER topics_content_version ON topics;
DROP TRIGGER questions_content_version ON questions;
DROP FUNCTION bump_content_version();
DROP TABLE content_version;
