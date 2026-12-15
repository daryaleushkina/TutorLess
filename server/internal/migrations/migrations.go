// Package migrations — схема базы файлами SQL, встроенными в бинарник. Применяет их команда
// `greprep migrate up` (goose) до переключения на новую сборку.
package migrations

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"regexp"
	"time"

	"github.com/jackc/pgerrcode"
	"github.com/jackc/pgx/v5"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/lock"

	"github.com/daryaleushkina/greprepapp/server/internal/pgerr"
)

// Пределы соединения миграций (ревью s5, п. 10). DDL, ждущий блокировку таблицы, ставит за собой в очередь все
// запросы к ней — живой сервер встал бы, пока долгий запрос держит таблицу. Поэтому блокировку миграция ждёт не дольше
// lockTimeout и повторяется (Up), а один оператор идёт не дольше statementTimeout. В файлах миграций их не повторяем
// (.squawk.toml исключает require-lock-timeout и require-statement-timeout).
const (
	lockTimeout      = "5s"
	statementTimeout = "5min"
	// Попыток Up при отказе по lock_timeout; паузы между ними растут: 2, 4, 8, 16 с.
	upAttempts = 5
)

// Configure задаёт соединению миграций пределы ожидания блокировки и длительности оператора.
func Configure(cc *pgx.ConnConfig) {
	if cc.RuntimeParams == nil {
		cc.RuntimeParams = map[string]string{}
	}
	cc.RuntimeParams["lock_timeout"] = lockTimeout
	cc.RuntimeParams["statement_timeout"] = statementTimeout
}

//go:embed *.sql
var files embed.FS

// FS — файлы миграций (их же читает sqlc при генерации запросов).
func FS() fs.FS { return files }

// Up применяет все новые миграции. Блокировка в Postgres не даёт двум выкладкам (бой и стенд на одном
// сервере, повторный запуск) накатывать одно и то же одновременно. Миграция, не дождавшаяся блокировки таблицы
// (lock_timeout, Configure), откатывается своей транзакцией, и Up повторяется с неё же через растущую паузу.
func Up(ctx context.Context, db *sql.DB) ([]*goose.MigrationResult, error) {
	p, err := provider(db)
	if err != nil {
		return nil, err
	}
	res, err := upWithRetry(ctx, p.Up, retryableIn(files), func(attempt int) time.Duration { return time.Second << attempt })
	if err != nil {
		return res, fmt.Errorf("apply migrations: %w", err)
	}
	return res, nil
}

// noTransaction — пометка goose «без транзакции»; goose разбирает пометки без учёта регистра и пробела после «+goose».
var noTransaction = regexp.MustCompile(`(?im)^--\s*\+goose\s*no\s+transaction\b`)

// retryableIn — можно ли повторить Up после этой ошибки: отказ по lock_timeout или взаимная блокировка с живым
// сервером (Postgres прервал миграцию) в миграции с транзакцией — она откатилась целиком. Миграция без транзакции могла сделать часть работы (CREATE INDEX CONCURRENTLY оставляет
// недостроенный индекс, и IF NOT EXISTS при повторе его пропустил бы) — её не повторяем, разбирает человек.
func retryableIn(fsys fs.FS) func(error) bool {
	return func(err error) bool {
		if !pgerr.Is(err, pgerrcode.LockNotAvailable, pgerrcode.DeadlockDetected) {
			return false
		}
		partial, ok := errors.AsType[*goose.PartialError](err)
		if !ok || partial.Failed == nil || partial.Failed.Source == nil {
			return false
		}
		body, readErr := fs.ReadFile(fsys, path.Base(partial.Failed.Source.Path))
		return readErr == nil && !noTransaction.Match(body)
	}
}

// upWithRetry повторяет up, пока его ошибку можно повторить (retryable), — не больше upAttempts раз; применённые
// миграции всех попыток складываются (при отказе goose отдаёт их не результатом, а в PartialError.Applied). Другая
// ошибка и отмена ctx — сразу.
func upWithRetry(ctx context.Context, up func(context.Context) ([]*goose.MigrationResult, error), retryable func(error) bool, pause func(attempt int) time.Duration) ([]*goose.MigrationResult, error) {
	var all []*goose.MigrationResult
	for attempt := 1; ; attempt++ {
		res, err := up(ctx)
		all = append(all, res...)
		if partial, ok := errors.AsType[*goose.PartialError](err); ok {
			all = append(all, partial.Applied...)
		}
		if err == nil || !retryable(err) || attempt == upAttempts {
			return all, err
		}
		select {
		case <-time.After(pause(attempt)):
		case <-ctx.Done():
			return all, err
		}
	}
}

// Status — какие миграции применены.
func Status(ctx context.Context, db *sql.DB) ([]*goose.MigrationStatus, error) {
	p, err := provider(db)
	if err != nil {
		return nil, err
	}
	st, err := p.Status(ctx)
	if err != nil {
		return nil, fmt.Errorf("migration status: %w", err)
	}
	return st, nil
}

func provider(db *sql.DB) (*goose.Provider, error) {
	locker, err := lock.NewPostgresSessionLocker()
	if err != nil {
		return nil, fmt.Errorf("migration locker: %w", err)
	}
	p, err := goose.NewProvider(goose.DialectPostgres, db, files, goose.WithSessionLocker(locker))
	if err != nil {
		return nil, fmt.Errorf("migration provider: %w", err)
	}
	return p, nil
}
