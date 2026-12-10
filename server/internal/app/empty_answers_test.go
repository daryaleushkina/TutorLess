package app

import (
	"net/http"
	"net/url"
	"testing"
	"time"
)

// Пустой ответ «Проверки» (отметка «вернуться» без выбора, снятый выбор) — «без ответа», а не ошибка: его не
// считают ни главная, ни прогресс, ни история, ни подбор ошибок, и он не заменяет прежний настоящий ответ на то же
// задание. Раньше сервер писал ему correct=false, и верно решённое задание становилось «ошибкой» (ревью 10.12.2026).
func TestEmptyCheckAnswerIsNotAMistake(t *testing.T) {
	t.Parallel()
	wall := time.Now().UTC()
	midnight := time.Date(wall.Year(), wall.Month(), wall.Day(), 0, 0, 0, 0, time.UTC)
	monday := midnight.AddDate(0, 0, -(int(midnight.Weekday())+6)%7)
	// Среда недели: вся фикстура — в этой неделе и в прошлом.
	clock := &mockClock{now: monday.Add(57 * time.Hour)}
	e := newEnvWithClock(t, nil, clock.Now)
	e.seed(t)
	token, _ := e.devSignIn(t, "empty-answer", "")

	// Практика: первое задание — верно, второе — неверно.
	p := e.start(t, token, practice("verbal", 10, "text_completion"))
	pits := items(t, p)
	right, wrong := question(t, pits[0]), question(t, pits[1])
	clock.advance(time.Minute)
	if r := e.submit(t, token, p["id"].(string),
		answer(0, strs(right["answer"]), clock.Now()), answer(1, []string{wrongOption(t, wrong)}, clock.Now())); r.status != http.StatusNoContent {
		t.Fatalf("practice answers: %d %s", r.status, r.raw)
	}
	if r := e.finish(t, token, p["id"].(string), clock.Now(), false); r.status != http.StatusOK {
		t.Fatalf("practice finish: %d %s", r.status, r.raw)
	}

	// «Проверка» с теми же десятью заданиями: оба прежних — только отметкой, третье — ответ, потом снятый выбор.
	clock.advance(time.Hour)
	check := practice("verbal", 10, "text_completion")
	check["mode"] = "check"
	c := e.start(t, token, check)
	cid := c["id"].(string)
	position := map[string]int{}
	for pos, it := range items(t, c) {
		position[question(t, it)["id"].(string)] = pos
	}
	flag := func(pos int, at time.Time) map[string]any {
		a := answer(pos, nil, at)
		a["flagged"] = true
		return a
	}
	other := -1
	for pos, it := range items(t, c) {
		if id := question(t, it)["id"]; id != right["id"] && id != wrong["id"] {
			other = pos
			break
		}
	}
	otherQ := question(t, items(t, c)[other])
	clock.advance(time.Minute)
	beforeClear := clock.Now()
	if r := e.submit(t, token, cid, flag(position[right["id"].(string)], clock.Now()), flag(position[wrong["id"].(string)], clock.Now()),
		answer(other, strs(otherQ["answer"]), clock.Now())); r.status != http.StatusNoContent {
		t.Fatalf("check answers: %d %s", r.status, r.raw)
	}
	clock.advance(time.Minute)
	if r := e.submit(t, token, cid, flag(other, clock.Now())); r.status != http.StatusNoContent {
		t.Fatalf("clear: %d %s", r.status, r.raw)
	}
	// Старый ответ, пришедший после снятия (очередь без сети), не возвращает выбор: порядок держит answered_at.
	if r := e.submit(t, token, cid, answer(other, []string{wrongOption(t, otherQ)}, beforeClear)); r.status != http.StatusNoContent {
		t.Fatalf("late old answer: %d %s", r.status, r.raw)
	}
	clock.advance(time.Minute)
	if r := e.finish(t, token, cid, clock.Now(), false); r.status != http.StatusOK {
		t.Fatalf("check finish: %d %s", r.status, r.raw)
	}

	// Позиции «Проверки» хранят отметку, но проверки сервера у них нет.
	for _, it := range items(t, e.do(t, call{method: "GET", path: "/api/trainings/" + cid, bearer: token}).body) {
		pos := num(it["position"])
		if pos != other && pos != position[right["id"].(string)] && pos != position[wrong["id"].(string)] {
			continue
		}
		given, _ := it["answer"].(map[string]any)
		if _, ok := it["correct"]; ok || given == nil || given["flagged"] != true || len(strs(given["optionIds"])) != 0 {
			t.Fatalf("position %d: %v", pos, it)
		}
	}

	h := home(t, e, token, "gre", "UTC")
	verbal := h.body["sections"].([]any)[0].(map[string]any)
	if verbal["section"] != "verbal" || num(verbal["total"]) != 2 || num(verbal["correct"]) != 1 {
		t.Fatalf("sections: %s", h.raw)
	}
	if num(h.body["mistakes"]) != 1 {
		t.Fatalf("mistakes: %s", h.raw)
	}
	if week := h.body["week"].(map[string]any); num(week["answers"]) != 2 {
		t.Fatalf("week answers: %s", h.raw)
	}

	types := progress(t, e, token, "gre", "UTC", plainTrainingCapabilities).body["types"].([]any)
	if len(types) != 1 || num(types[0].(map[string]any)["total"]) != 2 || num(types[0].(map[string]any)["correct"]) != 1 {
		t.Fatalf("progress types: %v", types)
	}

	rows := historyPage(t, e, token, url.Values{"exam": {"gre"}}).body["items"].([]any)
	if len(rows) != 2 {
		t.Fatalf("history: %v", rows)
	}
	if got := rows[0].(map[string]any); got["id"] != cid || num(got["answered"]) != 0 || num(got["correct"]) != 0 {
		t.Fatalf("check in history: %v", got)
	}

	// Подбор ошибок: только задание с неверным ответом; отметка не стёрла ошибку и не сделала ошибкой верное.
	mistakes := practice("verbal", 10, "text_completion")
	mistakes["source"] = "mistakes"
	picked := items(t, e.start(t, token, mistakes))
	if len(picked) != 1 || question(t, picked[0])["id"] != wrong["id"] {
		t.Fatalf("mistakes selection: %v", picked)
	}
}

// «Проверка» на время: ответ позже срока — «не успел», сервер его не сохраняет и не засчитывает; ответ в срок,
// пришедший позже (очередь без сети), засчитывается (ревью 10.12.2026).
func TestLateCheckAnswersAreNotCounted(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seed(t)
	token, _ := e.devSignIn(t, "late-check", "")
	check := practice("verbal", 5, "text_completion")
	check["mode"] = "check"
	c := e.start(t, token, check)
	id := c["id"].(string)
	started := time.Now().Add(-3 * time.Hour).UTC()
	e.exec(t, "UPDATE trainings SET started_at = $2 WHERE id = $1", id, started)
	its := items(t, c)
	batch := []map[string]any{answer(0, strs(question(t, its[0])["answer"]), started.Add(time.Minute))}
	for pos := 1; pos < len(its); pos++ {
		batch = append(batch, answer(pos, strs(question(t, its[pos])["answer"]), time.Now()))
	}
	if r := e.submit(t, token, id, batch...); r.status != http.StatusNoContent {
		t.Fatalf("submit: %d %s", r.status, r.raw)
	}
	for _, it := range items(t, e.do(t, call{method: "GET", path: "/api/trainings/" + id, bearer: token}).body) {
		_, answered := it["answer"]
		if pos := num(it["position"]); answered != (pos == 0) {
			t.Fatalf("position %d: %v", pos, it)
		}
	}
	sum := e.finish(t, token, id, time.Now(), true)
	if sum.status != http.StatusOK || num(sum.body["correct"]) != 1 || num(sum.body["unanswered"]) != len(its)-1 {
		t.Fatalf("summary: %d %s", sum.status, sum.raw)
	}
}
