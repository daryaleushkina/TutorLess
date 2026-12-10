// Package pgpool — пул соединений Postgres с общими настройками для сервера, стенда e2e и команд импорта.
package pgpool

import (
	"context"
	"fmt"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Options — чем пулы отличаются друг от друга.
type Options struct {
	// Name — application_name в pg_stat_activity: видно, чьё соединение держит замок или идёт долго.
	Name string
	// MaxConns — 0 оставляет значение pgx (больше из 4 и числа ядер).
	MaxConns int32
	// StatementTimeout — предел одного запроса на стороне базы; 0 — без предела (импорт, миграции).
	StatementTimeout time.Duration
	// Database — другая база на том же сервере (тесты: своя база на тест); пусто — из адреса.
	Database string
}

// Обработчики API ждут базу не дольше service.dbTimeout (5 с): контекст отменяет запрос раньше. Предел на стороне
// базы — подстраховка на случай, когда отмена не дошла (обрыв соединения, зависший клиент), — чуть длиннее, чтобы
// не спорить с контекстом.
const ServeStatementTimeout = 15 * time.Second

// idleInTransaction — транзакция, брошенная посреди работы (паника, обрыв), не держит замки строк дольше минуты.
const idleInTransaction = time.Minute

// Open — пул по адресу базы. Соединение проверяется сразу: ошибка адреса или пароля видна при запуске.
func Open(ctx context.Context, url string, o Options) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("parse database url: %w", err)
	}
	if o.MaxConns > 0 {
		cfg.MaxConns = o.MaxConns
	}
	if o.Database != "" {
		cfg.ConnConfig.Database = o.Database
	}
	params := cfg.ConnConfig.RuntimeParams
	if o.Name != "" {
		params["application_name"] = o.Name
	}
	params["idle_in_transaction_session_timeout"] = ms(idleInTransaction)
	if o.StatementTimeout > 0 {
		params["statement_timeout"] = ms(o.StatementTimeout)
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("connect to database: %w", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping database: %w", err)
	}
	return pool, nil
}

func ms(d time.Duration) string { return strconv.FormatInt(d.Milliseconds(), 10) }
