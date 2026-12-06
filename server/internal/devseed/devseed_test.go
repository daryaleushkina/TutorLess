package devseed

import (
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// Набор проходит те же правила, что контент из админки, и покрывает каждый тип первого среза.
func TestLoad(t *testing.T) {
	s, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	perType := map[training.Type]int{}
	for _, q := range s.Questions {
		perType[q.Type]++
	}
	for _, typ := range training.Types {
		want := 5
		if typ == training.MultipleChoiceMulti || typ == training.NumericEntry || typ == training.SelectInPassage {
			want = 3
		}
		if perType[typ] < want {
			t.Errorf("%s: %d questions, want at least %d", typ, perType[typ], want)
		}
	}
	if len(s.Topics) == 0 {
		t.Fatal("no topics")
	}
}
