package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/daryaleushkina/greprepapp/server/internal/devseed"
	"github.com/daryaleushkina/greprepapp/server/internal/mockform"
	"github.com/daryaleushkina/greprepapp/server/internal/questionset"
)

// allCaps — веб объявляет все типы, тексты и рисунки; пробник без них не начинается.
var allCaps = map[string]string{"X-Training-Capabilities": "text_completion,sentence_equivalence,quantitative_comparison,multiple_choice,multiple_choice_multi,numeric_entry,select_in_passage,passage,figure"}

func newMockEnv(t *testing.T) (*env, *testClock, mockform.Form) {
	t.Helper()
	clock := &testClock{t: time.Now().UTC().Truncate(time.Second)}
	e := newEnvWithClock(t, nil, clock.Now)
	e.seed(t)
	form, err := devseed.LoadMockForm()
	if err != nil {
		t.Fatal(err)
	}
	if err := devseed.ApplyMockForm(t.Context(), e.pool, form); err != nil {
		t.Fatal(err)
	}
	return e, clock, form
}

func (e *env) mockCall(t *testing.T, token, method, path string, body any) resp {
	t.Helper()
	return e.do(t, call{method: method, path: path, bearer: token, body: body, header: allCaps})
}

func (e *env) startMock(t *testing.T, token, scope string) map[string]any {
	t.Helper()
	r := e.mockCall(t, token, "POST", "/api/mocks/attempts", map[string]any{"formId": "dev-practice-1", "scope": scope})
	if r.status != http.StatusCreated {
		t.Fatalf("start mock: %d %s", r.status, r.raw)
	}
	return r.body
}

func (e *env) mockPart(t *testing.T, token, attempt, part, action string, body any) map[string]any {
	t.Helper()
	r := e.mockCall(t, token, "POST", "/api/mocks/attempts/"+attempt+"/parts/"+part+"/"+action, body)
	if r.status != http.StatusOK {
		t.Fatalf("%s %s: %d %s", action, part, r.status, r.raw)
	}
	return r.body
}

func partOf(t *testing.T, attempt map[string]any, name string) map[string]any {
	t.Helper()
	for _, p := range attempt["parts"].([]any) {
		if m := p.(map[string]any); m["part"] == name {
			return m
		}
	}
	t.Fatalf("no part %s in %v", name, attempt["parts"])
	return nil
}

func partItems(t *testing.T, part map[string]any) []map[string]any {
	t.Helper()
	raw, _ := part["items"].([]any)
	out := make([]map[string]any, 0, len(raw))
	for _, it := range raw {
		out = append(out, it.(map[string]any))
	}
	return out
}

// keyAnswer — верный или неверный ответ на задание формы разработки по её ключу.
func keyAnswer(t *testing.T, form mockform.Form, id string, position int, correct bool, at time.Time) map[string]any {
	t.Helper()
	for _, q := range form.Set.Questions {
		if q.ID.String() != id {
			continue
		}
		a := map[string]any{"position": position, "optionIds": []string{}, "flagged": false, "answeredAt": at.Format(time.RFC3339Nano), "elapsedMs": 60000}
		switch {
		case q.NumericAnswer != nil:
			n := q.NumericAnswer.Number
			if !correct {
				n += "1"
			}
			a["numericAnswer"] = map[string]any{"number": n}
		case q.Type == "select_in_passage":
			a["sentenceId"] = map[bool]string{true: q.Answer[0], false: "s1"}[correct]
		case correct:
			a["optionIds"] = q.Answer
		default:
			for _, g := range q.Body.Groups {
				for _, o := range g.Options {
					if !slices.Contains(q.Answer, o.ID) {
						a["optionIds"] = []string{o.ID}
						return a
					}
				}
			}
		}
		return a
	}
	t.Fatalf("question %s is not in the dev form", id)
	return nil
}

// answerSection отвечает на вопросы идущей секции: первые correct — верно, остальные — неверно.
func (e *env) answerSection(t *testing.T, token, attempt string, form mockform.Form, part map[string]any, correct int, at time.Time) {
	t.Helper()
	var answers []any
	for i, it := range partItems(t, part) {
		q := it["question"].(map[string]any)
		answers = append(answers, keyAnswer(t, form, q["id"].(string), i, i < correct, at))
	}
	r := e.mockCall(t, token, "POST", "/api/mocks/attempts/"+attempt+"/parts/"+part["part"].(string)+"/answers", map[string]any{"answers": answers})
	if r.status != http.StatusNoContent {
		t.Fatalf("answers: %d %s", r.status, r.raw)
	}
}

func (e *env) runSection(t *testing.T, token, attempt string, form mockform.Form, clock *testClock, part string, correct int) map[string]any {
	t.Helper()
	a := e.mockPart(t, token, attempt, part, "start", nil)
	e.answerSection(t, token, attempt, form, partOf(t, a, part), correct, clock.Now())
	clock.advance(time.Minute)
	return e.mockPart(t, token, attempt, part, "finish", map[string]any{"finishedAt": clock.Now().Format(time.RFC3339Nano), "timedOut": false})
}

// sameTime — момент из JSON равен want; пояс записи не важен (база отдаёт время в поясе сервера).
func mustParse(t *testing.T, s string) time.Time {
	t.Helper()
	at, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		t.Fatal(err)
	}
	return at
}

func sameTime(t *testing.T, got any, want time.Time) bool {
	t.Helper()
	s, _ := got.(string)
	parsed, err := time.Parse(time.RFC3339Nano, s)
	return err == nil && parsed.Equal(want)
}

func TestMockFullAttempt(t *testing.T) {
	t.Parallel()
	e, clock, form := newMockEnv(t)
	token, _ := e.devSignIn(t, "mock-taker", "")

	list := e.mockCall(t, token, "GET", "/api/mocks?exam=gre", nil)
	forms, _ := list.body["forms"].([]any)
	if list.status != http.StatusOK || len(forms) != 1 || forms[0].(map[string]any)["title"] != "Practice Test 1" {
		t.Fatalf("list: %d %s", list.status, list.raw)
	}

	a := e.startMock(t, token, "full")
	id := a["id"].(string)
	for _, name := range []string{"essay", "verbal1", "verbal2", "quant1", "quant2"} {
		p := partOf(t, a, name)
		if p["status"] != "pending" || p["items"] != nil {
			t.Fatalf("new attempt part %s = %v", name, p)
		}
	}
	// Двойное «Start» — та же попытка.
	if again := e.startMock(t, token, "full"); again["id"] != id {
		t.Fatalf("second start created %v, want %s", again["id"], id)
	}

	// Эссе: тема приходит со стартом части, текст сохраняется.
	a = e.mockPart(t, token, id, "essay", "start", nil)
	essay := partOf(t, a, "essay")["essay"].(map[string]any)
	if !strings.Contains(essay["claim"].(string), "ordinary streets") || essay["body"] != "" {
		t.Fatalf("essay part = %v", essay)
	}
	r := e.do(t, call{
		method: "PUT", path: "/api/mocks/attempts/" + id + "/essay", bearer: token,
		body: map[string]any{"body": "Streets are lived in; monuments are looked at.", "savedAt": clock.Now().Format(time.RFC3339Nano)},
	})
	if r.status != http.StatusNoContent {
		t.Fatalf("save essay: %d %s", r.status, r.raw)
	}
	clock.advance(25 * time.Minute)
	e.mockPart(t, token, id, "essay", "finish", map[string]any{"finishedAt": clock.Now().Format(time.RFC3339Nano), "timedOut": false})

	// Verbal 1: во время секции ни ключа, ни разбора, ни темы и сложности.
	a = e.mockPart(t, token, id, "verbal1", "start", nil)
	v1 := partOf(t, a, "verbal1")
	if v1["status"] != "active" || v1["stage"] != "s1" || len(partItems(t, v1)) != 12 {
		t.Fatalf("verbal1 = %v", v1)
	}
	for _, it := range partItems(t, v1) {
		q, _ := json.Marshal(it["question"])
		for _, secret := range []string{`"answer"`, `"explanation"`, `"difficulty"`, `"topicId"`, `"numericAnswer"`} {
			if strings.Contains(string(q), secret) {
				t.Fatalf("active section leaks %s: %s", secret, q)
			}
		}
		if it["review"] != nil {
			t.Fatalf("active section has a review: %v", it)
		}
	}
	e.answerSection(t, token, id, form, v1, 9, clock.Now())
	clock.advance(10 * time.Minute)
	a = e.mockPart(t, token, id, "verbal1", "finish", map[string]any{"finishedAt": clock.Now().Format(time.RFC3339Nano), "timedOut": false})
	// 9 из 12 в Verbal — сложная вторая секция; у закрытой — ключи и разбор.
	if partOf(t, a, "verbal2")["stage"] != "hard" {
		t.Fatalf("verbal2 stage = %v", partOf(t, a, "verbal2")["stage"])
	}
	reviewed := partItems(t, partOf(t, a, "verbal1"))
	if review, _ := reviewed[0]["review"].(map[string]any); review == nil || review["correct"] != true || review["explanation"] == nil {
		t.Fatalf("closed section review = %v", reviewed[0])
	}
	if review := reviewed[11]["review"].(map[string]any); review["correct"] != false {
		t.Fatalf("wrong answer marked correct: %v", review)
	}
	e.runSection(t, token, id, form, clock, "verbal2", 15)

	// Quant: 3 из 12 — лёгкая вторая секция.
	a = e.runSection(t, token, id, form, clock, "quant1", 3)
	if partOf(t, a, "quant2")["stage"] != "easy" {
		t.Fatalf("quant2 stage = %v", partOf(t, a, "quant2")["stage"])
	}
	a = e.runSection(t, token, id, form, clock, "quant2", 5)
	if a["finishedAt"] == nil || a["abandoned"] != false {
		t.Fatalf("attempt after the last part = %v", a)
	}

	res := e.mockCall(t, token, "GET", "/api/mocks/attempts/"+id+"/result", nil)
	if res.status != http.StatusOK {
		t.Fatalf("result: %d %s", res.status, res.raw)
	}
	measures := res.body["measures"].([]any)
	verbal, quant := measures[0].(map[string]any), measures[1].(map[string]any)
	// Verbal: 9 + 15 = 24 на hard — 168 по таблице POWERPREP 1, ±8 с обрезкой сверху; перцентили 160 и 170.
	vs := verbal["score"].(map[string]any)
	if verbal["correct"] != 24.0 || verbal["total"] != 27.0 || vs["point"] != 168.0 || vs["low"] != 160.0 || vs["high"] != 170.0 ||
		vs["percentileLow"] != 82.0 || vs["percentileHigh"] != 99.0 || verbal["careless"] != false || verbal["repeat"] != false {
		t.Fatalf("verbal = %v", verbal)
	}
	// Quant: 3 + 5 = 8 на easy — 141, ±7: 134–148, перцентили 1 и 19.
	qs := quant["score"].(map[string]any)
	if quant["correct"] != 8.0 || qs["point"] != 141.0 || qs["low"] != 134.0 || qs["high"] != 148.0 || qs["percentileLow"] != 1.0 || qs["percentileHigh"] != 19.0 {
		t.Fatalf("quant = %v", quant)
	}
	if words := res.body["essay"].(map[string]any)["words"]; words != 8.0 {
		t.Fatalf("essay words = %v", words)
	}
	if p := res.body["percentiles"].(map[string]any); p["id"] != "ets-2026-27" || p["windowStart"] != "2022-07-01" {
		t.Fatalf("percentile edition = %v", p)
	}

	// Список попыток показывает сохранённый балл.
	list = e.mockCall(t, token, "GET", "/api/mocks?exam=gre", nil)
	brief := list.body["attempts"].([]any)[0].(map[string]any)
	if brief["id"] != id || brief["verbal"].(map[string]any)["point"] != 168.0 || brief["quant"].(map[string]any)["point"] != 141.0 || list.body["openAttempt"] != nil {
		t.Fatalf("list after the attempt: %s", list.raw)
	}

	// Повтор формы: Verbal уже был — пометка «вопросы знакомы».
	b := e.startMock(t, token, "verbal")
	bid := b["id"].(string)
	e.runSection(t, token, bid, form, clock, "verbal1", 5)
	e.runSection(t, token, bid, form, clock, "verbal2", 5)
	res = e.mockCall(t, token, "GET", "/api/mocks/attempts/"+bid+"/result", nil)
	if m := res.body["measures"].([]any); len(m) != 1 || m[0].(map[string]any)["repeat"] != true || res.body["essay"] != nil {
		t.Fatalf("repeat result: %s", res.raw)
	}
}

func TestMockTimerRunsOnTheServer(t *testing.T) {
	t.Parallel()
	e, clock, form := newMockEnv(t)
	token, _ := e.devSignIn(t, "timer", "")
	id := e.startMock(t, token, "verbal")["id"].(string)
	start := clock.Now()
	a := e.mockPart(t, token, id, "verbal1", "start", nil)
	v1 := partOf(t, a, "verbal1")
	if !sameTime(t, v1["deadline"], start.Add(18*time.Minute)) || !sameTime(t, a["serverNow"], start) {
		t.Fatalf("deadline %v, serverNow %v", v1["deadline"], a["serverNow"])
	}
	its := partItems(t, v1)
	clock.advance(19 * time.Minute)
	// В срок (ответ дан без сети и дошёл позже) — засчитан; позже дедлайна — пропущен без ошибки.
	inTime := keyAnswer(t, form, its[0]["question"].(map[string]any)["id"].(string), 0, true, start.Add(17*time.Minute))
	late := keyAnswer(t, form, its[1]["question"].(map[string]any)["id"].(string), 1, true, start.Add(18*time.Minute+30*time.Second))
	if r := e.mockCall(t, token, "POST", "/api/mocks/attempts/"+id+"/parts/verbal1/answers", map[string]any{"answers": []any{inTime, late}}); r.status != http.StatusNoContent {
		t.Fatalf("answers: %d %s", r.status, r.raw)
	}
	// Через минуту после дедлайна часть ещё ждёт очередь устройства.
	got := e.mockCall(t, token, "GET", "/api/mocks/attempts/"+id, nil).body
	if partOf(t, got, "verbal1")["status"] != "active" {
		t.Fatalf("closed too early: %v", partOf(t, got, "verbal1"))
	}
	clock.advance(2 * time.Minute)
	got = e.mockCall(t, token, "GET", "/api/mocks/attempts/"+id, nil).body
	v1 = partOf(t, got, "verbal1")
	if v1["status"] != "finished" || v1["timedOut"] != true || !sameTime(t, v1["finishedAt"], start.Add(18*time.Minute)) {
		t.Fatalf("expired part = %v", v1)
	}
	its = partItems(t, v1)
	if its[0]["answer"] == nil || its[1]["answer"] != nil {
		t.Fatalf("in-time answer kept, late one dropped: %v / %v", its[0]["answer"], its[1]["answer"])
	}
	// Одна верная из 12 — лёгкая вторая секция.
	if partOf(t, got, "verbal2")["stage"] != "easy" {
		t.Fatalf("verbal2 stage = %v", partOf(t, got, "verbal2")["stage"])
	}
	// Конец «по часам устройства» позже дедлайна обрезается дедлайном и считается «вышло время».
	e.mockPart(t, token, id, "verbal2", "start", nil)
	clock.advance(30 * time.Minute)
	a = e.mockPart(t, token, id, "verbal2", "finish", map[string]any{"finishedAt": clock.Now().Format(time.RFC3339Nano), "timedOut": false})
	if v2 := partOf(t, a, "verbal2"); v2["timedOut"] != true || a["finishedAt"] == nil {
		t.Fatalf("late finish = %v", v2)
	}
}

// Пачка пишется одним запросом, но как по очереди: на позицию остаётся самый поздний ответ, при равном времени —
// последний в пачке; более ранний из следующей пачки поверх не ложится.
func TestMockBatchKeepsTheLatestAnswerPerPosition(t *testing.T) {
	t.Parallel()
	e, clock, form := newMockEnv(t)
	token, _ := e.devSignIn(t, "batch", "")
	id := e.startMock(t, token, "verbal")["id"].(string)
	start := clock.Now()
	its := partItems(t, partOf(t, e.mockPart(t, token, id, "verbal1", "start", nil), "verbal1"))
	qid := its[0]["question"].(map[string]any)["id"].(string)
	clock.advance(5 * time.Minute) // ответы дошли позже, чем даны: сервер не обрезает их своими часами
	right := func(at time.Duration) map[string]any { return keyAnswer(t, form, qid, 0, true, start.Add(at)) }
	wrong := func(at time.Duration) map[string]any { return keyAnswer(t, form, qid, 0, false, start.Add(at)) }
	send := func(answers ...any) {
		t.Helper()
		if r := e.mockCall(t, token, "POST", "/api/mocks/attempts/"+id+"/parts/verbal1/answers", map[string]any{"answers": answers}); r.status != http.StatusNoContent {
			t.Fatalf("answers: %d %s", r.status, r.raw)
		}
	}
	stored := func() map[string]any {
		t.Helper()
		a, _ := partItems(t, partOf(t, e.mockCall(t, token, "GET", "/api/mocks/attempts/"+id, nil).body, "verbal1"))[0]["answer"].(map[string]any)
		return a
	}
	same := func(got, want map[string]any) bool {
		return fmt.Sprint(got["optionIds"], got["numericAnswer"], got["sentenceId"]) == fmt.Sprint(want["optionIds"], want["numericAnswer"], want["sentenceId"]) &&
			sameTime(t, got["answeredAt"], mustParse(t, want["answeredAt"].(string)))
	}
	send(right(2*time.Minute), wrong(time.Minute))
	if got := stored(); !same(got, right(2*time.Minute)) {
		t.Fatalf("the later answer of a batch must win: %v", got)
	}
	send(wrong(90 * time.Second))
	if got := stored(); !same(got, right(2*time.Minute)) {
		t.Fatalf("an older answer overwrote a newer one: %v", got)
	}
	send(right(3*time.Minute), wrong(3*time.Minute))
	if got := stored(); !same(got, wrong(3*time.Minute)) {
		t.Fatalf("at the same time the last of the batch must win: %v", got)
	}
	// Смещение больше ±15:59 Go принимает, а Postgres — нет: момент уходит в базу в UTC.
	far := keyAnswer(t, form, qid, 0, true, start.Add(4*time.Minute).In(time.FixedZone("far", 16*60*60)))
	send(far)
	if got := stored(); !same(got, far) {
		t.Fatalf("an answer with +16:00: %v", got)
	}
}

// Ответ и автосохранение не читают разборы, рисунки и темы вопросов (ревью s2b п. 30: 210 КБ из базы на ответ): даже
// испорченный разбор их не роняет — его читает только вид попытки.
func TestMockAnswerReadsOnlyTheKey(t *testing.T) {
	t.Parallel()
	e, clock, form := newMockEnv(t)
	token, _ := e.devSignIn(t, "answer-key-only", "")
	id := e.startMock(t, token, "verbal")["id"].(string)
	e.mockPart(t, token, id, "verbal1", "start", nil)
	e.exec(t, `UPDATE questions SET explanation = '"broken"' WHERE id IN (SELECT question_id FROM mock_answers)`)
	answer := keyAnswer(t, form, form.Layout.Verbal.S1[0].String(), 0, true, clock.Now())
	if r := e.mockCall(t, token, "POST", "/api/mocks/attempts/"+id+"/parts/verbal1/answers", map[string]any{"answers": []any{answer}}); r.status != http.StatusNoContent {
		t.Fatalf("answer with a broken explanation elsewhere: %d %s", r.status, r.raw)
	}
}

func TestMockRefusals(t *testing.T) {
	t.Parallel()
	e, clock, form := newMockEnv(t)
	token, _ := e.devSignIn(t, "refusals", "")
	other, _ := e.devSignIn(t, "stranger", "")

	// Клиент, который не умеет показать все задания формы, пробник не начинает.
	r := e.do(t, call{method: "POST", path: "/api/mocks/attempts", bearer: token, body: map[string]any{"formId": "dev-practice-1", "scope": "full"}})
	wantError(t, r, http.StatusConflict, "unsupported_training")
	r = e.mockCall(t, token, "POST", "/api/mocks/attempts", map[string]any{"formId": "no-such-form", "scope": "full"})
	wantError(t, r, http.StatusNotFound, "not_found")

	id := e.startMock(t, token, "full")["id"].(string)
	base := "/api/mocks/attempts/" + id
	wantError(t, e.mockCall(t, token, "POST", base+"/parts/verbal1/start", nil), http.StatusConflict, "mock_part_order")
	wantError(t, e.mockCall(t, token, "POST", base+"/parts/verbal1/answers", map[string]any{"answers": []any{keyAnswer(t, form, form.Layout.Verbal.S1[0].String(), 0, true, clock.Now())}}), http.StatusConflict, "mock_part_order")
	wantError(t, e.mockCall(t, token, "GET", base+"/result", nil), http.StatusConflict, "mock_in_progress")
	wantError(t, e.mockCall(t, other, "GET", base, nil), http.StatusNotFound, "not_found")
	wantError(t, e.mockCall(t, other, "POST", base+"/parts/essay/start", nil), http.StatusNotFound, "not_found")

	e.mockPart(t, token, id, "essay", "start", nil)
	e.mockPart(t, token, id, "essay", "finish", map[string]any{"finishedAt": clock.Now().Format(time.RFC3339Nano), "timedOut": false})
	r = e.do(t, call{method: "PUT", path: base + "/essay", bearer: token, body: map[string]any{"body": "late", "savedAt": clock.Now().Format(time.RFC3339Nano)}})
	wantError(t, r, http.StatusConflict, "mock_part_finished")
	wantError(t, e.mockCall(t, token, "POST", base+"/parts/essay/start", nil), http.StatusConflict, "mock_part_finished")

	a := e.mockPart(t, token, id, "verbal1", "start", nil)
	// Повтор старта идущей части ничего не меняет.
	again := e.mockPart(t, token, id, "verbal1", "start", nil)
	if partOf(t, again, "verbal1")["deadline"] != partOf(t, a, "verbal1")["deadline"] {
		t.Fatal("restart moved the deadline")
	}
	bad := keyAnswer(t, form, form.Layout.Verbal.S1[0].String(), 12, true, clock.Now())
	wantError(t, e.mockCall(t, token, "POST", base+"/parts/verbal1/answers", map[string]any{"answers": []any{bad}}), http.StatusBadRequest, "bad_request")
	foreign := keyAnswer(t, form, form.Layout.Verbal.S1[0].String(), 0, true, clock.Now())
	foreign["optionIds"] = []string{"Z"}
	wantError(t, e.mockCall(t, token, "POST", base+"/parts/verbal1/answers", map[string]any{"answers": []any{foreign}}), http.StatusBadRequest, "bad_request")

	// Досрочный конец: попытка закончена, мера без обеих секций — без балла, ответы больше не принимаются.
	r = e.mockCall(t, token, "POST", base+"/abandon", nil)
	if r.status != http.StatusOK || r.body["abandoned"] != true || r.body["finishedAt"] == nil {
		t.Fatalf("abandon: %d %s", r.status, r.raw)
	}
	wantError(t, e.mockCall(t, token, "POST", base+"/parts/verbal1/answers", map[string]any{"answers": []any{foreign}}), http.StatusConflict, "mock_finished")
	res := e.mockCall(t, token, "GET", base+"/result", nil)
	for _, m := range res.body["measures"].([]any) {
		if mm := m.(map[string]any); mm["withheld"] != "both_sections_needed" || mm["score"] != nil {
			t.Fatalf("abandoned measure = %v", mm)
		}
	}
}

func TestMockNewAttemptAbandonsTheOpenOne(t *testing.T) {
	t.Parallel()
	e, _, _ := newMockEnv(t)
	token, _ := e.devSignIn(t, "switcher", "")
	first := e.startMock(t, token, "quant")["id"].(string)
	e.mockPart(t, token, first, "quant1", "start", nil)
	list := e.mockCall(t, token, "GET", "/api/mocks?exam=gre", nil)
	if open, _ := list.body["openAttempt"].(map[string]any); open == nil || open["id"] != first || open["nextPart"] != "quant1" {
		t.Fatalf("open attempt: %s", list.raw)
	}
	second := e.startMock(t, token, "full")["id"].(string)
	if second == first {
		t.Fatal("a started attempt was reused for a new scope")
	}
	got := e.mockCall(t, token, "GET", "/api/mocks/attempts/"+first, nil).body
	if got["abandoned"] != true || got["finishedAt"] == nil || partOf(t, got, "quant1")["status"] != "finished" {
		t.Fatalf("first attempt after a new start = %v", got)
	}
}

// Задания пробника не попадают в тренировки и не переезжают туда импортом пакета.
func TestMockQuestionsStayOutOfTrainings(t *testing.T) {
	t.Parallel()
	e, _, form := newMockEnv(t)
	token, _ := e.devSignIn(t, "trainee", "")
	mockIDs := map[string]bool{}
	for _, q := range form.Set.Questions {
		mockIDs[q.ID.String()] = true
	}
	for _, section := range []string{"verbal", "quant"} {
		types := []string{"multiple_choice"}
		if section == "verbal" {
			types = []string{"text_completion", "sentence_equivalence"}
		}
		r := e.do(t, call{method: "POST", path: "/api/trainings", bearer: token, header: allCaps, body: practice(section, 50, types...)})
		if r.status != http.StatusCreated {
			t.Fatalf("training: %d %s", r.status, r.raw)
		}
		for _, it := range items(t, r.body) {
			if id := question(t, it)["id"].(string); mockIDs[id] {
				t.Fatalf("mock question %s in a %s training", id, section)
			}
		}
	}
	set := questionset.Set{Topics: form.Set.Topics, Questions: form.Set.Questions[:1]}
	if _, err := questionset.Apply(t.Context(), e.pool, set, "approved"); err == nil || !strings.Contains(err.Error(), "belongs to mock") {
		t.Fatalf("moving a mock question into trainings: err = %v", err)
	}
}

// Часть, время которой вышло, закрывается «по таймеру» и при досрочном конце, и при старте новой попытки:
// пройденная по времени мера не теряет балл.
func TestMockExpiredPartKeepsItsScore(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"abandon", "new attempt"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			e, clock, form := newMockEnv(t)
			token, _ := e.devSignIn(t, "expired-"+strings.ReplaceAll(how, " ", "-"), "")
			id := e.startMock(t, token, "quant")["id"].(string)
			e.runSection(t, token, id, form, clock, "quant1", 6)
			a := e.mockPart(t, token, id, "quant2", "start", nil)
			e.answerSection(t, token, id, form, partOf(t, a, "quant2"), 10, clock.Now())
			clock.advance(40 * time.Minute) // человек закрыл приложение, время Quant 2 вышло
			if how == "abandon" {
				e.mockCall(t, token, "POST", "/api/mocks/attempts/"+id+"/abandon", nil)
			} else {
				e.startMock(t, token, "verbal")
			}
			got := e.mockCall(t, token, "GET", "/api/mocks/attempts/"+id, nil).body
			if q2 := partOf(t, got, "quant2"); q2["timedOut"] != true || q2["status"] != "finished" {
				t.Fatalf("quant2 = %v", q2)
			}
			res := e.mockCall(t, token, "GET", "/api/mocks/attempts/"+id+"/result", nil)
			m := res.body["measures"].([]any)[0].(map[string]any)
			if m["withheld"] != nil || m["score"] == nil || m["correct"] != 16.0 {
				t.Fatalf("result after %s: %s", how, res.raw)
			}
			// Время без пауз: минута Quant 1 и весь лимит Quant 2 (26 мин), закрытой по таймеру.
			if res.body["durationSeconds"] != float64(27*60) {
				t.Fatalf("duration after %s: %v, want %d", how, res.body["durationSeconds"], 27*60)
			}
		})
	}
}

// Повторный импорт формы не меняет вторую секцию начатой попытки: у попытки своя версия раскладки. Импорт без
// изменений раскладки новой версии не пишет.
func TestMockAttemptKeepsItsLayout(t *testing.T) {
	t.Parallel()
	e, clock, form := newMockEnv(t)
	versions := func() int {
		t.Helper()
		var n int
		if err := e.pool.QueryRow(t.Context(), `SELECT count(*) FROM mock_form_layouts`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	token, _ := e.devSignIn(t, "layout", "")
	id := e.startMock(t, token, "verbal")["id"].(string)
	e.runSection(t, token, id, form, clock, "verbal1", 12) // все верно — сложный вариант
	if _, err := mockform.Apply(t.Context(), e.pool, form, "approved"); err != nil {
		t.Fatal(err)
	}
	if got := versions(); got != 1 {
		t.Fatalf("an unchanged re-import: %d layout versions, want 1", got)
	}
	// Форму исправили: первый вопрос первой секции переехал в сложный вариант, его место занял вопрос оттуда.
	changed := form
	changed.Layout.Verbal.S1 = slices.Clone(form.Layout.Verbal.S1)
	changed.Layout.Verbal.Hard = slices.Clone(form.Layout.Verbal.Hard)
	changed.Layout.Verbal.S1[0], changed.Layout.Verbal.Hard[0] = form.Layout.Verbal.Hard[0], form.Layout.Verbal.S1[0]
	if _, err := mockform.Apply(t.Context(), e.pool, changed, "approved"); err != nil {
		t.Fatal(err)
	}
	if got := versions(); got != 2 {
		t.Fatalf("a changed re-import: %d layout versions, want 2", got)
	}
	a := e.mockPart(t, token, id, "verbal2", "start", nil)
	got := partItems(t, partOf(t, a, "verbal2"))
	if len(got) != 15 || got[0]["question"].(map[string]any)["id"] != form.Layout.Verbal.Hard[0].String() {
		t.Fatalf("verbal2 after a re-import starts with %v, want the layout of the attempt", got[0]["question"])
	}
	// Новая попытка берёт новую раскладку.
	e.mockCall(t, token, "POST", "/api/mocks/attempts/"+id+"/abandon", nil)
	next := e.startMock(t, token, "verbal")["id"].(string)
	a = e.mockPart(t, token, next, "verbal1", "start", nil)
	if first := partItems(t, partOf(t, a, "verbal1"))[0]["question"].(map[string]any)["id"]; first != form.Layout.Verbal.Hard[0].String() {
		t.Fatalf("new attempt verbal1 starts with %v", first)
	}
}

// Часы устройства не держат часть открытой: через две минуты после дедлайна ответы и эссе получают отказ, даже с
// ранним answeredAt, а закрытие возвращает часть, закрытую по времени.
func TestMockLateWritesAreRefused(t *testing.T) {
	t.Parallel()
	e, clock, form := newMockEnv(t)
	token, _ := e.devSignIn(t, "late", "")
	id := e.startMock(t, token, "full")["id"].(string)
	start := clock.Now()
	e.mockPart(t, token, id, "essay", "start", nil)
	clock.advance(33 * time.Minute)
	r := e.do(t, call{
		method: "PUT", path: "/api/mocks/attempts/" + id + "/essay", bearer: token,
		body: map[string]any{"body": "written after the time", "savedAt": start.Add(10 * time.Minute).Format(time.RFC3339Nano)},
	})
	wantError(t, r, http.StatusConflict, "mock_part_finished")
	a := e.mockPart(t, token, id, "verbal1", "start", nil)
	vstart := clock.Now()
	its := partItems(t, partOf(t, a, "verbal1"))
	clock.advance(21 * time.Minute)
	back := keyAnswer(t, form, its[0]["question"].(map[string]any)["id"].(string), 0, true, vstart.Add(5*time.Minute))
	wantError(t, e.mockCall(t, token, "POST", "/api/mocks/attempts/"+id+"/parts/verbal1/answers", map[string]any{"answers": []any{back}}), http.StatusConflict, "mock_part_finished")
	a = e.mockPart(t, token, id, "verbal1", "finish", map[string]any{"finishedAt": vstart.Add(5 * time.Minute).Format(time.RFC3339Nano), "timedOut": false})
	if v1 := partOf(t, a, "verbal1"); v1["timedOut"] != true || !sameTime(t, v1["finishedAt"], vstart.Add(18*time.Minute)) {
		t.Fatalf("late finish = %v", v1)
	}
}

// Возможности клиента проверяются по мерам охвата: без графиков можно пройти Verbal и эссе, но не Quant.
func TestMockNeedsFollowTheScope(t *testing.T) {
	t.Parallel()
	e, _, _ := newMockEnv(t)
	token, _ := e.devSignIn(t, "no-figures", "")
	noFigures := map[string]string{"X-Training-Capabilities": "text_completion,sentence_equivalence,quantitative_comparison,multiple_choice,multiple_choice_multi,numeric_entry,select_in_passage,passage"}
	for scope, want := range map[string]int{"verbal": http.StatusCreated, "essay": http.StatusCreated, "quant": http.StatusConflict} {
		r := e.do(t, call{method: "POST", path: "/api/mocks/attempts", bearer: token, header: noFigures, body: map[string]any{"formId": "dev-practice-1", "scope": scope}})
		if r.status != want {
			t.Fatalf("scope %s without figures: %d %s", scope, r.status, r.raw)
		}
	}
}

// Черновой импорт не меняет опубликованную форму: новая раскладка или тема — только approved после проверки.
func TestMockDraftImportKeepsPublishedForm(t *testing.T) {
	t.Parallel()
	e, _, form := newMockEnv(t)
	ctx := t.Context()
	if _, err := mockform.Apply(ctx, e.pool, form, "draft"); err != nil {
		t.Fatalf("draft import without changes: %v", err)
	}
	changed := form
	changed.Layout.Verbal.Easy = slices.Clone(form.Layout.Verbal.Easy)
	changed.Layout.Verbal.Easy[0], changed.Layout.Verbal.Easy[1] = form.Layout.Verbal.Easy[1], form.Layout.Verbal.Easy[0]
	if _, err := mockform.Apply(ctx, e.pool, changed, "draft"); err == nil || !strings.Contains(err.Error(), "--status approved after review on stage") {
		t.Fatalf("draft import of a changed layout: %v", err)
	}
	essay := form
	essay.Layout.Essay.Claim = "A different claim."
	if _, err := mockform.Apply(ctx, e.pool, essay, "draft"); err == nil {
		t.Fatal("draft import changed the essay of a published form")
	}
	if _, err := mockform.Apply(ctx, e.pool, changed, "approved"); err != nil {
		t.Fatalf("approved import of a changed layout: %v", err)
	}
}

// Клиент, который не покажет вопросы запускаемой части, получает отказ, а часть не стартует.
func TestMockStartPartChecksTheClient(t *testing.T) {
	t.Parallel()
	e, _, _ := newMockEnv(t)
	token, _ := e.devSignIn(t, "fewer-caps", "")
	id := e.startMock(t, token, "quant")["id"].(string)
	noFigures := map[string]string{"X-Training-Capabilities": "text_completion,sentence_equivalence,quantitative_comparison,multiple_choice,multiple_choice_multi,numeric_entry,select_in_passage,passage"}
	r := e.do(t, call{method: "POST", path: "/api/mocks/attempts/" + id + "/parts/quant1/start", bearer: token, header: noFigures})
	wantError(t, r, http.StatusConflict, "unsupported_training")
	if q1 := partOf(t, e.mockCall(t, token, "GET", "/api/mocks/attempts/"+id, nil).body, "quant1"); q1["status"] != "pending" || q1["deadline"] != nil {
		t.Fatalf("quant1 after a refused start = %v", q1)
	}
}

// Тема эссе — та, с которой попытку создали: исправление темы в форме начатую попытку не меняет.
func TestMockAttemptKeepsItsEssayPrompt(t *testing.T) {
	t.Parallel()
	e, _, form := newMockEnv(t)
	token, _ := e.devSignIn(t, "essay-prompt", "")
	id := e.startMock(t, token, "essay")["id"].(string)
	e.mockPart(t, token, id, "essay", "start", nil)
	changed := form
	changed.Layout.Essay.Claim = "Museums should be free for everyone."
	if _, err := mockform.Apply(t.Context(), e.pool, changed, "approved"); err != nil {
		t.Fatal(err)
	}
	got := partOf(t, e.mockCall(t, token, "GET", "/api/mocks/attempts/"+id, nil).body, "essay")["essay"].(map[string]any)
	if got["claim"] != form.Layout.Essay.Claim {
		t.Fatalf("started attempt shows claim %q", got["claim"])
	}
	e.mockCall(t, token, "POST", "/api/mocks/attempts/"+id+"/abandon", nil)
	next := e.startMock(t, token, "essay")["id"].(string)
	got = partOf(t, e.mockPart(t, token, next, "essay", "start", nil), "essay")["essay"].(map[string]any)
	if got["claim"] != changed.Layout.Essay.Claim {
		t.Fatalf("new attempt shows claim %q", got["claim"])
	}
}

// Снятое задание закрывает форму для новых попыток; начатая доживает на своей копии.
func TestMockFormWithRetiredQuestionIsClosed(t *testing.T) {
	t.Parallel()
	e, _, form := newMockEnv(t)
	token, _ := e.devSignIn(t, "retired", "")
	id := e.startMock(t, token, "verbal")["id"].(string)
	if _, err := questionset.RetireByID(t.Context(), e.pool, []uuid.UUID{form.Layout.Quant.Hard[3]}); err != nil {
		t.Fatal(err)
	}
	list := e.mockCall(t, token, "GET", "/api/mocks?exam=gre", nil)
	if forms := list.body["forms"].([]any); len(forms) != 0 {
		t.Fatalf("a form with a retired question is listed: %s", list.raw)
	}
	e.mockCall(t, token, "POST", "/api/mocks/attempts/"+id+"/abandon", nil)
	wantError(t, e.mockCall(t, token, "POST", "/api/mocks/attempts", map[string]any{"formId": "dev-practice-1", "scope": "verbal"}), http.StatusNotFound, "not_found")
	// Прежняя попытка читается и показывает итог.
	if r := e.mockCall(t, token, "GET", "/api/mocks/attempts/"+id+"/result", nil); r.status != http.StatusOK {
		t.Fatalf("old attempt result: %d %s", r.status, r.raw)
	}
}

// realForm — копия формы разработки с новыми id и местом 0, как у настоящей «Practice Test 1».
func realForm(dev mockform.Form) mockform.Form {
	f := dev
	newID := func(id uuid.UUID) uuid.UUID { return uuid.NewSHA1(uuid.NameSpaceOID, []byte("real-"+id.String())) }
	f.Set.Questions = slices.Clone(dev.Set.Questions)
	for i := range f.Set.Questions {
		q := &f.Set.Questions[i]
		q.ID = newID(q.ID)
		if q.PassageID != "" {
			q.PassageID = "real-" + q.PassageID
		}
		if q.FigureID != "" {
			q.FigureID = "real-" + q.FigureID
		}
	}
	f.Set.Passages = slices.Clone(dev.Set.Passages)
	for i := range f.Set.Passages {
		f.Set.Passages[i].ID = "real-" + f.Set.Passages[i].ID
	}
	f.Set.Figures = slices.Clone(dev.Set.Figures)
	for i := range f.Set.Figures {
		f.Set.Figures[i].ID = "real-" + f.Set.Figures[i].ID
	}
	remap := func(ids []uuid.UUID) []uuid.UUID {
		out := make([]uuid.UUID, len(ids))
		for i, id := range ids {
			out[i] = newID(id)
		}
		return out
	}
	for _, m := range []*mockform.Measure{&f.Layout.Verbal, &f.Layout.Quant} {
		m.S1, m.Easy, m.Medium, m.Hard = remap(m.S1), remap(m.Easy), remap(m.Medium), remap(m.Hard)
	}
	f.Layout.Form, f.Layout.Order = "gre-1", 0
	return f
}

// Настоящая форма с местом 0 встаёт рядом с формой разработки: у той место вне настоящего ряда.
func TestMockRealFormNextToTheDevForm(t *testing.T) {
	t.Parallel()
	e, _, dev := newMockEnv(t)
	if _, err := mockform.Apply(t.Context(), e.pool, realForm(dev), "approved"); err != nil {
		t.Fatalf("real form next to the dev form: %v", err)
	}
	token, _ := e.devSignIn(t, "two-forms", "")
	forms := e.mockCall(t, token, "GET", "/api/mocks?exam=gre", nil).body["forms"].([]any)
	if len(forms) != 2 || forms[0].(map[string]any)["id"] != "gre-1" {
		t.Fatalf("forms = %v", forms)
	}
}

// failWrites — запись в таблицу падает (триггер), как упавшая база посреди запроса.
func failWrites(table, ops string) string {
	return `CREATE OR REPLACE FUNCTION fail_mock_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test write failure'; END $$;
		CREATE TRIGGER fail_mock_write BEFORE ` + ops + ` ON ` + table + ` FOR EACH ROW EXECUTE FUNCTION fail_mock_write()`
}

// Сбой базы на каждом шаге пробника — 500 internal, а не частичная запись или выдуманный ответ.
func TestMockStorageFailures(t *testing.T) {
	t.Parallel()
	type step = func(t *testing.T, e *env, token, id string, form mockform.Form, clock *testClock) resp
	get := func(path string) step {
		return func(t *testing.T, e *env, token, id string, _ mockform.Form, _ *testClock) resp {
			return e.mockCall(t, token, "GET", strings.ReplaceAll(path, "{id}", id), nil)
		}
	}
	post := func(path string, body any) step {
		return func(t *testing.T, e *env, token, id string, _ mockform.Form, _ *testClock) resp {
			return e.mockCall(t, token, "POST", strings.ReplaceAll(path, "{id}", id), body)
		}
	}
	finish := map[string]any{"finishedAt": time.Now().Format(time.RFC3339Nano), "timedOut": false}
	answers := func(t *testing.T, e *env, token, id string, form mockform.Form, clock *testClock) resp {
		return e.mockCall(t, token, "POST", "/api/mocks/attempts/"+id+"/parts/verbal1/answers",
			map[string]any{"answers": []any{keyAnswer(t, form, form.Layout.Verbal.S1[0].String(), 0, true, clock.Now())}})
	}
	essay := func(t *testing.T, e *env, token, id string, _ mockform.Form, clock *testClock) resp {
		return e.do(t, call{
			method: "PUT", path: "/api/mocks/attempts/" + id + "/essay", bearer: token,
			body: map[string]any{"body": "text", "savedAt": clock.Now().Format(time.RFC3339Nano)},
		})
	}
	cases := []struct {
		name  string
		scope string // попытка до сбоя: "" — нет попытки
		ready []string
		sql   string
		do    step
	}{
		// Представление следует за переименованной таблицей — ломается само представление (список форм).
		{"list forms", "", nil, "ALTER VIEW open_mock_forms RENAME TO unavailable_open_forms", get("/api/mocks?exam=gre")},
		{"list attempts", "", nil, "ALTER TABLE mock_attempts RENAME TO unavailable_attempts", get("/api/mocks?exam=gre")},
		{"next part of the open attempt", "verbal", nil, "ALTER TABLE mock_parts RENAME TO unavailable_parts", get("/api/mocks?exam=gre")},
		{"form needs", "", nil, "ALTER TABLE mock_form_items RENAME TO unavailable_items", post("/api/mocks/attempts", map[string]any{"formId": "dev-practice-1", "scope": "full"})},
		{"create attempt", "", nil, failWrites("mock_attempts", "INSERT"), post("/api/mocks/attempts", map[string]any{"formId": "dev-practice-1", "scope": "full"})},
		{"create parts", "", nil, failWrites("mock_parts", "INSERT"), post("/api/mocks/attempts", map[string]any{"formId": "dev-practice-1", "scope": "full"})},
		{"abandon the open attempt", "quant", nil, failWrites("mock_attempts", "UPDATE"), post("/api/mocks/attempts", map[string]any{"formId": "dev-practice-1", "scope": "full"})},
		{"read the open attempt", "quant", nil, "ALTER TABLE mock_essays RENAME TO unavailable_essays", post("/api/mocks/attempts", map[string]any{"formId": "dev-practice-1", "scope": "full"})},
		{"read an attempt", "verbal", nil, "ALTER TABLE mock_answers RENAME TO unavailable_answers", get("/api/mocks/attempts/{id}")},
		{"lock an attempt", "verbal", nil, "ALTER TABLE mock_forms RENAME TO unavailable_forms", get("/api/mocks/attempts/{id}")},
		{"start a part", "verbal", nil, failWrites("mock_parts", "UPDATE"), post("/api/mocks/attempts/{id}/parts/verbal1/start", nil)},
		{"section questions", "verbal", nil, failWrites("mock_answers", "INSERT"), post("/api/mocks/attempts/{id}/parts/verbal1/start", nil)},
		{"save an answer", "verbal", []string{"verbal1"}, failWrites("mock_answers", "UPDATE"), answers},
		// Ответ читает только ключ задания (ревью s2b п. 30): испорченное условие роняет ответ, испорченный разбор — вид.
		{"broken question key", "verbal", []string{"verbal1"}, `UPDATE questions SET body = '"broken"' WHERE id IN (SELECT question_id FROM mock_answers)`, answers},
		{"broken question view", "verbal", []string{"verbal1"}, `UPDATE questions SET explanation = '"broken"' WHERE id IN (SELECT question_id FROM mock_answers)`, get("/api/mocks/attempts/{id}")},
		{"save the essay", "essay", []string{"essay"}, failWrites("mock_essays", "INSERT"), essay},
		{"close a part", "verbal", []string{"verbal1"}, failWrites("mock_parts", "UPDATE"), post("/api/mocks/attempts/{id}/parts/verbal1/finish", finish)},
		{"route the second section", "verbal", []string{"verbal1"}, `CREATE OR REPLACE FUNCTION fail_mock_stage() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.stage IS DISTINCT FROM OLD.stage THEN RAISE EXCEPTION 'test stage failure'; END IF; RETURN NEW; END $$;
			CREATE TRIGGER fail_mock_stage BEFORE UPDATE ON mock_parts FOR EACH ROW EXECUTE FUNCTION fail_mock_stage()`, post("/api/mocks/attempts/{id}/parts/verbal1/finish", finish)},
		{"end the attempt", "essay", []string{"essay"}, failWrites("mock_attempts", "UPDATE"), post("/api/mocks/attempts/{id}/parts/essay/finish", finish)},
		{"abandon", "verbal", nil, failWrites("mock_attempts", "UPDATE"), post("/api/mocks/attempts/{id}/abandon", nil)},
		{"score table", "essay", []string{"essay"}, "ALTER TABLE score_conversions RENAME TO unavailable_conversions", post("/api/mocks/attempts/{id}/parts/essay/finish", finish)},
		{"scale", "essay", []string{"essay"}, "ALTER TABLE score_scales RENAME TO unavailable_scales", post("/api/mocks/attempts/{id}/parts/essay/finish", finish)},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			e, clock, form := newMockEnv(t)
			token, _ := e.devSignIn(t, "storage-"+strings.ReplaceAll(c.name, " ", "-"), "")
			id := ""
			if c.scope != "" {
				id = e.startMock(t, token, c.scope)["id"].(string)
				for _, part := range c.ready {
					e.mockPart(t, token, id, part, "start", nil)
				}
			}
			e.exec(t, c.sql)
			wantError(t, c.do(t, e, token, id, form, clock), http.StatusInternalServerError, "internal")
		})
	}
}

// Итог: сбой таблиц перцентилей и чужой результат — ошибки, пустая ячейка ETS — «< 1» (0). Шкалу и издание сервер
// читает один раз (неизменяемые версии, миграция 00026): после первого итога сбой их таблиц итогу не мешает.
func TestMockResultEdges(t *testing.T) {
	t.Parallel()
	e, clock, form := newMockEnv(t)
	token, _ := e.devSignIn(t, "result-edges", "")
	id := e.startMock(t, token, "verbal")["id"].(string)
	e.runSection(t, token, id, form, clock, "verbal1", 0)
	e.runSection(t, token, id, form, clock, "verbal2", 3)
	result := func() resp { return e.mockCall(t, token, "GET", "/api/mocks/attempts/"+id+"/result", nil) }
	for _, table := range []string{"score_percentiles", "score_percentile_editions"} {
		e.exec(t, "ALTER TABLE "+table+" RENAME TO unavailable_table")
		wantError(t, result(), http.StatusInternalServerError, "internal")
		e.exec(t, "ALTER TABLE unavailable_table RENAME TO "+table)
	}
	res := result()
	// 0 + 3 верных на easy — 131, нижний край 130: у ETS пустая ячейка, на экране «< 1».
	score := res.body["measures"].([]any)[0].(map[string]any)["score"].(map[string]any)
	if score["point"] != 131.0 || score["low"] != 130.0 || score["percentileLow"] != 0.0 {
		t.Fatalf("low score = %v", score)
	}
	for _, table := range []string{"score_percentiles", "score_percentile_editions", "score_conversions", "score_scales"} {
		e.exec(t, "ALTER TABLE "+table+" RENAME TO unavailable_"+table)
	}
	if again := result(); again.status != http.StatusOK || string(again.raw) != string(res.raw) {
		t.Fatalf("result with the versions in memory: %d %s", again.status, again.raw)
	}
	wantError(t, e.mockCall(t, token, "GET", "/api/mocks/attempts/"+uuid.NewString()+"/result", nil), http.StatusNotFound, "not_found")
}

// Импорт формы и статус формы разработки при сбое базы — ошибка без частичной записи.
func TestMockFormStorageFailures(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	for _, sql := range []string{
		"ALTER TABLE mock_forms RENAME TO unavailable_forms",
		failWrites("mock_form_items", "INSERT"),
		"ALTER TABLE mock_form_items RENAME TO unavailable_items",
	} {
		e, _, form := newMockEnv(t)
		e.exec(t, sql)
		if _, err := mockform.Apply(ctx, e.pool, realForm(form), "draft"); err == nil {
			t.Fatalf("%s: import succeeded", sql)
		}
		if err := devseed.ApplyMockForm(ctx, e.pool, form); err == nil {
			t.Fatalf("%s: dev form succeeded", sql)
		}
	}
	// Версия раскладки пишется той же транзакцией: её сбой — отказ всего импорта.
	e, _, form := newMockEnv(t)
	e.exec(t, failWrites("mock_layout_items", "INSERT"))
	if _, err := mockform.Apply(ctx, e.pool, realForm(form), "draft"); err == nil {
		t.Fatal("import succeeded without its layout version")
	}
	e, _, form = newMockEnv(t)
	e.exec(t, "ALTER TABLE mock_forms RENAME TO unavailable_forms")
	if _, err := mockform.SetStatus(ctx, e.pool, form.Layout.Form, "retired"); err == nil {
		t.Fatal("status change succeeded without the table")
	}
	broken := form
	broken.Layout.Title = ""
	if _, err := mockform.Apply(ctx, e.pool, broken, "approved"); err == nil {
		t.Fatal("an invalid form was applied")
	}
}
