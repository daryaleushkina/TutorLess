package wordlearn

import (
	"math"
	"testing"
	"time"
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

func TestReviewNewWord(t *testing.T) {
	t.Parallel()
	at := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	good, err := Review(Memory{State: StateNew}, true, at)
	if err != nil {
		t.Fatal(err)
	}
	// Good на новом слове: S0 = w2, D0(3); интервал 3 дня (Again 1, Hard 2, Good не меньше Hard + 1) с разбросом ±1.
	if good.State != StateReview || !near(good.Stability, w[2]) || !near(good.Difficulty, d0(3)) || good.Reps != 1 || good.Lapses != 0 || !good.LastReviewAt.Equal(at) {
		t.Fatalf("good: %+v", good)
	}
	if gap := good.DueAt.Sub(at); gap < 2*day || gap > 4*day {
		t.Fatalf("good due in %v", gap)
	}
	again, err := Review(Memory{State: StateNew}, false, at)
	if err != nil {
		t.Fatal(err)
	}
	// Again: S0 = w0, D0(1) = w4; интервал округляется до одного дня — короткие шаги по минутам выключены.
	if again.State != StateReview || !near(again.Stability, w[0]) || !near(again.Difficulty, d0(1)) || !again.DueAt.Equal(at.Add(day)) || again.Lapses != 0 {
		t.Fatalf("again: %+v", again)
	}
}

func TestReviewKnownWord(t *testing.T) {
	t.Parallel()
	start := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	known := Memory{State: StateReview, Stability: w[2], Difficulty: d0(3), DueAt: start.Add(3 * day), LastReviewAt: start, Reps: 1}
	at := start.Add(3 * day)
	r := retrievability(3, known.Stability)

	good, err := Review(known, true, at)
	if err != nil {
		t.Fatal(err)
	}
	wantS := known.Stability * (1 + math.Exp(w[8])*(11-known.Difficulty)*math.Pow(known.Stability, -w[9])*(math.Exp(w[10]*(1-r))-1))
	if !near(good.Stability, wantS) || !near(good.Difficulty, nextDifficulty(known.Difficulty, 3)) || good.Reps != 2 || good.Lapses != 0 || !good.DueAt.After(at.Add(3*day)) {
		t.Fatalf("good: %+v, want S %v", good, wantS)
	}

	again, err := Review(known, false, at)
	if err != nil {
		t.Fatal(err)
	}
	// Забыл: стабильность падает, но не выше прежней (без коротких шагов потолок — прежняя S); срок — завтра.
	wantS = min(w[11]*math.Pow(known.Difficulty, -w[12])*(math.Pow(known.Stability+1, w[13])-1)*math.Exp(w[14]*(1-r)), known.Stability)
	if !near(again.Stability, wantS) || !near(again.Difficulty, nextDifficulty(known.Difficulty, 1)) || again.Lapses != 1 || !again.DueAt.Equal(at.Add(day)) {
		t.Fatalf("again: %+v, want S %v", again, wantS)
	}
}

func TestReviewClockBehindLastReview(t *testing.T) {
	t.Parallel()
	last := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	known := Memory{State: StateReview, Stability: 3, Difficulty: 5, DueAt: last.Add(3 * day), LastReviewAt: last, Reps: 1}
	// Часы другого устройства отстают: повторение не может быть раньше прошлого.
	got, err := Review(known, false, last.Add(-time.Hour))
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
	} {
		if _, err := Review(m, true, at); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
