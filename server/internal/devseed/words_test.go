package devseed

import (
	"context"
	"encoding/json"
	"regexp"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
	"github.com/daryaleushkina/greprepapp/server/internal/wordlearn"
)

// Набор годится для занятия: у каждого слова пример со словом в словарной форме и переводом, синонимы, а
// частей речи хватает на лишние варианты той же части речи.
func TestLoadWords(t *testing.T) {
	t.Parallel()
	cards, err := LoadWords()
	if err != nil {
		t.Fatal(err)
	}
	if len(cards) != 30 {
		t.Fatalf("%d dev words, want 30", len(cards))
	}
	pos := map[string]int{}
	for _, c := range cards {
		if c.PartOfSpeech == nil {
			t.Fatalf("%s without part of speech", c.Lemma)
		}
		pos[*c.PartOfSpeech]++
		var senses []wordlearn.Sense
		if err := json.Unmarshal(c.Senses, &senses); err != nil {
			t.Fatal(err)
		}
		s := senses[0]
		word := regexp.MustCompile(`(?i)(^|[^\p{L}])` + regexp.QuoteMeta(c.Lemma) + `([^\p{L}]|$)`)
		if s.Example == "" || s.ExampleTranslation == "" || !word.MatchString(s.Example) {
			t.Errorf("%s: example must contain the dictionary form and have a translation: %+v", c.Lemma, s)
		}
		if n := len(wordlearn.PhraseTokens(s.ExampleTranslation)); n < 2 || n > 12 {
			t.Errorf("%s: example translation has %d tiles", c.Lemma, n)
		}
		if len(c.Synonyms) == 0 || len(wordlearn.Variants(s.Translation)) == 0 {
			t.Errorf("%s: no synonyms or translation variants", c.Lemma)
		}
	}
	for _, p := range []string{"adjective", "verb", "noun"} {
		if pos[p] < 4 {
			t.Errorf("%d words of %s: not enough for same part of speech distractors", pos[p], p)
		}
	}
}

func TestApplyWords(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := context.Background()
	// Стенд: список слов уже импортирован без карточек; одна настоящая карточка пришла импортом, одно слово снято.
	_, err := pool.Exec(ctx, `INSERT INTO words (exam_id, lemma, rank, status, senses) VALUES
		('gre', 'Laconic', 700, 'draft', '[]'),
		('gre', 'zeal', 701, 'draft', '[{"definition":"real card","translation":"настоящая карточка"}]'),
		('gre', 'dogma', 702, 'retired', '[]')`)
	if err != nil {
		t.Fatal(err)
	}
	cards, err := LoadWords()
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := ApplyWords(ctx, pool, cards); err != nil {
			t.Fatal(err)
		}
	}
	read := func(query string, args ...any) string {
		t.Helper()
		var v string
		if err := pool.QueryRow(ctx, query, args...).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	if n := read(`SELECT count(*)::text FROM words WHERE status = 'approved' AND jsonb_array_length(senses) > 0`); n != "28" {
		t.Fatalf("approved dev words with cards: %s, want 28", n)
	}
	if v := read(`SELECT status || ' ' || rank || ' ' || (senses->0->>'translation') FROM words WHERE lemma = 'Laconic'`); v != "approved 700 лаконичный, немногословный" {
		t.Fatalf("imported word without card: %s", v)
	}
	if v := read(`SELECT status || ' ' || (senses->0->>'translation') FROM words WHERE lemma = 'zeal'`); v != "draft настоящая карточка" {
		t.Fatalf("real card overwritten: %s", v)
	}
	if v := read(`SELECT status || ' ' || jsonb_array_length(senses) FROM words WHERE lemma = 'dogma'`); v != "retired 0" {
		t.Fatalf("retired word revived: %s", v)
	}
}
