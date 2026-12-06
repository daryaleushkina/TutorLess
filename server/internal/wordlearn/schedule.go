package wordlearn

import (
	"errors"
	"fmt"
	"math"
	"time"

	fsrs "github.com/open-spaced-repetition/go-fsrs/v4"
)

// State — этап слова в расписании FSRS. Человеку он не показывается (PRODUCT.md, «Словарь»).
type State string

const (
	StateNew        State = "new"
	StateLearning   State = "learning"
	StateReview     State = "review"
	StateRelearning State = "relearning"
)

// Memory — состояние слова у человека: то, что хранит user_words.
type Memory struct {
	State        State
	Stability    float64
	Difficulty   float64
	DueAt        time.Time
	LastReviewAt time.Time
	Reps         int
	Lapses       int
}

// scheduler — FSRS-6 (go-fsrs v4) с весами по умолчанию и целевой вероятностью вспомнить 0,9.
//
// Короткие шаги обучения (минуты, как в Anki) выключены: само занятие и есть короткое обучение — у нового слова
// в нём пять заданий, ошибка возвращает шаг в конец занятия. С шагами по минутам слово, выученное пять минут
// назад, заняло бы место «знакомого» в следующем занятии. Разброс сроков (fuzz) включён: слова, выученные в один
// день, не приходят все в один день; разброс детерминирован от состояния карточки и времени.
func scheduler() *fsrs.FSRS {
	p := fsrs.DefaultParam()
	p.EnableShortTerm = false
	p.EnableFuzz = true
	return fsrs.NewFSRS(p)
}

var states = map[State]fsrs.State{
	StateNew: fsrs.New, StateLearning: fsrs.Learning, StateReview: fsrs.Review, StateRelearning: fsrs.Relearning,
}

// Review — повторение слова в момент at: good — все задания слова в занятии верны с первой попытки (Good),
// иначе Again. Время раньше прошлого повторения (часы другого устройства) сдвигается на него.
func Review(m Memory, good bool, at time.Time) (Memory, error) {
	state, ok := states[m.State]
	if !ok {
		return Memory{}, fmt.Errorf("unknown word state %q", m.State)
	}
	if m.Reps < 0 || m.Lapses < 0 {
		return Memory{}, errors.New("word review counters must not be negative")
	}
	card := fsrs.NewCard(at)
	card.State = state
	if state != fsrs.New {
		card.Stability, card.Difficulty, card.Due, card.LastReview = m.Stability, m.Difficulty, m.DueAt, m.LastReviewAt
		card.Reps, card.Lapses = uint64(m.Reps), uint64(m.Lapses)
		if at.Before(m.LastReviewAt) {
			at = m.LastReviewAt
		}
	}
	grade := fsrs.Again
	if good {
		grade = fsrs.Good
	}
	info, err := scheduler().Next(card, at, grade)
	if err != nil {
		return Memory{}, fmt.Errorf("schedule word review: %w", err)
	}
	next := info.Card
	// Счётчики хранятся в integer базы; за пределами — испорченное состояние, а не обрезка.
	if next.Reps > math.MaxInt32 || next.Lapses > math.MaxInt32 {
		return Memory{}, errors.New("word review counters overflow")
	}
	out := Memory{
		Stability: next.Stability, Difficulty: next.Difficulty, DueAt: next.Due, LastReviewAt: next.LastReview,
		Reps: int(next.Reps), Lapses: int(next.Lapses),
	}
	for name, s := range states {
		if s == next.State {
			out.State = name
		}
	}
	if out.State == "" {
		return Memory{}, fmt.Errorf("scheduler returned unknown state %v", next.State)
	}
	return out, nil
}
