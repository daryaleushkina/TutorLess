-- «Форма пробника открыта для новых попыток»: проверена она и все её задания — снятое задание (retire-questions)
-- закрывает форму до импорта с заменой. Правило было переписано в трёх запросах; теперь оно одно — представление,
-- которое планировщик раскрывает в запрос (ревью s2b пп. 33, 37). Список столбцов представления фиксируется при
-- создании: новый столбец mock_forms, нужный запросам формы, — новой миграцией с CREATE OR REPLACE VIEW.
-- Частичный индекс неодобренных заданий: проверка «все задания формы одобрены» на каждый список форм и старт попытки
-- ищет по нему (обычно пустому), а не перебирает задания формы по первичному ключу (замер обзора s2b: 2087 буферов).

-- +goose Up
CREATE INDEX questions_not_approved_idx ON questions (id) WHERE status <> 'approved';

CREATE VIEW open_mock_forms AS
SELECT f.*
FROM mock_forms f
WHERE f.status = 'approved'
  AND NOT EXISTS (SELECT 1 FROM mock_form_items i JOIN questions q ON q.id = i.question_id
                  WHERE i.form_id = f.id AND q.status <> 'approved');

-- +goose Down
DROP VIEW open_mock_forms;
DROP INDEX questions_not_approved_idx;
