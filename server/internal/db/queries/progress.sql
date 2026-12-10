-- Разделы «Прогресса» за один проход по ответам. Каждый ответ ложится в корзину своей недели:
-- week_starts — начала второй…восьмой из восьми недель, поэтому корзина 0 — всё до второй недели, k — k-я
-- неделя. Нарастающий итог по корзинам считает Go: «на конец недели k» — корзины 0…k. Текущая неделя
-- кончается «сейчас» включительно, поэтому её точка — отдельные счётчики until_*. Нули справочника
-- остаются в ответе, как в GetHomeSections; total и correct — то же число, что на главной.
-- name: GetProgressSections :many
SELECT s.section,
       coalesce(width_bucket(i.answered_at, sqlc.arg(week_starts)::timestamptz[]), 0)::integer AS week,
       count(i.answered_at)::integer AS total,
       count(*) FILTER (WHERE i.correct)::integer AS correct,
       count(*) FILTER (WHERE i.answered_at <= sqlc.arg(before)::timestamptz)::integer AS before_total,
       count(*) FILTER (WHERE i.answered_at <= sqlc.arg(before)::timestamptz AND i.correct)::integer AS before_correct,
       count(*) FILTER (WHERE i.answered_at <= sqlc.arg(until)::timestamptz)::integer AS until_total,
       count(*) FILTER (WHERE i.answered_at <= sqlc.arg(until)::timestamptz AND i.correct)::integer AS until_correct
FROM exam_sections s
LEFT JOIN trainings tr ON tr.user_id = sqlc.arg(user_id) AND tr.exam_id = s.exam_id AND tr.section = s.section
LEFT JOIN training_items i ON i.training_id = tr.id AND i.correct IS NOT NULL
WHERE s.exam_id = sqlc.arg(exam_id)
GROUP BY s.section, s.position, week
ORDER BY s.position, week;

-- Точность по типам за всё время; порядок перечисления QuestionType передаёт Go из договора. Только типы, которые
-- клиент знает (X-Training-Capabilities): незнакомое значение перечисления сломало бы ему разбор всего ответа.
-- name: GetProgressTypes :many
SELECT tr.section, q.question_type, count(*)::integer AS total, count(*) FILTER (WHERE i.correct)::integer AS correct
FROM trainings tr
JOIN exam_sections s ON s.exam_id = tr.exam_id AND s.section = tr.section
JOIN training_items i ON i.training_id = tr.id
JOIN questions q ON q.id = i.question_id
WHERE tr.user_id = sqlc.arg(user_id) AND tr.exam_id = sqlc.arg(exam_id) AND i.correct IS NOT NULL
  AND q.question_type = ANY (sqlc.arg(known_types)::text[])
GROUP BY s.position, tr.section, q.question_type
ORDER BY s.position, array_position(sqlc.arg(type_order)::text[], q.question_type);

-- Самая слабая тема за окно — те же пороги и фильтры форм, что у GetHomeWeakSpot, но по теме.
-- Доля верных сравнивается в double precision: деление округляется корректно, поэтому равные дроби
-- (3/10 и 6/20) дают равные значения, и ничью решает topic_id. COLLATE "C" — побайтовый порядок id,
-- не зависящий от локали базы.
-- name: GetProgressWeakTopic :one
WITH answers AS (
  SELECT q.topic_id, q.question_type, i.correct
  FROM trainings tr
  JOIN training_items i ON i.training_id = tr.id
  JOIN questions q ON q.id = i.question_id
  WHERE tr.user_id = sqlc.arg(user_id) AND tr.exam_id = sqlc.arg(exam_id)
    AND q.question_type = ANY (sqlc.arg(supported_types)::text[])
    AND (sqlc.arg(with_passage)::boolean OR q.passage_id IS NULL)
    AND (sqlc.arg(with_figure)::boolean OR q.figure_id IS NULL)
    AND i.answered_at >= sqlc.arg(since)::timestamptz AND i.answered_at <= sqlc.arg(until)::timestamptz
    AND i.correct IS NOT NULL
), weakest AS (
  SELECT topic_id, count(*)::integer AS total, count(*) FILTER (WHERE correct)::integer AS correct
  FROM answers
  GROUP BY topic_id
  HAVING count(*) >= sqlc.arg(min_answers)::integer
    AND count(*) FILTER (WHERE correct) * 100 < count(*) * sqlc.arg(below_percent)::integer
  ORDER BY count(*) FILTER (WHERE correct)::double precision / count(*), topic_id COLLATE "C"
  LIMIT 1
)
SELECT w.topic_id, t.section, t.title_ru, t.title_en, w.total, w.correct,
       (SELECT a.question_type FROM answers a WHERE a.topic_id = w.topic_id
        GROUP BY a.question_type
        ORDER BY count(*) DESC, array_position(sqlc.arg(type_order)::text[], a.question_type)
        LIMIT 1)::text AS question_type
FROM weakest w JOIN topics t ON t.id = w.topic_id;

-- Самый ранний сохранённый ответ по экзамену — в тренировке или занятии словами: до какого месяца календарь
-- листается назад; ответов нет — pgx.ErrNoRows.
-- name: GetFirstAnswerAt :one
SELECT first.answered_at::timestamptz AS first_answer_at FROM (
  (SELECT i.answered_at
   FROM trainings tr JOIN training_items i ON i.training_id = tr.id
   WHERE tr.user_id = sqlc.arg(user_id) AND tr.exam_id = sqlc.arg(exam_id) AND i.answered_at IS NOT NULL
   ORDER BY i.answered_at LIMIT 1)
  UNION ALL
  (SELECT a.answered_at
   FROM word_sessions ws JOIN word_session_answers a ON a.session_id = ws.id
   WHERE ws.user_id = sqlc.arg(user_id) AND ws.exam_id = sqlc.arg(exam_id)
   ORDER BY a.answered_at LIMIT 1)
) first
ORDER BY first.answered_at LIMIT 1;

-- История: начатые и брошенные без ответа не показываются. Курсор — (started_at, id) последней строки
-- прошлой страницы; без курсора граница — бесконечность. Сравнение строк, а не OR с NULL: и в общем плане
-- подготовленного запроса Postgres выводит из него started_at <= граница как условие индекса
-- trainings_user_exam_started_idx, поэтому любая страница читает из индекса только свои строки, а
-- совпадения started_at досортировывает Incremental Sort по id.
-- Тренировка, которую клиент не откроет (getTraining ответил бы 409 unsupported_training: тип, текст или рисунок
-- вне X-Training-Capabilities — то же правило, что checkSession), в историю не попадает: в questionTypes не придёт
-- незнакомое клиенту значение. Фильтр — здесь, а не после выборки: страница остаётся полной, курсор — верным.
-- name: ListTrainingHistory :many
SELECT tr.id, tr.section, tr.question_types, tr.mode, tr.started_at, tr.finished_at, tr.time_limit_seconds,
       c.size, c.answered, c.correct
FROM trainings tr
CROSS JOIN LATERAL (
  SELECT count(*)::integer AS size,
         count(i.correct)::integer AS answered,
         count(*) FILTER (WHERE i.correct)::integer AS correct,
         coalesce(bool_and(q.question_type = ANY (sqlc.arg(supported_types)::text[])
           AND (sqlc.arg(with_passage)::boolean OR q.passage_id IS NULL)
           AND (sqlc.arg(with_figure)::boolean OR q.figure_id IS NULL)), true) AS compatible
  FROM training_items i JOIN questions q ON q.id = i.question_id
  WHERE i.training_id = tr.id
) c
WHERE tr.user_id = sqlc.arg(user_id) AND tr.exam_id = sqlc.arg(exam_id)
  AND (sqlc.narg(section)::text IS NULL OR tr.section = sqlc.narg(section)::text)
  AND (tr.started_at, tr.id) < (coalesce(sqlc.narg(cursor_started_at)::timestamptz, 'infinity'),
                                coalesce(sqlc.narg(cursor_id)::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff'))
  AND (tr.finished_at IS NOT NULL OR c.answered > 0)
  AND tr.question_types <@ sqlc.arg(supported_types)::text[] AND c.compatible
ORDER BY tr.started_at DESC, tr.id DESC
LIMIT sqlc.arg(page_size)::integer;
