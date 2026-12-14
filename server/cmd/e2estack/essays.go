package main

import (
	"context"
	"fmt"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/content"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/essaytopics"
)

// seedEssayTopics — пять своих тем-образцов (essaytopics.Sample) одобренными: сценарии эссе X8–X10 выбирают тему
// из них. Оценку на стенде ставит подменный оценщик (config.ScorerFake): e2e не ходит в сеть и не тратит деньги.
func seedEssayTopics(ctx context.Context, pool *pgxpool.Pool) error {
	sctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	f, err := essaytopics.Parse(essaytopics.Sample)
	if err != nil {
		return fmt.Errorf("e2e essay topics: %w", err)
	}
	if _, err := essaytopics.Apply(sctx, pool, f, content.Approved); err != nil {
		return fmt.Errorf("e2e essay topics: %w", err)
	}
	return nil
}
