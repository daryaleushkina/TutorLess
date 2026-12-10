package migrations_test

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"github.com/daryaleushkina/greprepapp/server/internal/migrations"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// Миграция эссе — только новые таблицы: старый сервер их не видит, откат убирает только своё. Ограничения держат
// то, на что опирается сервис: одна активная калибровка, у готовой оценки — полоса и советы, у эссе пробника —
// попытка, лимит не обойти ручным SQL с неверным видом.
func TestEssaysMigration(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	pool := testdb.New(t)
	sqlDB := stdlib.OpenDBFromPool(pool)
	t.Cleanup(func() {
		if err := sqlDB.Close(); err != nil {
			t.Error(err)
		}
	})
	provider, err := goose.NewProvider(goose.DialectPostgres, sqlDB, migrations.FS())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, 11); err != nil {
		t.Fatal(err)
	}
	exec := func(query string) {
		t.Helper()
		if _, err := pool.Exec(ctx, query); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
	}
	fails := func(code, query string) {
		t.Helper()
		_, err := pool.Exec(ctx, query)
		var pg *pgconn.PgError
		if !errors.As(err, &pg) || pg.Code != code {
			t.Fatalf("%s: want %s, got %v", query, code, err)
		}
	}
	exec(`INSERT INTO users (id, name) VALUES ('00000000-0000-4000-8000-000000000001', 'writer')`)
	applied, err := provider.UpTo(ctx, 12)
	if err != nil || len(applied) != 1 {
		t.Fatalf("essays migration: %d applied, err %v; want 1, nil", len(applied), err)
	}
	var active string
	if err := pool.QueryRow(ctx, "SELECT id FROM essay_calibrations WHERE active").Scan(&active); err != nil || active != "v1-sonnet-5-5" {
		t.Fatalf("active calibration %q, %v", active, err)
	}
	fails("23505", `INSERT INTO essay_calibrations (id, model, prompt_version, intercept, slope, half_width, source, active)
		VALUES ('v2', 'm', 'p', 0, 1, 0.5, 's', true)`)
	fails("23514", `INSERT INTO essay_calibrations (id, model, prompt_version, intercept, slope, half_width, source)
		VALUES ('narrow', 'm', 'p', 0, 1, 0.25, 's')`)

	exec(`INSERT INTO essay_topics (id, exam_id, claim, instructions, position, status) VALUES ('cars', 'gre', 'Claim.', 'Write.', 0, 'approved')`)
	fails("23514", `UPDATE essay_topics SET status = 'published'`)
	exec(`INSERT INTO essays (id, user_id, kind, topic_id, claim, instructions, timed, started_at, saved_at)
		VALUES ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-000000000001', 'training', 'cars', 'Claim.', 'Write.', true, now(), now())`)
	// Эссе пробника — только с попыткой, у тренировки попытки нет.
	fails("23514", `INSERT INTO essays (user_id, kind, claim, instructions, timed, started_at, saved_at)
		VALUES ('00000000-0000-4000-8000-000000000001', 'mock', 'C.', 'W.', true, now(), now())`)
	fails("23514", `UPDATE essays SET body = repeat('x', 20001)`)

	ev := `INSERT INTO essay_evaluations (essay_id, user_id, kind, status, model, prompt_version, locale, essay_body, finished_at)
		VALUES ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-000000000001', `
	exec(ev + `'score', 'pending', 'm', 'p', 'ru', '', NULL)`)
	// Готовая оценка без полосы и советов, проверка абзаца без «было — стало», неизвестный вид — не ложатся.
	fails("23514", ev+`'score', 'done', 'm', 'p', 'ru', '', now())`)
	fails("23514", ev+`'rewrite', 'pending', 'm', 'p', 'ru', '', NULL)`)
	fails("23514", ev+`'bonus', 'pending', 'm', 'p', 'ru', '', NULL)`)
	fails("23514", ev+`'score', 'pending', 'm', 'p', 'de', '', NULL)`)
	fails("23514", `UPDATE essay_evaluations SET band_low = 6.5`)
	// Эссе удаляется вместе с оценками; удалённый человек уносит свои эссе.
	exec(`DELETE FROM users WHERE id = '00000000-0000-4000-8000-000000000001'`)
	var left int
	if err := pool.QueryRow(ctx, "SELECT (SELECT count(*) FROM essays) + (SELECT count(*) FROM essay_evaluations)").Scan(&left); err != nil || left != 0 {
		t.Fatalf("cascade left %d rows, %v", left, err)
	}

	if _, err := provider.DownTo(ctx, 11); err != nil {
		t.Fatal(err)
	}
	var gone bool
	if err := pool.QueryRow(ctx, `SELECT to_regclass('essay_topics') IS NULL AND to_regclass('essays') IS NULL
		AND to_regclass('essay_evaluations') IS NULL AND to_regclass('essay_calibrations') IS NULL`).Scan(&gone); err != nil || !gone {
		t.Fatalf("rollback left tables: %v %v", gone, err)
	}
}
