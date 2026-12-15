-- Раскладка формы — неизменяемые версии (ревью s2b п. 32). Раньше каждая попытка копировала раскладку себе
-- (mock_attempt_items: 114 строк и около 68 КБ журнала на попытку), чтобы повторный импорт формы не менял вторую секцию
-- начатых попыток. Теперь изменённая раскладка один раз пишется новой версией, а попытка помнит id версии.
-- mock_form_items остаётся действующей раскладкой формы (по ней проверяется, что задание стоит ровно в одной форме, и
-- считается, открыта ли форма), версия — её снимок. Снимок делает база при коммите (отложенный триггер): версия формы
-- совпадает с её раскладкой, кто бы раскладку ни писал — импорт этой сборки, прежней (откат) или правка руками.
--
-- Переход blue-green: между миграцией и переключением Caddy прежняя сборка ещё создаёт попытки — без layout_id, но с
-- копией в mock_attempt_items. Переходный триггер ставит такой попытке действующую версию формы из того же снимка
-- базы, что и копию. Триггер и mock_attempt_items убрать после следующей выкладки (#119). Откат сборки ниже этой —
-- docs/HANDOFF.md, «Грабли».

-- +goose Up
CREATE TABLE mock_form_layouts (
  id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_id    text        NOT NULL REFERENCES mock_forms (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, form_id)
);

CREATE TABLE mock_layout_items (
  layout_id   bigint   NOT NULL REFERENCES mock_form_layouts (id),
  measure     text     NOT NULL CHECK (measure IN ('verbal', 'quant')),
  stage       text     NOT NULL CHECK (stage IN ('s1', 'easy', 'medium', 'hard')),
  position    smallint NOT NULL CHECK (position BETWEEN 0 AND 14),
  question_id uuid     NOT NULL REFERENCES questions (id),
  PRIMARY KEY (layout_id, measure, stage, position),
  UNIQUE (layout_id, question_id)
);

ALTER TABLE mock_forms ADD COLUMN layout_id bigint;
ALTER TABLE mock_forms ADD FOREIGN KEY (layout_id, id) REFERENCES mock_form_layouts (id, form_id);
ALTER TABLE mock_attempts ADD COLUMN layout_id bigint;
ALTER TABLE mock_attempts ADD FOREIGN KEY (layout_id, form_id) REFERENCES mock_form_layouts (id, form_id);
-- Представление фиксирует столбцы при создании (миграция 00024): новый столбец формы — в него.
CREATE OR REPLACE VIEW open_mock_forms AS
SELECT f.*
FROM mock_forms f
WHERE f.status = 'approved'
  AND NOT EXISTS (SELECT 1 FROM mock_form_items i JOIN questions q ON q.id = i.question_id
                  WHERE i.form_id = f.id AND q.status <> 'approved');

-- Перенос: версия на каждую различную раскладку формы — действующую и запомненные попытками. Одинаковые раскладки
-- (обычно все попытки формы и сама форма) делят одну версию. Попытка без копии (её быть не может, но перенос не
-- должен упасть) получает пустую версию своей формы.
CREATE TEMP TABLE layout_sets ON COMMIT DROP AS
SELECT NULL::uuid AS attempt_id, form_id,
       string_agg(concat_ws(':', measure, stage, position, question_id), ',' ORDER BY measure, stage, position) AS sig
FROM mock_form_items GROUP BY form_id
UNION ALL
SELECT a.id, a.form_id,
       coalesce(string_agg(concat_ws(':', i.measure, i.stage, i.position, i.question_id), ','
                           ORDER BY i.measure, i.stage, i.position), '')
FROM mock_attempts a LEFT JOIN mock_attempt_items i ON i.attempt_id = a.id
GROUP BY a.id, a.form_id;

CREATE TEMP TABLE layout_versions ON COMMIT DROP AS
SELECT row_number() OVER (ORDER BY form_id, sig) AS layout_id, form_id, sig
FROM (SELECT DISTINCT form_id, sig FROM layout_sets) v;

INSERT INTO mock_form_layouts (id, form_id) OVERRIDING SYSTEM VALUE
SELECT layout_id, form_id FROM layout_versions ORDER BY layout_id;
SELECT setval(pg_get_serial_sequence('mock_form_layouts', 'id'), (SELECT count(*) + 1 FROM layout_versions), false);

INSERT INTO mock_layout_items (layout_id, measure, stage, position, question_id)
SELECT DISTINCT v.layout_id, i.measure, i.stage, i.position, i.question_id
FROM layout_sets s
JOIN layout_versions v ON v.form_id = s.form_id AND v.sig = s.sig
CROSS JOIN LATERAL (
  SELECT f.measure, f.stage, f.position, f.question_id FROM mock_form_items f
  WHERE s.attempt_id IS NULL AND f.form_id = s.form_id
  UNION ALL
  SELECT c.measure, c.stage, c.position, c.question_id FROM mock_attempt_items c WHERE c.attempt_id = s.attempt_id
) i;

UPDATE mock_forms f SET layout_id = v.layout_id
FROM layout_sets s JOIN layout_versions v ON v.form_id = s.form_id AND v.sig = s.sig
WHERE s.attempt_id IS NULL AND f.id = s.form_id;

UPDATE mock_attempts a SET layout_id = v.layout_id
FROM layout_sets s JOIN layout_versions v ON v.form_id = s.form_id AND v.sig = s.sig
WHERE a.id = s.attempt_id;

-- Переходный: прежняя сборка создаёт попытку без layout_id (убрать по #119). STABLE — форма читается из снимка
-- оператора, который копирует раскладку, а не свежим: импорт, зафиксированный между ними, не даст попытке копию одной
-- версии и layout_id другой.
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

ALTER TABLE mock_attempts ALTER COLUMN layout_id SET NOT NULL;

-- Снимок раскладки при коммите: если раскладка формы разошлась с её версией (или версии нет) — новая версия. Импорт
-- пишет раскладку построчно; отложенный триггер видит её целиком, первый срабатывает, остальные находят совпадение.
-- Строка формы блокируется до сравнения: две транзакции, правящие одну форму, снимают её по очереди, и вторая (каждый
-- оператор функции видит свежий снимок) сравнивает уже с правкой первой.
-- +goose StatementBegin
CREATE FUNCTION mock_form_layout_sync() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  form   text;
  layout bigint;
BEGIN
  -- Формы строки до и после правки, каждая один раз.
  FOREACH form IN ARRAY ARRAY(
    SELECT DISTINCT f FROM unnest(ARRAY[CASE WHEN TG_OP <> 'INSERT' THEN OLD.form_id END,
                                        CASE WHEN TG_OP <> 'DELETE' THEN NEW.form_id END]) f
    WHERE f IS NOT NULL
  ) LOOP
    PERFORM 1 FROM mock_forms WHERE id = form FOR NO KEY UPDATE;
    IF EXISTS (
      SELECT 1 FROM mock_forms f
      WHERE f.id = form AND (f.layout_id IS NULL OR EXISTS (
        (SELECT measure, stage, position, question_id FROM mock_form_items WHERE form_id = f.id
         EXCEPT SELECT measure, stage, position, question_id FROM mock_layout_items WHERE layout_id = f.layout_id)
        UNION ALL
        (SELECT measure, stage, position, question_id FROM mock_layout_items WHERE layout_id = f.layout_id
         EXCEPT SELECT measure, stage, position, question_id FROM mock_form_items WHERE form_id = f.id)))
    ) THEN
      INSERT INTO mock_form_layouts (form_id) VALUES (form) RETURNING id INTO layout;
      INSERT INTO mock_layout_items (layout_id, measure, stage, position, question_id)
      SELECT layout, measure, stage, position, question_id FROM mock_form_items WHERE form_id = form;
      UPDATE mock_forms SET layout_id = layout WHERE id = form;
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
-- +goose StatementEnd
CREATE CONSTRAINT TRIGGER mock_form_items_layout AFTER INSERT OR UPDATE OR DELETE ON mock_form_items
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION mock_form_layout_sync();

-- Версия раскладки неизменна, как версии шкалы (миграция 00026): новая раскладка — новая версия. TRUNCATE не
-- запрещён: TRUNCATE questions CASCADE — сознательная очистка всего пробника вместе с заданиями.
CREATE TRIGGER mock_form_layouts_immutable BEFORE UPDATE OR DELETE ON mock_form_layouts
  FOR EACH STATEMENT EXECUTE FUNCTION version_rows_immutable();
CREATE TRIGGER mock_layout_items_immutable BEFORE UPDATE OR DELETE ON mock_layout_items
  FOR EACH STATEMENT EXECUTE FUNCTION version_rows_immutable();

-- +goose Down
-- Попыткам, созданным без копии, вернуть её из версии: прежний код читает раскладку попытки из mock_attempt_items.
INSERT INTO mock_attempt_items (attempt_id, measure, stage, position, question_id)
SELECT a.id, i.measure, i.stage, i.position, i.question_id
FROM mock_attempts a JOIN mock_layout_items i ON i.layout_id = a.layout_id
WHERE NOT EXISTS (SELECT 1 FROM mock_attempt_items c WHERE c.attempt_id = a.id);

DROP TRIGGER mock_form_items_layout ON mock_form_items;
DROP FUNCTION mock_form_layout_sync();
DROP TRIGGER mock_attempts_layout_default ON mock_attempts;
DROP FUNCTION mock_attempt_layout_default();
ALTER TABLE mock_attempts DROP COLUMN layout_id;
DROP VIEW open_mock_forms;
ALTER TABLE mock_forms DROP COLUMN layout_id;
CREATE VIEW open_mock_forms AS
SELECT f.*
FROM mock_forms f
WHERE f.status = 'approved'
  AND NOT EXISTS (SELECT 1 FROM mock_form_items i JOIN questions q ON q.id = i.question_id
                  WHERE i.form_id = f.id AND q.status <> 'approved');
DROP TABLE mock_layout_items;
DROP TABLE mock_form_layouts;
