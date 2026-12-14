package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/theory"
)

// seedTheory — набор разработки и две свои статьи теории (theory.Sample): contrast-signals и geometry
// одобрены, у cause-effect и остальных тем статьи нет.
func (e *env) seedTheory(t *testing.T) {
	t.Helper()
	e.seed(t)
	f, err := theory.Parse(theory.Sample)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := theory.Apply(t.Context(), e.pool, f, "approved"); err != nil {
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
	// Платный контент не кладётся ни в общий кэш, ни в кэш браузера: тот не различает аккаунты и держал бы статью и после
	// выхода (internal/app/cache.go). Копия без сети — в хранилище клиента за владельцем.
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
		qc["topicId"] != "geometry" || topicTitle["en"] != "Geometry" || qc["difficulty"] != "easy" || qc["hasTheory"] != true || qc["theoryMinutes"] != 2.0 ||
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

	// Клиент без ввода числа и сравнения величин: из раздела ушли обе проверки, статья всё равно приходит.
	onlyTC := e.do(t, call{method: "GET", path: "/api/theory/geometry", bearer: token, header: map[string]string{"X-Training-Capabilities": "text_completion"}})
	var onlyKinds []string
	for _, b := range list(list(onlyTC.body["sections"])[0]["blocks"]) {
		onlyKinds = append(onlyKinds, fmt.Sprint(b["kind"]))
	}
	if onlyTC.status != http.StatusOK || fmt.Sprint(onlyKinds) != "[text steps traps diagram example example]" {
		t.Fatalf("all checks filtered: %d %v", onlyTC.status, onlyKinds)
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
			// theoryMinutes — минуты статьи (у contrast-signals — 2), только при hasTheory.
			if q["hasTheory"] != (topic == "contrast-signals") || (topic == "contrast-signals") != (q["theoryMinutes"] == 2.0) ||
				(topic != "contrast-signals" && q["theoryMinutes"] != nil) {
				t.Fatalf("theory link of %s = %v, %v", topic, q["hasTheory"], q["theoryMinutes"])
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
		withTheory := topic["topicId"] == "contrast-signals"
		if topic["hasTheory"] != withTheory || withTheory != (topic["theoryMinutes"] == 2.0) || (!withTheory && topic["theoryMinutes"] != nil) {
			t.Fatalf("review topic %v", topic)
		}
	}

	// Снятая статья ссылки не даёт: ни в сессии, ни в итоге (его повтор считается заново).
	e.exec(t, "UPDATE theory_articles SET status = 'retired' WHERE topic_id = 'contrast-signals'")
	retired := e.do(t, call{method: "GET", path: "/api/trainings/" + sessionID, bearer: token})
	for _, it := range items(t, retired.body) {
		if q := question(t, it); q["hasTheory"] != false || q["theoryMinutes"] != nil {
			t.Fatalf("retired theory link in the session: %v", q)
		}
	}
	again := e.finish(t, token, sessionID, now, false)
	for _, topic := range list(again.body["review"]) {
		if again.status != http.StatusOK || topic["hasTheory"] != false || topic["theoryMinutes"] != nil {
			t.Fatalf("retired theory link in the review: %d %s", again.status, again.raw)
		}
	}

	// Черновик статьи ссылки не даёт; одобрили — признак виден сразу, и в уже начатой сессии.
	quant := e.start(t, token, map[string]any{"exam": "gre", "section": "quant", "questionTypes": []string{"quantitative_comparison"}, "topicIds": []string{"geometry"}, "count": 1, "mode": "practice"})
	if q := question(t, items(t, quant)[0]); q["topicId"] != "geometry" || q["hasTheory"] != false || q["theoryMinutes"] != nil {
		t.Fatalf("draft theory link: %v", q)
	}
	e.exec(t, "UPDATE theory_articles SET status = 'approved'")
	quantID, _ := quant["id"].(string)
	approved := e.do(t, call{method: "GET", path: "/api/trainings/" + quantID, bearer: token})
	if q := question(t, items(t, approved.body)[0]); approved.status != http.StatusOK || q["hasTheory"] != true || q["theoryMinutes"] != 2.0 {
		t.Fatalf("approved theory link: %d %s", approved.status, approved.raw)
	}

	// Минуты — столбцом theory_articles.minutes (обзор 07.12.2026): тренировка не распаковывает статью, и испорченный
	// ручным SQL content (импорт такой не пишет) роняет только страницу статьи, а не тренировки её темы.
	e.exec(t, `UPDATE theory_articles SET content = jsonb_set(content, '{minutes}', '2.5') WHERE topic_id = 'geometry'`)
	broken := e.do(t, call{method: "GET", path: "/api/trainings/" + quantID, bearer: token})
	if broken.status != http.StatusOK {
		t.Fatalf("training with a broken article: %d %s", broken.status, broken.raw)
	}
	if q := question(t, items(t, broken.body)[0]); q["hasTheory"] != true || q["theoryMinutes"] != 2.0 {
		t.Fatalf("theory link with a broken article: %v", q)
	}
	// Страница статьи и ссылки на неё берут минуты из одного места.
	e.exec(t, `UPDATE theory_articles SET content = jsonb_set(content, '{minutes}', '2'), minutes = 5 WHERE topic_id = 'geometry'`)
	page := e.do(t, call{method: "GET", path: "/api/theory/geometry", bearer: token, header: allTypes})
	link := e.do(t, call{method: "GET", path: "/api/trainings/" + quantID, bearer: token})
	if page.status != http.StatusOK || link.status != http.StatusOK {
		t.Fatalf("page %d %s, training %d %s", page.status, page.raw, link.status, link.raw)
	}
	if q := question(t, items(t, link.body)[0]); page.body["minutes"] != 5.0 || q["theoryMinutes"] != 5.0 {
		t.Fatalf("minutes of the page %d %v and of the link %v", page.status, page.body["minutes"], q["theoryMinutes"])
	}
}

// Мини-проверка Reading в теме Verbal — multiple_choice без passage: короткий отрывок прямо в prompt (FORMAT.md).
// Импорт её принимает, API отдаёт как задание раздела Verbal с переводами строк в prompt.
func TestTheoryReadingCheck(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seed(t)
	var file map[string]any
	if err := json.Unmarshal(theory.Sample, &file); err != nil {
		t.Fatal(err)
	}
	const prompt = "The town library extended its Saturday hours in May. Loans rose in June, when a new school term also began.\n\n" +
		"Which of the following, if true, most weakens the claim that the longer hours caused the rise in loans?"
	why := func(id, ru, en string) map[string]any {
		return map[string]any{"optionId": id, "text": map[string]any{"ru": ru, "en": en}}
	}
	reading := map[string]any{"kind": "check", "question": map[string]any{
		"id": "7e000000-0000-4000-8000-000000000004", "type": "multiple_choice",
		"body": map[string]any{"prompt": prompt, "selectCount": 1, "groups": []any{map[string]any{"options": []any{
			map[string]any{"id": "A", "text": "Loans also rose on weekdays."},
			map[string]any{"id": "B", "text": "Most of the new loans were textbooks for the new term."},
			map[string]any{"id": "C", "text": "The library is popular in town."},
			map[string]any{"id": "D", "text": "Saturday visits rose in May."},
			map[string]any{"id": "E", "text": "The library plans longer hours on Sundays."},
		}}}},
		"answer": []any{"B"},
		"explanation": map[string]any{
			"solution": map[string]any{"ru": "Учебники к новому семестру — другая причина роста.", "en": "Textbooks for the new term are another cause of the rise."},
			"options": []any{
				why("A", "Рост и в будни не отделяет причину.", "A rise on weekdays does not separate the causes."),
				why("C", "Популярность не говорит о причине роста.", "Popularity says nothing about the cause."),
				why("D", "Это скорее поддерживает довод.", "This rather supports the claim."),
				why("E", "Планы на будущее не влияют на июнь.", "Future plans do not affect June."),
			},
		},
	}}
	articles := file["articles"].([]any)
	section := articles[0].(map[string]any)["sections"].([]any)[0].(map[string]any)
	section["blocks"] = append(section["blocks"].([]any), reading)
	data, err := json.Marshal(file)
	if err != nil {
		t.Fatal(err)
	}
	f, err := theory.Parse(data)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := theory.Apply(t.Context(), e.pool, f, "approved"); err != nil {
		t.Fatal(err)
	}
	token, _ := e.devSignIn(t, "theory-reading", "")
	r := e.do(t, call{method: "GET", path: "/api/theory/contrast-signals", bearer: token})
	blocks := list(list(r.body["sections"])[0]["blocks"])
	q := obj(blocks[len(blocks)-1]["question"])
	if r.status != http.StatusOK || q["questionType"] != "multiple_choice" || q["section"] != "verbal" || q["prompt"] != prompt ||
		q["passage"] != nil || fmt.Sprint(strs(q["answer"])) != "[B]" || len(list(obj(q["explanation"])["options"])) != 4 {
		t.Fatalf("reading check: %d %v", r.status, q)
	}
}
