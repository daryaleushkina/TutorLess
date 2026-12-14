package essay

import (
	"errors"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Topic — тема эссе: утверждение и инструкция к нему. Одни правила у своих тем (импорт тем), темы формы пробника и
// темы, которую человек вписал сам (ревью s2b п. 17): модель и экран получают текст одного вида.
type Topic struct {
	Claim, Instructions string
}

// Пределы темы — как EssayStart в договоре и CHECK essay_topics (00013); у эссе и пробника в таблицах запас до 2000.
const (
	MaxClaim        = 1000
	MaxInstructions = 1000
	// minOwnClaim — своя тема (импорт, форма пробника) — одно-два предложения, а не обрывок.
	minOwnClaim = 20
	// ownInstructions — инструкция своей темы в формате ETS: экран и модель ждут именно её.
	ownInstructions = "Write a response in which you "
)

// ErrTopic — тема не по правилам: длина, символы, пробелы по краям.
var ErrTopic = errors.New("essay topic")

// MetaTextError — в теме служебная пометка оценки (MetaFragment): модель приняла бы её за указание.
type MetaTextError struct{ Fragment string }

func (e *MetaTextError) Error() string {
	return fmt.Sprintf("essay topic: scoring note %q", e.Fragment)
}

// Validate — утверждение и инструкция: 1–предел знаков, без пробелов по краям, без управляющих и невидимых символов
// (Cc, Cf: на экране их не видно, а модель их читает) и без служебных пометок оценки.
func (t Topic) Validate() error {
	for _, f := range []struct {
		name, text string
		max        int
	}{{"claim", t.Claim, MaxClaim}, {"instructions", t.Instructions, MaxInstructions}} {
		n := utf8.RuneCountInString(f.text)
		switch {
		case !utf8.ValidString(f.text) || n == 0 || n > f.max:
			return fmt.Errorf("%w: %s must be 1–%d characters", ErrTopic, f.name, f.max)
		case strings.TrimSpace(f.text) != f.text:
			return fmt.Errorf("%w: %s has spaces at the ends", ErrTopic, f.name)
		case strings.ContainsFunc(f.text, invisible):
			return fmt.Errorf("%w: %s has a control or invisible character", ErrTopic, f.name)
		}
		if fragment, ok := MetaFragment(f.text); ok {
			return &MetaTextError{Fragment: fragment}
		}
	}
	return nil
}

// ValidateOwn — своя тема (импорт тем, форма пробника): Validate, утверждение не короче minOwnClaim знаков, инструкция —
// в формате ETS.
func (t Topic) ValidateOwn() error {
	if err := t.Validate(); err != nil {
		return err
	}
	if utf8.RuneCountInString(t.Claim) < minOwnClaim {
		return fmt.Errorf("%w: claim must be at least %d characters", ErrTopic, minOwnClaim)
	}
	if !strings.HasPrefix(t.Instructions, ownInstructions) {
		return fmt.Errorf("%w: instructions must start with %q", ErrTopic, strings.TrimSpace(ownInstructions))
	}
	return nil
}

// UserTopic — тема, которую человек вписал сам. Вставка из PDF или со страницы приносит невидимые символы (мягкий
// перенос, U+200B, BOM, ZWJ) и переводы строк: их человек не видит и убрать не может, поэтому невидимые вырезаются, а
// пробелы и переводы строк схлопываются в один пробел. Пустая инструкция — DefaultInstructions. Строгий отказ Validate
// остаётся у своих тем и формы пробника, а пометка оценки, разбитая невидимым символом, после вырезания видна
// MetaFragment.
func UserTopic(claim, instructions string) Topic {
	clean := func(s string) string {
		s = strings.Map(func(r rune) rune {
			if invisible(r) && !unicode.IsSpace(r) {
				return -1
			}
			return r
		}, s)
		return strings.Join(strings.Fields(s), " ")
	}
	t := Topic{Claim: clean(claim), Instructions: clean(instructions)}
	if t.Instructions == "" {
		t.Instructions = DefaultInstructions
	}
	return t
}

func invisible(r rune) bool { return unicode.Is(unicode.Cc, r) || unicode.Is(unicode.Cf, r) }
