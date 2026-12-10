// Package maintenance — фоновая уборка базы сервера: истёкшие сессии и id_token, старые ошибки клиентов, ключи
// повторов старта, снимки давно законченных занятий словами. Живёт вместе с serve; отдельно от main, чтобы её
// проверяли тесты и порог покрытия.
package maintenance

import (
	"context"
	"log/slog"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/service"
)

// Every — как часто идёт уборка. Сроки таблиц — сутки и больше, час — с запасом.
const Every = time.Hour

// Run — уборка сразу и затем раз в Every, пока не отменён ctx.
func Run(ctx context.Context, log *slog.Logger, q *db.Queries) {
	tick := time.NewTicker(Every)
	defer tick.Stop()
	for {
		Once(ctx, log, q)
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// Once — один проход уборки. Ошибка одной таблицы не останавливает остальные: уборка — фон, а не запрос.
func Once(ctx context.Context, log *slog.Logger, q *db.Queries) {
	cctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	for _, job := range []struct {
		name string
		run  func(context.Context) (int64, error)
	}{
		{"sessions", q.DeleteExpiredSessions},
		{"client errors", q.DeleteOldClientErrors},
		{"used id tokens", q.DeleteExpiredIDTokens},
		{"idempotency keys", q.DeleteOldIdempotencyKeys},
	} {
		if n, err := job.run(cctx); err != nil {
			log.Error("cleanup "+job.name, slog.String("error", err.Error()))
		} else if n > 0 {
			log.Info("cleanup "+job.name, slog.Int64("deleted", n))
		}
	}
	trimWordSessions(cctx, log, q)
}

// trimWordSessions стирает снимки давно законченных занятий словами пачками, пока есть что стирать и не вышел срок
// уборки (service.WordSnapshotRetention).
func trimWordSessions(ctx context.Context, log *slog.Logger, q *db.Queries) {
	var total int64
	for ctx.Err() == nil {
		n, err := q.TrimOldWordSessions(ctx, time.Now().Add(-service.WordSnapshotRetention))
		if err != nil {
			log.Error("cleanup word session snapshots", slog.String("error", err.Error()))
			break
		}
		total += n
		if n == 0 {
			break
		}
	}
	if total > 0 {
		log.Info("cleanup word session snapshots", slog.Int64("trimmed", total))
	}
}
