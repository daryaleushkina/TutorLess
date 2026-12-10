package wordlearn

import (
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/google/uuid"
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

// DayStartHour — сутки занятий начинаются в 04:00 по часам человека, как в Anki: занятие после полуночи — ещё
// вчерашний день, утреннее — уже новый (ревью 10.12.2026, s2b п. 22).
const DayStartHour = 4

// Memory — состояние слова у человека: то, что хранит user_words. DueOn — местный день срока (полночь UTC этой
// даты, как date в Postgres), у нового слова — нулевое время.
type Memory struct {
	State        State
	Stability    float64
	Difficulty   float64
	DueOn        time.Time
	LastReviewAt time.Time
	Reps         int
	Lapses       int
}

// DayOf — местный день момента t в зоне loc: дата, у которой сутки начинаются в DayStartHour. Считается по
// местным часам, а не сдвигом на 4 часа: в ночь перевода часов сдвиг попал бы не в тот день. Результат — полночь
// UTC этой даты.
func DayOf(t time.Time, loc *time.Location) time.Time {
	lt := t.In(loc)
	y, m, d := lt.Date()
	if lt.Hour() < DayStartHour {
		d--
	}
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

// daysBetween — сколько местных дней от from до to (обе — полночь UTC даты); раньше — 0.
func daysBetween(from, to time.Time) uint64 {
	if !to.After(from) {
		return 0
	}
	return uint64(math.Round(to.Sub(from).Hours() / 24))
}

// params — FSRS-6 с весами по умолчанию и целевой вероятностью вспомнить 0,9.
//
// Короткие шаги обучения (минуты, как в Anki) выключены: само занятие и есть короткое обучение — у нового слова
// в нём пять заданий, ошибка возвращает шаг в конец занятия. С шагами по минутам слово, выученное пять минут
// назад, заняло бы место «знакомого» в следующем занятии.
func params() fsrs.Parameters {
	p := fsrs.DefaultParam()
	p.EnableShortTerm = false
	return p
}

// Диапазоны разброса сроков — те же, что у FSRS (go-fsrs fuzz.go, fsrs4anki «Fuzz»): чем длиннее интервал, тем
// уже разброс в долях. Свой, а не библиотечный: библиотека берёт зерно разброса из своего внутреннего планировщика,
// а расчёт по местным дням идёт мимо него.
var fuzzRanges = []struct{ start, end, factor float64 }{
	{2.5, 7, 0.15},
	{7, 20, 0.1},
	{20, math.Inf(1), 0.05},
}

// Review — повторение слова в момент at, дни — местные в зоне loc: good — все задания слова в занятии верны с
// первой попытки (Good), иначе Again. Время раньше прошлого повторения (часы другого устройства) сдвигается на
// него. key — зерно разброса сроков: слова одного занятия при той же памяти расходятся по разным дням.
func Review(m Memory, good bool, at time.Time, loc *time.Location, key uuid.UUID) (Memory, error) {
	if _, ok := states[m.State]; !ok {
		return Memory{}, fmt.Errorf("unknown word state %q", m.State)
	}
	if m.Reps < 0 || m.Lapses < 0 {
		return Memory{}, errors.New("word review counters must not be negative")
	}
	if loc == nil {
		loc = time.UTC
	}
	var current *fsrs.MemoryState
	var elapsed uint64
	if m.State != StateNew {
		// Половинчатая память — испорченная строка: FSRS приняла бы нулевую стабильность за новое слово.
		if !(m.Stability > 0) || m.Difficulty < 1 || m.Difficulty > 10 || m.LastReviewAt.IsZero() {
			return Memory{}, fmt.Errorf("broken word memory: stability %v, difficulty %v, last review %v", m.Stability, m.Difficulty, m.LastReviewAt)
		}
		if at.Before(m.LastReviewAt) {
			at = m.LastReviewAt
		}
		current = &fsrs.MemoryState{Stability: m.Stability, Difficulty: m.Difficulty}
		elapsed = daysBetween(DayOf(m.LastReviewAt, loc), DayOf(at, loc))
	}
	p := params()
	next := p.NextStates(current, p.RequestRetention, elapsed)
	// Интервалы — как у долгого планировщика FSRS: округление до дней, разброс, затем порядок Again ≤ Hard < Good
	// (у нового слова Good — не меньше трёх дней).
	fuzz := fuzzFactor(key, at, m.Reps)
	again := interval(p, next.Again.Interval, float64(elapsed), fuzz)
	hard := interval(p, next.Hard.Interval, float64(elapsed), fuzz)
	goodIvl := interval(p, next.Good.Interval, float64(elapsed), fuzz)
	again = min(again, hard)
	hard = max(hard, again+1)
	goodIvl = max(goodIvl, hard+1)

	chosen, ivl := next.Again, again
	if good {
		chosen, ivl = next.Good, goodIvl
	}
	out := Memory{
		State: StateReview, Stability: chosen.Memory.Stability, Difficulty: chosen.Memory.Difficulty,
		DueOn: DayOf(at, loc).AddDate(0, 0, int(ivl)), LastReviewAt: at, Reps: m.Reps + 1, Lapses: m.Lapses,
	}
	if !good && m.State != StateNew {
		out.Lapses++
	}
	// Счётчики хранятся в integer базы; за пределами — испорченное состояние, а не обрезка.
	if out.Reps > math.MaxInt32 || out.Lapses > math.MaxInt32 {
		return Memory{}, errors.New("word review counters overflow")
	}
	return out, nil
}

// interval — дни до следующего повторения: округление, пределы FSRS и разброс от 2,5 дня.
func interval(p fsrs.Parameters, raw, elapsed, fuzz float64) float64 {
	ivl := max(min(math.Round(raw), p.MaximumInterval), 1)
	if ivl < 2.5 {
		return ivl
	}
	delta := 1.0
	for _, r := range fuzzRanges {
		delta += r.factor * max(min(ivl, r.end)-r.start, 0)
	}
	lo := max(2, math.Round(ivl-delta))
	hi := min(math.Round(ivl+delta), p.MaximumInterval)
	if ivl > elapsed {
		lo = max(lo, elapsed+1)
	}
	lo = min(lo, hi)
	return math.Floor(fuzz*(hi-lo+1)) + lo
}

// fuzzFactor — доля разброса [0, 1), детерминированная от слова, времени повторения и счётчика: повтор того же
// расчёта даёт тот же срок. Из хэша, а не генератора math/rand: доля нужна одна, а хэш SHA-256 равномерен.
func fuzzFactor(key uuid.UUID, at time.Time, reps int) float64 {
	sum := sha256.Sum256(fmt.Appendf(key[:], "|%d|%d", at.UnixMilli(), reps))
	// Старшие 53 бита — ровно столько, сколько помещается в мантиссу float64 без округления.
	return float64(binary.BigEndian.Uint64(sum[:8])>>11) / (1 << 53)
}

var states = map[State]bool{StateNew: true, StateLearning: true, StateReview: true, StateRelearning: true}
