package migrations_test

import (
	"context"
	"fmt"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// Сводки статистики (00020) держат триггеры. Здесь — что после любой записи (ответы «Практики» и «Проверки», пустой
// ответ, импорт с ответами, правка руками, удаление позиции, тренировки и человека, смена начала, человека и раздела
// тренировки, смена типа задания, занятия словами, TRUNCATE) сводки равны пересчёту с нуля тем же SQL, что у команды
// rebuild-stats (rebuild_answer_rollups(false) — число расходящихся строк каждой сводки).

type rollupsDB struct {
	t    *testing.T
	pool *pgxpool.Pool
}

// rollupSection — экзамен и раздел с темой и её заданиями.
type rollupSection struct {
	exam, section, topic string
	questions            []uuid.UUID
}

var rollupTypes = []string{"text_completion", "sentence_equivalence", "quantitative_comparison", "multiple_choice"}

func newRollupsDB(t *testing.T) (rollupsDB, []rollupSection) {
	t.Helper()
	r := rollupsDB{t: t, pool: testdb.New(t)}
	sections := []rollupSection{
		{exam: "gre", section: "verbal", topic: "rollup-v"},
		{exam: "gre", section: "quant", topic: "rollup-q"},
		{exam: "toefl", section: "reading", topic: "rollup-r"},
	}
	for i := range sections {
		s := &sections[i]
		r.exec(`INSERT INTO topics (id, exam_id, section, title_ru, title_en) VALUES ($1, $2, $3, 'Тема', 'Topic')`,
			s.topic, s.exam, s.section)
		for k := range 4 {
			id := uuid.MustParse(fmt.Sprintf("00000000-0000-4000-8000-0000000%02d%03d", i, k))
			r.exec(`INSERT INTO questions (id, question_type, topic_id, difficulty, status, body, answer, explanation)
				VALUES ($1, $2, $3, 'easy', 'approved', '{}', ARRAY['A'], '{}')`, id, rollupTypes[k%len(rollupTypes)], s.topic)
			s.questions = append(s.questions, id)
		}
	}
	return r, sections
}

func (r rollupsDB) exec(query string, args ...any) {
	r.t.Helper()
	if _, err := r.pool.Exec(r.t.Context(), query, args...); err != nil {
		r.t.Fatalf("%s: %v", query, err)
	}
}

func (r rollupsDB) user() uuid.UUID {
	r.t.Helper()
	return r.uuid(`INSERT INTO users (name) VALUES ('Ученик') RETURNING id`)
}

func (r rollupsDB) uuid(query string, args ...any) uuid.UUID {
	r.t.Helper()
	var id uuid.UUID
	if err := r.pool.QueryRow(r.t.Context(), query, args...).Scan(&id); err != nil {
		r.t.Fatalf("%s: %v", query, err)
	}
	return id
}

// text — первая строка запроса одним текстом (столбцы через «|», NULL — «-»); нет строки — «none».
func (r rollupsDB) text(query string, args ...any) string {
	r.t.Helper()
	rows, err := r.pool.Query(r.t.Context(), query, args...)
	if err != nil {
		r.t.Fatalf("%s: %v", query, err)
	}
	defer rows.Close()
	var lines []string
	for rows.Next() {
		values, err := rows.Values()
		if err != nil {
			r.t.Fatal(err)
		}
		cells := make([]string, len(values))
		for i, v := range values {
			switch v := v.(type) {
			case nil:
				cells[i] = "-"
			case time.Time:
				cells[i] = v.UTC().Format("15:04")
			default:
				cells[i] = fmt.Sprint(v)
			}
		}
		lines = append(lines, strings.Join(cells, "|"))
	}
	if err := rows.Err(); err != nil {
		r.t.Fatal(err)
	}
	if len(lines) == 0 {
		return "none"
	}
	return strings.Join(lines, "; ")
}

// diverged — сводки, расходящиеся с пересчётом, и число строк; пусто — все совпадают.
func (r rollupsDB) diverged() string {
	r.t.Helper()
	got := r.text(`SELECT rollup, diverged FROM rebuild_answer_rollups(false) WHERE diverged <> 0`)
	if got == "none" {
		return ""
	}
	return got
}

func (r rollupsDB) matches(step string) {
	r.t.Helper()
	if d := r.diverged(); d != "" {
		r.t.Fatalf("after %s the rollups diverge from a recount: %s", step, d)
	}
}

// training — тренировка с позициями; ответы — пары (время, верность), nil — позиция без ответа.
func (r rollupsDB) training(user uuid.UUID, s rollupSection, mode string, started time.Time, questions ...uuid.UUID) uuid.UUID {
	r.t.Helper()
	id := r.uuid(`INSERT INTO trainings (user_id, mode, section, question_types, request, started_at, exam_id)
		VALUES ($1, $2, $3, ARRAY['text_completion'], '{}', $4, $5) RETURNING id`, user, mode, s.section, started, s.exam)
	r.exec(`INSERT INTO training_items (training_id, position, question_id)
		SELECT $1, (p.ord - 1)::smallint, p.q FROM unnest($2::uuid[]) WITH ORDINALITY AS p (q, ord)`, id, questions)
	return id
}

// answer — ответ на позицию так же, как SaveTrainingAnswer: «Практика» оставляет первый, «Проверка» — самый поздний.
func (r rollupsDB) answer(training uuid.UUID, position int, at time.Time, correct *bool, keepFirst bool) {
	r.t.Helper()
	r.exec(`UPDATE training_items SET answered_at = $3, correct = $4
		WHERE training_id = $1 AND position = $2 AND (answered_at IS NULL OR (NOT $5 AND answered_at <= $3))`,
		training, position, at, correct, keepFirst)
}

func rollupAt(minute int) time.Time {
	return time.Date(2026, 3, 2, 10, 0, 0, 0, time.UTC).Add(time.Duration(minute) * time.Minute)
}

var (
	yes = new(true)
	no  = new(false)
)

// Каждая дельта — отдельный сценарий с ожидаемыми числами: так видно, какая именно сломалась, а не только что
// сводка разошлась с пересчётом.
func TestAnswerRollupDeltas(t *testing.T) {
	t.Parallel()
	state := `SELECT last_correct, last_answered_at FROM user_question_state WHERE user_id = $1 AND question_id = $2`
	stats := `SELECT section, question_type, total, correct FROM user_answer_stats WHERE user_id = $1
		ORDER BY section, question_type`
	span := `SELECT first_answered_at, last_answered_at FROM trainings WHERE id = $1`

	t.Run("start and answers", func(t *testing.T) {
		t.Parallel()
		r, s := newRollupsDB(t)
		u := r.user()
		v := s[0]
		tr := r.training(u, v, "practice", rollupAt(0), v.questions[0], v.questions[1])
		r.matches("start")
		if got := r.text(state, u, v.questions[0]); got != "-|-" {
			t.Fatalf("a question in a training is seen without an answer: %s", got)
		}
		if got := r.text(span, tr); got != "-|-" {
			t.Fatalf("no answers, no span: %s", got)
		}
		r.answer(tr, 0, rollupAt(5), yes, true)
		r.answer(tr, 0, rollupAt(6), no, true) // «Практика» оставляет первый ответ
		r.answer(tr, 1, rollupAt(3), nil, true)
		r.matches("practice answers")
		if got := r.text(stats, u); got != "verbal|text_completion|1|1" {
			t.Fatalf("an empty answer is not counted, the first practice answer is: %s", got)
		}
		if got := r.text(state, u, v.questions[0]); got != "true|10:05" {
			t.Fatalf("latest answer: %s", got)
		}
		if got := r.text(span, tr); got != "10:03|10:05" {
			t.Fatalf("span counts the empty answer too (activity time): %s", got)
		}
	})

	t.Run("check overwrites, an empty answer over the latest falls back to an earlier training", func(t *testing.T) {
		t.Parallel()
		r, s := newRollupsDB(t)
		u := r.user()
		v := s[0]
		q := v.questions[0]
		early := r.training(u, v, "check", rollupAt(0), q)
		r.answer(early, 0, rollupAt(1), no, false)
		late := r.training(u, v, "check", rollupAt(10), q)
		r.answer(late, 0, rollupAt(11), no, false)
		r.answer(late, 0, rollupAt(12), yes, false)
		r.matches("check overwrite")
		if got := r.text(state, u, q); got != "true|10:12" {
			t.Fatalf("a later check answer replaces the latest: %s", got)
		}
		if got := r.text(stats, u); got != "verbal|text_completion|2|1" {
			t.Fatalf("an overwrite moves correct, not total: %s", got)
		}
		r.answer(late, 0, rollupAt(13), nil, false)
		r.matches("empty answer over the latest")
		if got := r.text(state, u, q); got != "false|10:01" {
			t.Fatalf("the earlier training's answer becomes the latest again: %s", got)
		}
		if got := r.text(stats, u); got != "verbal|text_completion|1|0" {
			t.Fatalf("an empty answer leaves the counts: %s", got)
		}
		r.answer(early, 0, rollupAt(14), nil, false)
		r.matches("every answer emptied")
		if got := r.text(stats, u); got != "none" {
			t.Fatalf("a row that drops to zero is removed: %s", got)
		}
		if got := r.text(state, u, q); got != "-|-" {
			t.Fatalf("still seen without an answer: %s", got)
		}
	})

	t.Run("out of order and ties", func(t *testing.T) {
		t.Parallel()
		r, s := newRollupsDB(t)
		u := r.user()
		v := s[0]
		q := v.questions[0]
		a := r.training(u, v, "check", rollupAt(0), q)
		r.answer(a, 0, rollupAt(20), yes, false)
		b := r.training(u, v, "check", rollupAt(5), q)
		r.answer(b, 0, rollupAt(15), no, false) // старый ответ другого устройства пришёл позже
		r.matches("older answer later")
		if got := r.text(state, u, q); got != "true|10:20" {
			t.Fatalf("an older answer does not replace the latest: %s", got)
		}
		c := r.training(u, v, "check", rollupAt(7), q)
		r.answer(c, 0, rollupAt(20), no, false)
		r.matches("tie on the answer time")
		if got := r.text(state, u, q); got != "false|10:20" {
			t.Fatalf("on a tie the later started training wins: %s", got)
		}
		r.exec(`UPDATE trainings SET started_at = $2 WHERE id = $1`, c, rollupAt(-5))
		r.matches("start moved back")
		if got := r.text(state, u, q); got != "true|10:20" {
			t.Fatalf("moving the start re-decides the tie: %s", got)
		}
		r.exec(`UPDATE trainings SET started_at = $2 WHERE id = $1`, c, rollupAt(0))
		r.matches("same start")
		winner := r.text(`SELECT last_training_id::text FROM user_question_state WHERE user_id = $1 AND question_id = $2`, u, q)
		if want := max(a.String(), c.String()); winner != want {
			t.Fatalf("on a tie of answer and start the bigger training id wins: %s, want %s", winner, want)
		}
	})

	t.Run("tie inside one statement", func(t *testing.T) {
		t.Parallel()
		r, s := newRollupsDB(t)
		u := r.user()
		v := s[0]
		q := v.questions[0]
		// Больший id — у раньше начатой: порядок только по id выбрал бы её, а main решает ничью началом.
		for _, tr := range []struct {
			id      string
			started time.Time
		}{{"ffffffff-ffff-4fff-8fff-ffffffffffff", rollupAt(0)}, {"00000000-0000-4000-8000-00000000000b", rollupAt(5)}} {
			r.exec(`INSERT INTO trainings (id, user_id, mode, section, question_types, request, started_at, exam_id)
				VALUES ($1, $2, 'check', 'verbal', ARRAY['text_completion'], '{}', $3, 'gre')`, tr.id, u, tr.started)
			r.exec(`INSERT INTO training_items (training_id, position, question_id) VALUES ($1, 0, $2)`, tr.id, q)
		}
		r.exec(`UPDATE training_items SET answered_at = $2,
			correct = (training_id = '00000000-0000-4000-8000-00000000000b') WHERE question_id = $1`, q, rollupAt(9))
		r.matches("two answers with one time in one statement")
		if got := r.text(state, u, q); got != "true|10:09" {
			t.Fatalf("the later started training wins a tie inside one statement: %s", got)
		}
	})

	t.Run("one question in two sections of an exam", func(t *testing.T) {
		t.Parallel()
		r, s := newRollupsDB(t)
		u := r.user()
		v, qn := s[0], s[1]
		q := v.questions[0] // мимо API: задание «Вербального» и в тренировке «Математики»
		sections := `SELECT array_to_string(sections, ','), last_correct FROM user_question_state WHERE user_id = $1`
		verbal := r.training(u, v, "check", rollupAt(0), q)
		r.answer(verbal, 0, rollupAt(1), no, false)
		quant := r.training(u, qn, "check", rollupAt(5), q)
		r.matches("second section")
		if got := r.text(sections, u); got != "quant,verbal|false" {
			t.Fatalf("seen in both sections, the latest answer is the exam's: %s", got)
		}
		r.answer(quant, 0, rollupAt(6), yes, false)
		r.matches("answer in the second section")
		if got := r.text(sections, u); got != "quant,verbal|true" {
			t.Fatalf("the latest answer of the exam wins across sections: %s", got)
		}
		r.exec(`DELETE FROM trainings WHERE id = $1`, quant)
		r.matches("second section gone")
		if got := r.text(sections, u); got != "verbal|false" {
			t.Fatalf("the section and its answer go with the training: %s", got)
		}
	})

	t.Run("deletes", func(t *testing.T) {
		t.Parallel()
		r, s := newRollupsDB(t)
		u, other := r.user(), r.user()
		v := s[0]
		q := v.questions[0]
		a := r.training(u, v, "check", rollupAt(0), q, v.questions[1])
		r.answer(a, 0, rollupAt(1), yes, false)
		r.answer(a, 1, rollupAt(2), no, false)
		b := r.training(u, v, "check", rollupAt(10), q)
		r.answer(b, 0, rollupAt(11), no, false)
		keep := r.training(other, v, "check", rollupAt(0), q)
		r.answer(keep, 0, rollupAt(1), yes, false)
		r.exec(`DELETE FROM training_items WHERE training_id = $1 AND position = 1`, a)
		r.matches("position deleted")
		if got := r.text(state, u, v.questions[1]); got != "none" {
			t.Fatalf("a question in no training is not seen: %s", got)
		}
		if got := r.text(span, a); got != "10:01|10:01" {
			t.Fatalf("the span is recounted without the deleted answer: %s", got)
		}
		r.exec(`DELETE FROM trainings WHERE id = $1`, b)
		r.matches("training deleted")
		if got := r.text(state, u, q); got != "true|10:01" {
			t.Fatalf("the latest answer of the deleted training gives way: %s", got)
		}
		r.exec(`DELETE FROM users WHERE id = $1`, u)
		r.matches("user deleted")
		if got := r.text(`SELECT count(*) FROM user_question_state WHERE user_id = $1`, u); got != "0" {
			t.Fatalf("summaries go with the user: %s", got)
		}
		if got := r.text(stats, other); got != "verbal|text_completion|1|1" {
			t.Fatalf("someone else's summaries stay: %s", got)
		}
	})

	t.Run("training moves to another user and section, the question type changes", func(t *testing.T) {
		t.Parallel()
		r, s := newRollupsDB(t)
		u, other := r.user(), r.user()
		v := s[0]
		tr := r.training(u, v, "check", rollupAt(0), v.questions[0])
		r.answer(tr, 0, rollupAt(1), no, false)
		r.exec(`UPDATE trainings SET user_id = $2 WHERE id = $1`, tr, other)
		r.matches("user changed")
		if got := r.text(stats, u) + " / " + r.text(stats, other); got != "none / verbal|text_completion|1|0" {
			t.Fatalf("counts move with the training: %s", got)
		}
		r.exec(`UPDATE trainings SET exam_id = 'toefl', section = 'reading' WHERE id = $1`, tr)
		r.matches("section changed")
		if got := r.text(`SELECT exam_id, array_to_string(sections, ','), last_correct FROM user_question_state WHERE user_id = $1`, other); got != "toefl|reading|false" {
			t.Fatalf("the state follows the training's exam and section: %s", got)
		}
		r.exec(`UPDATE questions SET question_type = 'sentence_equivalence' WHERE id = $1`, v.questions[0])
		r.matches("question type changed")
		if got := r.text(stats, other); got != "reading|sentence_equivalence|1|0" {
			t.Fatalf("counts move to the new type: %s", got)
		}
	})

	t.Run("imported answers and one statement over many trainings", func(t *testing.T) {
		t.Parallel()
		r, s := newRollupsDB(t)
		u := r.user()
		v, qn := s[0], s[1]
		a := r.uuid(`INSERT INTO trainings (user_id, mode, section, question_types, request, started_at, exam_id)
			VALUES ($1, 'check', 'verbal', ARRAY['text_completion'], '{}', $2, 'gre') RETURNING id`, u, rollupAt(0))
		r.exec(`INSERT INTO training_items (training_id, position, question_id, answered_at, correct)
			VALUES ($1, 0, $2, $3, true), ($1, 1, $4, $5, false)`, a, v.questions[0], rollupAt(4), v.questions[1], rollupAt(2))
		b := r.training(u, qn, "check", rollupAt(0), qn.questions[0])
		r.answer(b, 0, rollupAt(3), yes, false)
		r.matches("imported answers")
		if got := r.text(span, a); got != "10:02|10:04" {
			t.Fatalf("imported answers set the span: %s", got)
		}
		r.exec(`UPDATE training_items SET correct = NOT correct WHERE training_id IN ($1, $2)`, a, b)
		r.matches("one update over two trainings")
		if got := r.text(stats, u); got != "quant|text_completion|1|0; verbal|sentence_equivalence|1|1; verbal|text_completion|1|0" {
			t.Fatalf("both trainings' counts flip: %s", got)
		}
		r.exec(`UPDATE training_items SET flagged = true WHERE training_id = $1`, a)
		r.matches("flag only")
	})

	t.Run("word sessions", func(t *testing.T) {
		t.Parallel()
		r, _ := newRollupsDB(t)
		u := r.user()
		ws := r.uuid(`INSERT INTO word_sessions (user_id, exam_id, started_at, words, steps)
			VALUES ($1, 'gre', $2, '[{}]', '[{}]') RETURNING id`, u, rollupAt(0))
		save := `INSERT INTO word_session_answers (session_id, position, attempt, value, correct, answered_at)
			VALUES ($1, $2, 1, 'x', true, $3)
			ON CONFLICT (session_id, position, attempt) DO UPDATE SET answered_at = excluded.answered_at
			WHERE word_session_answers.answered_at <= excluded.answered_at`
		wspan := `SELECT first_answered_at, last_answered_at FROM word_sessions WHERE id = $1`
		r.exec(save, ws, 0, rollupAt(5))
		r.exec(save, ws, 1, rollupAt(3))
		r.matches("word answers")
		if got := r.text(wspan, ws); got != "10:03|10:05" {
			t.Fatalf("inserts extend the span: %s", got)
		}
		r.exec(save, ws, 1, rollupAt(7))
		r.matches("word answer replaced")
		if got := r.text(wspan, ws); got != "10:05|10:07" {
			t.Fatalf("a replaced attempt moves both ends: %s", got)
		}
		r.exec(`DELETE FROM word_session_answers WHERE session_id = $1 AND position = 1`, ws)
		r.matches("word answer deleted")
		if got := r.text(wspan, ws); got != "10:05|10:05" {
			t.Fatalf("a deleted attempt is recounted: %s", got)
		}
		r.exec(`DELETE FROM word_session_answers WHERE session_id = $1`, ws)
		r.matches("no word answers")
		if got := r.text(wspan, ws); got != "-|-" {
			t.Fatalf("no answers, no span: %s", got)
		}
	})

	t.Run("truncate", func(t *testing.T) {
		t.Parallel()
		r, s := newRollupsDB(t)
		u := r.user()
		tr := r.training(u, s[0], "check", rollupAt(0), s[0].questions[0])
		r.answer(tr, 0, rollupAt(1), yes, false)
		r.exec(`TRUNCATE training_items`)
		r.matches("truncate")
		if got := r.text(stats, u) + " / " + r.text(span, tr); got != "none / -|-" {
			t.Fatalf("a truncate rebuilds the summaries: %s", got)
		}
	})
}

// 00020 на данных прежнего сервера: сводки заполняются из истории, откат убирает их целиком, повторный подъём
// заполняет снова.
func TestAnswerRollupsMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool, p := migrateTo(t, 17)
	exec, _ := sqlChecks(t, pool)
	exec(`INSERT INTO users (id, name) VALUES ('00000000-0000-4000-8000-0000000000e1', 'Ученик')`)
	exec(`INSERT INTO topics (id, exam_id, section, title_ru, title_en) VALUES ('mig-v', 'gre', 'verbal', 'Т', 'T')`)
	exec(`INSERT INTO questions (id, question_type, topic_id, difficulty, status, body, answer, explanation) VALUES
		('00000000-0000-4000-8000-0000000000a1', 'text_completion', 'mig-v', 'easy', 'approved', '{}', ARRAY['A'], '{}'),
		('00000000-0000-4000-8000-0000000000a2', 'sentence_equivalence', 'mig-v', 'easy', 'approved', '{}', ARRAY['A'], '{}')`)
	exec(`INSERT INTO trainings (id, user_id, mode, section, question_types, request, started_at, exam_id) VALUES
		('00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-0000000000e1', 'check', 'verbal',
		 ARRAY['text_completion'], '{}', '2026-03-02 10:00Z', 'gre')`)
	exec(`INSERT INTO training_items (training_id, position, question_id, answered_at, correct) VALUES
		('00000000-0000-4000-8000-0000000000f1', 0, '00000000-0000-4000-8000-0000000000a1', '2026-03-02 10:05Z', false),
		('00000000-0000-4000-8000-0000000000f1', 1, '00000000-0000-4000-8000-0000000000a2', '2026-03-02 10:02Z', NULL)`)
	exec(`INSERT INTO word_sessions (id, user_id, exam_id, started_at, words, steps) VALUES
		('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000e1', 'gre', '2026-03-02 09:00Z', '[{}]', '[{}]')`)
	exec(`INSERT INTO word_session_answers (session_id, position, attempt, value, correct, answered_at) VALUES
		('00000000-0000-4000-8000-0000000000d1', 0, 1, 'x', true, '2026-03-02 09:01Z')`)

	r := rollupsDB{t: t, pool: pool}
	for range 2 {
		if _, err := p.Up(ctx); err != nil {
			t.Fatal(err)
		}
		r.matches("migration")
		got := r.text(`SELECT first_answered_at, last_answered_at FROM trainings`) + " / " +
			r.text(`SELECT first_answered_at, last_answered_at FROM word_sessions`) + " / " +
			r.text(`SELECT section, question_type, total, correct FROM user_answer_stats`) + " / " +
			r.text(`SELECT question_id::text, last_correct FROM user_question_state ORDER BY question_id`)
		want := "10:02|10:05 / 09:01|09:01 / verbal|text_completion|1|0 / " +
			"00000000-0000-4000-8000-0000000000a1|false; 00000000-0000-4000-8000-0000000000a2|-"
		if got != want {
			t.Fatalf("filled from history: %s, want %s", got, want)
		}
		if _, err := p.DownTo(ctx, 17); err != nil {
			t.Fatal(err)
		}
		if got := r.text(`SELECT count(*) FROM information_schema.columns
			WHERE table_name IN ('trainings', 'word_sessions') AND column_name LIKE '%answered_at'`); got != "0" {
			t.Fatalf("rollback leaves %s summary columns", got)
		}
	}
}

// Пересборка находит и правит каждую разошедшуюся строку и идемпотентна.
func TestRebuildAnswerRollupsRepairs(t *testing.T) {
	t.Parallel()
	r, s := newRollupsDB(t)
	u := r.user()
	v := s[0]
	a := r.training(u, v, "check", rollupAt(0), v.questions[0], v.questions[1])
	r.answer(a, 0, rollupAt(1), yes, false)
	r.answer(a, 1, rollupAt(2), no, false)
	ws := r.uuid(`INSERT INTO word_sessions (user_id, exam_id, started_at, words, steps)
		VALUES ($1, 'gre', $2, '[{}]', '[{}]') RETURNING id`, u, rollupAt(0))
	r.exec(`INSERT INTO word_session_answers (session_id, position, attempt, value, correct, answered_at)
		VALUES ($1, 0, 1, 'x', true, $2)`, ws, rollupAt(3))
	r.matches("setup")

	r.exec(`UPDATE trainings SET first_answered_at = NULL, last_answered_at = NULL`)
	r.exec(`UPDATE word_sessions SET first_answered_at = $1, last_answered_at = $1`, rollupAt(9))
	r.exec(`UPDATE user_answer_stats SET total = total + 1`)
	r.exec(`INSERT INTO user_answer_stats (user_id, exam_id, section, question_type, total, correct)
		VALUES ($1, 'gre', 'quant', 'numeric_entry', 3, 1)`, u)
	r.exec(`DELETE FROM user_question_state WHERE question_id = $1`, v.questions[0])
	r.exec(`UPDATE user_question_state SET last_correct = true WHERE question_id = $1`, v.questions[1])
	r.exec(`INSERT INTO user_question_state (user_id, exam_id, question_id, sections) VALUES ($1, 'gre', $2, '{quant}')`,
		u, s[1].questions[0])

	want := "trainings|1; word_sessions|1; user_answer_stats|3; user_question_state|3"
	if got := r.text(`SELECT rollup, diverged FROM rebuild_answer_rollups(true)`); got != want {
		t.Fatalf("rebuild reports %s, want %s", got, want)
	}
	r.matches("rebuild")
	if got := r.text(`SELECT rollup, diverged FROM rebuild_answer_rollups(true) WHERE diverged <> 0`); got != "none" {
		t.Fatalf("a second rebuild changes nothing: %s", got)
	}
}

// Случайная последовательность действий над несколькими людьми; после каждого шага сводки равны пересчёту.
// Времена — в пределах часа с шагом в минуту, чтобы совпадения времени ответа и начала случались часто.
func TestAnswerRollupsMatchRecount(t *testing.T) {
	t.Parallel()
	for _, seed := range []uint64{1, 2, 3, 4} {
		t.Run(fmt.Sprint("seed ", seed), func(t *testing.T) {
			t.Parallel()
			r, sections := newRollupsDB(t)
			w := rollupWalk{r: r, sections: sections, rnd: rand.New(rand.NewPCG(seed, seed*7919))}
			for range 3 {
				w.r.user()
			}
			for step := range 300 {
				name := w.step()
				r.matches(fmt.Sprintf("step %d (%s)", step, name))
			}
		})
	}
}

type rollupWalk struct {
	r        rollupsDB
	sections []rollupSection
	rnd      *rand.Rand
}

func (w *rollupWalk) at() time.Time { return rollupAt(w.rnd.IntN(60)) }

// verdict — верно, неверно или пустой ответ (correct NULL).
func (w *rollupWalk) verdict() *bool {
	switch w.rnd.IntN(3) {
	case 0:
		return yes
	case 1:
		return no
	default:
		return nil
	}
}

// pick — случайная строка запроса (первый столбец — uuid); нет строк — false.
func (w *rollupWalk) pick(query string, args ...any) (uuid.UUID, bool) {
	w.r.t.Helper()
	rows, err := w.r.pool.Query(w.r.t.Context(), query, args...)
	if err != nil {
		w.r.t.Fatalf("%s: %v", query, err)
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		w.r.t.Fatalf("%s: %v", query, err)
	}
	if len(ids) == 0 {
		return uuid.UUID{}, false
	}
	return ids[w.rnd.IntN(len(ids))], true
}

func (w *rollupWalk) step() string {
	r := w.r
	user, ok := w.pick(`SELECT id FROM users ORDER BY id`)
	if !ok {
		r.user()
		return "new user"
	}
	training, haveTraining := w.pick(`SELECT id FROM trainings ORDER BY id`)
	session, haveSession := w.pick(`SELECT id FROM word_sessions ORDER BY id`)
	roll := w.rnd.IntN(100)
	switch {
	case roll < 14 || !haveTraining:
		s := w.sections[w.rnd.IntN(len(w.sections))]
		questions := slices.Clone(s.questions)
		w.rnd.Shuffle(len(questions), func(i, j int) { questions[i], questions[j] = questions[j], questions[i] })
		questions = questions[:1+w.rnd.IntN(len(questions))]
		if w.rnd.IntN(10) == 0 { // задание другого раздела — как в тестах, мимо API
			other := w.sections[w.rnd.IntN(len(w.sections))]
			if q := other.questions[w.rnd.IntN(len(other.questions))]; !slices.Contains(questions, q) {
				questions = append(questions, q)
			}
		}
		id := r.uuid(`INSERT INTO trainings (user_id, mode, section, question_types, request, started_at, exam_id)
			VALUES ($1, $2, $3, ARRAY['text_completion'], '{}', $4, $5) RETURNING id`,
			user, []string{"practice", "check"}[w.rnd.IntN(2)], s.section, w.at(), s.exam)
		if w.rnd.IntN(6) == 0 { // импорт с ответами
			ats := make([]*time.Time, len(questions))
			verdicts := make([]*bool, len(questions))
			for i := range questions {
				if w.rnd.IntN(3) > 0 {
					at := w.at()
					ats[i], verdicts[i] = &at, w.verdict()
				}
			}
			r.exec(`INSERT INTO training_items (training_id, position, question_id, answered_at, correct)
				SELECT $1, (x.ord - 1)::smallint, x.q, x.a, x.c
				FROM unnest($2::uuid[], $3::timestamptz[], $4::boolean[]) WITH ORDINALITY AS x (q, a, c, ord)`,
				id, questions, ats, verdicts)
			return "start with imported answers"
		}
		r.exec(`INSERT INTO training_items (training_id, position, question_id)
			SELECT $1, (p.ord - 1)::smallint, p.q FROM unnest($2::uuid[]) WITH ORDINALITY AS p (q, ord)`, id, questions)
		return "start"
	case roll < 44:
		// Пачка ответов одним запросом, как SubmitTrainingAnswers: «Практика» оставляет первый, «Проверка» — поздний.
		var size int
		var practice bool
		if err := r.pool.QueryRow(r.t.Context(), `SELECT (SELECT count(*) FROM training_items WHERE training_id = $1),
			mode = 'practice' FROM trainings WHERE id = $1`, training).Scan(&size, &practice); err != nil {
			r.t.Fatal(err)
		}
		if size == 0 {
			return "answer to an empty training"
		}
		positions := w.rnd.Perm(size)[:1+w.rnd.IntN(min(size, 3))]
		ats := make([]time.Time, len(positions))
		verdicts := make([]*bool, len(positions))
		for i := range positions {
			ats[i], verdicts[i] = w.at(), w.verdict()
		}
		r.exec(`UPDATE training_items i SET answered_at = v.a, correct = v.c
			FROM unnest($2::smallint[], $3::timestamptz[], $4::boolean[]) AS v (p, a, c)
			WHERE i.training_id = $1 AND i.position = v.p AND (i.answered_at IS NULL OR (NOT $5 AND i.answered_at <= v.a))`,
			training, positions, ats, verdicts, practice)
		return "answers"
	case roll < 52:
		// Правка руками: любое время (и раньше прежнего), любая верность, снятый ответ.
		at := w.at()
		var ans *time.Time
		var verdict *bool
		if w.rnd.IntN(4) > 0 {
			ans, verdict = &at, w.verdict()
		}
		r.exec(`UPDATE training_items SET answered_at = $2, correct = $3
			WHERE training_id = $1 AND position = (SELECT min(position) FROM training_items WHERE training_id = $1)`,
			training, ans, verdict)
		return "manual answer edit"
	case roll < 55:
		r.exec(`UPDATE training_items SET flagged = NOT flagged WHERE training_id = $1`, training)
		return "flag"
	case roll < 59:
		r.exec(`DELETE FROM training_items WHERE training_id = $1
			AND position = (SELECT max(position) FROM training_items WHERE training_id = $1)`, training)
		return "delete position"
	case roll < 63:
		r.exec(`DELETE FROM trainings WHERE id = $1`, training)
		return "delete training"
	case roll < 65:
		r.exec(`DELETE FROM trainings WHERE user_id = $1 AND started_at < $2`, user, w.at())
		return "delete several trainings"
	case roll < 67:
		r.exec(`DELETE FROM users WHERE id = $1`, user)
		return "delete user"
	case roll < 71:
		r.exec(`UPDATE trainings SET started_at = $2 WHERE id = $1`, training, w.at())
		return "move start"
	case roll < 73:
		r.exec(`UPDATE trainings SET user_id = $2 WHERE id = $1`, training, user)
		return "move to another user"
	case roll < 75:
		s := w.sections[w.rnd.IntN(len(w.sections))]
		r.exec(`UPDATE trainings SET exam_id = $2, section = $3 WHERE id = $1`, training, s.exam, s.section)
		return "move section"
	case roll < 77:
		s := w.sections[w.rnd.IntN(len(w.sections))]
		r.exec(`UPDATE questions SET question_type = $2 WHERE id = $1`,
			s.questions[w.rnd.IntN(len(s.questions))], rollupTypes[w.rnd.IntN(len(rollupTypes))])
		return "change question type"
	case roll < 79:
		r.exec(`UPDATE training_items SET correct = NOT correct
			WHERE correct IS NOT NULL AND training_id IN (SELECT id FROM trainings WHERE user_id = $1)`, user)
		return "flip every verdict of a user"
	case roll < 80:
		r.exec(`UPDATE trainings SET finished_at = started_at WHERE id = $1`, training)
		return "finish"
	case roll < 85 || !haveSession:
		r.exec(`INSERT INTO word_sessions (user_id, exam_id, started_at, words, steps)
			VALUES ($1, $2, $3, '[{}]', '[{}]')`, user, []string{"gre", "toefl"}[w.rnd.IntN(2)], w.at())
		return "word session"
	case roll < 95:
		r.exec(`INSERT INTO word_session_answers (session_id, position, attempt, value, correct, answered_at)
			VALUES ($1, $2, $3, 'x', $4, $5)
			ON CONFLICT (session_id, position, attempt) DO UPDATE SET correct = excluded.correct,
				answered_at = excluded.answered_at
			WHERE word_session_answers.answered_at <= excluded.answered_at`,
			session, w.rnd.IntN(3), 1+w.rnd.IntN(2), w.rnd.IntN(2) == 0, w.at())
		return "word answer"
	case roll < 97:
		r.exec(`UPDATE word_session_answers SET answered_at = $2 WHERE session_id = $1 AND position = 0`, session, w.at())
		return "manual word answer edit"
	case roll < 98:
		r.exec(`DELETE FROM word_session_answers WHERE session_id = $1 AND position = $2`, session, w.rnd.IntN(3))
		return "delete word answer"
	case roll < 99:
		r.exec(`DELETE FROM word_sessions WHERE id = $1`, session)
		return "delete word session"
	default:
		r.exec([]string{`TRUNCATE training_items`, `TRUNCATE word_session_answers`}[w.rnd.IntN(2)])
		return "truncate"
	}
}

// waitForAdvisoryWaiter опрашивает pg_locks, пока в базе теста не появится сеанс, ждущий замок сводок; канал done —
// того, кто обязан ждать: вернувшийся раньше значит, что замка нет.
func waitForAdvisoryWaiter(t *testing.T, pool *pgxpool.Pool, who string, done <-chan error) {
	t.Helper()
	for waiting := false; !waiting; {
		select {
		case err := <-done:
			t.Fatalf("%s did not wait for the rollup lock: %v", who, err)
		default:
		}
		err := pool.QueryRow(t.Context(), `SELECT EXISTS (SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
			WHERE NOT l.granted AND l.locktype = 'advisory' AND a.datname = current_database())`).Scan(&waiting)
		if err != nil {
			t.Fatal(err)
		}
	}
}

// Два устройства одного человека пишут ответы двух тренировок по одному в транзакции (так пишет прежний сервер), типы
// — в обратном порядке. Без замка человека они захватывали бы строки счётчиков навстречу друг другу (взаимная
// блокировка), а первая вставка счётчика одной транзакцией терялась бы для другой. С замком вторая ждёт первую, обе
// проходят, счётчики — по два ответа на тип.
func TestAnswerRollupsSerializeOnePerson(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	r, s := newRollupsDB(t)
	u := r.user()
	v := s[0]
	x := r.training(u, v, "check", rollupAt(0), v.questions[0], v.questions[1])
	y := r.training(u, v, "check", rollupAt(1), v.questions[0], v.questions[1])
	answer := `UPDATE training_items SET answered_at = $3, correct = true WHERE training_id = $1 AND position = $2`

	first, err := r.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = first.Rollback(context.WithoutCancel(ctx)) }() // после Commit — ничего
	if _, err := first.Exec(ctx, answer, x, 0, rollupAt(2)); err != nil {
		t.Fatal(err)
	}
	second, err := r.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = second.Rollback(context.WithoutCancel(ctx)) }()
	done := make(chan error, 1)
	go func() {
		_, err := second.Exec(ctx, answer, y, 1, rollupAt(3))
		done <- err
	}()
	waitForAdvisoryWaiter(t, r.pool, "the second writer", done)
	if _, err := first.Exec(ctx, answer, x, 1, rollupAt(4)); err != nil {
		t.Fatalf("the first writer's second answer: %v", err)
	}
	if err := first.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatalf("the second writer after the first: %v", err)
	}
	if _, err := second.Exec(ctx, answer, y, 0, rollupAt(5)); err != nil {
		t.Fatal(err)
	}
	if err := second.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	r.matches("two writers of one person")
	if got := r.text(`SELECT question_type, total FROM user_answer_stats WHERE user_id = $1 ORDER BY question_type`, u); got != "sentence_equivalence|2; text_completion|2" {
		t.Fatalf("both writers counted: %s", got)
	}
}

// Пересборка ждёт запись, которая уже поменяла сводки, и не ловит с ней взаимную блокировку: замки таблиц брались бы
// навстречу пути ответа. Вторая запись — как обработчик ответа: замок сводок, строка тренировки (LockTraining), и
// только потом ответ; её границы разошлись, пересборке нужна её строка — она ждёт замок, а не строку. После обеих
// фиксаций сводки сходятся.
func TestRebuildWaitsForOpenWriter(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	r, s := newRollupsDB(t)
	u := r.user()
	tr := r.training(u, s[0], "check", rollupAt(0), s[0].questions[0])
	held := r.training(u, s[0], "check", rollupAt(0), s[0].questions[1])
	r.answer(held, 0, rollupAt(1), yes, false)
	r.exec(`UPDATE trainings SET first_answered_at = NULL, last_answered_at = NULL WHERE id = $1`, held)
	writer, err := r.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = writer.Rollback(context.WithoutCancel(ctx)) }()
	if _, err := writer.Exec(ctx, `UPDATE training_items SET answered_at = $2, correct = false WHERE training_id = $1`, tr, rollupAt(1)); err != nil {
		t.Fatal(err)
	}
	handler, err := r.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = handler.Rollback(context.WithoutCancel(ctx)) }()
	for _, q := range []string{`SELECT pg_advisory_xact_lock_shared(73001, 0)`, `SELECT 1 FROM trainings WHERE id = '` + held.String() + `' FOR UPDATE`} {
		if _, err := handler.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	done := make(chan error, 1)
	var diverged string
	go func() {
		rows, err := r.pool.Query(ctx, `SELECT string_agg(diverged::text, ',') FROM rebuild_answer_rollups(true)`)
		if err == nil {
			diverged, err = pgx.CollectExactlyOneRow(rows, pgx.RowTo[string])
		}
		done <- err
	}()
	waitForAdvisoryWaiter(t, r.pool, "the rebuild", done)
	if err := writer.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := handler.Exec(ctx, `UPDATE training_items SET answered_at = $2 WHERE training_id = $1`, held, rollupAt(2)); err != nil {
		t.Fatalf("the handler's answer: %v", err)
	}
	if err := handler.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	// Границы второй тренировки поправил её же триггер (ответ пересчитал их) — пересборке чинить нечего.
	if err := <-done; err != nil || diverged != "0,0,0,0" {
		t.Fatalf("rebuild after the writers: %q %v", diverged, err)
	}
	r.matches("rebuild after the writers")
}
