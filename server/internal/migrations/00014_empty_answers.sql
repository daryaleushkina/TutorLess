-- Пустой ответ «Проверки» (отметка «вернуться» без выбора, снятый выбор) — не ответ: сервис больше не ставит ему
-- верность, и главная, прогресс, история и подбор ошибок не считают его ошибкой — «без ответа» отдельное
-- состояние, как в итоге тренировки. Прежние такие строки получили correct = false; answered_at остаётся — по
-- нему держится порядок ответов, пришедших не по порядку, и считается время занятий.
-- Старый сервер между миграцией и выкладкой читает NULL как «нет проверки» и сам пишет false — совместимо.

-- +goose Up
UPDATE training_items SET correct = NULL
WHERE correct = false AND NOT dont_know AND cardinality(option_ids) = 0
  AND numeric_answer IS NULL AND sentence_id IS NULL AND answered_at IS NOT NULL;

-- +goose Down
UPDATE training_items SET correct = false
WHERE correct IS NULL AND NOT dont_know AND cardinality(option_ids) = 0
  AND numeric_answer IS NULL AND sentence_id IS NULL AND answered_at IS NOT NULL;
