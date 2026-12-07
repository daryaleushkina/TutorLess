package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/theory"
)

// Только свои маленькие статьи теории (internal/theory/testdata): настоящая теория — платный контент и в публичный
// репозиторий не попадает. Темы — те, по которым e2e уже собирает тренировки: contrast-signals (Text Completion,
// таблица) и geometry (Quant: схема, формулы, сравнение величин и ввод числа). У cause-effect и остальных тем
// статьи нет — для сценария «ссылки на теорию нет».
func seedTheory(ctx context.Context, pool *pgxpool.Pool) error {
	sctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	data, err := os.ReadFile("internal/theory/testdata/theory.json")
	if err != nil {
		return fmt.Errorf("open e2e theory: %w", err)
	}
	f, err := theory.Parse(data)
	if err != nil {
		return fmt.Errorf("e2e theory: %w", err)
	}
	if _, err := theory.Apply(sctx, pool, f, "approved"); err != nil {
		return err
	}
	return nil
}
