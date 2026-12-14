package service

import (
	"fmt"
	"testing"

	"github.com/google/uuid"
)

// Политика записи отчётов без HTTP и базы: доли человека и адреса, общий потолок анонимных; один не выбирает потолок
// за всех.
func TestClientErrorGate(t *testing.T) {
	t.Parallel()
	g := newClientErrorGate()
	masha, petya := uuid.New(), uuid.New()
	for i := range userClientErrorsBurst {
		if !g.allow(&masha, "") {
			t.Fatalf("report %d of a signed-in person refused within the burst", i)
		}
	}
	if g.allow(&masha, "") {
		t.Fatal("a signed-in person past the burst")
	}
	if !g.allow(&petya, "") {
		t.Fatal("another person refused: one person spent the shared cap")
	}
	for i := range addressClientErrorsBurst {
		if !g.allow(nil, "203.0.113.1") {
			t.Fatalf("anonymous report %d refused within the address burst", i)
		}
	}
	if g.allow(nil, "203.0.113.1") {
		t.Fatal("one address past its burst")
	}
	// Анонимная доля общая для всех адресов: с новых адресов — не больше неё.
	allowed := 0
	for i := range 2 * anonymousClientErrorsBurst {
		if g.allow(nil, fmt.Sprintf("198.51.100.%d", i+1)) {
			allowed++
		}
	}
	if left := anonymousClientErrorsBurst - addressClientErrorsBurst; allowed != left {
		t.Fatalf("anonymous reports from many addresses: %d allowed, want %d", allowed, left)
	}
}
