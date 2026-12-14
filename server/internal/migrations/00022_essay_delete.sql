-- Удаление эссе тренировки (#78, решение Даши 14.12.2026: «Мои эссе» копят пустые черновики, а текст эссе — личные
-- данные). Эссе удаляется насовсем, но его оценки — нет: на них держатся лимит оценок за период и общий потолок трат,
-- и удаление не должно возвращать потраченную оценку. Поэтому оценка теряет ссылку на эссе (essay_id — NULL), а её
-- тексты — текст эссе, советы, абзацы «было — стало», комментарий, ответ модели, ошибка и вырезанные пометки — стирает
-- сама база в той же строке, где обнуляется ссылка: при любом удалении эссе (DeleteTrainingEssay, руками, каскадом), а
-- не только там, где сервер помнит про уборку. Проверка таблицы не даёт записать оценку без эссе с текстом. Человек
-- удалён — его оценки уходят каскадом по user_id, как раньше.

-- +goose Up
-- +goose StatementBegin
CREATE FUNCTION essay_evaluations_forget_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Пустые значения вместо NULL там, где их требуют проверки таблицы (готовая оценка — советы, проверка абзаца —
  -- абзацы и комментарий).
  NEW.essay_body := '';
  NEW.details := NULL;
  NEW.tips := CASE WHEN NEW.tips IS NULL THEN NULL ELSE '[]'::jsonb END;
  NEW.before_text := CASE WHEN NEW.before_text IS NULL THEN NULL ELSE '' END;
  NEW.after_text := CASE WHEN NEW.after_text IS NULL THEN NULL ELSE '' END;
  NEW.comment := CASE WHEN NEW.comment IS NULL THEN NULL ELSE '' END;
  NEW.error := NULL;
  NEW.ignored_fragments := '{}';
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
ALTER TABLE essay_evaluations
  ALTER COLUMN essay_id DROP NOT NULL,
  DROP CONSTRAINT essay_evaluations_essay_id_fkey,
  ADD CONSTRAINT essay_evaluations_essay_id_fkey FOREIGN KEY (essay_id) REFERENCES essays (id) ON DELETE SET NULL,
  ADD CONSTRAINT essay_evaluations_orphan_no_text CHECK (essay_id IS NOT NULL OR (
    essay_body = '' AND details IS NULL AND (tips IS NULL OR tips = '[]'::jsonb) AND coalesce(before_text, '') = ''
    AND coalesce(after_text, '') = '' AND coalesce(comment, '') = '' AND error IS NULL
    AND cardinality(ignored_fragments) = 0));
-- BEFORE: тексты стёрты до проверки строки, так что обнуление ссылки при удалении эссе (и посреди каскада от человека)
-- в неё не упирается. Ссылку обнуляет и правка руками — тексты уходят и тогда. Срабатывает на любую запись в строку
-- без эссе, а не только на обнуление ссылки: оценка, удалённая посреди работы, ещё закрывается — уборщиком брошенных
-- (error = «interrupted»), итогом или отказом модели, — и без этого такая запись упиралась бы в проверку, а уборщик
-- одним UPDATE на всех откатывался бы каждый час (обзор 14.12.2026). Новая оценка без эссе по-прежнему отклоняется
-- проверкой: на INSERT триггера нет.
CREATE TRIGGER essay_evaluations_forget_text BEFORE UPDATE ON essay_evaluations
  FOR EACH ROW WHEN (NEW.essay_id IS NULL) EXECUTE FUNCTION essay_evaluations_forget_text();

-- +goose Down
DELETE FROM essay_evaluations WHERE essay_id IS NULL;
DROP TRIGGER essay_evaluations_forget_text ON essay_evaluations;
DROP FUNCTION essay_evaluations_forget_text();
ALTER TABLE essay_evaluations
  DROP CONSTRAINT essay_evaluations_orphan_no_text,
  ALTER COLUMN essay_id SET NOT NULL,
  DROP CONSTRAINT essay_evaluations_essay_id_fkey,
  ADD CONSTRAINT essay_evaluations_essay_id_fkey FOREIGN KEY (essay_id) REFERENCES essays (id) ON DELETE CASCADE;
