package migrations_test

import (
	"testing"

	"github.com/jackc/pgerrcode"
)

// Миграция «Учить слова» — только новые таблицы: данные и запись старого сервера она не трогает, откат
// убирает только своё.
func TestLearnWordsMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool, provider := migrateTo(t, 7)
	exec, fails := sqlChecks(t, pool)
	count := func(table string) int {
		t.Helper()
		var n int
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM "+table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	// Данные старого сервера: человек, слово словаря, тренировка.
	exec(`INSERT INTO users (id, name) VALUES ('00000000-0000-4000-8000-000000000001', 'Fixture')`)
	exec(`INSERT INTO words (id, exam_id, lemma, rank, status) VALUES ('00000000-0000-4000-8000-000000000002', 'gre', 'zorble', 1, 'approved')`)
	exec(`INSERT INTO trainings (id, user_id, exam_id, mode, section, question_types, request)
		VALUES ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001', 'gre', 'practice', 'verbal', ARRAY['text_completion'], '{}')`)
	applied, err := provider.UpTo(ctx, 8)
	if err != nil || len(applied) != 1 {
		t.Fatalf("learn words migration: %d applied, err %v; want 1, nil", len(applied), err)
	}
	// Запись старого сервера после миграции работает как раньше.
	exec(`INSERT INTO words (exam_id, lemma, rank) VALUES ('gre', 'flimble', 2)
		ON CONFLICT (exam_id, lower(lemma)) DO UPDATE SET rank = EXCLUDED.rank, updated_at = now()`)

	const user, word = "'00000000-0000-4000-8000-000000000001'", "'00000000-0000-4000-8000-000000000002'"
	// Новое слово — без памяти FSRS; оценённое — с полной памятью; половинчатое отклоняется.
	exec(`INSERT INTO user_words (user_id, word_id, exam_id, queued_at) VALUES (` + user + `, ` + word + `, 'gre', now())`)
	fails(pgerrcode.UniqueViolation, `INSERT INTO user_words (user_id, word_id, exam_id) VALUES (`+user+`, `+word+`, 'gre')`)
	fails(pgerrcode.CheckViolation, `UPDATE user_words SET stability = 2.3`)
	fails(pgerrcode.CheckViolation, `UPDATE user_words SET state = 'review', stability = 2.3, difficulty = 2.1, reps = 1, last_review_at = now()`)
	fails(pgerrcode.CheckViolation, `UPDATE user_words SET state = 'mastered'`)
	exec(`UPDATE user_words SET state = 'review', stability = 2.3, difficulty = 2.1, reps = 1, last_review_at = now(), due_at = now() + interval '3 days'`)
	fails(pgerrcode.CheckViolation, `UPDATE user_words SET difficulty = 11`)
	fails(pgerrcode.ForeignKeyViolation, `INSERT INTO user_words (user_id, word_id, exam_id) VALUES (`+user+`, '00000000-0000-4000-8000-000000000099', 'gre')`)

	exec(`INSERT INTO word_sessions (id, user_id, exam_id, words, steps) VALUES ('00000000-0000-4000-8000-000000000004', ` + user + `, 'gre', '[{}]', '[{}]')`)
	fails(pgerrcode.CheckViolation, `INSERT INTO word_sessions (user_id, exam_id, words, steps) VALUES (`+user+`, 'gre', '[]', '[{}]')`)
	fails(pgerrcode.CheckViolation, `INSERT INTO word_sessions (user_id, exam_id, words, steps) VALUES (`+user+`, 'gre', '[{}]', '{}')`)
	fails(pgerrcode.CheckViolation, `UPDATE word_sessions SET finished_at = started_at - interval '1 second'`)
	const session = "'00000000-0000-4000-8000-000000000004'"
	exec(`INSERT INTO word_session_answers (session_id, position, attempt, value, correct, answered_at) VALUES (` + session + `, 0, 1, 'laconic', true, now())`)
	fails(pgerrcode.UniqueViolation, `INSERT INTO word_session_answers (session_id, position, attempt, value, correct, answered_at) VALUES (`+session+`, 0, 1, 'x', false, now())`)
	for _, bad := range []string{
		`(` + session + `, 50, 1, 'x', false, false, now())`,
		`(` + session + `, 0, 0, 'x', false, false, now())`,
		`(` + session + `, 0, 101, 'x', false, false, now())`,
		`(` + session + `, 1, 1, repeat('x', 513), false, false, now())`,
		`(` + session + `, 1, 1, 'x', true, true, now())`,
	} {
		fails(pgerrcode.CheckViolation, `INSERT INTO word_session_answers (session_id, position, attempt, value, correct, almost, answered_at) VALUES `+bad)
	}

	// Удаление человека уносит его занятия и слова; словарь остаётся.
	exec(`DELETE FROM trainings`)
	exec(`DELETE FROM users`)
	if count("user_words") != 0 || count("word_sessions") != 0 || count("word_session_answers") != 0 || count("words") != 2 {
		t.Fatal("user deletion must cascade to learn words data only")
	}

	exec(`INSERT INTO users (id, name) VALUES ('00000000-0000-4000-8000-000000000001', 'Fixture')`)
	exec(`INSERT INTO user_words (user_id, word_id, exam_id) VALUES (` + user + `, ` + word + `, 'gre')`)
	if _, err := provider.DownTo(ctx, 7); err != nil {
		t.Fatal(err)
	}
	var gone bool
	if err := pool.QueryRow(ctx, "SELECT to_regclass('user_words') IS NULL AND to_regclass('word_sessions') IS NULL AND to_regclass('word_session_answers') IS NULL").Scan(&gone); err != nil || !gone {
		t.Fatalf("rollback left tables: %v %v", gone, err)
	}
	if count("words") != 2 || count("users") != 1 {
		t.Fatal("rollback touched old data")
	}
}
