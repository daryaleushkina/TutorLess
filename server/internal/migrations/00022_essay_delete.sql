-- Удаление эссе тренировки (#78, решение Даши 14.12.2026: «Мои эссе» копят пустые черновики, а текст эссе — личные
-- данные). Эссе удаляется насовсем, но его оценки — нет: на них держатся лимит оценок за период и общий потолок трат,
-- и удаление не должно возвращать потраченную оценку. Поэтому оценка теряет ссылку на эссе (essay_id — NULL), а её
-- тексты — текст эссе, советы, абзацы «было — стало», комментарий и ответ модели — стирает сервер в той же транзакции,
-- что удаляет эссе (DeleteTrainingEssay). Человек удалён — его оценки уходят каскадом по user_id, как раньше.

-- +goose Up
ALTER TABLE essay_evaluations
  ALTER COLUMN essay_id DROP NOT NULL,
  DROP CONSTRAINT essay_evaluations_essay_id_fkey,
  ADD CONSTRAINT essay_evaluations_essay_id_fkey FOREIGN KEY (essay_id) REFERENCES essays (id) ON DELETE SET NULL;

-- +goose Down
DELETE FROM essay_evaluations WHERE essay_id IS NULL;
ALTER TABLE essay_evaluations
  ALTER COLUMN essay_id SET NOT NULL,
  DROP CONSTRAINT essay_evaluations_essay_id_fkey,
  ADD CONSTRAINT essay_evaluations_essay_id_fkey FOREIGN KEY (essay_id) REFERENCES essays (id) ON DELETE CASCADE;
