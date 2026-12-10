package service

import (
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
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

// Снимок занятия читается терпимо: поле, записанное сервером новее (откат выкладки), не делает занятие нечитаемым;
// формат новее этого сервера — честная ошибка, а не искажённое занятие (ревью s2b п. 23).
func TestDecodeWordSessionTolerant(t *testing.T) {
	t.Parallel()
	id := uuid.New()
	ws := db.WordSession{
		ID: uuid.New(), StartedAt: time.Now(), Format: wordSessionFormat,
		Words: []byte(`[{"id":"` + id.String() + `","lemma":"mitigate","senses":[{"definition":"d","translation":"t","register":"formal"}],"synonyms":[],"antonyms":[],"isNew":true,"frequency":3}]`),
		Steps: []byte(`[{"position":0,"wordId":"` + id.String() + `","kind":"intro","hint":"x"}]`),
	}
	cards, steps, err := decodeWordSession(ws)
	if err != nil || len(cards) != 1 || cards[0].Lemma != "mitigate" || len(steps) != 1 {
		t.Fatalf("snapshot with newer fields: %v %v %v", cards, steps, err)
	}
	ws.Format = wordSessionFormat + 1
	if _, _, err := decodeWordSession(ws); err == nil {
		t.Fatal("a snapshot of a newer format was read")
	}
	// Целостность по-прежнему проверяется: шаг чужого слова — ошибка.
	ws.Format = wordSessionFormat
	ws.Steps = []byte(`[{"position":0,"wordId":"` + uuid.NewString() + `","kind":"intro"}]`)
	if _, _, err := decodeWordSession(ws); err == nil {
		t.Fatal("a step of a word outside the session was read")
	}
}
