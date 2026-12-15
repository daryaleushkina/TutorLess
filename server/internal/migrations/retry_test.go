package migrations_test

import (
	"context"
	"errors"
	"testing"
	"testing/fstest"
	"time"

	"github.com/jackc/pgerrcode"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"github.com/daryaleushkina/greprepapp/server/internal/migrations"
	"github.com/daryaleushkina/greprepapp/server/internal/pgerr"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// lockTimedOut — так goose (Provider.Up) отдаёт миграцию, не дождавшуюся блокировки: результата нет, применённые до
// неё — в PartialError.Applied, причина — ошибка Postgres 55P03.
func lockTimedOut(version int64, done ...*goose.MigrationResult) error {
	return &goose.PartialError{
		Applied: done,
		Failed:  &goose.MigrationResult{Source: &goose.Source{Version: version}},
		Err:     &pgconn.PgError{Code: pgerrcode.LockNotAvailable, Message: "canceling statement due to lock timeout"},
	}
}

func applied(version int64) *goose.MigrationResult {
	return &goose.MigrationResult{Source: &goose.Source{Version: version}}
}

// always — повторять любой отказ: правила повтора проверяет TestRetryOnlyTransactionalLockTimeouts.
func always(error) bool { return true }

func TestRetryOnlyTransactionalLockTimeouts(t *testing.T) {
	t.Parallel()
	retryable := migrations.RetryableIn(fstest.MapFS{
		"00002_tx.sql":    {Data: []byte("-- +goose Up\nALTER TABLE t ADD c int;\n")},
		"00003_index.sql": {Data: []byte("-- +goose no transaction\n-- +goose Up\nCREATE INDEX CONCURRENTLY IF NOT EXISTS i ON t (c);\n")},
	})
	failed := func(file string, code string) error {
		return &goose.PartialError{
			Failed: &goose.MigrationResult{Source: &goose.Source{Path: file}},
			Err:    &pgconn.PgError{Code: code},
		}
	}
	for _, c := range []struct {
		name string
		err  error
		want bool
	}{
		{"lock timeout in a transactional migration", failed("00002_tx.sql", pgerrcode.LockNotAvailable), true},
		{"deadlock with the live server in a transactional migration", failed("00002_tx.sql", pgerrcode.DeadlockDetected), true},
		{"deadlock without a transaction", failed("00003_index.sql", pgerrcode.DeadlockDetected), false},
		{"lock timeout without a transaction may leave an invalid index", failed("00003_index.sql", pgerrcode.LockNotAvailable), false},
		{"another error", failed("00002_tx.sql", pgerrcode.UndefinedTable), false},
		{"unknown file", failed("00009_gone.sql", pgerrcode.LockNotAvailable), false},
		{"not a goose error", &pgconn.PgError{Code: pgerrcode.LockNotAvailable}, false},
	} {
		if got := retryable(c.err); got != c.want {
			t.Errorf("%s: retryable = %v, want %v", c.name, got, c.want)
		}
	}
}

func TestUpRetriesLockTimeoutAndKeepsEveryAppliedMigration(t *testing.T) {
	t.Parallel()
	calls := 0
	var pauses []int
	up := func(context.Context) ([]*goose.MigrationResult, error) {
		calls++
		switch calls {
		case 1:
			return nil, lockTimedOut(2, applied(1))
		case 2:
			return nil, lockTimedOut(2)
		default:
			return []*goose.MigrationResult{applied(2), applied(3)}, nil
		}
	}
	res, err := migrations.UpWithRetry(t.Context(), up, always, func(attempt int) time.Duration {
		pauses = append(pauses, attempt)
		return 0
	})
	if err != nil {
		t.Fatalf("up: %v", err)
	}
	if calls != 3 || len(pauses) != 2 || pauses[0] != 1 || pauses[1] != 2 {
		t.Fatalf("calls %d, pauses %v; want 3 calls and pauses after attempts 1 and 2", calls, pauses)
	}
	var versions []int64
	for _, r := range res {
		versions = append(versions, r.Source.Version)
	}
	if len(versions) != 3 || versions[0] != 1 || versions[1] != 2 || versions[2] != 3 {
		t.Fatalf("applied %v, want [1 2 3] across attempts", versions)
	}
}

func TestUpGivesUpAfterFiveLockTimeouts(t *testing.T) {
	t.Parallel()
	calls := 0
	_, err := migrations.UpWithRetry(t.Context(), func(context.Context) ([]*goose.MigrationResult, error) {
		calls++
		return nil, lockTimedOut(7)
	}, always, func(int) time.Duration { return 0 })
	if calls != 5 || !pgerr.Is(err, pgerrcode.LockNotAvailable) {
		t.Fatalf("calls %d, err %v; want 5 calls ending with the lock timeout", calls, err)
	}
}

func TestUpDoesNotRetryOtherErrors(t *testing.T) {
	t.Parallel()
	calls := 0
	broken := &goose.PartialError{Failed: applied(4), Err: &pgconn.PgError{Code: pgerrcode.UndefinedTable}}
	_, err := migrations.UpWithRetry(t.Context(), func(context.Context) ([]*goose.MigrationResult, error) {
		calls++
		return nil, broken
	}, migrations.RetryableIn(fstest.MapFS{}), func(int) time.Duration { return 0 })
	if calls != 1 || !errors.Is(err, broken) {
		t.Fatalf("calls %d, err %v; a broken migration is not retried", calls, err)
	}
}

func TestUpStopsWaitingWhenContextEnds(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(t.Context())
	calls := 0
	_, err := migrations.UpWithRetry(ctx, func(context.Context) ([]*goose.MigrationResult, error) {
		calls++
		cancel()
		return nil, lockTimedOut(9)
	}, always, func(int) time.Duration { return time.Hour })
	if calls != 1 || !pgerr.Is(err, pgerrcode.LockNotAvailable) {
		t.Fatalf("calls %d, err %v; the pause ends with the context", calls, err)
	}
}

// Настоящий Postgres: соединение миграций с Configure получает пределы, и занятая таблица даёт ровно тот отказ
// (55P03), который Up повторяет, — через lock_timeout, а не бесконечное ожидание.
func TestConfigureLimitsLockWaitOnRealPostgres(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	cc := testdb.NewEmpty(t)
	cc.RuntimeParams["application_name"] = "migrations-test"
	migrations.Configure(cc)
	if cc.RuntimeParams["application_name"] != "migrations-test" {
		t.Fatalf("Configure dropped other runtime params: %v", cc.RuntimeParams)
	}
	db := stdlib.OpenDB(*cc)
	t.Cleanup(func() { _ = db.Close() })
	for setting, want := range map[string]string{"lock_timeout": "5s", "statement_timeout": "5min"} {
		var got string
		if err := db.QueryRowContext(ctx, "SHOW "+setting).Scan(&got); err != nil || got != want {
			t.Fatalf("%s = %q (%v), want %q", setting, got, err, want)
		}
	}
	if _, err := db.ExecContext(ctx, "CREATE TABLE held (id int)"); err != nil {
		t.Fatal(err)
	}
	holder, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = holder.Rollback() })
	if _, err := holder.ExecContext(ctx, "LOCK TABLE held IN ACCESS EXCLUSIVE MODE"); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	_, err = db.ExecContext(ctx, "ALTER TABLE held ADD COLUMN c int")
	if !pgerr.Is(err, pgerrcode.LockNotAvailable) {
		t.Fatalf("ALTER under a held lock: %v, want lock_timeout (55P03)", err)
	}
	if waited := time.Since(start); waited < 4*time.Second || waited > 30*time.Second {
		t.Fatalf("waited %v, want about lock_timeout (5s)", waited)
	}
}
