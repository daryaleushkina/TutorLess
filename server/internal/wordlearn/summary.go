package wordlearn

import (
	"cmp"
	"slices"
	"time"

	"github.com/google/uuid"
)

// Answer — сохранённая попытка ответа на шаг.
type Answer struct {
	Position   int
	Attempt    int
	Value      string
	Verdict    Verdict
	Hinted     bool
	AnsweredAt time.Time
}

// Result — итог слова в занятии (макет W17).
type Result string

const (
	// Learned — все задания слова верны с первой попытки и без подсказки: оценка FSRS Good.
	Learned Result = "learned"
	// Again — хотя бы одно задание слова с первой попытки не вышло: оценка Again, слово вернётся.
	Again Result = "again"
	// Unfinished — до заданий слова не дошли или прошли не все, ошибок нет: без оценки, слово остаётся, где было.
	Unfinished Result = "unfinished"
	// Known — «Уже знаю» на знакомстве (решение Даши 07.12.2026): без оценки, из изучения убрано; ответы на шаги
	// слова, если успели прийти с другого устройства, не считаются.
	Known Result = "known"
)

// Results — итог каждого слова по первым попыткам его заданий. Первая — с наименьшим номером из дошедших: очередь
// без сети может потерять номер, но не переставить попытки местами. «Почти верно» и ответ с подсказкой
// первой попыткой не засчитываются (макеты W12, W13). known — слова, отмеченные «Уже знаю».
func Results(words []Card, steps []Step, answers []Answer, known map[uuid.UUID]bool) map[uuid.UUID]Result {
	first := map[int]Answer{}
	for _, a := range answers {
		if f, ok := first[a.Position]; !ok || a.Attempt < f.Attempt {
			first[a.Position] = a
		}
	}
	type tally struct{ graded, passed, failed int }
	per := map[uuid.UUID]*tally{}
	for _, w := range words {
		per[w.ID] = &tally{}
	}
	for _, s := range steps {
		t, ok := per[s.WordID]
		if !ok || !s.Graded() {
			continue
		}
		t.graded++
		a, answered := first[s.Position]
		switch {
		case !answered:
		case a.Verdict == Correct && !a.Hinted:
			t.passed++
		default:
			t.failed++
		}
	}
	out := make(map[uuid.UUID]Result, len(words))
	for id, t := range per {
		switch {
		case known[id]:
			out[id] = Known
		case t.failed > 0:
			out[id] = Again
		case t.graded > 0 && t.passed == t.graded:
			out[id] = Learned
		default:
			out[id] = Unfinished
		}
	}
	return out
}

// ActiveSeconds — время занятия по правилам WeekStats: промежутки между соседними ответами (первый — от старта),
// каждый не больше maxGap: пауза дольше — человек отошёл.
func ActiveSeconds(started time.Time, answers []Answer, maxGap time.Duration) int {
	sorted := slices.Clone(answers)
	slices.SortFunc(sorted, func(a, b Answer) int {
		return cmp.Or(a.AnsweredAt.Compare(b.AnsweredAt), cmp.Compare(a.Position, b.Position), cmp.Compare(a.Attempt, b.Attempt))
	})
	var total time.Duration
	prev := started
	for _, a := range sorted {
		total += min(max(a.AnsweredAt.Sub(prev), 0), maxGap)
		prev = a.AnsweredAt
	}
	return int(total / time.Second)
}
