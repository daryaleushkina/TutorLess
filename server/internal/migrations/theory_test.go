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

// Миграция теории — только новая таблица: темы и задания старого сервера она не трогает, откат убирает только своё.
func TestTheoryMigration(t *testing.T) {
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
	if _, err := provider.DownTo(ctx, 9); err != nil {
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
	exec(`INSERT INTO topics (id, exam_id, section, title_ru, title_en) VALUES ('geometry', 'gre', 'quant', 'Геометрия', 'Geometry')`)
	applied, err := provider.UpTo(ctx, 10)
	if err != nil || len(applied) != 1 {
		t.Fatalf("theory migration: %d applied, err %v; want 1, nil", len(applied), err)
	}
	exec(`INSERT INTO theory_articles (topic_id, content, minutes, status) VALUES ('geometry', '{"topic":"geometry"}', 2, 'draft')`)
	fails("23505", `INSERT INTO theory_articles (topic_id, content, minutes, status) VALUES ('geometry', '{}', 2, 'draft')`)
	fails("23503", `INSERT INTO theory_articles (topic_id, content, minutes, status) VALUES ('no-such-topic', '{}', 2, 'draft')`)
	fails("23514", `UPDATE theory_articles SET status = 'published'`)
	fails("23514", `UPDATE theory_articles SET content = '[]'`)
	fails("23502", `UPDATE theory_articles SET content = NULL`)
	// Минуты — столбцом: их читает каждая тренировка (ListTrainingItems), и значение вне договора (1–8, целое) не
	// ложится в базу даже ручным SQL, а не роняет тренировки темы при чтении.
	fails("23502", `UPDATE theory_articles SET minutes = NULL`)
	fails("23514", `UPDATE theory_articles SET minutes = 0`)
	fails("23514", `UPDATE theory_articles SET minutes = 9`)
	fails("22P02", `UPDATE theory_articles SET minutes = '2.5'`)
	fails("23502", `INSERT INTO theory_articles (topic_id, content, status) VALUES ('geometry', '{}', 'draft') ON CONFLICT DO NOTHING`)
	// Тема со статьёй не удаляется молча: статья держит её внешним ключом.
	fails("23503", `DELETE FROM topics WHERE id = 'geometry'`)

	if _, err := provider.DownTo(ctx, 9); err != nil {
		t.Fatal(err)
	}
	var gone bool
	if err := pool.QueryRow(ctx, "SELECT to_regclass('theory_articles') IS NULL").Scan(&gone); err != nil || !gone {
		t.Fatalf("rollback left the table: %v %v", gone, err)
	}
	var topics int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM topics").Scan(&topics); err != nil || topics != 1 {
		t.Fatalf("rollback touched topics: %d %v", topics, err)
	}
}
