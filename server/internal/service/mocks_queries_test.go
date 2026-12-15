package service

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/devseed"
)

var allMockCaps = api.NewOptString("text_completion,sentence_equivalence,quantitative_comparison,multiple_choice," +
	"multiple_choice_multi,numeric_entry,select_in_passage,passage,figure")

// Закрытие части не перечитывает попытку (ревью s2b п. 30): части и попытка обновляются строками из UPDATE …
// RETURNING. Шкала читается один раз на процесс — у второй попытки конец без её запросов.
func TestMockFinishQueries(t *testing.T) {
	t.Parallel()
	s, counter, ctx := countedService(t, func(ctx context.Context, pool *pgxpool.Pool) error {
		form, err := devseed.LoadMockForm()
		if err != nil {
			return err
		}
		return devseed.ApplyMockForm(ctx, pool, form)
	})
	finish := func(id uuid.UUID, part api.MockPartName) int {
		t.Helper()
		if _, err := s.StartMockPart(ctx, api.StartMockPartParams{AttemptId: id, Part: part, XTrainingCapabilities: allMockCaps}); err != nil {
			t.Fatal(err)
		}
		counter.reset()
		got, err := s.FinishMockPart(ctx, &api.MockPartFinish{FinishedAt: time.Now()}, api.FinishMockPartParams{AttemptId: id, Part: part, XTrainingCapabilities: allMockCaps})
		if err != nil {
			t.Fatal(err)
		}
		for _, p := range got.Parts {
			if p.Part == part && p.Status != api.MockPartStatusFinished {
				t.Fatalf("%s after finish: %+v", part, p)
			}
		}
		return counter.total()
	}
	start := func() uuid.UUID {
		t.Helper()
		a, err := s.StartMockAttempt(ctx, &api.MockStart{FormId: "dev-practice-1", Scope: api.MockScopeVerbal}, api.StartMockAttemptParams{XTrainingCapabilities: allMockCaps})
		if err != nil {
			t.Fatal(err)
		}
		return a.ID
	}

	first := start()
	// Попытка под блокировкой, части, вопросы, эссе; закрытие части и маршрут второй секции.
	if got := finish(first, api.MockPartNameVerbal1); got != 6 {
		t.Errorf("first section: %d queries, want 6", got)
	}
	// То же без маршрута, плюс конец попытки с баллом и шкала (строка версии и её таблица) — впервые.
	if got := finish(first, api.MockPartNameVerbal2); got != 8 {
		t.Errorf("last section, cold scale: %d queries, want 8", got)
	}
	second := start()
	finish(second, api.MockPartNameVerbal1)
	if got := finish(second, api.MockPartNameVerbal2); got != 6 {
		t.Errorf("last section, scale in memory: %d queries, want 6", got)
	}
}
