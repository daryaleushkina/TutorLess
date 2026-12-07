package app

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/theory"
)

// seedTheory — набор разработки и две свои статьи теории (internal/theory/testdata): contrast-signals и geometry
// одобрены, у cause-effect и остальных тем статьи нет.
func (e *env) seedTheory(t *testing.T) {
	t.Helper()
	e.seed(t)
	data, err := os.ReadFile("../theory/testdata/theory.json")
	if err != nil {
		t.Fatal(err)
	}
	f, err := theory.Parse(data)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := theory.Apply(context.Background(), e.pool, f, "approved"); err != nil {
		t.Fatal(err)
	}
}

// allTypes — клиент, который рисует все семь типов (как веб).
var allTypes = map[string]string{"X-Training-Capabilities": "text_completion,sentence_equivalence,quantitative_comparison,multiple_choice,multiple_choice_multi,numeric_entry,select_in_passage,passage,figure"}

func obj(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

func list(v any) []map[string]any {
	raw, _ := v.([]any)
	out := make([]map[string]any, 0, len(raw))
	for _, x := range raw {
		out = append(out, obj(x))
	}
	return out
}

func TestTheoryArticle(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seedTheory(t)
	token, _ := e.devSignIn(t, "theory-reader", "")

	r := e.do(t, call{method: "GET", path: "/api/theory/geometry", bearer: token, header: allTypes})
	if r.status != http.StatusOK {
		t.Fatalf("theory: %d %s", r.status, r.raw)
	}
	// Платный контент не кладётся в общий кэш.
	if r.header.Get("Cache-Control") != "no-store" {
		t.Fatalf("cache: %v", r.header)
	}
	title := obj(r.body["title"])
	if r.body["topicId"] != "geometry" || title["ru"] != "Геометрия" || r.body["section"] != "quant" || num(r.body["minutes"]) != 2 {
		t.Fatalf("article head: %s", r.raw)
	}
	sections := list(r.body["sections"])
	if len(sections) != 1 || sections[0]["id"] != "triangle-angles" || obj(sections[0]["title"])["en"] != "Angles of a triangle" {
		t.Fatalf("sections: %s", r.raw)
	}
	blocks := list(sections[0]["blocks"])
	var kinds []string
	for _, b := range blocks {
		kinds = append(kinds, fmt.Sprint(b["kind"]))
	}
	if fmt.Sprint(kinds) != "[text steps traps diagram example example check check]" {
		t.Fatalf("blocks: %v", kinds)
	}
	// У каждого вида — только его поля.
	fields := map[any][]string{
		"text": {"text"}, "steps": {"items"}, "traps": {"items"}, "diagram": {"svg", "alt", "caption"},
		"example": {"prompt", "solution"}, "check": {"question"},
	}
	for _, b := range blocks {
		for key := range b {
			if key != "kind" && !slices.Contains(fields[b["kind"]], key) {
				t.Fatalf("field %s in a %s block: %v", key, b["kind"], b)
			}
		}
	}
	if obj(blocks[0]["text"])["en"] != `The angles of a triangle add up to \(180^\circ\). Knowing two angles, subtract to find the third.` ||
		len(list(blocks[1]["items"])) != 2 || obj(blocks[3]["caption"])["ru"] != `\(x = 180 - 50 - 60 = 70\)` ||
		blocks[4]["prompt"] != `Two angles of a triangle measure \(35^\circ\) and \(95^\circ\). What is the third angle?` {
		t.Fatalf("block content: %s", r.raw)
	}
	svg, _ := blocks[3]["svg"].(string)
	if len(svg) < 100 || svg[:41] != `<svg viewBox="0 0 200 120" xmlns="http://` {
		t.Fatalf("svg: %q", svg)
	}

	// Мини-проверка — задание в том же виде, что в тренировке: тема статьи, easy, ключ и разбор, ссылка на теорию.
	qc := obj(blocks[6]["question"])
	topicTitle := obj(qc["topicTitle"])
	if qc["id"] != "7e000000-0000-4000-8000-000000000002" || qc["questionType"] != "quantitative_comparison" || qc["section"] != "quant" ||
		qc["topicId"] != "geometry" || topicTitle["en"] != "Geometry" || qc["difficulty"] != "easy" || qc["hasTheory"] != true ||
		fmt.Sprint(strs(qc["answer"])) != "[A]" || qc["quantityB"] != `\(65^\circ\)` || len(list(obj(qc["explanation"])["options"])) != 3 {
		t.Fatalf("quantitative comparison check: %v", qc)
	}
	numeric := obj(blocks[7]["question"])
	if numeric["questionType"] != "numeric_entry" || obj(numeric["numericAnswer"])["number"] != "45" ||
		obj(numeric["numericEntry"])["unitAfter"] != "°" || len(strs(numeric["answer"])) != 0 {
		t.Fatalf("numeric check: %v", numeric)
	}

	// Без заголовка возможностей — только четыре прежних типа: ввода числа клиент не умеет, его проверка не приходит.
	legacy := e.do(t, call{method: "GET", path: "/api/theory/geometry", bearer: token})
	legacyBlocks := list(list(legacy.body["sections"])[0]["blocks"])
	if legacy.status != http.StatusOK || len(legacyBlocks) != 7 || obj(legacyBlocks[6]["question"])["questionType"] != "quantitative_comparison" {
		t.Fatalf("legacy client: %d %s", legacy.status, legacy.raw)
	}

	// Таблица — строки с ячейками.
	contrast := e.do(t, call{method: "GET", path: "/api/theory/contrast-signals", bearer: token})
	table := list(list(contrast.body["sections"])[0]["blocks"])[3]
	rows := list(table["rows"])
	if contrast.status != http.StatusOK || table["kind"] != "table" || len(list(table["head"])) != 2 || len(rows) != 2 ||
		obj(list(rows[1]["cells"])[0])["ru"] != "*yet*" {
		t.Fatalf("table: %d %s", contrast.status, contrast.raw)
	}
	check := obj(list(list(contrast.body["sections"])[0]["blocks"])[6]["question"])
	if check["section"] != "verbal" || check["questionType"] != "text_completion" || check["topicId"] != "contrast-signals" {
		t.Fatalf("text completion check: %v", check)
	}
}

// Статьи нет, она черновик или снята — 404 как у прочих «не найдено»; без входа — 401, без прав — 403.
func TestTheoryRefusals(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seedTheory(t)
	token, id := e.devSignIn(t, "theory-refusals", "")

	wantError(t, e.do(t, call{method: "GET", path: "/api/theory/geometry"}), http.StatusUnauthorized, "unauthorized")
	for _, topic := range []string{"cause-effect", "no-such-topic"} {
		wantError(t, e.do(t, call{method: "GET", path: "/api/theory/" + topic, bearer: token}), http.StatusNotFound, "not_found")
	}
	e.exec(t, "UPDATE theory_articles SET status = 'draft' WHERE topic_id = 'geometry'")
	e.exec(t, "UPDATE theory_articles SET status = 'retired' WHERE topic_id = 'contrast-signals'")
	for _, topic := range []string{"geometry", "contrast-signals"} {
		wantError(t, e.do(t, call{method: "GET", path: "/api/theory/" + topic, bearer: token}), http.StatusNotFound, "not_found")
	}
	wantError(t, e.do(t, call{method: "GET", path: "/api/theory/geometry", bearer: token, header: map[string]string{"X-Training-Capabilities": "essay"}}), http.StatusBadRequest, "bad_request")

	// Испорченная строка базы (импорт такую не пишет) — 500, а не обрезанная статья.
	e.exec(t, "UPDATE theory_articles SET status = 'approved'")
	e.exec(t, `UPDATE theory_articles SET content = jsonb_set(content, '{sections,0,blocks,6}', '{"kind":"check"}') WHERE topic_id = 'contrast-signals'`)
	e.exec(t, `UPDATE theory_articles SET content = '{"minutes":"two"}' WHERE topic_id = 'geometry'`)
	for _, topic := range []string{"geometry", "contrast-signals"} {
		wantError(t, e.do(t, call{method: "GET", path: "/api/theory/" + topic, bearer: token}), http.StatusInternalServerError, "internal")
	}

	// Будущая незнакомая роль платный контент не получает: отказ до чтения статьи.
	e.exec(t, "ALTER TABLE users DROP CONSTRAINT users_role_check")
	e.exec(t, "UPDATE users SET role='editor' WHERE id=$1", id)
	e.exec(t, "ALTER TABLE theory_articles RENAME TO unavailable_theory")
	wantError(t, e.do(t, call{method: "GET", path: "/api/theory/geometry", bearer: token}), http.StatusForbidden, "forbidden")
}

// hasTheory — у заданий в сессии (старт и чтение) и у тем «Что повторить»: ссылка только на одобренную статью.
func TestTheoryLinks(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seedTheory(t)
	e.exec(t, "UPDATE theory_articles SET status = 'draft' WHERE topic_id = 'geometry'")
	token, _ := e.devSignIn(t, "theory-links", "")

	request := practice("verbal", 6, "text_completion")
	request["topicIds"] = []string{"contrast-signals", "cause-effect"}
	session := e.start(t, token, request)
	sessionID, _ := session["id"].(string)
	topics := map[string]bool{}
	check := func(session map[string]any) {
		t.Helper()
		for _, it := range items(t, session) {
			q := question(t, it)
			topic, _ := q["topicId"].(string)
			topics[topic] = true
			if q["hasTheory"] != (topic == "contrast-signals") {
				t.Fatalf("hasTheory of %s = %v", topic, q["hasTheory"])
			}
		}
	}
	check(session)
	if !topics["contrast-signals"] || !topics["cause-effect"] {
		t.Fatalf("topics in the session: %v", topics)
	}
	got := e.do(t, call{method: "GET", path: "/api/trainings/" + sessionID, bearer: token})
	if got.status != http.StatusOK {
		t.Fatalf("get training: %d %s", got.status, got.raw)
	}
	check(got.body)

	// Все ответы неверные — обе темы в «Что повторить».
	now := time.Now()
	var answers []map[string]any
	for i, it := range items(t, session) {
		answers = append(answers, answer(i, []string{wrongOption(t, question(t, it))}, now))
	}
	if r := e.submit(t, token, sessionID, answers...); r.status != http.StatusNoContent {
		t.Fatalf("submit: %d %s", r.status, r.raw)
	}
	sum := e.finish(t, token, sessionID, now, false)
	review := list(sum.body["review"])
	if sum.status != http.StatusOK || len(review) != 2 {
		t.Fatalf("summary: %d %s", sum.status, sum.raw)
	}
	for _, topic := range review {
		if topic["hasTheory"] != (topic["topicId"] == "contrast-signals") {
			t.Fatalf("review topic %v", topic)
		}
	}

	// Черновик статьи ссылки не даёт; одобрили — признак виден сразу, и в уже начатой сессии.
	quant := e.start(t, token, map[string]any{"exam": "gre", "section": "quant", "questionTypes": []string{"quantitative_comparison"}, "topicIds": []string{"geometry"}, "count": 1, "mode": "practice"})
	if q := question(t, items(t, quant)[0]); q["topicId"] != "geometry" || q["hasTheory"] != false {
		t.Fatalf("draft theory link: %v", q)
	}
	e.exec(t, "UPDATE theory_articles SET status = 'approved'")
	quantID, _ := quant["id"].(string)
	again := e.do(t, call{method: "GET", path: "/api/trainings/" + quantID, bearer: token})
	if q := question(t, items(t, again.body)[0]); again.status != http.StatusOK || q["hasTheory"] != true {
		t.Fatalf("approved theory link: %d %s", again.status, again.raw)
	}
}
