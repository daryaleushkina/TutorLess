-- «Форма задания, которую клиент покажет»: тип из объявленных клиентом (X-Training-Capabilities), общий текст и рисунок
-- — только если он их рисует. Правило было переписано в шести запросах (главная, «Прогресс», история, подбор и «Как в
-- прошлый раз»); теперь оно одно (ревью s2 качество п. 7). Функция — одно выражение LANGUAGE sql, IMMUTABLE и не STRICT:
-- такую планировщик встраивает в запрос, и условия по столбцам q видит, как раньше (индексы и оценки — прежние,
-- проверка — internal/migrations/question_fits_test.go).

-- +goose Up
CREATE FUNCTION question_fits(question_type text, passage_id text, figure_id text, types text[], with_passage boolean,
                              with_figure boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
RETURN question_type = ANY (types) AND (with_passage OR passage_id IS NULL) AND (with_figure OR figure_id IS NULL);

-- +goose Down
DROP FUNCTION question_fits(text, text, text, text[], boolean, boolean);
