package app

import (
	"fmt"
	"net/http"
	"net/url"
	"testing"
	"time"
)

func TestInvalidCapabilitiesRejectEveryTrainingEndpoint(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seed(t)
	token, _ := e.devSignIn(t, "invalid-capabilities", "")
	req := practice("quant", 1, "numeric_entry")
	r := e.do(t, capableCall(call{method: "POST", path: "/api/trainings", bearer: token, body: req}))
	if r.status != http.StatusCreated {
		t.Fatal(r.raw)
	}
	id := r.body["id"].(string)
	calls := []call{
		{method: "GET", path: "/api/home?exam=gre&tz=UTC"},
		{method: "GET", path: "/api/trainings/options?exam=gre"},
		{method: "POST", path: "/api/trainings", body: req},
		{method: "GET", path: "/api/trainings/" + id},
		{method: "POST", path: "/api/trainings/" + id + "/answers", body: map[string]any{"answers": []any{answer(0, nil, time.Now())}}},
		{method: "POST", path: "/api/trainings/" + id + "/finish", body: map[string]any{"finishedAt": time.Now().UTC().Format(time.RFC3339Nano), "timedOut": false}},
		{method: "GET", path: "/api/history?exam=gre"},
		{method: "GET", path: "/api/progress?exam=gre&tz=UTC"},
	}
	// Отказы — по очереди, без подтестов: проверка сессии ниже идёт после всех.
	for _, header := range []string{"numeric_entry,unknown", "passage,figure", "numeric_entry,"} {
		for _, c := range calls {
			c.bearer = token
			c.header = map[string]string{"X-Training-Capabilities": header}
			if r := e.do(t, c); r.status != http.StatusBadRequest || r.body["code"] != "bad_request" {
				t.Errorf("%s %s with %q: %d %s", c.method, c.path, header, r.status, r.raw)
			}
		}
	}
	r = rSession(t, e, token, id)
	if r.body["finishedAt"] != nil || items(t, r.body)[0]["answer"] != nil {
		t.Fatalf("invalid capabilities changed session: %s", r.raw)
	}
}

func TestPartialCapabilitiesRequireBothTypeAndMaterial(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ name, qid, section, typ, material, otherMaterial string }{
		{"reading multi", "d3f00000-0000-4000-8000-000000000030", "verbal", "multiple_choice_multi", "passage", "figure"},
		{"numeric figure", "d3f00000-0000-4000-8000-000000000035", "quant", "numeric_entry", "figure", "passage"},
		{"legacy reading choice", "d3f00000-0000-4000-8000-000000000042", "verbal", "multiple_choice", "passage", "figure"},
		{"legacy figure choice", "d3f00000-0000-4000-8000-000000000043", "quant", "multiple_choice", "figure", "passage"},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t, nil)
			e.seed(t)
			token, _ := e.devSignIn(t, "partial-capabilities", "")
			e.exec(t, "UPDATE questions SET status='draft' WHERE id<>$1", c.qid)
			req := practice(c.section, 1, c.typ)
			withHeader := func(value string, request call) call {
				request.bearer = token
				if value != "" {
					request.header = map[string]string{"X-Training-Capabilities": value}
				}
				return request
			}
			full := c.typ + "," + c.material
			r := e.do(t, withHeader(full, call{method: "POST", path: "/api/trainings", body: req}))
			if r.status != http.StatusCreated || len(items(t, r.body)) != 1 || question(t, items(t, r.body)[0])[c.material] == nil {
				t.Fatalf("supported material missing: %s", r.raw)
			}
			id := r.body["id"].(string)
			incomplete := []string{c.typ, c.typ + "," + c.otherMaterial}
			if c.typ == "multiple_choice" {
				incomplete = append(incomplete, "")
			}
			for _, header := range incomplete {
				opts := e.do(t, withHeader(header, call{method: "GET", path: "/api/trainings/options?exam=gre"}))
				if opts.status != http.StatusOK {
					t.Fatal(opts.raw)
				}
				for _, raw := range opts.body["types"].([]any) {
					if topics := raw.(map[string]any)["topics"].([]any); len(topics) != 0 {
						t.Fatalf("unsupported material counted in catalog: %s", opts.raw)
					}
				}
				for _, raw := range opts.body["presets"].([]any) {
					if raw.(map[string]any)["kind"] == "last" {
						t.Fatalf("unsupported last training offered: %s", opts.raw)
					}
				}
				home := e.do(t, withHeader(header, call{method: "GET", path: "/api/home?exam=gre&tz=UTC"}))
				if home.status != http.StatusOK || home.body["lastTraining"] != nil {
					t.Fatalf("unsupported last training on home: %s", home.raw)
				}
				wantError(t, e.do(t, withHeader(header, call{method: "POST", path: "/api/trainings", body: req})), http.StatusConflict, "no_questions")
				for _, request := range []call{
					{method: "GET", path: "/api/trainings/" + id},
					{method: "POST", path: "/api/trainings/" + id + "/answers", body: map[string]any{"answers": []any{answer(0, nil, time.Now())}}},
					{method: "POST", path: "/api/trainings/" + id + "/finish", body: map[string]any{"finishedAt": time.Now().UTC().Format(time.RFC3339Nano), "timedOut": false}},
				} {
					wantError(t, e.do(t, withHeader(header, request)), http.StatusConflict, "unsupported_training")
				}
			}
			// Отказ в ответе и итоге не меняет сессию и не вырезает неподдержанные позиции.
			r = e.do(t, withHeader(full, call{method: "GET", path: "/api/trainings/" + id}))
			if r.status != http.StatusOK || len(items(t, r.body)) != 1 || r.body["finishedAt"] != nil || items(t, r.body)[0]["answer"] != nil {
				t.Fatalf("unsupported requests changed session: %s", r.raw)
			}
		})
	}
}

func TestCapabilitiesNormalizeAndIntersectQueryTypes(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seed(t)
	token, _ := e.devSignIn(t, "capability-intersection", "")
	header := map[string]string{"X-Training-Capabilities": " numeric_entry, multiple_choice_multi, numeric_entry, figure, figure "}
	r := e.do(t, call{method: "GET", path: "/api/trainings/options?exam=gre&types=numeric_entry&types=multiple_choice", bearer: token, header: header})
	if r.status != http.StatusOK {
		t.Fatal(r.raw)
	}
	types := r.body["types"].([]any)
	if len(types) != 1 || types[0].(map[string]any)["questionType"] != "numeric_entry" {
		t.Fatalf("query broadened or duplicated capabilities: %s", r.raw)
	}
	count := 0
	for _, topic := range types[0].(map[string]any)["topics"].([]any) {
		available := topic.(map[string]any)["available"].(map[string]any)
		count += num(available["easy"]) + num(available["medium"]) + num(available["hard"])
	}
	if count != 6 {
		t.Fatalf("query lost figure capability: %s", r.raw)
	}
	wantError(t, e.do(t, call{method: "POST", path: "/api/trainings", bearer: token, header: header, body: practice("quant", 1, "multiple_choice")}), http.StatusBadRequest, "bad_request")
	// Чтение с одним ответом — multiple_choice в разделе Verbal: в конструкторе он есть только у клиента, который
	// показывает тексты; без них тип остаётся в Quant.
	for _, c := range []struct {
		caps     string
		sections string
	}{{"multiple_choice", "[quant]"}, {"multiple_choice,passage", "[quant verbal]"}} {
		r := e.do(t, call{method: "GET", path: "/api/trainings/options?exam=gre&types=multiple_choice", bearer: token, header: map[string]string{"X-Training-Capabilities": c.caps}})
		var sections []string
		for _, ty := range r.body["types"].([]any) {
			sections = append(sections, ty.(map[string]any)["section"].(string))
		}
		if r.status != http.StatusOK || fmt.Sprint(sections) != c.sections {
			t.Fatalf("capabilities %q: sections %v, want %s: %s", c.caps, sections, c.sections, r.raw)
		}
	}
}

// historyWith — все страницы истории по одной строке с заголовком возможностей caps (пусто — без заголовка). Каждая
// страница полная: тренировки, которые клиент не откроет, отсеиваются до деления на страницы.
func historyWith(t *testing.T, e *env, token, caps string) []string {
	t.Helper()
	params := url.Values{"exam": {"gre"}, "limit": {"1"}}
	var ids []string
	for range 10 {
		c := call{method: "GET", path: "/api/history?" + params.Encode(), bearer: token}
		if caps != "" {
			c.header = map[string]string{"X-Training-Capabilities": caps}
		}
		r := e.do(t, c)
		if r.status != http.StatusOK {
			t.Fatalf("history %q: %d %s", caps, r.status, r.raw)
		}
		page := historyIDs(r)
		next, more := r.body["next"].(string)
		if len(page) != 1 && (more || len(page) > 1) {
			t.Fatalf("history %q: short page before the end: %s", caps, r.raw)
		}
		ids = append(ids, page...)
		if !more {
			return ids
		}
		params.Set("cursor", next)
	}
	t.Fatalf("history %q: too many pages", caps)
	return nil
}

// Правило договора: ответ с QuestionType не отдаёт значений вне X-Training-Capabilities (без заголовка — четыре
// прежних типа). История не показывает тренировки, которые клиент не откроет (getTraining — 409 по тому же
// правилу: тип, текст или рисунок), «Прогресс» — строки незнакомых типов; точность разделов остаётся общей.
func TestHistoryAndProgressCarryOnlyKnownTypes(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 18, 12, 0, 0, 0, time.UTC)
	e := newEnvWithClock(t, nil, func() time.Time { return now })
	e.seed(t)
	token, user := e.devSignIn(t, "known-types", "")
	const (
		plainChoice   = "d3f00000-0000-4000-8000-000000000025" // Quant multiple_choice без рисунка
		plainNumber   = "d3f00000-0000-4000-8000-000000000033" // numeric_entry без рисунка
		figureNumber  = "d3f00000-0000-4000-8000-000000000035" // numeric_entry с рисунком
		passageChoice = "d3f00000-0000-4000-8000-000000000042" // Verbal multiple_choice с текстом
		figureChoice  = "d3f00000-0000-4000-8000-000000000043" // Quant multiple_choice с рисунком
	)
	insert := func(section string, hoursAgo int, questions ...string) string {
		at := now.Add(-time.Duration(hoursAgo) * time.Hour)
		items := make([]fixtureItem, 0, len(questions))
		for _, q := range questions {
			items = append(items, fixtureItem{question: q, at: new(at.Add(time.Minute)), correct: true})
		}
		return e.insertTraining(t, fixtureTraining{user: user, section: section, started: at, items: items})
	}
	legacy := insert("quant", 5, plainChoice)
	number := insert("quant", 4, plainNumber)
	figure := insert("quant", 3, figureChoice)
	passage := insert("verbal", 2, passageChoice)
	mixed := insert("quant", 1, plainChoice, figureNumber)
	// Запрошено шире, чем подобрано: question_types тренировки [multiple_choice, numeric_entry], а позиция одна —
	// multiple_choice. Позиции клиент без numeric_entry показал бы, но questionTypes в строке истории — нет: такую
	// тренировку отсекает только условие по question_types, не проверка позиций.
	wider := insert("quant", 6, plainChoice)
	e.exec(t, `UPDATE trainings SET question_types = ARRAY['multiple_choice', 'numeric_entry'] WHERE id = $1`, wider)

	const typesWithFigure = plainTrainingCapabilities + ",figure"
	for _, c := range []struct {
		caps string
		want []string
	}{
		{"", []string{legacy}},
		{plainTrainingCapabilities, []string{number, legacy, wider}},
		{typesWithFigure, []string{mixed, figure, number, legacy, wider}},
		{allTrainingCapabilities, []string{mixed, passage, figure, number, legacy, wider}},
	} {
		if got := historyWith(t, e, token, c.caps); !sameStrings(got, c.want) {
			t.Errorf("history %q = %v, want %v", c.caps, got, c.want)
		}
	}

	// Для «Прогресса» тренировка «шире позиций» не нужна: её ответ сдвинул бы подсчёты ниже.
	e.exec(t, `DELETE FROM trainings WHERE id = $1`, wider)

	rows := func(r resp) map[string]counts {
		out := map[string]counts{}
		for _, raw := range r.body["types"].([]any) {
			row := raw.(map[string]any)
			out[row["section"].(string)+"/"+row["questionType"].(string)] = countsOf(row)
		}
		return out
	}
	// Без заголовка — только прежние типы; ответы на numeric_entry остаются в точности раздела.
	old := progress(t, e, token, "gre", "UTC", "")
	if got := rows(old); len(got) != 2 || got["quant/multiple_choice"] != (counts{3, 3}) || got["verbal/multiple_choice"] != (counts{1, 1}) {
		t.Fatalf("legacy progress types: %s", old.raw)
	}
	if countsOf(section(t, old, "quant")) != (counts{5, 5}) {
		t.Fatalf("legacy progress section: %s", old.raw)
	}
	// Заголовок, а не query types, решает, какие строки типов приходят: query сужает только слабую тему.
	modern := progress(t, e, token, "gre", "UTC", plainTrainingCapabilities, "multiple_choice")
	if got := rows(modern); len(got) != 3 || got["quant/numeric_entry"] != (counts{2, 2}) {
		t.Fatalf("modern progress types: %s", modern.raw)
	}
}
