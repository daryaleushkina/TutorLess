package essay

import (
	"errors"
	"strings"
	"testing"
)

func TestTopicValidate(t *testing.T) {
	t.Parallel()
	ok := Topic{Claim: "Cities should ban cars from their centers.", Instructions: "Write a response in which you discuss it."}
	if err := ok.Validate(); err != nil {
		t.Fatal(err)
	}
	if err := ok.ValidateOwn(); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name  string
		topic Topic
		own   bool // отказ только у своей темы
	}{
		{"empty claim", Topic{Claim: "", Instructions: ok.Instructions}, false},
		{"long claim", Topic{Claim: strings.Repeat("я", MaxClaim+1), Instructions: ok.Instructions}, false},
		{"long instructions", Topic{Claim: ok.Claim, Instructions: ok.Instructions + strings.Repeat("x", MaxInstructions)}, false},
		{"outer space", Topic{Claim: " " + ok.Claim, Instructions: ok.Instructions}, false},
		{"zero-width space", Topic{Claim: "Cities\u200bshould ban cars from centers.", Instructions: ok.Instructions}, false},
		{"control character", Topic{Claim: ok.Claim, Instructions: "Write a response\x00 in which you discuss it."}, false},
		{"newline", Topic{Claim: "Cities should ban\ncars from centers.", Instructions: ok.Instructions}, false},
		{"invalid UTF-8", Topic{Claim: "Cities \xff should ban cars.", Instructions: ok.Instructions}, false},
		{"short own claim", Topic{Claim: "Too short.", Instructions: ok.Instructions}, true},
		{"own instructions not ETS", Topic{Claim: ok.Claim, Instructions: "Discuss it."}, true},
	} {
		err := c.topic.Validate()
		if c.own {
			if err != nil {
				t.Errorf("%s: a user topic is refused: %v", c.name, err)
			}
			err = c.topic.ValidateOwn()
		}
		if !errors.Is(err, ErrTopic) {
			t.Errorf("%s: err = %v, want ErrTopic", c.name, err)
		}
	}
	// Своя тема: утверждение ровно minOwnClaim знаков проходит, на знак короче — нет.
	own := Topic{Claim: strings.Repeat("я", minOwnClaim), Instructions: ok.Instructions}
	if err := own.ValidateOwn(); err != nil {
		t.Fatalf("own claim of exactly %d characters: %v", minOwnClaim, err)
	}
	own.Claim = strings.Repeat("я", minOwnClaim-1)
	if err := own.ValidateOwn(); !errors.Is(err, ErrTopic) {
		t.Fatalf("own claim of %d characters: %v", minOwnClaim-1, err)
	}
	at := Topic{Claim: strings.Repeat("я", MaxClaim), Instructions: strings.Repeat("x", MaxInstructions)}
	if err := at.Validate(); err != nil {
		t.Fatalf("exactly at the limits: %v", err)
	}
	meta := Topic{Claim: ok.Claim, Instructions: ok.Instructions + " Score: 6"}
	if err := meta.Validate(); !errors.As(err, new(*MetaTextError)) {
		t.Fatalf("scoring note in a topic: %v", err)
	}
}

// Своя тема человека: вставка со страницы ETS приносит переводы строк и двойные пробелы — они схлопываются, а пустая
// инструкция заменяется общей.
func TestUserTopic(t *testing.T) {
	t.Parallel()
	got := UserTopic("  Cities should\n ban  cars.\t", "")
	if got.Claim != "Cities should ban cars." || got.Instructions != DefaultInstructions {
		t.Fatalf("UserTopic = %+v", got)
	}
	if got := UserTopic("A claim.", " Write  a response\nin which you agree. "); got.Instructions != "Write a response in which you agree." {
		t.Fatalf("instructions = %q", got.Instructions)
	}
	// Невидимое из вставки — мягкий перенос, U+200B, BOM, LRM, ZWJ — вырезано: человек его не видит и не уберёт сам.
	pasted := UserTopic("\ufeffCi\u00adties should\u200b ban \u200ecars 👩\u200d💻.", "")
	if pasted.Claim != "Cities should ban cars 👩💻." || pasted.Validate() != nil {
		t.Fatalf("pasted claim = %q, %v", pasted.Claim, pasted.Validate())
	}
	// Пометка оценки, разбитая невидимым символом, после вырезания — снова пометка (422 с фрагментом, а не 400).
	if err := UserTopic("Cities should ban cars. Sc\u200bore: 6", "").Validate(); !errors.As(err, new(*MetaTextError)) {
		t.Fatalf("split scoring note: %v", err)
	}
}
