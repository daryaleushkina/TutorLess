package migrations_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// 00017: срок слова — местный день. Прежние сроки переносятся датой UTC; записи старого кода (между миграцией и
// перезапуском, после отката), знающего только due_at, получают due_on триггером; запись нового кода (due_on и
// полночь UTC этой даты в due_at) триггер не трогает. Карточка — только массив.
func TestWordDueDayMigration(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	pool := testdb.New(t)
	p := provider(t, pool)
	if _, err := p.DownTo(ctx, 16); err != nil {
		t.Fatal(err)
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, query, args...); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
	}
	dueOn := func(word string) string {
		t.Helper()
		var day *time.Time
		if err := pool.QueryRow(ctx, `SELECT due_on::timestamp FROM user_words WHERE word_id = $1`, word).Scan(&day); err != nil {
			t.Fatal(err)
		}
		if day == nil {
			return ""
		}
		return day.Format(time.DateOnly)
	}
	const (
		user = "00000000-0000-4000-8000-000000000001"
		w1   = "00000000-0000-4000-8000-0000000000a1"
		w2   = "00000000-0000-4000-8000-0000000000a2"
		w3   = "00000000-0000-4000-8000-0000000000a3"
	)
	exec(`INSERT INTO users (id, name) VALUES ($1, 'Ученик')`, user)
	exec(`INSERT INTO words (id, exam_id, lemma, rank, status, senses) VALUES ($1, 'gre', 'zorble', 1, 'approved', '[]'),
		($2, 'gre', 'flimble', 2, 'approved', '[]'), ($3, 'gre', 'quorp', 3, 'approved', '[]')`, w1, w2, w3)
	// До миграции: оценённое слово со сроком 21:30 UTC и новое без срока.
	exec(`INSERT INTO user_words (user_id, word_id, exam_id, state, stability, difficulty, due_at, reps, last_review_at)
		VALUES ($1, $2, 'gre', 'review', 3, 5, '2026-12-09 21:30+00', 1, '2026-12-06 21:30+00')`, user, w1)
	exec(`INSERT INTO user_words (user_id, word_id, exam_id) VALUES ($1, $2, 'gre')`, user, w2)

	if _, err := p.UpTo(ctx, 17); err != nil {
		t.Fatal(err)
	}
	if got := dueOn(w1); got != "2026-12-09" {
		t.Fatalf("backfilled due_on %q", got)
	}
	if got := dueOn(w2); got != "" {
		t.Fatalf("new word got due_on %q", got)
	}
	// Старый код: оценка нового слова и новая оценка знакомого пишут только due_at.
	exec(`UPDATE user_words SET state = 'review', stability = 1, difficulty = 5, due_at = '2026-12-12 08:00+00', reps = 1,
		last_review_at = '2026-12-11 08:00+00' WHERE word_id = $1`, w2)
	exec(`UPDATE user_words SET due_at = '2026-12-20 23:59+00' WHERE word_id = $1`, w1)
	exec(`INSERT INTO user_words (user_id, word_id, exam_id, state, stability, difficulty, due_at, reps, last_review_at)
		VALUES ($1, $2, 'gre', 'review', 1, 5, '2026-12-15 00:30+00', 1, '2026-12-14 00:30+00')`, user, w3)
	for word, want := range map[string]string{w1: "2026-12-20", w2: "2026-12-12", w3: "2026-12-15"} {
		if got := dueOn(word); got != want {
			t.Errorf("old-code write: due_on %q, want %q", got, want)
		}
	}
	// Новый код: та же дата срока и полночь UTC в due_at — триггер дату не меняет.
	exec(`UPDATE user_words SET due_on = '2026-12-20', due_at = '2026-12-20 00:00+00', reps = 2 WHERE word_id = $1`, w1)
	if got := dueOn(w1); got != "2026-12-20" {
		t.Fatalf("new-code write: due_on %q", got)
	}
	fails := func(code, query string, args ...any) {
		t.Helper()
		_, err := pool.Exec(ctx, query, args...)
		var pg *pgconn.PgError
		if !errors.As(err, &pg) || pg.Code != code {
			t.Fatalf("%s: want %s, got %v", query, code, err)
		}
	}
	// Оценённое слово без срока и карточка не массивом — нарушение CHECK.
	fails("23514", `UPDATE user_words SET due_on = NULL WHERE word_id = $1`, w1)
	fails("23514", `UPDATE words SET senses = '{}' WHERE id = $1`, w1)
	// Занятие старого кода — без зоны, по умолчанию UTC.
	exec(`INSERT INTO word_sessions (user_id, exam_id, words, steps) VALUES ($1, 'gre', '[{}]', '[{}]')`, user)
	var zone string
	if err := pool.QueryRow(ctx, `SELECT time_zone FROM word_sessions`).Scan(&zone); err != nil || zone != "UTC" {
		t.Fatalf("old-code session zone %q: %v", zone, err)
	}
	// Снимок стирается только у законченного занятия с итогом, и только целиком.
	fails("23514", `UPDATE word_sessions SET words = NULL, steps = NULL`)
	fails("23514", `UPDATE word_sessions SET words = NULL, finished_at = now(), summary = '{}'`)
	exec(`UPDATE word_sessions SET words = NULL, steps = NULL, finished_at = now(), summary = '{}'`)
	if _, err := p.DownTo(ctx, 16); err != nil {
		t.Fatalf("down: %v", err)
	}
}

// Экзамен договора (api.Exam) — всегда строка exams: на этом держатся запросы слов, которые больше не проверяют
// экзамен на каждом запросе (ревью s2b п. 29). Новое значение в договоре без миграции — красный тест, а не 500.
func TestContractExamsSeeded(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	for _, exam := range api.Exam("").AllValues() {
		var found bool
		if err := pool.QueryRow(context.Background(), `SELECT EXISTS (SELECT 1 FROM exams WHERE id = $1)`, string(exam)).Scan(&found); err != nil || !found {
			t.Errorf("exam %q of the contract is not in exams: %v", exam, err)
		}
	}
}
