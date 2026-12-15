-- Шкала пересчёта и издание перцентилей — версии: попытка помнит id своей шкалы и издания, и её итог считается по ним
-- и через год. Поэтому строки версии не меняют и не удаляют, а опубликованную версию (действующую или уже в попытке)
-- и не дополняют: поправка — новая версия с новым id, она наполняется до включения, у прежней меняется только active. Сервер держит версии в памяти по id (ревью s2b п. 30: закрытие последней части и итог читали
-- 117 строк шкалы, итог — ещё 94 строки перцентилей, на каждый запрос); правило записано в базе, чтобы память не
-- разошлась с ней.

-- +goose Up
-- +goose StatementBegin
CREATE FUNCTION version_rows_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is versioned: % is not allowed, add a new version', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END $$;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE FUNCTION version_rows_only_active() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - 'active' IS DISTINCT FROM to_jsonb(OLD) - 'active' THEN
    RAISE EXCEPTION '% is versioned: only active may change, add a new version', TG_TABLE_NAME
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd

-- Наполнение — только до публикации: версию, которую сервер мог прочитать (действующую — по ней создаются попытки,
-- или уже записанную в попытку), не дополняют — в памяти осталась бы неполная таблица. Строка версии берётся FOR SHARE:
-- включение версии (UPDATE active) ждёт конца наполнения, а наполнение после включения видит его.
-- +goose StatementBegin
CREATE FUNCTION score_version_unpublished() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  published boolean;
BEGIN
  -- Ветки — отдельными операторами: у строки каждой таблицы своё поле версии.
  IF TG_TABLE_NAME = 'score_conversions' THEN
    SELECT s.active INTO published FROM score_scales s WHERE s.id = NEW.scale FOR SHARE;
    published := published OR EXISTS (SELECT 1 FROM mock_attempts WHERE scale = NEW.scale);
  ELSE
    SELECT e.active INTO published FROM score_percentile_editions e WHERE e.id = NEW.edition FOR SHARE;
    published := published OR EXISTS (SELECT 1 FROM mock_attempts WHERE percentile_edition = NEW.edition);
  END IF;
  IF published THEN
    RAISE EXCEPTION '% is versioned: a published version is not extended, add a new version', TG_TABLE_NAME
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER score_conversions_unpublished BEFORE INSERT ON score_conversions
  FOR EACH ROW EXECUTE FUNCTION score_version_unpublished();
CREATE TRIGGER score_percentiles_unpublished BEFORE INSERT ON score_percentiles
  FOR EACH ROW EXECUTE FUNCTION score_version_unpublished();

CREATE TRIGGER score_conversions_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON score_conversions
  FOR EACH STATEMENT EXECUTE FUNCTION version_rows_immutable();
CREATE TRIGGER score_percentiles_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON score_percentiles
  FOR EACH STATEMENT EXECUTE FUNCTION version_rows_immutable();
CREATE TRIGGER score_scales_immutable BEFORE DELETE OR TRUNCATE ON score_scales
  FOR EACH STATEMENT EXECUTE FUNCTION version_rows_immutable();
CREATE TRIGGER score_percentile_editions_immutable BEFORE DELETE OR TRUNCATE ON score_percentile_editions
  FOR EACH STATEMENT EXECUTE FUNCTION version_rows_immutable();
CREATE TRIGGER score_scales_only_active BEFORE UPDATE ON score_scales
  FOR EACH ROW EXECUTE FUNCTION version_rows_only_active();
CREATE TRIGGER score_percentile_editions_only_active BEFORE UPDATE ON score_percentile_editions
  FOR EACH ROW EXECUTE FUNCTION version_rows_only_active();

-- +goose Down
DROP TRIGGER score_percentiles_unpublished ON score_percentiles;
DROP TRIGGER score_conversions_unpublished ON score_conversions;
DROP FUNCTION score_version_unpublished();
DROP TRIGGER score_percentile_editions_only_active ON score_percentile_editions;
DROP TRIGGER score_scales_only_active ON score_scales;
DROP TRIGGER score_percentile_editions_immutable ON score_percentile_editions;
DROP TRIGGER score_scales_immutable ON score_scales;
DROP TRIGGER score_percentiles_immutable ON score_percentiles;
DROP TRIGGER score_conversions_immutable ON score_conversions;
DROP FUNCTION version_rows_only_active();
DROP FUNCTION version_rows_immutable();
