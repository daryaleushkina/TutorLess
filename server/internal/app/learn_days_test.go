package app

import (
	"context"
	"net/http"
	"testing"
	"time"
)

// «На сегодня» — местный день человека, сутки с 04:00 по его часам (ревью 10.12.2026, s2b п. 22). Было: срок —
// точное время вчерашнего конца занятия, и кто вчера закончил в 09:07, сегодня в 09:00 видел «0 слов на сегодня».
func TestWordsDueByLocalDay(t *testing.T) {
	t.Parallel()
	moscow, err := time.LoadLocation("Europe/Moscow")
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 12, 7, 9, 5, 0, 0, moscow)
	clock := &testClock{t: start}
	e := newEnvWithClock(t, nil, clock.now)
	e.seedWords(t)
	token, user := e.devSignIn(t, "local-day", "")
	const tz = "?exam=gre&tz=Europe/Moscow"

	r := e.do(t, call{method: "POST", path: "/api/words/sessions?tz=Europe/Moscow", bearer: token, body: map[string]any{"exam": "gre"}})
	if r.status != http.StatusCreated {
		t.Fatalf("start: %d %s", r.status, r.raw)
	}
	id := r.body["id"].(string)
	var zone string
	if err := e.pool.QueryRow(context.Background(), `SELECT time_zone FROM word_sessions WHERE id = $1`, id).Scan(&zone); err != nil || zone != "Europe/Moscow" {
		t.Fatalf("session zone %q: %v", zone, err)
	}
	// Все задания — с ошибкой: каждое слово получает Again, срок — следующий местный день.
	at := start.Add(30 * time.Second)
	var answers []map[string]any
	for _, steps := range stepsOf(t, r.body) {
		for _, s := range steps {
			if s["kind"] == "intro" || s["kind"] == "speak" {
				continue
			}
			at = at.Add(5 * time.Second)
			answers = append(answers, wordAnswer(num(s["position"]), 1, wrongAnswer(t, s), at))
		}
	}
	clock.set(at.Add(time.Second))
	if r := e.submitWords(t, token, id, answers...); r.status != http.StatusNoContent {
		t.Fatalf("answers: %d %s", r.status, r.raw)
	}
	end := time.Date(2026, 12, 7, 9, 7, 0, 0, moscow)
	clock.set(end.Add(time.Second))
	if r := e.finishWords(t, token, id, end); r.status != http.StatusOK {
		t.Fatalf("finish: %d %s", r.status, r.raw)
	}
	var reviewed int
	if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM user_words WHERE user_id = $1 AND state <> 'new'`, user).Scan(&reviewed); err != nil || reviewed == 0 {
		t.Fatalf("reviewed words %d: %v", reviewed, err)
	}

	today := func(at time.Time) int {
		t.Helper()
		clock.set(at)
		r := e.do(t, call{method: "GET", path: "/api/words/today" + tz, bearer: token})
		if r.status != http.StatusOK {
			t.Fatalf("today at %v: %d %s", at, r.status, r.raw)
		}
		return num(r.body["due"])
	}
	for _, c := range []struct {
		name string
		at   time.Time
		due  int
	}{
		{"тот же вечер", time.Date(2026, 12, 7, 23, 0, 0, 0, moscow), 0},
		{"после полуночи — ещё вчера", time.Date(2026, 12, 8, 3, 59, 0, 0, moscow), 0},
		{"с 04:00 — новый день", time.Date(2026, 12, 8, 4, 0, 0, 0, moscow), reviewed},
		{"утро раньше вчерашнего конца", time.Date(2026, 12, 8, 9, 0, 0, 0, moscow), reviewed},
	} {
		if got := today(c.at); got != c.due {
			t.Errorf("%s: %d due, want %d", c.name, got, c.due)
		}
	}
	// Занятие следующим утром берёт вчерашние слова, хотя сейчас раньше, чем вчера закончили.
	clock.set(time.Date(2026, 12, 8, 9, 0, 0, 0, moscow))
	next := e.do(t, call{method: "POST", path: "/api/words/sessions?tz=Europe/Moscow", bearer: token, body: map[string]any{"exam": "gre"}})
	if next.status != http.StatusCreated {
		t.Fatalf("next start: %d %s", next.status, next.raw)
	}
	familiar := 0
	for _, w := range objects(t, next.body["words"]) {
		if w["isNew"] == false {
			familiar++
		}
	}
	if familiar == 0 {
		t.Fatalf("next morning session has no familiar words: %s", next.raw)
	}
}

// Зона проверяется так же, как у статистики: неизвестная — 400, без зоны — UTC.
func TestWordsZoneValidation(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seedWords(t)
	token, _ := e.devSignIn(t, "zone-check", "")
	for _, tz := range []string{"Mars/Olympus", "Local"} {
		wantError(t, e.do(t, call{method: "GET", path: "/api/words/today?exam=gre&tz=" + tz, bearer: token}), http.StatusBadRequest, "bad_request")
		wantError(t, e.do(t, call{method: "POST", path: "/api/words/sessions?tz=" + tz, bearer: token, body: map[string]any{"exam": "gre"}}), http.StatusBadRequest, "bad_request")
	}
	r := e.do(t, call{method: "POST", path: "/api/words/sessions", bearer: token, body: map[string]any{"exam": "gre"}})
	if r.status != http.StatusCreated {
		t.Fatalf("start without zone: %d %s", r.status, r.raw)
	}
	var zone string
	if err := e.pool.QueryRow(context.Background(), `SELECT time_zone FROM word_sessions WHERE id = $1`, r.body["id"]).Scan(&zone); err != nil || zone != "UTC" {
		t.Fatalf("zone without tz %q: %v", zone, err)
	}
}
