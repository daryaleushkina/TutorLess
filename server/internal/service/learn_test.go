package service

import (
	"slices"
	"testing"
)

func TestCryptoRandom(t *testing.T) {
	t.Parallel()
	var r cryptoRandom
	seen := map[int]bool{}
	for range 200 {
		v := r.IntN(4)
		if v < 0 || v >= 4 {
			t.Fatalf("IntN(4) = %d", v)
		}
		seen[v] = true
	}
	if len(seen) != 4 {
		t.Fatalf("IntN(4) never returned some values: %v", seen)
	}
	p := r.Perm(10)
	sorted := slices.Clone(p)
	slices.Sort(sorted)
	for i, v := range sorted {
		if v != i {
			t.Fatalf("Perm(10) = %v", p)
		}
	}
}
