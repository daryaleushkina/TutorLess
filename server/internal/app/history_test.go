package app

import (
	"encoding/base64"
	"maps"
	"net/http"
	"net/url"
	"strconv"
	"testing"
	"time"
)

func historyPage(t *testing.T, e *env, token string, params url.Values) resp {
	t.Helper()
	r := e.do(t, call{method: "GET", path: "/api/history?" + params.Encode(), bearer: token})
	if r.status != http.StatusOK {
		t.Fatalf("history %v: %d %s", params, r.status, r.raw)
	}
	return r
}

func historyIDs(r resp) []string {
	var out []string
	for _, raw := range r.body["items"].([]any) {
		out = append(out, raw.(map[string]any)["id"].(string))
	}
	return out
}

// historyAll проходит все страницы по курсору и проверяет, что последняя страница отдаёт next: null.
func historyAll(t *testing.T, e *env, token string, params url.Values, limit int) (ids []string, pages int) {
	t.Helper()
	params.Set("limit", strconv.Itoa(limit))
	for {
		r := historyPage(t, e, token, params)
		page := historyIDs(r)
		if len(page) > limit {
			t.Fatalf("page longer than limit: %s", r.raw)
		}
		ids = append(ids, page...)
		pages++
		next, ok := r.body["next"].(string)
		if !ok {
			if v, exists := r.body["next"]; !exists || v != nil {
				t.Fatalf("next must be null on the last page: %s", r.raw)
			}
			return ids, pages
		}
		if len(page) != limit || pages > 10 {
			t.Fatalf("next on a short page: %s", r.raw)
		}
		params.Set("cursor", next)
	}
}

func sameStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestTrainingHistory(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 18, 12, 0, 0, 0, time.UTC)
	e := newEnvWithClock(t, nil, func() time.Time { return now })
	e.seed(t)
	token, user := e.devSignIn(t, "history", "")
	otherToken, other := e.devSignIn(t, "history-other", "")
	verbal := e.questionIDs(t, "contrast-signals", "text_completion")
	se := e.questionIDs(t, "contrast-signals", "sentence_equivalence")
	quant := append(e.questionIDs(t, "percents", "multiple_choice"), e.questionIDs(t, "geometry", "multiple_choice")...)
	day := 24 * time.Hour
	answered := func(q string, when time.Time, correct bool) fixtureItem {
		return fixtureItem{question: q, at: new(when), correct: correct}
	}
	// «Практика» закончена через 10 минут: из трёх позиций отвечены две, верна одна.
	finishedPractice := e.insertTraining(t, fixtureTraining{
		user: user, section: "verbal", started: now.Add(-5 * day), finished: new(now.Add(-5*day + 10*time.Minute)),
		items: []fixtureItem{answered(verbal[0], now.Add(-5*day+time.Minute), true), answered(se[0], now.Add(-5*day+2*time.Minute), false), {question: verbal[1]}},
	})
	// «Проверка» закончена через 5 минут при лимите 210 секунд: длительность — по лимиту, как в итоге.
	finishedCheck := e.insertTraining(t, fixtureTraining{
		user: user, section: "quant", mode: "check", limit: new(210), started: now.Add(-4 * day), finished: new(now.Add(-4*day + 5*time.Minute)),
		items: []fixtureItem{answered(quant[0], now.Add(-4*day+time.Minute), true), answered(quant[1], now.Add(-4*day+2*time.Minute), true)},
	})
	// «Практику» можно продолжить и через дни.
	openPractice := e.insertTraining(t, fixtureTraining{
		user: user, section: "verbal", started: now.Add(-3 * day),
		items: []fixtureItem{answered(verbal[0], now.Add(-3*day+time.Minute), true), {question: verbal[1]}},
	})
	// «Проверка» с вышедшим лимитом — не продолжить; та, где лимит ещё идёт, — можно.
	expiredCheck := e.insertTraining(t, fixtureTraining{
		user: user, section: "quant", mode: "check", limit: new(210), started: now.Add(-2 * day),
		items: []fixtureItem{answered(quant[0], now.Add(-2*day+time.Minute), false), {question: quant[1]}},
	})
	runningCheck := e.insertTraining(t, fixtureTraining{
		user: user, section: "quant", mode: "check", limit: new(210), started: now.Add(-209 * time.Second),
		items: []fixtureItem{answered(quant[0], now.Add(-100*time.Second), false), {question: quant[1]}},
	})
	// Начата и брошена без ответа — не видна; закончена без ответа — видна.
	e.insertTraining(t, fixtureTraining{user: user, section: "verbal", started: now.Add(-day), items: []fixtureItem{{question: verbal[0]}}})
	finishedBlank := e.insertTraining(t, fixtureTraining{
		user: user, section: "verbal", started: now.Add(-6 * day), finished: new(now.Add(-6 * day)),
		items: []fixtureItem{{question: verbal[0]}},
	})
	// Одинаковое начало: порядок — id по убыванию.
	tieLow := e.insertTraining(t, fixtureTraining{
		id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", user: user, section: "verbal", started: now.Add(-7 * day),
		items: []fixtureItem{answered(verbal[0], now.Add(-7*day+time.Minute), true)},
	})
	tieHigh := e.insertTraining(t, fixtureTraining{
		id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", user: user, section: "verbal", started: now.Add(-7 * day),
		items: []fixtureItem{answered(verbal[1], now.Add(-7*day+time.Minute), false)},
	})
	// Чужая тренировка и тренировка другого экзамена не видны.
	foreign := e.insertTraining(t, fixtureTraining{user: other, section: "verbal", started: now.Add(-time.Hour), items: []fixtureItem{answered(verbal[0], now.Add(-time.Hour), true)}})
	e.insertTraining(t, fixtureTraining{user: user, exam: "toefl", section: "reading", started: now.Add(-time.Hour), items: []fixtureItem{answered(verbal[0], now.Add(-time.Hour), true)}})

	all := []string{runningCheck, expiredCheck, openPractice, finishedCheck, finishedPractice, finishedBlank, tieHigh, tieLow}
	first := historyPage(t, e, token, url.Values{"exam": {"gre"}})
	if !sameStrings(historyIDs(first), all) || first.body["next"] != nil {
		t.Fatalf("default page: %s", first.raw)
	}
	for _, limit := range []int{1, 3, 4, 7, 8, 50} {
		ids, pages := historyAll(t, e, token, url.Values{"exam": {"gre"}}, limit)
		if !sameStrings(ids, all) || pages != (len(all)+limit-1)/limit {
			t.Fatalf("limit %d: %d pages %v, want %v", limit, pages, ids, all)
		}
	}
	verbalIDs, _ := historyAll(t, e, token, url.Values{"exam": {"gre"}, "section": {"verbal"}}, 2)
	if !sameStrings(verbalIDs, []string{openPractice, finishedPractice, finishedBlank, tieHigh, tieLow}) {
		t.Fatalf("verbal history: %v", verbalIDs)
	}
	if r := historyPage(t, e, token, url.Values{"exam": {"gre"}, "section": {"reading"}}); len(historyIDs(r)) != 0 {
		t.Fatalf("foreign exam section: %s", r.raw)
	}
	if r := historyPage(t, e, token, url.Values{"exam": {"toefl"}}); len(historyIDs(r)) != 1 {
		t.Fatalf("toefl history: %s", r.raw)
	}
	if r := historyPage(t, e, otherToken, url.Values{"exam": {"gre"}}); !sameStrings(historyIDs(r), []string{foreign}) {
		t.Fatalf("other user: %s", r.raw)
	}

	items := map[string]map[string]any{}
	for _, raw := range first.body["items"].([]any) {
		item := raw.(map[string]any)
		items[item["id"].(string)] = item
	}
	for _, tc := range []struct {
		id, section, mode                 string
		types                             []string
		size, answered, correct, duration int
		finished, resumable               bool
	}{
		{finishedPractice, "verbal", "practice", []string{"sentence_equivalence", "text_completion"}, 3, 2, 1, 600, true, false},
		{finishedCheck, "quant", "check", []string{"multiple_choice"}, 2, 2, 2, 210, true, false},
		{openPractice, "verbal", "practice", []string{"text_completion"}, 2, 1, 1, 0, false, true},
		{expiredCheck, "quant", "check", []string{"multiple_choice"}, 2, 1, 0, 0, false, false},
		{runningCheck, "quant", "check", []string{"multiple_choice"}, 2, 1, 0, 0, false, true},
		{finishedBlank, "verbal", "practice", []string{"text_completion"}, 1, 0, 0, 0, true, false},
	} {
		item := items[tc.id]
		_, hasFinished := item["finishedAt"]
		duration, hasDuration := item["durationSeconds"]
		if item["section"] != tc.section || item["mode"] != tc.mode || !sameStrings(strs(item["questionTypes"]), tc.types) ||
			num(item["size"]) != tc.size || num(item["answered"]) != tc.answered || num(item["correct"]) != tc.correct ||
			hasFinished != tc.finished || hasDuration != tc.finished || item["resumable"] != tc.resumable ||
			(tc.finished && num(duration) != tc.duration) {
			t.Fatalf("item %s: %v", tc.id, item)
		}
	}
	if started, _ := time.Parse(time.RFC3339Nano, items[finishedPractice]["startedAt"].(string)); !started.Equal(now.Add(-5 * day)) {
		t.Fatalf("startedAt: %v", items[finishedPractice])
	}
	if finished, _ := time.Parse(time.RFC3339Nano, items[finishedCheck]["finishedAt"].(string)); !finished.Equal(now.Add(-4*day + 5*time.Minute)) {
		t.Fatalf("finishedAt: %v", items[finishedCheck])
	}
}

func TestTrainingHistoryCursorValidation(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 18, 12, 0, 0, 0, time.UTC)
	e := newEnvWithClock(t, nil, func() time.Time { return now })
	e.seed(t)
	token, user := e.devSignIn(t, "history-cursor", "")
	verbal := e.questionIDs(t, "contrast-signals", "text_completion")
	for i := range 3 {
		e.answerTopic(t, user, "verbal", verbal[:1], now.Add(-time.Duration(i+1)*time.Hour), 1, 1)
	}
	next := func(params url.Values) string {
		t.Helper()
		r := historyPage(t, e, token, params)
		cursor, ok := r.body["next"].(string)
		if !ok || len(cursor) > 200 {
			t.Fatalf("want cursor: %s", r.raw)
		}
		return cursor
	}
	plain := next(url.Values{"exam": {"gre"}, "limit": {"1"}})
	verbalCursor := next(url.Values{"exam": {"gre"}, "section": {"verbal"}, "limit": {"1"}})
	encode := func(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }
	decoded, err := base64.RawURLEncoding.DecodeString(plain)
	if err != nil {
		t.Fatal(err)
	}
	for name, query := range map[string]url.Values{
		"not base64":          {"cursor": {"!!!"}},
		"padded base64":       {"cursor": {plain + "="}},
		"not json":            {"cursor": {encode("cursor")}},
		"empty object":        {"cursor": {encode("{}")}},
		"unknown field":       {"cursor": {encode(string(decoded[:len(decoded)-1]) + `,"x":1}`)}},
		"trailing data":       {"cursor": {encode(string(decoded) + "{}")}},
		"offset time":         {"cursor": {encode(`{"e":"gre","s":"","t":"2026-11-18T18:00:00+07:00","i":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}`)}},
		"nil id":              {"cursor": {encode(`{"e":"gre","s":"","t":"2026-11-18T11:00:00Z","i":"00000000-0000-0000-0000-000000000000"}`)}},
		"zero time":           {"cursor": {encode(`{"e":"gre","s":"","t":"0001-01-01T00:00:00Z","i":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}`)}},
		"other exam":          {"cursor": {plain}, "exam": {"toefl"}},
		"cursor with section": {"cursor": {plain}, "section": {"verbal"}},
		"section cursor":      {"cursor": {verbalCursor}},
		"other section":       {"cursor": {verbalCursor}, "section": {"quant"}},
		"limit zero":          {"limit": {"0"}},
		"limit above max":     {"limit": {"51"}},
		"unknown section":     {"section": {"bogus"}},
		"empty cursor":        {"cursor": {""}},
		"long cursor":         {"cursor": {encode(string(make([]byte, 200)))}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			params := url.Values{"exam": {"gre"}}
			maps.Copy(params, query)
			wantError(t, e.do(t, call{method: "GET", path: "/api/history?" + params.Encode(), bearer: token}), http.StatusBadRequest, "bad_request")
		})
	}
	wantError(t, e.do(t, call{method: "GET", path: "/api/history"}), http.StatusUnauthorized, "unauthorized")
	wantError(t, e.do(t, call{method: "GET", path: "/api/history", bearer: token}), http.StatusBadRequest, "bad_request")
	// Свой курсор той же выборки принимается.
	if r := historyPage(t, e, token, url.Values{"exam": {"gre"}, "section": {"verbal"}, "cursor": {verbalCursor}}); len(historyIDs(r)) != 2 {
		t.Fatalf("own cursor: %s", r.raw)
	}
}
