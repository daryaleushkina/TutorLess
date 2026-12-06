package recalls

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

func fixture(t *testing.T) []Recall {
	t.Helper()
	f, err := os.Open("testdata/recalls.json")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	set, err := ReadJSON(f, "gre")
	if err != nil {
		t.Fatal(err)
	}
	return set
}

func TestImport(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := context.Background()
	set := fixture(t)
	read := func(query string) string {
		t.Helper()
		var value string
		if err := pool.QueryRow(ctx, query).Scan(&value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	const state = `SELECT jsonb_agg(to_jsonb(exam_recalls) ORDER BY id)::text FROM exam_recalls`

	res, err := Import(ctx, pool, "gre", set)
	if err != nil || res != (Result{Changed: 3}) {
		t.Fatalf("first import: %+v %v", res, err)
	}
	// Пометка «кажется, было на экзамене» — только у воспоминаний; пустые поля — NULL, даты и источники целы.
	got := read(`SELECT jsonb_agg(jsonb_build_object('id', id, 'seen', seen_on_exam, 'topic', topic_ru, 'answer', answer_source,
		'note', note, 'dates', exam_dates, 'sources', sources) ORDER BY id)::text FROM exam_recalls`)
	for _, want := range []string{
		`"id": "gre-qc-fixture-2", "note": null, "seen": true, "dates": [], "topic": null, "answer": null`,
		`"id": "gre-rc-fixture-3", "note": null, "seen": false`,
		`"dates": ["2024-03-02", "2024-03-09"]`,
		`{"url": "https://example.test/post/2"}`,
		`"note": "Утро и вечер.\nДаты экзаменов: 02.03, 09.03"`,
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("stored rows %s\nmissing %s", got, want)
		}
	}

	// Точный повтор ничего не меняет, даже метки времени.
	before := read(state)
	res, err = Import(ctx, pool, "gre", set)
	if err != nil || res != (Result{}) {
		t.Fatalf("repeat: %+v %v", res, err)
	}
	if read(state) != before {
		t.Fatal("repeat changed rows")
	}

	// Новый сбор: одно задание поменялось, одного больше нет — оно удаляется; набор другого экзамена цел.
	if _, err := pool.Exec(ctx, `INSERT INTO exam_recalls (id, exam_id, section, task_type, origin, completeness, body, reports, sources)
		VALUES ('toefl-email-fixture', 'toefl', 'writing', 'email', 'reported', 'topic', '{}', 1, '[{"url":"https://example.test/t"}]')`); err != nil {
		t.Fatal(err)
	}
	next := []Recall{set[0], set[1]}
	next[1].Reports = 2
	next[1].ExamDates = []string{"2024-05-04"}
	res, err = Import(ctx, pool, "gre", next)
	if err != nil || res != (Result{Changed: 1, Deleted: 1}) {
		t.Fatalf("refresh: %+v %v", res, err)
	}
	if n := read(`SELECT count(*)::text FROM exam_recalls`); n != "3" {
		t.Fatalf("rows after refresh: %s", n)
	}

	// Ошибка в середине набора откатывает всё: ни изменений, ни удалений.
	before = read(state)
	broken := []Recall{set[2], set[0]}
	broken[1].Section = "essay-nope"
	if _, err := Import(ctx, pool, "gre", broken); err == nil {
		t.Fatal("unknown section must fail")
	}
	if read(state) != before {
		t.Fatal("failed import left changes")
	}
	if _, err := Import(ctx, pool, "nope", []Recall{{ID: "nope-x"}}); err == nil {
		t.Fatal("unknown exam must fail")
	}
}

func TestReadJSONRejects(t *testing.T) {
	t.Parallel()
	raw, err := os.ReadFile("testdata/recalls.json")
	if err != nil {
		t.Fatal(err)
	}
	var base []map[string]any
	if err := json.Unmarshal(raw, &base); err != nil {
		t.Fatal(err)
	}
	cases := map[string]func(r map[string]any){
		"id of another exam": func(r map[string]any) { r["id"] = "toefl-x" },
		"id uppercase":       func(r map[string]any) { r["id"] = "gre-X" },
		"exam differs":       func(r map[string]any) { r["exam"] = "toefl" },
		"origin":             func(r map[string]any) { r["origin"] = "rumour" },
		"completeness":       func(r map[string]any) { r["completeness"] = "most" },
		"task type":          func(r map[string]any) { r["task_type"] = "Text Completion" },
		"section":            func(r map[string]any) { r["section"] = "" },
		"body not object":    func(r map[string]any) { r["body"] = []string{"x"} },
		"body null":          func(r map[string]any) { r["body"] = nil },
		"body too big":       func(r map[string]any) { r["body"] = map[string]string{"text_en": strings.Repeat("z", maxBodyBytes)} },
		"bad date":           func(r map[string]any) { r["exam_dates"] = []string{"2024-02-30"} },
		"unsorted dates":     func(r map[string]any) { r["exam_dates"] = []string{"2024-03-09", "2024-03-02"} },
		"repeated date":      func(r map[string]any) { r["exam_dates"] = []string{"2024-03-02", "2024-03-02"} },
		"reports zero":       func(r map[string]any) { r["reports"] = 0 },
		"no sources":         func(r map[string]any) { r["sources"] = []any{} },
		"relative url":       func(r map[string]any) { r["sources"] = []any{map[string]string{"url": "/post/1"}} },
		"other scheme":       func(r map[string]any) { r["sources"] = []any{map[string]string{"url": "javascript:alert(1)"}} },
		"bad region": func(r map[string]any) {
			r["sources"] = []any{map[string]string{"url": "https://e.test", "region": "China!"}}
		},
		"bad posted": func(r map[string]any) {
			r["sources"] = []any{map[string]string{"url": "https://e.test", "posted": "03.03.2024"}}
		},
		"topic padded":         func(r map[string]any) { r["topic_ru"] = " тема" },
		"topic control":        func(r map[string]any) { r["topic_ru"] = "тема\nещё" },
		"topic long":           func(r map[string]any) { r["topic_ru"] = strings.Repeat("ж", 301) },
		"note control":         func(r map[string]any) { r["note"] = "a\x00b" },
		"unknown field":        func(r map[string]any) { r["status"] = "approved" },
		"unknown source field": func(r map[string]any) { r["sources"] = []any{map[string]string{"url": "https://e.test", "x": "y"}} },
	}
	for name, change := range cases {
		t.Run(name, func(t *testing.T) {
			var set []map[string]any
			if err := json.Unmarshal(raw, &set); err != nil {
				t.Fatal(err)
			}
			change(set[1])
			data, err := json.Marshal(set)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := ReadJSON(bytes.NewReader(data), "gre"); err == nil {
				t.Fatalf("%s must be rejected", name)
			}
		})
	}
	data, _ := json.Marshal(append(slices.Clone(base), base[0]))
	for name, input := range map[string]string{"empty": "[]", "not array": `{"id":"gre-x"}`, "trailing": string(raw) + "[]", "duplicate": string(data)} {
		if _, err := ReadJSON(strings.NewReader(input), "gre"); err == nil {
			t.Fatalf("%s must be rejected", name)
		}
	}
	if _, err := ReadJSON(strings.NewReader(string(raw)), "toefl"); err == nil {
		t.Fatal("file of another exam must be rejected")
	}
	if _, err := ReadJSON(errReader{}, "gre"); err == nil {
		t.Fatal("read error must be returned")
	}
}

type errReader struct{}

func (errReader) Read([]byte) (int, error) { return 0, errors.New("disk") }

// Ограничения таблицы держат то же, что проверяет Go: запись в обход импорта не пройдёт.
func TestTableConstraints(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := context.Background()
	insert := `INSERT INTO exam_recalls (id, exam_id, section, task_type, origin, completeness, body, reports, sources)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`
	ok := []any{"gre-x", "gre", "verbal", "text_completion", "reported", "full", `{}`, 1, `[{"url":"https://e.test"}]`}
	for name, c := range map[string]struct {
		at    int
		value any
		code  string
	}{
		"id of another exam": {0, "toefl-x", "23514"},
		"section of another": {2, "writing", "23503"},
		"origin":             {4, "rumour", "23514"},
		"completeness":       {5, "most", "23514"},
		"body array":         {6, `[]`, "23514"},
		"reports":            {7, 0, "23514"},
		"sources empty":      {8, `[]`, "23514"},
		"sources object":     {8, `{}`, "23514"},
	} {
		args := append([]any{}, ok...)
		args[c.at] = c.value
		_, err := pool.Exec(ctx, insert, args...)
		var pg *pgconn.PgError
		if !errors.As(err, &pg) || pg.Code != c.code {
			t.Fatalf("%s: want %s, got %v", name, c.code, err)
		}
	}
	if _, err := pool.Exec(ctx, insert, ok...); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE exam_recalls SET seen_on_exam = false`); err == nil {
		t.Fatal("seen_on_exam must follow origin")
	}
}
