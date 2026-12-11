-- Эссе: цена каждой оценки, общий потолок трат, быстрые счётчики человека, версия текста и вырезанные пометки
-- пробника (ревью 10.12.2026, s2b пп. 1–5, 8, 9, 16).
--
-- - cost_micros — цена оценки в миллионных долях доллара по токенам и прайсу модели (essay.Price). На ней держатся
--   общий потолок трат на сутки и месяц (решение Даши 10.12.2026: $5 и $50) и дневной потолок неудач человека:
--   неудачей считается только оплаченная, сбой провайдера (0 токенов) человека не запирает.
-- - Токены кэша — отдельно: прочитанные из кэша и записанные в кэш стоят по-разному.
-- - essays.words — число слов текста: «Мои эссе» больше не читают полные тексты ради подсчёта. Пишет его сервер тем же
--   правилом, что и клиенты (essay.CountWords); прежним строкам — уборщик сервера, на Go: правило в SQL не повторить.
-- - revision у essays и mock_essays — версия текста для условной записи (If-Match, RFC 9110): эссе, которое правят
--   два устройства, больше не упорядочено по их часам, а расхождение видно человеку (ревью s2b п. 4, решение Даши
--   10.12.2026: плашка и выбор версии). Новый код поднимает версию сам при каждой записи нового текста.
--
-- Совместимо со старым кодом (откат выкладки): новые столбцы с умолчаниями. Старый код меняет текст, не трогая версию,
-- — триггер поднимает её сам (иначе условная запись нового клиента затёрла бы этот текст) и сбрасывает число слов,
-- которое пересчитает уборщик. По версии, а не по числу слов: новый текст с тем же числом слов — обычная правка, и
-- сброс по числу ронял бы его у каждой второй записи. Триггеры уходят следующей выкладкой.

-- +goose Up
ALTER TABLE essay_evaluations
  ADD COLUMN cache_read_tokens integer CHECK (cache_read_tokens >= 0),
  ADD COLUMN cache_write_tokens integer CHECK (cache_write_tokens >= 0),
  ADD COLUMN cost_micros bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),
  -- Худшая цена этой оценки по размеру её запроса (essay.Price.ScoreReserve, RewriteReserve): потолок трат держит её за
  -- идущей оценкой, сорванный по сроку вызов записывается с ней (внешнее ревью: постоянный резерв не был границей).
  ADD COLUMN reserve_micros bigint NOT NULL DEFAULT 0 CHECK (reserve_micros >= 0),
  -- Неудача по ответу модели на текст человека (негодный ответ): только такие идут в его дневной предел неудач. Сбой
  -- и срок провайдера, брошенная остановкой оценка и ошибка сервера человека не запирают (внешнее ревью).
  ADD COLUMN user_fault boolean NOT NULL DEFAULT false,
  -- Служебные пометки, вырезанные из эссе пробника перед оценкой (ревью s2b п. 3, решение Даши 10.12.2026): до пяти,
  -- каждая до 300 знаков (essay.MaxIgnored, essay.MaxFragment).
  ADD COLUMN ignored_fragments text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(ignored_fragments) <= 5 AND char_length(array_to_string(ignored_fragments, '')) <= 1500);

-- Лимит и нагрузка человека — по полному индексу с нужными столбцами: частичный (без неудач) не годился нагрузке,
-- и запрос проходил оценки всех людей (723 буфера → 3).
CREATE INDEX essay_evaluations_user_idx ON essay_evaluations (user_id, created_at) INCLUDE (status, user_fault);
DROP INDEX essay_evaluations_quota_idx;
-- Общий потолок трат: суммы за сутки и месяц по всем оценкам.
CREATE INDEX essay_evaluations_spend_idx ON essay_evaluations (created_at) INCLUDE (cost_micros, status, reserve_micros);

ALTER TABLE essays
  ADD COLUMN words integer CHECK (words >= 0),
  ADD COLUMN revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1);
ALTER TABLE mock_essays ADD COLUMN revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1);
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
-- Уборщику — строки без числа слов.
CREATE INDEX essays_words_missing_idx ON essays (id) WHERE words IS NULL;

-- +goose Down
DROP INDEX essays_words_missing_idx;
DROP TRIGGER mock_essays_old_code_write ON mock_essays;
DROP FUNCTION mock_essays_old_code_write();
DROP TRIGGER essays_old_code_write ON essays;
DROP FUNCTION essays_old_code_write();
ALTER TABLE mock_essays DROP COLUMN revision;
ALTER TABLE essays DROP COLUMN revision, DROP COLUMN words;
DROP INDEX essay_evaluations_spend_idx;
CREATE INDEX essay_evaluations_quota_idx ON essay_evaluations (user_id, created_at) WHERE status <> 'failed';
DROP INDEX essay_evaluations_user_idx;
ALTER TABLE essay_evaluations DROP COLUMN ignored_fragments, DROP COLUMN user_fault, DROP COLUMN reserve_micros, DROP COLUMN cost_micros, DROP COLUMN cache_write_tokens,
  DROP COLUMN cache_read_tokens;
