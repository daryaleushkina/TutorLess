package service

import (
	"context"
	"errors"
	"log/slog"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
)

// Все места для вызова модели заняты — оценка недоступна без ожидания дольше essaySlotWait; освобождённое место
// снова выдаётся; отменённый запрос не ждёт.
func TestEssaySlot(t *testing.T) {
	essaySlotWait = 20 * time.Millisecond
	t.Cleanup(func() { essaySlotWait = 10 * time.Second })
	s := &Service{essaySlots: make(chan struct{}, 1), log: slog.New(slog.DiscardHandler)}
	release, err := s.essaySlot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.essaySlot(context.Background())
	if e, ok := apperr.As(err); !ok || e.Code != "essay_scoring_unavailable" {
		t.Fatalf("busy: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := s.essaySlot(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled: %v", err)
	}
	release()
	again, err := s.essaySlot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	again()
}
