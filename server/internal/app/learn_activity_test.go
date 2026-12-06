package app

import (
	"net/http"
	"testing"
	"time"
)

// Занятие словами — день в календаре «Прогресса» и минуты дня, недели главной и месяца (решение Даши 07.12.2026).
func TestLearnWordsActivity(t *testing.T) {
	t.Parallel()
	start := time.Date(2026, 11, 10, 12, 0, 0, 0, time.UTC)
	clock := &testClock{t: start}
	e := newEnvWithClock(t, nil, clock.now)
	e.seed(t)
	e.seedWords(t)
	token, user := e.devSignIn(t, "learn-activity", "")
	if r := calendar(t, e, token, "UTC", "2026-11"); len(calendarDays(t, r)) != 0 || r.body["firstMonth"] != nil {
		t.Fatalf("empty calendar: %s", r.raw)
	}
	session := e.startWords(t, token)
	steps := objects(t, session["steps"])
	var graded []map[string]any
	for _, s := range steps {
		if s["kind"] != "intro" {
			graded = append(graded, s)
		}
	}
	// Ответы через 1, 3 и 4 минуты от старта, третий — вторая попытка: 60 + 120 + 60 секунд.
	clock.set(start.Add(30 * time.Minute))
	r := e.submitWords(t, token, session["id"].(string),
		wordAnswer(num(graded[0]["position"]), 1, wrongAnswer(t, graded[0]), start.Add(time.Minute)),
		wordAnswer(num(graded[1]["position"]), 1, rightAnswer(t, graded[1]), start.Add(3*time.Minute)),
		wordAnswer(num(graded[0]["position"]), 2, rightAnswer(t, graded[0]), start.Add(4*time.Minute)),
	)
	if r.status != http.StatusNoContent {
		t.Fatalf("answers: %d %s", r.status, r.raw)
	}
	cal := calendar(t, e, token, "UTC", "2026-11")
	if !sameInts(calendarDays(t, cal), []int{10}) || !sameInts(calendarMinutes(t, cal), []int{4}) || num(cal.body["minutes"]) != 4 || cal.body["firstMonth"] != "2026-11" {
		t.Fatalf("words-only calendar: %s", cal.raw)
	}
	// Тренировка в тот же день: её две минуты складываются со словами; в другом месяце — свой день.
	verbal := e.questionIDs(t, "contrast-signals", "text_completion")
	e.insertTraining(t, fixtureTraining{user: user, section: "verbal", started: start.Add(2 * time.Hour), items: []fixtureItem{{question: verbal[0], at: new(start.Add(2*time.Hour + 2*time.Minute))}}})
	e.insertTraining(t, fixtureTraining{user: user, section: "verbal", started: start.AddDate(0, 1, 0), items: []fixtureItem{{question: verbal[1], at: new(start.AddDate(0, 1, 0).Add(time.Minute))}}})
	cal = calendar(t, e, token, "UTC", "2026-11")
	if !sameInts(calendarDays(t, cal), []int{10}) || !sameInts(calendarMinutes(t, cal), []int{6}) || num(cal.body["minutes"]) != 6 {
		t.Fatalf("words and training calendar: %s", cal.raw)
	}
	week := home(t, e, token, "gre", "UTC").body["week"].(map[string]any)
	if num(week["days"]) != 1 || num(week["answers"]) != 4 || num(week["minutes"]) != 6 {
		t.Fatalf("home week: %v", week)
	}
	// Точность разделов — только по заданиям: ответы слов в неё не входят.
	prog := progress(t, e, token, "gre", "UTC", "")
	if s := section(t, prog, "verbal"); num(s["total"]) != 2 {
		t.Fatalf("verbal accuracy counts word answers: %v", s)
	}
}
