-- Разделы «Прогресса». Каждый проверенный ответ ложится в корзину своей недели: week_starts — начала второй…восьмой
-- из восьми недель, поэтому корзина 0 — всё до второй недели, k — k-я неделя. Нарастающий итог по корзинам считает
-- Go: «на конец недели k» — корзины 0…k. Текущая неделя кончается «сейчас» включительно, поэтому её точка —
-- отдельные счётчики until_*. Нули справочника остаются в ответе, как в GetHomeSections; total и correct — то же
-- число, что на главной.
-- История читается только с начала окна recent_from = least(начало второй недели, before) — по тренировкам с
-- последним ответом в окне (индекс trainings_user_exam_answered_idx). Всё, что раньше, — одна строка корзины 0 на
-- раздел: сводка user_answer_stats за всё время минус окно. Эти ответы раньше recent_from, а значит раньше и before,
-- и until, поэтому входят во все три счётчика. Строк корзины 0 у раздела может быть две — Go их складывает.
-- name: GetProgressSections :many
WITH recent AS (
  SELECT tr.section,
         width_bucket(i.answered_at, sqlc.arg(week_starts)::timestamptz[])::integer AS week,
         count(*)::integer AS total,
         count(*) FILTER (WHERE i.correct)::integer AS correct,
         count(*) FILTER (WHERE i.answered_at <= sqlc.arg(before)::timestamptz)::integer AS before_total,
         count(*) FILTER (WHERE i.answered_at <= sqlc.arg(before)::timestamptz AND i.correct)::integer AS before_correct,
         count(*) FILTER (WHERE i.answered_at <= sqlc.arg(until)::timestamptz)::integer AS until_total,
         count(*) FILTER (WHERE i.answered_at <= sqlc.arg(until)::timestamptz AND i.correct)::integer AS until_correct
  FROM trainings tr JOIN training_items i ON i.training_id = tr.id
  WHERE tr.user_id = sqlc.arg(user_id) AND tr.exam_id = sqlc.arg(exam_id)
    AND tr.last_answered_at >= least((sqlc.arg(week_starts)::timestamptz[])[1], sqlc.arg(before)::timestamptz)
    AND i.answered_at >= least((sqlc.arg(week_starts)::timestamptz[])[1], sqlc.arg(before)::timestamptz)
    AND i.correct IS NOT NULL
  GROUP BY tr.section, week
), earlier AS (
  SELECT s.section, s.position,
         (coalesce(a.total, 0) - coalesce(r.total, 0))::integer AS total,
         (coalesce(a.correct, 0) - coalesce(r.correct, 0))::integer AS correct
  FROM exam_sections s
  LEFT JOIN (
    SELECT u.section, sum(u.total) AS total, sum(u.correct) AS correct FROM user_answer_stats u
    WHERE u.user_id = sqlc.arg(user_id) AND u.exam_id = sqlc.arg(exam_id)
    GROUP BY u.section
  ) a ON a.section = s.section
  LEFT JOIN (SELECT section, sum(total) AS total, sum(correct) AS correct FROM recent GROUP BY section) r
    ON r.section = s.section
  WHERE s.exam_id = sqlc.arg(exam_id)
)
SELECT x.section, x.week, x.total, x.correct, x.before_total, x.before_correct, x.until_total, x.until_correct
FROM (
  SELECT e.section, e.position, 0 AS week, e.total, e.correct, e.total AS before_total, e.correct AS before_correct,
         e.total AS until_total, e.correct AS until_correct
  FROM earlier e
  UNION ALL
  SELECT r.section, s.position, r.week, r.total, r.correct, r.before_total, r.before_correct, r.until_total,
         r.until_correct
  FROM recent r JOIN exam_sections s ON s.exam_id = sqlc.arg(exam_id) AND s.section = r.section
) x
ORDER BY x.position, x.week;

-- Точность по типам за всё время — из сводки user_answer_stats; порядок перечисления QuestionType передаёт Go из
-- договора. Только типы, которые клиент знает (X-Training-Capabilities): незнакомое значение перечисления сломало бы
-- ему разбор всего ответа. Строк с нулём в сводке нет — тип без проверенных ответов не попадает в ответ, как раньше.
-- name: GetProgressTypes :many
SELECT u.section, u.question_type, u.total, u.correct
FROM user_answer_stats u
JOIN exam_sections s ON s.exam_id = u.exam_id AND s.section = u.section
WHERE u.user_id = sqlc.arg(user_id) AND u.exam_id = sqlc.arg(exam_id)
  AND u.question_type = ANY (sqlc.arg(known_types)::text[])
ORDER BY s.position, array_position(sqlc.arg(type_order)::text[], u.question_type);

-- Самая слабая тема за окно — те же пороги и фильтр форм (question_fits), что у GetHomeWeakSpot, но по теме; тип темы
-- выбирает порядок договора (type_order).
-- Доля верных сравнивается в double precision: деление округляется корректно, поэтому равные дроби
-- (3/10 и 6/20) дают равные значения, и ничью решает topic_id. COLLATE "C" — побайтовый порядок id,
-- не зависящий от локали базы. Окно читает только тренировки с последним ответом в окне.
-- name: GetProgressWeakTopic :one
WITH answers AS (
  SELECT q.topic_id, q.question_type, i.correct
  FROM trainings tr
  JOIN training_items i ON i.training_id = tr.id
  JOIN questions q ON q.id = i.question_id
  WHERE tr.user_id = sqlc.arg(user_id) AND tr.exam_id = sqlc.arg(exam_id)
    AND tr.last_answered_at >= sqlc.arg(since)::timestamptz
    AND question_fits(q.question_type, q.passage_id, q.figure_id, sqlc.arg(supported_types)::text[],
                      sqlc.arg(with_passage)::boolean, sqlc.arg(with_figure)::boolean)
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
-- листается назад; ответов нет — pgx.ErrNoRows. Первый ответ каждой сессии — столбец first_answered_at (миграция
-- 00020); строки читаются только из индексов *_user_exam_answered_idx, где он лежит рядом с ключом.
-- name: GetFirstAnswerAt :one
SELECT first.answered_at::timestamptz AS first_answer_at FROM (
  SELECT tr.first_answered_at AS answered_at FROM trainings tr
  WHERE tr.user_id = sqlc.arg(user_id) AND tr.exam_id = sqlc.arg(exam_id) AND tr.last_answered_at IS NOT NULL
  UNION ALL
  SELECT ws.first_answered_at FROM word_sessions ws
  WHERE ws.user_id = sqlc.arg(user_id) AND ws.exam_id = sqlc.arg(exam_id) AND ws.last_answered_at IS NOT NULL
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
         coalesce(bool_and(question_fits(q.question_type, q.passage_id, q.figure_id, sqlc.arg(supported_types)::text[],
             sqlc.arg(with_passage)::boolean, sqlc.arg(with_figure)::boolean)), true) AS compatible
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
