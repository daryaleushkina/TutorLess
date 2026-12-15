-- Уборка переходного после ревью s2b — «вторая выкладка» (миграции 00018, 00019). Старый код, который писал только
-- due_at, меняя текст эссе без версии и числа слов, сошёл с боя несколько выкладок назад: s2b в бою с 11.12.2026, после
-- него выкладки 14 и 15.12.
-- - Триггер user_words_sync_due_on и индекс user_words_due_idx: срок — только местный день due_on. CHECK полной памяти
--   FSRS больше не требует due_at (срок держит user_words_due_on_check): эта сборка due_at не пишет.
-- - essays_old_code_write, mock_essays_old_code_write: версию текста новый код поднимает сам при каждой записи.
-- - essays.words — NOT NULL: число слов пишет сервер при каждой записи текста, прежним строкам его дописал уборщик
--   (уборщик и индекс essays_words_missing_idx больше не нужны). Строка без числа слов остановит миграцию — её нужно
--   досчитать, а не выдумать: правило счёта (essay.CountWords) в SQL не повторить.
-- Сами столбцы user_words.due_at и words.audio_key остаются на эту выкладку: прежняя сборка (она отвечает до
-- переключения Caddy и после отката) ещё пишет due_at и читает audio_key. Эта сборка их не трогает — столбцы удаляет
-- следующая выкладка (#119), вместе с пересозданием learnable_words (00025): представление фиксирует столбцы слов.

-- +goose Up
DROP TRIGGER user_words_sync_due_on ON user_words;
DROP FUNCTION user_words_sync_due_on();
ALTER TABLE user_words DROP CONSTRAINT user_words_check1;
DROP INDEX user_words_due_idx;
-- У нового слова памяти нет, у оценённого она полная: половинчатое состояние FSRS не прочитает.
ALTER TABLE user_words ADD CONSTRAINT user_words_memory_check CHECK (
  (state = 'new' AND stability IS NULL AND difficulty IS NULL AND last_review_at IS NULL AND reps = 0 AND lapses = 0)
  OR (state <> 'new' AND stability IS NOT NULL AND difficulty IS NOT NULL AND last_review_at IS NOT NULL AND reps > 0)
);

DROP TRIGGER mock_essays_old_code_write ON mock_essays;
DROP FUNCTION mock_essays_old_code_write();
DROP TRIGGER essays_old_code_write ON essays;
DROP FUNCTION essays_old_code_write();
DROP INDEX essays_words_missing_idx;
ALTER TABLE essays ALTER COLUMN words SET NOT NULL;

-- +goose Down
ALTER TABLE essays ALTER COLUMN words DROP NOT NULL;
CREATE INDEX essays_words_missing_idx ON essays (id) WHERE words IS NULL;
-- +goose StatementBegin
CREATE FUNCTION essays_old_code_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Текст изменён без новой версии — это старый код: версия растёт сама, число слов неизвестно до уборщика.
  IF NEW.body IS DISTINCT FROM OLD.body AND NEW.revision = OLD.revision THEN
    NEW.revision := OLD.revision + 1;
    NEW.words := NULL;
  END IF;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER essays_old_code_write BEFORE UPDATE ON essays FOR EACH ROW EXECUTE FUNCTION essays_old_code_write();
-- +goose StatementBegin
CREATE FUNCTION mock_essays_old_code_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.body IS DISTINCT FROM OLD.body AND NEW.revision = OLD.revision THEN
    NEW.revision := OLD.revision + 1;
  END IF;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER mock_essays_old_code_write BEFORE UPDATE ON mock_essays FOR EACH ROW EXECUTE FUNCTION mock_essays_old_code_write();

-- Срок, который эта сборка не писала, — полночь UTC дня срока, как писала прежняя.
ALTER TABLE user_words DROP CONSTRAINT user_words_memory_check;
UPDATE user_words SET due_at = due_on::timestamp AT TIME ZONE 'UTC' WHERE due_on IS NOT NULL;
ALTER TABLE user_words ADD CONSTRAINT user_words_check1 CHECK (
  (state = 'new' AND stability IS NULL AND difficulty IS NULL AND due_at IS NULL AND last_review_at IS NULL AND reps = 0 AND lapses = 0)
  OR (state <> 'new' AND stability IS NOT NULL AND difficulty IS NOT NULL AND due_at IS NOT NULL AND last_review_at IS NOT NULL AND reps > 0)
);
CREATE INDEX user_words_due_idx ON user_words (user_id, exam_id, due_at) WHERE state <> 'new';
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
