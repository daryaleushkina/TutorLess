package service

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// inTx — пишущая транзакция обработчика: срок dbTimeout на всю транзакцию, и тело получает контекст со сроком вместе
// с запросами транзакции — запрос без срока или мимо транзакции не написать (ревью s2 качество п. 6).
func (s *Service) inTx(ctx context.Context, fn func(ctx context.Context, q *db.Queries) error) error {
	ctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	if err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error { return fn(ctx, s.q.WithTx(tx)) }); err != nil {
		return fmt.Errorf("transaction: %w", err)
	}
	return nil
}

// readSnapshot — чтение статистики одним снимком базы: все части экрана сходятся между собой, даже если
// одновременно пришла очередь ответов.
func (s *Service) readSnapshot(ctx context.Context, read func(ctx context.Context, q *db.Queries) error) error {
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	err := pgx.BeginTxFunc(qctx, s.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		return read(qctx, s.q.WithTx(tx))
	})
	if err != nil {
		return fmt.Errorf("read snapshot: %w", err)
	}
	return nil
}
