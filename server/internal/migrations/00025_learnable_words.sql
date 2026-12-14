-- «Слово годится для занятия»: одобрено и у него есть карточка (хотя бы одно значение). Правило было переписано в
-- шести запросах «Учить слова»; теперь оно одно — представление, которое планировщик раскрывает в запрос, поэтому
-- частичный индекс words_card_rank_idx (00018) с тем же условием работает как раньше (ревью s2b п. 37). Список
-- столбцов фиксируется при создании: новый столбец words, нужный занятию, — новой миграцией с CREATE OR REPLACE VIEW.

-- +goose Up
CREATE VIEW learnable_words AS
SELECT w.* FROM words w WHERE w.status = 'approved' AND jsonb_array_length(w.senses) > 0;

-- +goose Down
DROP VIEW learnable_words;
