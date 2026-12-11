-- Сводки статистики ответов (решение Даши 10.12.2026, ревью s2, `agent-tasks/2026-12-10-code-review/s2/ROLLUPS_TASK.md`).
-- Главная, «Прогресс», календарь, «ошибки» и подбор «сначала нерешённые» перечитывали всю историю ответов на каждом
-- открытии: у активного ученика 67–114 мс и 5–12 тыс. страниц на запрос, а накрученная история держала пул базы. Кэш
-- не помогает — самое частое открытие идёт сразу после ответа. Поэтому три сводки, которые обновляются в той же
-- транзакции, что и ответ:
--   trainings / word_sessions .first_answered_at и .last_answered_at — первый и последний сохранённый ответ сессии
--     (и пустой ответ «Проверки»: по answered_at считается время занятий); окна недели, месяца и 30 суток читают
--     только сессии, задетые окном, а календарь берёт первый ответ без прохода по истории;
--   user_answer_stats — проверенные ответы (correct не NULL) и верные за всё время по человеку, экзамену, разделу
--     тренировки и типу задания;
--   user_question_state — задание в тренировках человека одного экзамена: в каких разделах оно было («видел» для
--     подбора раздела) и последний проверенный ответ на него в порядке main (answered_at, затем started_at и id
--     тренировки) — как читают PickQuestions и CountHomeMistakes main.
--
-- Сводки держат триггеры Postgres, а не код обработчика: так они верны при любом пути записи — ответы, импорт,
-- seed-dev, правка руками и прежний сервер между этой миграцией и выкладкой (миграции идут до нового кода). Триггеры
-- позиций — на оператор (FOR EACH STATEMENT с таблицами переходов): один запрос даёт одну пачку дельт, и массовые
-- записи не платят построчно. Записи одного человека идут по очереди под его замком (lock_answer_rollups): два
-- устройства не ловят взаимную блокировку и не теряют дельту. Пересчёт с нуля — одна функция rebuild_answer_rollups: её зовут заполнение ниже, команда
-- `greprep rebuild-stats` и тест «сводка = пересчёт».
-- Функции триггера позиций — с plan_cache_mode = force_generic_plan: их запросы берут пачку массивами, и с
-- параметрами-массивами кэш планов выбирал план заново на каждом ответе (2,4 мс против 1,2 мс на синтетике). Общие
-- планы рассчитаны на малые пачки — ответы человека; массовую правку позиций (миграцию данных) делать с выключенными
-- триггерами и rebuild_answer_rollups(true) в той же транзакции (docs/HANDOFF.md, «Сводки статистики»).

-- +goose Up

-- Таблицы — сразу и в порядке, в каком их берёт прежний сервер (ревью): темы и задания (запись — импорт; чтение не
-- ждёт), затем родители раньше детей — тренировка (LockTraining) раньше позиций, занятие раньше попыток. Иначе
-- ALTER позиций, взятый раньше тренировок, ловил взаимную блокировку с ответом прежнего сервера. Заполнение ниже идёт
-- под этими же замками, поэтому ни один ответ не проскочит между ним и триггерами. Ещё раньше — замок содержимого
-- заданий исключительно (questionset.contentLockKey, 0x7475746f72): идущий импорт читает позиции и потом пишет
-- задания, и без него миграция, взяв задания, ждала бы позиции, а импорт — задания.
SELECT pg_advisory_xact_lock(500186771314);
LOCK TABLE topics, questions IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE trainings, training_items, word_sessions, word_session_answers IN ACCESS EXCLUSIVE MODE;

-- Проверки без момента ответа не бывает: «отвечено» (correct не NULL) влечёт answered_at. Раньше разные подсчёты
-- брали то count(correct), то count(answered_at); с ограничением это одно число.
ALTER TABLE training_items ADD CONSTRAINT training_items_verdict_answered_check
  CHECK (correct IS NULL OR answered_at IS NOT NULL);

ALTER TABLE trainings ADD COLUMN first_answered_at timestamptz, ADD COLUMN last_answered_at timestamptz,
  ADD CONSTRAINT trainings_answered_span_check
    CHECK ((first_answered_at IS NULL) = (last_answered_at IS NULL) AND first_answered_at <= last_answered_at);
ALTER TABLE word_sessions ADD COLUMN first_answered_at timestamptz, ADD COLUMN last_answered_at timestamptz,
  ADD CONSTRAINT word_sessions_answered_span_check
    CHECK ((first_answered_at IS NULL) = (last_answered_at IS NULL) AND first_answered_at <= last_answered_at);

CREATE TABLE user_answer_stats (
  user_id       uuid    NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  exam_id       text    NOT NULL,
  section       text    NOT NULL,
  question_type text    NOT NULL,
  -- Строка с нулём удаляется в той же транзакции: сводка совпадает с пересчётом строка в строку. Отрицательное
  -- число значит, что сводка разошлась, — запись падает громко, а не копит неверное.
  total         integer NOT NULL CHECK (total >= 0),
  correct       integer NOT NULL CHECK (correct BETWEEN 0 AND total),
  PRIMARY KEY (user_id, exam_id, section, question_type),
  FOREIGN KEY (exam_id, section) REFERENCES exam_sections (exam_id, section)
);

-- Строка — задание в тренировках человека одного экзамена, как читает main: «видел» — по разделу (sections —
-- разделы тех тренировок, по возрастанию, без повторов), последний проверенный ответ — по всему экзамену.
-- Через API раздел у задания один — раздел его темы; несколько бывает только у данных мимо API. last_* — все четыре
-- или ни одного: без проверенного ответа строка значит только «видел». last_started_at и last_training_id —
-- продолжение ключа порядка: ничья по answered_at решается, как в main, без чтения истории. sections и
-- last_correct — в первичном ключе (INCLUDE): подбор читает строки человека только из индекса.
CREATE TABLE user_question_state (
  user_id          uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  exam_id          text        NOT NULL REFERENCES exams (id),
  question_id      uuid        NOT NULL REFERENCES questions (id),
  last_training_id uuid,
  last_answered_at timestamptz,
  last_started_at  timestamptz,
  last_correct     boolean,
  sections         text[]      NOT NULL CHECK (cardinality(sections) > 0),
  PRIMARY KEY (user_id, exam_id, question_id) INCLUDE (sections, last_correct),
  CHECK (num_nulls(last_training_id, last_answered_at, last_started_at, last_correct) IN (0, 4))
);

-- Версия позиции тренировки для дельт: то, от чего зависят сводки.
CREATE TYPE training_item_version AS (training_id uuid, question_id uuid, answered_at timestamptz, correct boolean);

-- Замки сводок (ревью: взаимные блокировки и потерянные дельты). Пара int4 — своё пространство ключей, не пересекается
-- с bigint-ключом импорта заданий.
--   (73001, 0) — общий: запись сводок берёт его разделяемо, пересборка — исключительно. Пересборка не берёт замки
--     таблиц: путь ответа берёт позиции раньше тренировок, путь старта — наоборот, и любой порядок таблиц ловил бы
--     взаимную блокировку с одним из них. Получив общий замок, пересборка знает, что все, кто уже менял сводки,
--     зафиксированы, а остальные подождут её и наложат свои дельты на пересобранное.
--   (73002, hashtext(человек)) — по человеку, исключительно: две записи одного человека (два устройства, прежний
--     сервер с ответами по одному в транзакции) идут по очереди. Все строки сводок принадлежат одному человеку, поэтому
--     захват строк не перехлёстывается, а следующие операторы видят зафиксированное другой транзакцией: «нет строки —
--     вставлю» не теряет дельту, а пересчёт не читает устаревший снимок. Людей — по возрастанию id.
-- +goose StatementBegin
CREATE FUNCTION lock_answer_rollups(users uuid[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  u uuid;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(73001, 0);
  FOR u IN SELECT DISTINCT x FROM unnest(users) x ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(73002, hashtext(u::text));
  END LOOP;
END $$;
-- +goose StatementEnd

-- Пересчёт с нуля. apply = false — только считает расхождения (тест «сводка = пересчёт»), true — ещё и правит их.
-- Одна транзакция под общим замком сводок: запись ответов ждёт конца пересборки, чтение идёт; две пересборки разом
-- не бегут. Порядок «последнего ответа» — как в CountHomeMistakes и PickQuestions main.
-- +goose StatementBegin
CREATE FUNCTION rebuild_answer_rollups(apply boolean) RETURNS TABLE (rollup text, diverged bigint)
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(73001, 0);

  rollup := 'trainings';
  WITH expected AS (
    SELECT tr.id, min(i.answered_at) AS first_at, max(i.answered_at) AS last_at
    FROM trainings tr LEFT JOIN training_items i ON i.training_id = tr.id
    GROUP BY tr.id
  ), diff AS (
    SELECT e.* FROM expected e JOIN trainings tr ON tr.id = e.id
    WHERE (tr.first_answered_at, tr.last_answered_at) IS DISTINCT FROM (e.first_at, e.last_at)
  ), fixed AS (
    UPDATE trainings tr SET first_answered_at = d.first_at, last_answered_at = d.last_at
    FROM diff d WHERE apply AND tr.id = d.id
  )
  SELECT count(*) INTO diverged FROM diff;
  RETURN NEXT;

  rollup := 'word_sessions';
  WITH expected AS (
    SELECT ws.id, min(a.answered_at) AS first_at, max(a.answered_at) AS last_at
    FROM word_sessions ws LEFT JOIN word_session_answers a ON a.session_id = ws.id
    GROUP BY ws.id
  ), diff AS (
    SELECT e.* FROM expected e JOIN word_sessions ws ON ws.id = e.id
    WHERE (ws.first_answered_at, ws.last_answered_at) IS DISTINCT FROM (e.first_at, e.last_at)
  ), fixed AS (
    UPDATE word_sessions ws SET first_answered_at = d.first_at, last_answered_at = d.last_at
    FROM diff d WHERE apply AND ws.id = d.id
  )
  SELECT count(*) INTO diverged FROM diff;
  RETURN NEXT;

  rollup := 'user_answer_stats';
  WITH expected AS (
    SELECT tr.user_id, tr.exam_id, tr.section, q.question_type,
           count(*)::integer AS total, count(*) FILTER (WHERE i.correct)::integer AS correct
    FROM trainings tr
    JOIN training_items i ON i.training_id = tr.id
    JOIN questions q ON q.id = i.question_id
    WHERE i.correct IS NOT NULL
    GROUP BY tr.user_id, tr.exam_id, tr.section, q.question_type
  ), diff AS (
    SELECT coalesce(e.user_id, s.user_id) AS user_id, coalesce(e.exam_id, s.exam_id) AS exam_id,
           coalesce(e.section, s.section) AS section, coalesce(e.question_type, s.question_type) AS question_type,
           e.total, e.correct, e.user_id IS NOT NULL AS wanted, s.user_id IS NOT NULL AS present
    FROM expected e
    FULL JOIN user_answer_stats s
      ON s.user_id = e.user_id AND s.exam_id = e.exam_id AND s.section = e.section AND s.question_type = e.question_type
    WHERE (e.total, e.correct) IS DISTINCT FROM (s.total, s.correct)
  ), removed AS (
    DELETE FROM user_answer_stats s USING diff d
    WHERE apply AND NOT d.wanted
      AND (s.user_id, s.exam_id, s.section, s.question_type) = (d.user_id, d.exam_id, d.section, d.question_type)
  ), changed AS (
    UPDATE user_answer_stats s SET total = d.total, correct = d.correct FROM diff d
    WHERE apply AND d.wanted AND d.present
      AND (s.user_id, s.exam_id, s.section, s.question_type) = (d.user_id, d.exam_id, d.section, d.question_type)
  ), added AS (
    INSERT INTO user_answer_stats (user_id, exam_id, section, question_type, total, correct)
    SELECT d.user_id, d.exam_id, d.section, d.question_type, d.total, d.correct FROM diff d
    WHERE apply AND d.wanted AND NOT d.present
  )
  SELECT count(*) INTO diverged FROM diff;
  RETURN NEXT;

  rollup := 'user_question_state';
  WITH expected AS (
    SELECT tr.user_id, tr.exam_id, i.question_id,
           array_agg(DISTINCT tr.section ORDER BY tr.section) AS sections,
           (array_agg(tr.id ORDER BY i.answered_at DESC, tr.started_at DESC, tr.id DESC)
              FILTER (WHERE i.correct IS NOT NULL))[1] AS last_training_id,
           (array_agg(i.answered_at ORDER BY i.answered_at DESC, tr.started_at DESC, tr.id DESC)
              FILTER (WHERE i.correct IS NOT NULL))[1] AS last_answered_at,
           (array_agg(tr.started_at ORDER BY i.answered_at DESC, tr.started_at DESC, tr.id DESC)
              FILTER (WHERE i.correct IS NOT NULL))[1] AS last_started_at,
           (array_agg(i.correct ORDER BY i.answered_at DESC, tr.started_at DESC, tr.id DESC)
              FILTER (WHERE i.correct IS NOT NULL))[1] AS last_correct
    FROM trainings tr JOIN training_items i ON i.training_id = tr.id
    GROUP BY tr.user_id, tr.exam_id, i.question_id
  ), diff AS (
    SELECT coalesce(e.user_id, s.user_id) AS user_id, coalesce(e.exam_id, s.exam_id) AS exam_id,
           coalesce(e.question_id, s.question_id) AS question_id, e.sections,
           e.last_training_id, e.last_answered_at, e.last_started_at, e.last_correct,
           e.user_id IS NOT NULL AS wanted, s.user_id IS NOT NULL AS present
    FROM expected e
    FULL JOIN user_question_state s ON s.user_id = e.user_id AND s.exam_id = e.exam_id AND s.question_id = e.question_id
    WHERE (e.sections, e.last_training_id, e.last_answered_at, e.last_started_at, e.last_correct)
      IS DISTINCT FROM (s.sections, s.last_training_id, s.last_answered_at, s.last_started_at, s.last_correct)
  ), removed AS (
    DELETE FROM user_question_state s USING diff d
    WHERE apply AND NOT d.wanted AND (s.user_id, s.exam_id, s.question_id) = (d.user_id, d.exam_id, d.question_id)
  ), changed AS (
    UPDATE user_question_state s
    SET sections = d.sections, last_training_id = d.last_training_id, last_answered_at = d.last_answered_at,
        last_started_at = d.last_started_at, last_correct = d.last_correct
    FROM diff d
    WHERE apply AND d.wanted AND d.present AND (s.user_id, s.exam_id, s.question_id) = (d.user_id, d.exam_id, d.question_id)
  ), added AS (
    INSERT INTO user_question_state (user_id, exam_id, question_id, sections, last_training_id, last_answered_at,
                                     last_started_at, last_correct)
    SELECT d.user_id, d.exam_id, d.question_id, d.sections, d.last_training_id, d.last_answered_at, d.last_started_at,
           d.last_correct
    FROM diff d WHERE apply AND d.wanted AND NOT d.present
  )
  SELECT count(*) INTO diverged FROM diff;
  RETURN NEXT;
END $$;
-- +goose StatementEnd

-- Прибавить дельты счётчиков (люди дельт уже под своими замками — lock_answer_rollups). Есть строка — прибавить; нет —
-- вставить; ноль — удалить. Одним INSERT … ON CONFLICT нельзя: CHECK проверяет предложенную строку до конфликта, и
-- вычитание падало бы. Вставка берёт ключи, которых не нашёл UPDATE того же оператора (один снимок), а не «строки
-- нет» отдельным запросом: строка, вставленная другой транзакцией между ними, дошла бы до NOT EXISTS, а не до
-- ON CONFLICT, и дельта пропала бы.
-- +goose StatementBegin
CREATE FUNCTION apply_answer_stat_deltas(deltas user_answer_stats[]) RETURNS void LANGUAGE plpgsql
SET plan_cache_mode = force_generic_plan AS $$
BEGIN
  IF cardinality(deltas) = 0 THEN
    RETURN;
  END IF;
  -- Вычитание из строки, которой нет, — разошедшаяся сводка: CHECK (total >= 0) остановит запись.
  WITH changed AS (
    UPDATE user_answer_stats s SET total = s.total + d.total, correct = s.correct + d.correct
    FROM unnest(deltas) d
    WHERE (s.user_id, s.exam_id, s.section, s.question_type) = (d.user_id, d.exam_id, d.section, d.question_type)
    RETURNING s.user_id, s.exam_id, s.section, s.question_type
  )
  INSERT INTO user_answer_stats AS s (user_id, exam_id, section, question_type, total, correct)
  SELECT d.user_id, d.exam_id, d.section, d.question_type, d.total, d.correct FROM unnest(deltas) d
  WHERE NOT EXISTS (
    SELECT 1 FROM changed c
    WHERE (c.user_id, c.exam_id, c.section, c.question_type) = (d.user_id, d.exam_id, d.section, d.question_type))
  ORDER BY d.user_id, d.exam_id, d.section, d.question_type
  ON CONFLICT (user_id, exam_id, section, question_type) DO UPDATE
    SET total = s.total + excluded.total, correct = s.correct + excluded.correct;
  DELETE FROM user_answer_stats s USING unnest(deltas) d
  WHERE s.total = 0
    AND (s.user_id, s.exam_id, s.section, s.question_type) = (d.user_id, d.exam_id, d.section, d.question_type);
END $$;
-- +goose StatementEnd

-- Строки состояния, которых касается пачка версий позиций: разделы новых версий, лучший новый проверенный ответ (в
-- порядке main), ушло ли вхождение задания из тренировки и какие тренировки потеряли проверенную версию. leaving —
-- тренировка, которая уходит целиком (удаление или смена человека, экзамена, раздела, начала): её позиции ещё в таблице.
-- +goose StatementBegin
CREATE FUNCTION training_item_states(gone training_item_version[], came training_item_version[], leaving uuid)
RETURNS TABLE (user_id uuid, exam_id text, question_id uuid, came_sections text[], has_came boolean,
               best_training_id uuid, best_answered_at timestamptz, best_started_at timestamptz, best_correct boolean,
               occurrence_removed boolean, gone_checked uuid[])
LANGUAGE sql STABLE AS $$
  -- still_there — у позиции (тренировка, задание) есть новая версия; окно, а не NOT EXISTS по массиву: пачка
  -- миграции данных на миллион позиций не должна стать квадратичной.
  WITH v AS (
    SELECT x.*, bool_or(x.added) OVER (PARTITION BY x.training_id, x.question_id) AS still_there
    FROM (
      SELECT c.training_id, c.question_id, c.answered_at, c.correct, true AS added FROM unnest(came) c
      UNION ALL
      SELECT g.training_id, g.question_id, g.answered_at, g.correct, false FROM unnest(gone) g
    ) x
  )
  SELECT tr.user_id, tr.exam_id, v.question_id,
    array_agg(DISTINCT tr.section ORDER BY tr.section) FILTER (WHERE v.added), bool_or(v.added),
    (array_agg(tr.id ORDER BY v.answered_at DESC, tr.started_at DESC, tr.id DESC)
       FILTER (WHERE v.added AND v.correct IS NOT NULL))[1],
    (array_agg(v.answered_at ORDER BY v.answered_at DESC, tr.started_at DESC, tr.id DESC)
       FILTER (WHERE v.added AND v.correct IS NOT NULL))[1],
    (array_agg(tr.started_at ORDER BY v.answered_at DESC, tr.started_at DESC, tr.id DESC)
       FILTER (WHERE v.added AND v.correct IS NOT NULL))[1],
    (array_agg(v.correct ORDER BY v.answered_at DESC, tr.started_at DESC, tr.id DESC)
       FILTER (WHERE v.added AND v.correct IS NOT NULL))[1],
    coalesce(bool_or(NOT v.added AND (v.training_id = leaving OR NOT v.still_there)), false),
    coalesce(array_agg(tr.id) FILTER (WHERE NOT v.added AND v.correct IS NOT NULL), '{}')
  FROM v JOIN trainings tr ON tr.id = v.training_id
  GROUP BY tr.user_id, tr.exam_id, v.question_id
$$;
-- +goose StatementEnd

-- Ответ a позже ответа b в порядке main (answered_at, started_at, id тренировки); NULL — нет ответа, он раньше любого.
-- +goose StatementBegin
CREATE FUNCTION answer_newer(a_at timestamptz, a_started timestamptz, a_training uuid,
                             b_at timestamptz, b_started timestamptz, b_training uuid)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT a_training IS NOT NULL AND (b_training IS NULL OR (a_at, a_started, a_training) > (b_at, b_started, b_training))
$$;
-- +goose StatementEnd

-- Применить пачку: gone — версии позиций до изменения, came — после. Версии считаются по тренировкам, которые ещё
-- есть: позиции тренировки, удалённой целиком, вычел её BEFORE-триггер (leaving), а при удалении человека его сводки
-- уходят каскадом.
-- +goose StatementBegin
CREATE FUNCTION apply_training_item_changes(gone training_item_version[], came training_item_version[], leaving uuid)
RETURNS void LANGUAGE plpgsql SET plan_cache_mode = force_generic_plan AS $$
DECLARE
  deltas user_answer_stats[];
BEGIN
  -- Сначала замки людей пачки — отдельным оператором: всё ниже идёт в снимках, взятых уже после них.
  PERFORM lock_answer_rollups(ARRAY(
    SELECT DISTINCT tr.user_id FROM unnest(gone || came) v JOIN trainings tr ON tr.id = v.training_id));

  -- Первый и последний ответ — пересчётом по позициям тренировки (их не больше 50, по первичному ключу); строка, где
  -- ничего не поменялось, не переписывается.
  UPDATE trainings tr SET first_answered_at = a.first_at, last_answered_at = a.last_at
  FROM (
    SELECT x.training_id, min(i.answered_at) AS first_at, max(i.answered_at) AS last_at
    FROM (SELECT DISTINCT v.training_id FROM unnest(gone || came) v WHERE v.answered_at IS NOT NULL) x
    LEFT JOIN training_items i ON i.training_id = x.training_id
    GROUP BY x.training_id
  ) a
  WHERE tr.id = a.training_id AND tr.id IS DISTINCT FROM leaving
    AND (tr.first_answered_at, tr.last_answered_at) IS DISTINCT FROM (a.first_at, a.last_at);

  -- Счётчики: дельта по ключу.
  SELECT coalesce(array_agg(ROW(d.user_id, d.exam_id, d.section, d.question_type, d.total, d.correct)::user_answer_stats
                            ORDER BY d.user_id, d.exam_id, d.section, d.question_type), '{}')
  INTO deltas
  FROM (
    SELECT tr.user_id, tr.exam_id, tr.section, q.question_type, sum(v.sign)::integer AS total,
           coalesce(sum(v.sign) FILTER (WHERE v.correct), 0)::integer AS correct
    FROM (
      SELECT c.training_id, c.question_id, c.correct, 1 AS sign FROM unnest(came) c WHERE c.correct IS NOT NULL
      UNION ALL
      SELECT g.training_id, g.question_id, g.correct, -1 FROM unnest(gone) g WHERE g.correct IS NOT NULL
    ) v
    JOIN trainings tr ON tr.id = v.training_id
    JOIN questions q ON q.id = v.question_id
    GROUP BY tr.user_id, tr.exam_id, tr.section, q.question_type
    HAVING sum(v.sign) <> 0 OR coalesce(sum(v.sign) FILTER (WHERE v.correct), 0) <> 0
  ) d;
  PERFORM apply_answer_stat_deltas(deltas);

  -- Состояние заданий, строки которых уже есть: захват в порядке ключа (только тех, что меняются: старт тренировки с
  -- уже виденным заданием строку не трогает), затем — новый раздел и последний ответ или пересчёт. Пересчёт по истории
  -- нужен, только если ушло вхождение задания или ушёл сам последний ответ, а новый его не перекрыл (пустой ответ
  -- «Проверки» поверх последнего, удаление позиции, уход тренировки).
  WITH p AS (
    SELECT * FROM training_item_states(gone, came, leaving)
  ), cur AS (
    SELECT s.user_id, s.exam_id, s.question_id, s.sections, s.last_training_id, s.last_answered_at, s.last_started_at,
           s.last_correct
    FROM user_question_state s JOIN p ON p.user_id = s.user_id AND p.exam_id = s.exam_id AND p.question_id = s.question_id
    WHERE p.best_training_id IS NOT NULL OR p.occurrence_removed OR cardinality(p.gone_checked) > 0
       OR NOT s.sections @> p.came_sections
    ORDER BY s.user_id, s.exam_id, s.question_id
    FOR UPDATE OF s
  ), decided AS (
    SELECT p.user_id, p.exam_id, p.question_id, p.came_sections, p.best_training_id, p.best_answered_at,
      p.best_started_at, p.best_correct, c.sections, c.last_training_id, c.last_answered_at, c.last_started_at,
      c.last_correct,
      p.occurrence_removed OR coalesce(c.last_training_id = ANY (p.gone_checked) AND (p.best_training_id IS NULL
        OR (p.best_answered_at, p.best_started_at, p.best_training_id)
           < (c.last_answered_at, c.last_started_at, c.last_training_id)), false) AS recompute,
      p.best_training_id IS NOT NULL AND (c.last_training_id IS NULL
        OR (p.best_answered_at, p.best_started_at, p.best_training_id)
           >= (c.last_answered_at, c.last_started_at, c.last_training_id)) AS takes_best
    FROM p JOIN cur c USING (user_id, exam_id, question_id)
  ), final AS (
    SELECT d.user_id, d.exam_id, d.question_id, d.recompute, r.sections IS NOT NULL AS found,
      CASE WHEN d.recompute THEN r.sections
           ELSE ARRAY(SELECT DISTINCT x FROM unnest(d.sections || coalesce(d.came_sections, '{}')) x ORDER BY x) END
        AS sections,
      CASE WHEN d.recompute THEN r.training_id WHEN d.takes_best THEN d.best_training_id ELSE d.last_training_id END
        AS last_training_id,
      CASE WHEN d.recompute THEN r.answered_at WHEN d.takes_best THEN d.best_answered_at ELSE d.last_answered_at END
        AS last_answered_at,
      CASE WHEN d.recompute THEN r.started_at WHEN d.takes_best THEN d.best_started_at ELSE d.last_started_at END
        AS last_started_at,
      CASE WHEN d.recompute THEN r.correct WHEN d.takes_best THEN d.best_correct ELSE d.last_correct END
        AS last_correct
    FROM decided d
    LEFT JOIN LATERAL (
      SELECT array_agg(DISTINCT tr.section ORDER BY tr.section) AS sections,
             (array_agg(tr.id ORDER BY i.answered_at DESC, tr.started_at DESC, tr.id DESC)
                FILTER (WHERE i.correct IS NOT NULL))[1] AS training_id,
             (array_agg(i.answered_at ORDER BY i.answered_at DESC, tr.started_at DESC, tr.id DESC)
                FILTER (WHERE i.correct IS NOT NULL))[1] AS answered_at,
             (array_agg(tr.started_at ORDER BY i.answered_at DESC, tr.started_at DESC, tr.id DESC)
                FILTER (WHERE i.correct IS NOT NULL))[1] AS started_at,
             (array_agg(i.correct ORDER BY i.answered_at DESC, tr.started_at DESC, tr.id DESC)
                FILTER (WHERE i.correct IS NOT NULL))[1] AS correct
      FROM trainings tr JOIN training_items i ON i.training_id = tr.id AND i.question_id = d.question_id
      WHERE d.recompute AND tr.user_id = d.user_id AND tr.exam_id = d.exam_id AND tr.id IS DISTINCT FROM leaving
    ) r ON true
  ), removed AS (
    DELETE FROM user_question_state s USING final f
    WHERE f.recompute AND NOT f.found
      AND (s.user_id, s.exam_id, s.question_id) = (f.user_id, f.exam_id, f.question_id)
  )
  UPDATE user_question_state s
  SET sections = f.sections, last_training_id = f.last_training_id, last_answered_at = f.last_answered_at,
      last_started_at = f.last_started_at, last_correct = f.last_correct
  FROM final f
  WHERE (s.user_id, s.exam_id, s.question_id) = (f.user_id, f.exam_id, f.question_id)
    AND (NOT f.recompute OR f.found)
    AND (s.sections, s.last_training_id, s.last_answered_at, s.last_started_at, s.last_correct)
      IS DISTINCT FROM (f.sections, f.last_training_id, f.last_answered_at, f.last_started_at, f.last_correct);

  -- Задания, которых в этом экзамене у человека ещё не было: строка «видел» и, если есть, проверенный ответ.
  -- Одновременную вставку той же строки другой транзакцией разрешает слияние: разделы — вместе, ответ — более поздний.
  INSERT INTO user_question_state AS s (user_id, exam_id, question_id, sections, last_training_id, last_answered_at,
                                        last_started_at, last_correct)
  SELECT p.user_id, p.exam_id, p.question_id, p.came_sections, p.best_training_id, p.best_answered_at,
         p.best_started_at, p.best_correct
  FROM training_item_states(gone, came, leaving) p
  WHERE p.has_came AND NOT EXISTS (
    SELECT 1 FROM user_question_state x
    WHERE (x.user_id, x.exam_id, x.question_id) = (p.user_id, p.exam_id, p.question_id))
  ORDER BY p.user_id, p.exam_id, p.question_id
  ON CONFLICT (user_id, exam_id, question_id) DO UPDATE
    SET sections = ARRAY(SELECT DISTINCT x FROM unnest(s.sections || excluded.sections) x ORDER BY x),
        last_training_id = CASE WHEN answer_newer(excluded.last_answered_at, excluded.last_started_at, excluded.last_training_id, s.last_answered_at, s.last_started_at, s.last_training_id) THEN excluded.last_training_id ELSE s.last_training_id END,
        last_answered_at = CASE WHEN answer_newer(excluded.last_answered_at, excluded.last_started_at, excluded.last_training_id, s.last_answered_at, s.last_started_at, s.last_training_id) THEN excluded.last_answered_at ELSE s.last_answered_at END,
        last_started_at = CASE WHEN answer_newer(excluded.last_answered_at, excluded.last_started_at, excluded.last_training_id, s.last_answered_at, s.last_started_at, s.last_training_id) THEN excluded.last_started_at ELSE s.last_started_at END,
        last_correct = CASE WHEN answer_newer(excluded.last_answered_at, excluded.last_started_at, excluded.last_training_id, s.last_answered_at, s.last_started_at, s.last_training_id) THEN excluded.last_correct ELSE s.last_correct END;
END $$;
-- +goose StatementEnd

-- Триггеры позиций: одна функция на три события (таблица переходов допускает только одно событие на триггер).
-- В UPDATE версии, где ничего значимого не поменялось (флажок, выбор без смены верности и времени), взаимно гасятся.
-- +goose StatementBegin
CREATE FUNCTION training_items_rollups() RETURNS trigger LANGUAGE plpgsql
SET plan_cache_mode = force_generic_plan AS $$
DECLARE
  gone training_item_version[] := '{}';
  came training_item_version[] := '{}';
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT coalesce(array_agg(ROW(n.training_id, n.question_id, n.answered_at, n.correct)::training_item_version), '{}')
    INTO came FROM new_items n;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT coalesce(array_agg(ROW(o.training_id, o.question_id, o.answered_at, o.correct)::training_item_version), '{}')
    INTO gone FROM old_items o;
  ELSE
    SELECT coalesce(array_agg(ROW(d.training_id, d.question_id, d.answered_at, d.correct)::training_item_version), '{}')
    INTO gone FROM (
      SELECT o.training_id, o.question_id, o.answered_at, o.correct FROM old_items o
      EXCEPT ALL
      SELECT n.training_id, n.question_id, n.answered_at, n.correct FROM new_items n
    ) d;
    SELECT coalesce(array_agg(ROW(d.training_id, d.question_id, d.answered_at, d.correct)::training_item_version), '{}')
    INTO came FROM (
      SELECT n.training_id, n.question_id, n.answered_at, n.correct FROM new_items n
      EXCEPT ALL
      SELECT o.training_id, o.question_id, o.answered_at, o.correct FROM old_items o
    ) d;
  END IF;
  IF cardinality(gone) + cardinality(came) > 0 THEN
    PERFORM apply_training_item_changes(gone, came, NULL);
  END IF;
  RETURN NULL;
END $$;
-- +goose StatementEnd

CREATE TRIGGER training_items_rollups_insert AFTER INSERT ON training_items
  REFERENCING NEW TABLE AS new_items FOR EACH STATEMENT EXECUTE FUNCTION training_items_rollups();
CREATE TRIGGER training_items_rollups_update AFTER UPDATE ON training_items
  REFERENCING OLD TABLE AS old_items NEW TABLE AS new_items FOR EACH STATEMENT EXECUTE FUNCTION training_items_rollups();
CREATE TRIGGER training_items_rollups_delete AFTER DELETE ON training_items
  REFERENCING OLD TABLE AS old_items FOR EACH STATEMENT EXECUTE FUNCTION training_items_rollups();

-- Тренировка уходит целиком (удаление) или меняет то, по чему разложены сводки (человек, экзамен, раздел, начало —
-- код этого не делает, но тесты двигают started_at): BEFORE вычитает её позиции, пока они ещё на месте и связаны со
-- старыми значениями; AFTER UPDATE добавляет их уже с новыми. Удаление человека каскадом ничего не пересчитывает: его
-- сводки уходят тем же каскадом.
-- +goose StatementBegin
CREATE FUNCTION trainings_rollups_leave() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id) THEN
    PERFORM apply_training_item_changes(
      (SELECT coalesce(array_agg(ROW(i.training_id, i.question_id, i.answered_at, i.correct)::training_item_version), '{}')
       FROM training_items i WHERE i.training_id = OLD.id),
      '{}', OLD.id);
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE FUNCTION trainings_rollups_return() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM apply_training_item_changes(
    '{}',
    (SELECT coalesce(array_agg(ROW(i.training_id, i.question_id, i.answered_at, i.correct)::training_item_version), '{}')
     FROM training_items i WHERE i.training_id = NEW.id),
    NULL);
  RETURN NULL;
END $$;
-- +goose StatementEnd

CREATE TRIGGER trainings_rollups_delete BEFORE DELETE ON trainings
  FOR EACH ROW EXECUTE FUNCTION trainings_rollups_leave();
CREATE TRIGGER trainings_rollups_leave BEFORE UPDATE OF user_id, exam_id, section, started_at ON trainings
  FOR EACH ROW WHEN ((OLD.user_id, OLD.exam_id, OLD.section, OLD.started_at)
    IS DISTINCT FROM (NEW.user_id, NEW.exam_id, NEW.section, NEW.started_at))
  EXECUTE FUNCTION trainings_rollups_leave();
CREATE TRIGGER trainings_rollups_return AFTER UPDATE OF user_id, exam_id, section, started_at ON trainings
  FOR EACH ROW WHEN ((OLD.user_id, OLD.exam_id, OLD.section, OLD.started_at)
    IS DISTINCT FROM (NEW.user_id, NEW.exam_id, NEW.section, NEW.started_at))
  EXECUTE FUNCTION trainings_rollups_return();

-- Тип задания — ключ счётчиков. Импорт не меняет задания, бывшие в тренировках (questionset.Apply), но seed-dev и
-- правка руками могут: счётчики всех, кто на него отвечал, переезжают со старого типа на новый.
-- +goose StatementBegin
CREATE FUNCTION questions_rollups_type() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  deltas user_answer_stats[];
BEGIN
  PERFORM lock_answer_rollups(ARRAY(
    SELECT DISTINCT tr.user_id FROM training_items i JOIN trainings tr ON tr.id = i.training_id
    WHERE i.question_id = NEW.id));
  SELECT coalesce(array_agg(ROW(d.user_id, d.exam_id, d.section, d.question_type, d.total, d.correct)::user_answer_stats
                            ORDER BY d.user_id, d.exam_id, d.section, d.question_type), '{}')
  INTO deltas
  FROM (
    SELECT a.user_id, a.exam_id, a.section, k.question_type, k.sign * a.total AS total, k.sign * a.correct AS correct
    FROM (
      SELECT tr.user_id, tr.exam_id, tr.section, count(*)::integer AS total,
             count(*) FILTER (WHERE i.correct)::integer AS correct
      FROM training_items i JOIN trainings tr ON tr.id = i.training_id
      WHERE i.question_id = NEW.id AND i.correct IS NOT NULL
      GROUP BY tr.user_id, tr.exam_id, tr.section
    ) a
    CROSS JOIN (VALUES (OLD.question_type, -1), (NEW.question_type, 1)) AS k (question_type, sign)
  ) d;
  PERFORM apply_answer_stat_deltas(deltas);
  RETURN NULL;
END $$;
-- +goose StatementEnd

CREATE TRIGGER questions_rollups_type AFTER UPDATE OF question_type ON questions
  FOR EACH ROW WHEN (OLD.question_type IS DISTINCT FROM NEW.question_type)
  EXECUTE FUNCTION questions_rollups_type();

-- Занятия словами: первый и последний ответ. Вставка только расширяет отрезок; замена и удаление попытки —
-- пересчёт по попыткам занятия (первичный ключ). Ответы удалённого занятия не трогают ничего.
-- +goose StatementBegin
CREATE FUNCTION word_session_answers_rollups() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  touched uuid[];
BEGIN
  -- Только общий замок: строка занятия принадлежит одному занятию, его ответы и так идут по очереди (LockWordSession).
  PERFORM pg_advisory_xact_lock_shared(73001, 0);
  IF TG_OP = 'INSERT' THEN
    UPDATE word_sessions ws
    SET first_answered_at = least(ws.first_answered_at, n.first_at),
        last_answered_at = greatest(ws.last_answered_at, n.last_at)
    FROM (
      SELECT a.session_id, min(a.answered_at) AS first_at, max(a.answered_at) AS last_at
      FROM new_answers a GROUP BY a.session_id
    ) n
    WHERE ws.id = n.session_id
      AND (ws.first_answered_at, ws.last_answered_at)
        IS DISTINCT FROM (least(ws.first_answered_at, n.first_at), greatest(ws.last_answered_at, n.last_at));
    RETURN NULL;
  ELSIF TG_OP = 'UPDATE' THEN
    SELECT array_agg(DISTINCT x.session_id) INTO touched
    FROM (SELECT o.session_id FROM old_answers o UNION ALL SELECT n.session_id FROM new_answers n) x;
  ELSE
    SELECT array_agg(DISTINCT o.session_id) INTO touched FROM old_answers o;
  END IF;
  UPDATE word_sessions ws SET first_answered_at = r.first_at, last_answered_at = r.last_at
  FROM (
    SELECT x.session_id, min(a.answered_at) AS first_at, max(a.answered_at) AS last_at
    FROM unnest(touched) AS x (session_id)
    LEFT JOIN word_session_answers a ON a.session_id = x.session_id
    GROUP BY x.session_id
  ) r
  WHERE ws.id = r.session_id
    AND (ws.first_answered_at, ws.last_answered_at) IS DISTINCT FROM (r.first_at, r.last_at);
  RETURN NULL;
END $$;
-- +goose StatementEnd

CREATE TRIGGER word_session_answers_rollups_insert AFTER INSERT ON word_session_answers
  REFERENCING NEW TABLE AS new_answers FOR EACH STATEMENT EXECUTE FUNCTION word_session_answers_rollups();
CREATE TRIGGER word_session_answers_rollups_update AFTER UPDATE ON word_session_answers
  REFERENCING OLD TABLE AS old_answers NEW TABLE AS new_answers FOR EACH STATEMENT
  EXECUTE FUNCTION word_session_answers_rollups();
CREATE TRIGGER word_session_answers_rollups_delete AFTER DELETE ON word_session_answers
  REFERENCING OLD TABLE AS old_answers FOR EACH STATEMENT EXECUTE FUNCTION word_session_answers_rollups();

-- TRUNCATE обходит построчные и операторные триггеры удаления — после него сводки пересобираются целиком.
-- +goose StatementBegin
CREATE FUNCTION answer_rollups_truncated() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM rebuild_answer_rollups(true);
  RETURN NULL;
END $$;
-- +goose StatementEnd

CREATE TRIGGER trainings_rollups_truncate AFTER TRUNCATE ON trainings
  FOR EACH STATEMENT EXECUTE FUNCTION answer_rollups_truncated();
CREATE TRIGGER training_items_rollups_truncate AFTER TRUNCATE ON training_items
  FOR EACH STATEMENT EXECUTE FUNCTION answer_rollups_truncated();
CREATE TRIGGER word_session_answers_rollups_truncate AFTER TRUNCATE ON word_session_answers
  FOR EACH STATEMENT EXECUTE FUNCTION answer_rollups_truncated();

-- Заполнение из истории одним проходом: данных в бою мало (на 10 тыс. учеников с 10 млн позиций прототип заполнял
-- минуты). Таблицы блокирует сама пересборка до конца транзакции миграции, поэтому ответ прежнего сервера не
-- проскочит между заполнением и триггерами.
SELECT rebuild_answer_rollups(true);

-- Окна (неделя, месяц, 30 суток, 8 недель) читают только сессии с ответом в окне; первый ответ календаря — из
-- тех же строк индекса.
CREATE INDEX trainings_user_exam_answered_idx ON trainings (user_id, exam_id, last_answered_at)
  INCLUDE (first_answered_at) WHERE last_answered_at IS NOT NULL;
CREATE INDEX word_sessions_user_exam_answered_idx ON word_sessions (user_id, exam_id, last_answered_at)
  INCLUDE (first_answered_at) WHERE last_answered_at IS NOT NULL;
-- «Ошибки» главной: последний проверенный ответ неверный.
CREATE INDEX user_question_state_mistakes_idx ON user_question_state (user_id, exam_id)
  INCLUDE (question_id) WHERE last_correct = false;
-- Узкие копии одобренных заданий: строки questions широкие (условие и разбор), и любой проход по ним читал всю
-- таблицу (771 страница на синтетике). По теме — подбор и счёт конструктора; по id — «ошибки» ищут формы своих
-- заданий точечно (у обычного ученика 0,15 мс против 1,7 мс хешем по всему банку).
CREATE INDEX questions_approved_forms_idx ON questions (topic_id, question_type)
  INCLUDE (id, difficulty, passage_id, figure_id, usage) WHERE status = 'approved';
CREATE INDEX questions_approved_id_forms_idx ON questions (id)
  INCLUDE (question_type, passage_id, figure_id) WHERE status = 'approved';
ANALYZE trainings, word_sessions, user_answer_stats, user_question_state;

-- +goose Down
DROP INDEX questions_approved_id_forms_idx;
DROP INDEX questions_approved_forms_idx;
DROP TRIGGER word_session_answers_rollups_truncate ON word_session_answers;
DROP TRIGGER training_items_rollups_truncate ON training_items;
DROP TRIGGER trainings_rollups_truncate ON trainings;
DROP FUNCTION answer_rollups_truncated();
DROP TRIGGER word_session_answers_rollups_delete ON word_session_answers;
DROP TRIGGER word_session_answers_rollups_update ON word_session_answers;
DROP TRIGGER word_session_answers_rollups_insert ON word_session_answers;
DROP FUNCTION word_session_answers_rollups();
DROP TRIGGER questions_rollups_type ON questions;
DROP FUNCTION questions_rollups_type();
DROP TRIGGER trainings_rollups_return ON trainings;
DROP TRIGGER trainings_rollups_leave ON trainings;
DROP TRIGGER trainings_rollups_delete ON trainings;
DROP FUNCTION trainings_rollups_return();
DROP FUNCTION trainings_rollups_leave();
DROP TRIGGER training_items_rollups_delete ON training_items;
DROP TRIGGER training_items_rollups_update ON training_items;
DROP TRIGGER training_items_rollups_insert ON training_items;
DROP FUNCTION training_items_rollups();
DROP FUNCTION apply_training_item_changes(training_item_version[], training_item_version[], uuid);
DROP FUNCTION answer_newer(timestamptz, timestamptz, uuid, timestamptz, timestamptz, uuid);
DROP FUNCTION training_item_states(training_item_version[], training_item_version[], uuid);
DROP FUNCTION apply_answer_stat_deltas(user_answer_stats[]);
DROP FUNCTION rebuild_answer_rollups(boolean);
DROP FUNCTION lock_answer_rollups(uuid[]);
DROP TYPE training_item_version;
DROP TABLE user_question_state;
DROP TABLE user_answer_stats;
ALTER TABLE word_sessions DROP CONSTRAINT word_sessions_answered_span_check,
  DROP COLUMN first_answered_at, DROP COLUMN last_answered_at;
ALTER TABLE trainings DROP CONSTRAINT trainings_answered_span_check,
  DROP COLUMN first_answered_at, DROP COLUMN last_answered_at;
ALTER TABLE training_items DROP CONSTRAINT training_items_verdict_answered_check;
