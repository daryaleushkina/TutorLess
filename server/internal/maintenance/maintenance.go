// Package maintenance — фоновая уборка базы сервера: истёкшие сессии и id_token, старые ошибки клиентов, ключи
// повторов старта, снимки давно законченных занятий словами, брошенные оценки эссе, число слов старых эссе. Живёт
// вместе с serve; отдельно от main, чтобы её проверяли тесты и порог покрытия.
package maintenance

import (
	"context"
	"log/slog"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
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
	// Сроки сессий и id_token сервер считает своими часами (а не now() базы) — уборка сверяется с теми же.
	now := time.Now()
	for _, job := range []struct {
		name string
		run  func(context.Context) (int64, error)
	}{
		{"sessions", func(ctx context.Context) (int64, error) { return q.DeleteExpiredSessions(ctx, now) }},
		{"client errors", q.DeleteOldClientErrors},
		{"used id tokens", func(ctx context.Context) (int64, error) { return q.DeleteExpiredIDTokens(ctx, now) }},
		{"idempotency keys", q.DeleteOldIdempotencyKeys},
	} {
		if n, err := job.run(cctx); err != nil {
			log.Error("cleanup "+job.name, slog.String("error", err.Error()))
		} else if n > 0 {
			log.Info("cleanup "+job.name, slog.Int64("deleted", n))
		}
	}
	trimWordSessions(cctx, log, q)
	closeAbandonedEssays(cctx, log, q)
	countEssayWords(cctx, log, q)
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

// closeAbandonedEssays закрывает неудачей оценки эссе, брошенные остановкой процесса (падение, выкладка дольше срока
// остановки): иначе они висели бы «идущими» вечно вместе с копией текста (ревью s2b п. 1). Идущие в этом процессе
// моложе срока: вызовы модели длятся меньше, чем PendingTTL.
func closeAbandonedEssays(ctx context.Context, log *slog.Logger, q *db.Queries) {
	n, err := q.FailAbandonedEssayEvaluations(ctx, time.Now().Add(-service.DefaultEssayLimits().PendingTTL))
	if err != nil {
		log.Error("cleanup abandoned essay evaluations", slog.String("error", err.Error()))
	} else if n > 0 {
		log.Warn("cleanup abandoned essay evaluations", slog.Int64("closed", n))
	}
}

// countEssayWords ставит число слов эссе, у которых его нет (до 00019 или после правки старым кодом), тем же
// правилом, что клиенты (essay.CountWords): в SQL его не повторить. Пачками, пока есть что считать и не вышел срок
// уборки; пачка без единой записи (все строки правятся прямо сейчас) — до следующего раза, а не круг вхолостую.
func countEssayWords(ctx context.Context, log *slog.Logger, q *db.Queries) {
	var total int
	defer func() {
		if total > 0 {
			log.Info("cleanup essay words", slog.Int("counted", total))
		}
	}()
	for ctx.Err() == nil {
		rows, err := q.ListEssaysWithoutWords(ctx)
		if err != nil {
			log.Error("cleanup essay words", slog.String("error", err.Error()))
			return
		}
		counted := 0
		for _, r := range rows {
			n, err := q.SetEssayWords(ctx, db.SetEssayWordsParams{Words: new(essay.CountWords(r.Body)), ID: r.ID, Body: r.Body})
			if err != nil {
				log.Error("cleanup essay words", slog.String("essay", r.ID.String()), slog.String("error", err.Error()))
				return
			}
			counted += int(n)
		}
		total += counted
		if counted == 0 {
			return
		}
	}
}
