-- Эссе: цена каждой оценки, общий потолок трат и быстрые счётчики человека (ревью 10.12.2026, s2b пп. 1, 2, 5, 8, 9,
-- 16).
--
-- - cost_micros — цена оценки в миллионных долях доллара по токенам и прайсу модели (essay.Price). На ней держатся
--   общий потолок трат на сутки и месяц (решение Даши 10.12.2026: $5 и $50) и дневной потолок неудач человека:
--   неудачей считается только оплаченная, сбой провайдера (0 токенов) человека не запирает.
-- - Токены кэша — отдельно: прочитанные из кэша и записанные в кэш стоят по-разному.
-- - essays.words — число слов текста: «Мои эссе» больше не читают полные тексты ради подсчёта. Пишет его сервер тем же
--   правилом, что и клиенты (essay.CountWords); прежним строкам — уборщик сервера, на Go: правило в SQL не повторить.
--
-- Совместимо со старым кодом: новые столбцы с умолчаниями; старый код меняет текст эссе без words — триггер сбрасывает
-- число, и уборщик пересчитывает его (триггер уходит следующей выкладкой).

-- +goose Up
ALTER TABLE essay_evaluations
  ADD COLUMN cache_read_tokens integer CHECK (cache_read_tokens >= 0),
  ADD COLUMN cache_write_tokens integer CHECK (cache_write_tokens >= 0),
  ADD COLUMN cost_micros bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0);

-- Лимит и нагрузка человека — по полному индексу с нужными столбцами: частичный (без неудач) не годился нагрузке,
-- и запрос проходил оценки всех людей (723 буфера → 3).
CREATE INDEX essay_evaluations_user_idx ON essay_evaluations (user_id, created_at) INCLUDE (status, cost_micros);
DROP INDEX essay_evaluations_quota_idx;
-- Общий потолок трат: суммы за сутки и месяц по всем оценкам.
CREATE INDEX essay_evaluations_spend_idx ON essay_evaluations (created_at) INCLUDE (cost_micros, status, kind);

ALTER TABLE essays ADD COLUMN words integer CHECK (words >= 0);
-- +goose StatementBegin
CREATE FUNCTION essays_reset_words() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Текст изменён без числа слов (старый код) — число неизвестно, его пересчитает уборщик.
  IF NEW.body IS DISTINCT FROM OLD.body AND NEW.words IS NOT DISTINCT FROM OLD.words THEN
    NEW.words := NULL;
  END IF;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER essays_reset_words BEFORE UPDATE ON essays FOR EACH ROW EXECUTE FUNCTION essays_reset_words();
-- Уборщику — строки без числа слов.
CREATE INDEX essays_words_missing_idx ON essays (id) WHERE words IS NULL;

-- +goose Down
DROP INDEX essays_words_missing_idx;
DROP TRIGGER essays_reset_words ON essays;
DROP FUNCTION essays_reset_words();
ALTER TABLE essays DROP COLUMN words;
DROP INDEX essay_evaluations_spend_idx;
CREATE INDEX essay_evaluations_quota_idx ON essay_evaluations (user_id, created_at) WHERE status <> 'failed';
DROP INDEX essay_evaluations_user_idx;
ALTER TABLE essay_evaluations DROP COLUMN cost_micros, DROP COLUMN cache_write_tokens, DROP COLUMN cache_read_tokens;
