package service

import (
	"context"
	"fmt"
	"slices"
	"sync"

	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// approvedCache — число проверенных заданий конструктора по экзамену (ревью s2, скорость п. 6; решение Даши
// 11.12.2026). Конструктор пересчитывал весь банк заданий на каждом открытии; теперь счёт экзамена живёт в памяти,
// пока не сменится номер версии контента (миграция 00021): его меняет та же транзакция, что пишет задания и темы,
// поэтому ответ не старше базы — каждое открытие сверяет номер одним чтением строки. Ключ — экзамен (их список
// закрыт договором), а возможности клиента отбираются из общего счёта: кэш не растёт от разных заголовков.
type approvedCache struct {
	mu      sync.Mutex
	entries map[api.Exam]approvedEntry
}

type approvedEntry struct {
	version int64
	// rows только читают: approvedRows собирает новый срез.
	rows []db.CountApprovedQuestionsRow
}

func (c *approvedCache) get(exam api.Exam, version int64) ([]db.CountApprovedQuestionsRow, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.entries[exam]
	if !ok || e.version != version {
		return nil, false
	}
	return e.rows, true
}

// put не заменяет счёт более новой версии: два промаха разом могли прочитать базу в разные моменты.
func (c *approvedCache) put(exam api.Exam, version int64, rows []db.CountApprovedQuestionsRow) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.entries[exam]; ok && e.version > version {
		return
	}
	if c.entries == nil {
		c.entries = map[api.Exam]approvedEntry{}
	}
	c.entries[exam] = approvedEntry{version: version, rows: rows}
}

// approvedCounts — счёт экзамена: из памяти, если номер версии контента тот же, иначе номер и счёт — одним снимком
// базы, чтобы счёт не лёг в память под чужим номером.
func (s *Service) approvedCounts(ctx context.Context, exam api.Exam) ([]db.CountApprovedQuestionsRow, error) {
	version, err := s.q.GetContentVersion(ctx)
	if err != nil {
		return nil, fmt.Errorf("content version: %w", err)
	}
	if rows, ok := s.approved.get(exam, version); ok {
		return rows, nil
	}
	var rows []db.CountApprovedQuestionsRow
	err = pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		if version, err = q.GetContentVersion(ctx); err != nil {
			return fmt.Errorf("content version: %w", err)
		}
		if rows, err = q.CountApprovedQuestions(ctx, string(exam)); err != nil {
			return fmt.Errorf("count questions: %w", err)
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("approved counts: %w", err)
	}
	s.approved.put(exam, version, rows)
	return rows, nil
}

// approvedRows — строки счёта, которые клиент покажет: его типы, а текст и рисунок — только если он их умеет.
func (c trainingCapabilities) approvedRows(rows []db.CountApprovedQuestionsRow) []db.CountApprovedQuestionsRow {
	out := make([]db.CountApprovedQuestionsRow, 0, len(rows))
	for _, r := range rows {
		if slices.Contains(c.Types, api.QuestionType(r.QuestionType)) && (c.Passage || !r.HasPassage) && (c.Figure || !r.HasFigure) {
			out = append(out, r)
		}
	}
	return out
}
