package migrations_test

import (
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/pressly/goose/v3"

	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// migrateTo — своя база (шаблон testdb со всеми миграциями), откатанная до версии version: тест кладёт данные
// старого сервера и сам поднимает проверяемую миграцию.
func migrateTo(t *testing.T, version int64) (*pgxpool.Pool, *goose.Provider) {
	t.Helper()
	pool := testdb.New(t)
	p := provider(t, pool)
	if _, err := p.DownTo(t.Context(), version); err != nil {
		t.Fatalf("down to %d: %v", version, err)
	}
	return pool, p
}

// sqlChecks — запросы теста к своей базе: exec обязан пройти, fails — получить отказ с этим SQLSTATE.
func sqlChecks(t *testing.T, pool *pgxpool.Pool) (exec func(query string), fails func(code, query string)) {
	exec = func(query string) {
		t.Helper()
		if _, err := pool.Exec(t.Context(), query); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
	}
	fails = func(code, query string) {
		t.Helper()
		_, err := pool.Exec(t.Context(), query)
		var pg *pgconn.PgError
		if !errors.As(err, &pg) || pg.Code != code {
			t.Fatalf("%s: want %s, got %v", query, code, err)
		}
	}
	return exec, fails
}
