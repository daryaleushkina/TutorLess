package maintenance_test

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/maintenance"
)

// Run делает проход сразу и выходит, когда контекст отменён: уборка не переживает serve. Сбой одной таблицы не
// останавливает остальные — каждая пишет свою ошибку в журнал (база недоступна: пул закрыт).
func TestRunStopsWithContextAndLogsEveryFailedJob(t *testing.T) {
	t.Parallel()
	pool, err := pgxpool.New(t.Context(), "postgres://greprep@127.0.0.1:1/unreachable")
	if err != nil {
		t.Fatal(err)
	}
	pool.Close()
	var logs bytes.Buffer
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	maintenance.Run(ctx, slog.New(slog.NewJSONHandler(&logs, nil)), db.New(pool))
	for _, job := range []string{"sessions", "client errors", "used id tokens", "idempotency keys"} {
		if !strings.Contains(logs.String(), `"level":"ERROR","msg":"cleanup `+job+`"`) {
			t.Errorf("no error logged for %s: %s", job, logs.String())
		}
	}
}
