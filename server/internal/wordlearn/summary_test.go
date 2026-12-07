package wordlearn

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestResults(t *testing.T) {
	t.Parallel()
	ids := []uuid.UUID{uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()}
	words := make([]Card, len(ids))
	for i, id := range ids {
		words[i] = Card{ID: id}
	}
	// У каждого слова знакомство (не оценивается) и два задания.
	var steps []Step
	for _, id := range ids {
		for _, k := range []Kind{Intro, WriteMeaning, TranslateToRu} {
			steps = append(steps, Step{Position: len(steps), WordID: id, Kind: k})
		}
	}
	at := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	a := func(position, attempt int, v Verdict, hinted bool) Answer {
		return Answer{Position: position, Attempt: attempt, Verdict: v, Hinted: hinted, AnsweredAt: at}
	}
	answers := []Answer{
		// 0: оба задания верно с первой попытки — выучено.
		a(1, 1, Correct, false), a(2, 1, Correct, false),
		// 1: ошибка, потом верно — вернётся.
		a(4, 1, Wrong, false), a(4, 2, Correct, false), a(5, 1, Correct, false),
		// 2: «почти верно» не засчитывается.
		a(7, 1, Almost, false), a(7, 2, Correct, false), a(8, 1, Correct, false),
		// 3: верно, но с подсказкой.
		a(10, 1, Correct, true), a(11, 1, Correct, false),
		// 4: одно задание верно, до второго не дошли — без оценки.
		a(13, 1, Correct, false),
		// 5: ответов нет — без оценки. Попытка 1 потерялась, первая из дошедших — вторая, она и решает.
	}
	answers = append(answers, a(16, 3, Correct, false), a(16, 2, Wrong, false), a(17, 1, Correct, false))
	got := Results(words, steps, answers, nil)
	want := []Result{Learned, Again, Again, Again, Unfinished, Again}
	for i, id := range ids {
		if got[id] != want[i] {
			t.Errorf("word %d: %v, want %v", i, got[id], want[i])
		}
	}
	// «Уже знаю» главнее ответов: шаги слова могли прийти с другого устройства до отметки.
	marked := Results(words, steps, answers, map[uuid.UUID]bool{ids[0]: true, ids[1]: true, ids[4]: true})
	for i, w := range []Result{Known, Known, Again, Again, Known, Again} {
		if marked[ids[i]] != w {
			t.Errorf("marked word %d: %v, want %v", i, marked[ids[i]], w)
		}
	}
	none := Results(words[:1], steps[:3], nil, nil)
	if none[ids[0]] != Unfinished {
		t.Fatalf("no answers: %v", none)
	}
}

func TestActiveSeconds(t *testing.T) {
	t.Parallel()
	start := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	at := func(s int) time.Time { return start.Add(time.Duration(s) * time.Second) }
	// Не по порядку, как пришла очередь: 30 с от старта, 20 с, пауза 20 минут (считается 5), 10 с, ответ из
	// «прошлого» (раньше предыдущего) — ноль.
	answers := []Answer{
		{Position: 3, AnsweredAt: at(30 + 20 + 1200 + 10)},
		{Position: 0, AnsweredAt: at(30)},
		{Position: 2, AnsweredAt: at(30 + 20 + 1200)},
		{Position: 1, AnsweredAt: at(30 + 20)},
		{Position: 1, Attempt: 2, AnsweredAt: at(30 + 20)},
	}
	if got := ActiveSeconds(start, answers, 5*time.Minute); got != 30+20+300+10 {
		t.Fatalf("active seconds = %d", got)
	}
	if got := ActiveSeconds(start, nil, 5*time.Minute); got != 0 {
		t.Fatalf("no answers: %d", got)
	}
}
