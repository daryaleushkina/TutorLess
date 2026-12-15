package service

import (
	"errors"
	"testing"
)

// Версия читается один раз; ошибку кэш не запоминает — следующий запрос читает снова. Версии разных id не путаются.
func TestVersionCache(t *testing.T) {
	t.Parallel()
	var c versionCache[int]
	reads := 0
	read := func(v int, err error) func() (int, error) {
		return func() (int, error) { reads++; return v, err }
	}
	broken := errors.New("broken")
	if _, err := c.load("a", read(0, broken)); !errors.Is(err, broken) {
		t.Fatalf("error = %v", err)
	}
	if v, err := c.load("a", read(1, nil)); v != 1 || err != nil {
		t.Fatalf("after an error: %d, %v", v, err)
	}
	if v, err := c.load("a", read(2, nil)); v != 1 || err != nil {
		t.Fatalf("cached: %d, %v", v, err)
	}
	if v, err := c.load("b", read(3, nil)); v != 3 || err != nil {
		t.Fatalf("another id: %d, %v", v, err)
	}
	if reads != 3 {
		t.Fatalf("%d reads, want 3", reads)
	}
}
