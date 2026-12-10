package service

import (
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/essay"
)

// Предохранитель: BreakerTrips сбоев провайдера подряд закрывают оценку на BreakerOpen; любой ответ модели (даже
// негодный) сбрасывает счёт; закрытый — открывается сам по сроку (ревью s2b п. 5).
func TestEssayBreaker(t *testing.T) {
	t.Parallel()
	l := EssayLimits{BreakerTrips: 3, BreakerOpen: time.Minute}
	var b essayBreaker
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	down := fmt.Errorf("%w: anthropic 529", essay.ErrUnavailable)
	b.record(down, now, l)
	b.record(down, now, l)
	b.record(fmt.Errorf("%w: refused", essay.ErrBadAnswer), now, l) // модель ответила — провайдер жив
	b.record(down, now, l)
	b.record(down, now, l)
	if wait := b.openFor(now); wait != 0 {
		t.Fatalf("opened after a model answer reset the count: %v", wait)
	}
	if !b.record(down, now, l) {
		t.Fatal("three provider failures in a row did not trip")
	}
	if wait := b.openFor(now.Add(10 * time.Second)); wait != 50*time.Second {
		t.Fatalf("open for %v, want 50s", wait)
	}
	if wait := b.openFor(now.Add(time.Minute)); wait != 0 {
		t.Fatalf("still open after BreakerOpen: %v", wait)
	}
	b.record(nil, now, l)
	if b.failures != 0 {
		t.Fatal("success did not reset the count")
	}
	if b.record(errors.New("other"), now, l) {
		t.Fatal("a non-provider error tripped the breaker")
	}
}

// Бюджет запроса оценки — сумма шагов; срок записи ответа и остановки выводятся из него (ревью s2b п. 1).
func TestEssayRequestBudget(t *testing.T) {
	t.Parallel()
	l := DefaultEssayLimits()
	if got, want := EssayRequestBudget(), l.SlotWait+l.CallTimeout+4*dbTimeout; got != want {
		t.Fatalf("budget %v, want %v", got, want)
	}
	if l.PendingTTL <= EssayRequestBudget() {
		t.Fatalf("pending TTL %v must outlive the longest evaluation %v: the sweeper would close a running one", l.PendingTTL, EssayRequestBudget())
	}
}
