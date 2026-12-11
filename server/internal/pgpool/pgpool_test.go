package pgpool_test

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgerrcode"

	"github.com/daryaleushkina/greprepapp/server/internal/pgerr"
	"github.com/daryaleushkina/greprepapp/server/internal/pgpool"
)

// Запрос дольше предела база обрывает сама (57014 query_canceled), даже если клиент не отменил контекст.
func TestStatementTimeoutIsSetOnEveryConnection(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Fatal("TEST_DATABASE_URL is not set: start Postgres (docker compose up -d) and export it, see docs/HANDOFF.md, «Бэкенд»")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	pool, err := pgpool.Open(ctx, url, pgpool.Options{Name: "pgpool test", MaxConns: 2, StatementTimeout: 100 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	_, err = pool.Exec(ctx, "SELECT pg_sleep(1)")
	if pgerr.Code(err) != pgerrcode.QueryCanceled {
		t.Fatalf("pg_sleep(1) under a 100 ms statement timeout: %v", err)
	}
	var name, idle string
	if err := pool.QueryRow(ctx, "SELECT current_setting('application_name'), current_setting('idle_in_transaction_session_timeout')").Scan(&name, &idle); err != nil {
		t.Fatal(err)
	}
	if name != "pgpool test" || idle != "1min" {
		t.Fatalf("application_name %q, idle_in_transaction_session_timeout %q", name, idle)
	}
}
