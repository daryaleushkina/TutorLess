package wordlearn

import (
	"fmt"
	"math"
	"testing"
	"time"

	"github.com/google/uuid"
)

// Веса FSRS-6 по умолчанию и формулы — по описанию алгоритма open-spaced-repetition (fsrs4anki wiki, «The
// Algorithm»). Тест считает ожидания сам, а не через пакет: так ловится и неверная настройка планировщика
// (короткие шаги, другой целевой процент), и смена формул при обновлении пакета.
var w = [21]float64{
	0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796,
	1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
}

const day = 24 * time.Hour

func d0(grade float64) float64 { return w[4] - math.Exp(w[5]*(grade-1)) + 1 }

func retrievability(elapsedDays, s float64) float64 {
	decay := -w[20]
	factor := math.Pow(0.9, 1/decay) - 1
	return math.Pow(1+factor*elapsedDays/s, decay)
}

func nextDifficulty(d, grade float64) float64 {
	next := d + (10-d)*(-w[6]*(grade-3))/9
	return min(max(w[7]*d0(4)+(1-w[7])*next, 1), 10)
}

func near(a, b float64) bool { return math.Abs(a-b) < 1e-9 }

var wordKey = uuid.MustParse("00000000-0000-4000-8000-000000000001")

func date(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }

func zone(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Fatal(err)
	}
	return loc
}

func TestDayOf(t *testing.T) {
	t.Parallel()
	moscow, newYork := zone(t, "Europe/Moscow"), zone(t, "America/New_York")
	for _, c := range []struct {
		name string
		at   time.Time
		loc  *time.Location
		want time.Time
	}{
		{"утро — этот день", time.Date(2026, 12, 8, 9, 0, 0, 0, moscow), moscow, date(2026, 12, 8)},
		{"после полуночи до 04:00 — ещё вчера", time.Date(2026, 12, 8, 3, 59, 0, 0, moscow), moscow, date(2026, 12, 7)},
		{"ровно 04:00 — новый день", time.Date(2026, 12, 8, 4, 0, 0, 0, moscow), moscow, date(2026, 12, 8)},
		{"вечер в Нью-Йорке — свой день, хотя в UTC уже завтра", time.Date(2026, 12, 8, 20, 30, 0, 0, newYork), newYork, date(2026, 12, 8)},
		{"первое января до 04:00 — ещё прошлый год", time.Date(2027, 1, 1, 1, 0, 0, 0, moscow), moscow, date(2026, 12, 31)},
		// 08.03.2026 в Нью-Йорке часы переводят с 02:00 на 03:00: 04:30 по местным — уже этот день, хотя от полуночи
		// прошло 3,5 часа.
		{"ночь перевода часов", time.Date(2026, 3, 8, 4, 30, 0, 0, newYork), newYork, date(2026, 3, 8)},
		{"UTC+14", time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC), zone(t, "Pacific/Kiritimati"), date(2026, 12, 9)},
	} {
		if got := DayOf(c.at, c.loc); !got.Equal(c.want) {
			t.Errorf("%s: %v, want %v", c.name, got.Format(time.DateOnly), c.want.Format(time.DateOnly))
		}
	}
}

func TestReviewNewWord(t *testing.T) {
	t.Parallel()
	at := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	good, err := Review(Memory{State: StateNew}, true, at, time.UTC, wordKey)
	if err != nil {
		t.Fatal(err)
	}
	// Good на новом слове: S0 = w2, D0(3); интервал 3 дня (Again 1, Hard 2, Good не меньше Hard + 1).
	if good.State != StateReview || !near(good.Stability, w[2]) || !near(good.Difficulty, d0(3)) || good.Reps != 1 || good.Lapses != 0 ||
		!good.LastReviewAt.Equal(at) || !good.DueOn.Equal(date(2026, 12, 10)) {
		t.Fatalf("good: %+v", good)
	}
	again, err := Review(Memory{State: StateNew}, false, at, time.UTC, wordKey)
	if err != nil {
		t.Fatal(err)
	}
	// Again: S0 = w0, D0(1) = w4; срок — завтрашний день: короткие шаги по минутам выключены.
	if again.State != StateReview || !near(again.Stability, w[0]) || !near(again.Difficulty, d0(1)) || !again.DueOn.Equal(date(2026, 12, 8)) || again.Lapses != 0 {
		t.Fatalf("again: %+v", again)
	}
}

func TestReviewKnownWord(t *testing.T) {
	t.Parallel()
	start := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	known := Memory{State: StateReview, Stability: w[2], Difficulty: d0(3), DueOn: date(2026, 12, 4), LastReviewAt: start, Reps: 1}
	at := start.Add(3 * day)
	r := retrievability(3, known.Stability)

	good, err := Review(known, true, at, time.UTC, wordKey)
	if err != nil {
		t.Fatal(err)
	}
	wantS := known.Stability * (1 + math.Exp(w[8])*(11-known.Difficulty)*math.Pow(known.Stability, -w[9])*(math.Exp(w[10]*(1-r))-1))
	if !near(good.Stability, wantS) || !near(good.Difficulty, nextDifficulty(known.Difficulty, 3)) || good.Reps != 2 || good.Lapses != 0 || !good.DueOn.After(date(2026, 12, 7)) {
		t.Fatalf("good: %+v, want S %v", good, wantS)
	}

	again, err := Review(known, false, at, time.UTC, wordKey)
	if err != nil {
		t.Fatal(err)
	}
	// Забыл: стабильность падает, но не выше прежней (без коротких шагов потолок — прежняя S); срок — завтра.
	wantS = min(w[11]*math.Pow(known.Difficulty, -w[12])*(math.Pow(known.Stability+1, w[13])-1)*math.Exp(w[14]*(1-r)), known.Stability)
	if !near(again.Stability, wantS) || !near(again.Difficulty, nextDifficulty(known.Difficulty, 1)) || again.Lapses != 1 || !again.DueOn.Equal(date(2026, 12, 5)) {
		t.Fatalf("again: %+v, want S %v", again, wantS)
	}
}

// Дни для FSRS — местные: час между повторениями в один вечер даёт ту же память, где бы ни была полночь UTC
// (ревью 10.12.2026: в 18:30→19:30 по Нью-Йорку FSRS видел «прошли сутки» и раздувал стабильность втрое).
func TestReviewCountsLocalDays(t *testing.T) {
	t.Parallel()
	newYork := zone(t, "America/New_York")
	memoryAt := func(last time.Time) Memory {
		return Memory{State: StateReview, Stability: w[2], Difficulty: d0(3), DueOn: DayOf(last, newYork), LastReviewAt: last, Reps: 1}
	}
	// 12:00→13:00 по Нью-Йорку — внутри одних суток UTC; 18:30→19:30 — через полночь UTC.
	noon := time.Date(2026, 12, 7, 12, 0, 0, 0, newYork)
	evening := time.Date(2026, 12, 7, 18, 30, 0, 0, newYork)
	a, err := Review(memoryAt(noon), true, noon.Add(time.Hour), newYork, wordKey)
	if err != nil {
		t.Fatal(err)
	}
	b, err := Review(memoryAt(evening), true, evening.Add(time.Hour), newYork, wordKey)
	if err != nil {
		t.Fatal(err)
	}
	if !near(a.Stability, b.Stability) {
		t.Fatalf("same evening, different memory: %v vs %v", a.Stability, b.Stability)
	}
	// Вечер и следующее утро по Москве — разные местные дни, хотя это одни сутки UTC.
	moscow := zone(t, "Europe/Moscow")
	last := time.Date(2026, 12, 7, 23, 30, 0, 0, moscow)
	known := Memory{State: StateReview, Stability: w[2], Difficulty: d0(3), DueOn: date(2026, 12, 8), LastReviewAt: last, Reps: 1}
	next, err := Review(known, true, time.Date(2026, 12, 8, 8, 0, 0, 0, moscow), moscow, wordKey)
	if err != nil {
		t.Fatal(err)
	}
	r := retrievability(1, known.Stability)
	wantS := known.Stability * (1 + math.Exp(w[8])*(11-known.Difficulty)*math.Pow(known.Stability, -w[9])*(math.Exp(w[10]*(1-r))-1))
	if !near(next.Stability, wantS) {
		t.Fatalf("evening→morning is one local day: S %v, want %v", next.Stability, wantS)
	}
}

// Срок — местный день человека: «Не знаю» 7-го в 05:00 по Москве ждёт 8-го с самого начала дня. По UTC это 02:00 —
// ещё сутки 6-го (день начинается в 04:00), и срок по UTC вышел бы на день раньше.
func TestReviewDueIsALocalDay(t *testing.T) {
	t.Parallel()
	moscow := zone(t, "Europe/Moscow")
	got, err := Review(Memory{State: StateNew}, false, time.Date(2026, 12, 7, 5, 0, 0, 0, moscow), moscow, wordKey)
	if err != nil {
		t.Fatal(err)
	}
	if want := DayOf(time.Date(2026, 12, 8, 9, 0, 0, 0, moscow), moscow); !got.DueOn.Equal(want) {
		t.Fatalf("due %v, want the next local day %v", got.DueOn.Format(time.DateOnly), want.Format(time.DateOnly))
	}
}

// Разброс сроков: повтор того же расчёта даёт тот же день, а слова одного занятия с одной памятью расходятся.
func TestReviewFuzz(t *testing.T) {
	t.Parallel()
	at := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	known := Memory{State: StateReview, Stability: 40, Difficulty: 5, DueOn: date(2026, 12, 7), LastReviewAt: at.Add(-40 * day), Reps: 4}
	first, err := Review(known, true, at, time.UTC, wordKey)
	if err != nil {
		t.Fatal(err)
	}
	again, err := Review(known, true, at, time.UTC, wordKey)
	if err != nil {
		t.Fatal(err)
	}
	if !first.DueOn.Equal(again.DueOn) {
		t.Fatalf("same review, different due: %v vs %v", first.DueOn, again.DueOn)
	}
	days := map[time.Time]bool{}
	for i := range 20 {
		key := uuid.MustParse(fmt.Sprintf("00000000-0000-4000-8000-%012d", i))
		m, err := Review(known, true, at, time.UTC, key)
		if err != nil {
			t.Fatal(err)
		}
		days[m.DueOn] = true
	}
	if len(days) < 3 {
		t.Fatalf("20 words with the same memory fell on %d days", len(days))
	}
}

func TestReviewClockBehindLastReview(t *testing.T) {
	t.Parallel()
	last := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	known := Memory{State: StateReview, Stability: 3, Difficulty: 5, DueOn: date(2026, 12, 10), LastReviewAt: last, Reps: 1}
	// Часы другого устройства отстают: повторение не может быть раньше прошлого.
	got, err := Review(known, false, last.Add(-time.Hour), time.UTC, wordKey)
	if err != nil {
		t.Fatal(err)
	}
	if !got.LastReviewAt.Equal(last) {
		t.Fatalf("review moved before the last one: %+v", got)
	}
}

func TestReviewRejectsBrokenMemory(t *testing.T) {
	t.Parallel()
	at := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	for name, m := range map[string]Memory{
		"unknown state":  {State: "mastered"},
		"negative reps":  {State: StateReview, Stability: 1, Difficulty: 5, LastReviewAt: at, Reps: -1},
		"zero stability": {State: StateReview, Stability: 0, Difficulty: 5, LastReviewAt: at, Reps: 1},
		"difficulty off": {State: StateReview, Stability: 1, Difficulty: 11, LastReviewAt: at, Reps: 1},
		"no last review": {State: StateReview, Stability: 1, Difficulty: 5, Reps: 1},
		"NaN stability":  {State: StateReview, Stability: math.NaN(), Difficulty: 5, LastReviewAt: at, Reps: 1},
	} {
		if _, err := Review(m, true, at, time.UTC, wordKey); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
