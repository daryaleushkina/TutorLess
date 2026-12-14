package recalls

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgerrcode"

	"github.com/daryaleushkina/greprepapp/server/internal/pgerr"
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
	ctx := t.Context()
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
	unknown := set[0]
	unknown.ID, unknown.Exam = "nope-x", "nope"
	if _, err := Import(ctx, pool, "nope", []Recall{unknown}); err == nil || !strings.Contains(err.Error(), "unknown exam") {
		t.Fatalf("unknown exam must fail: %v", err)
	}
}

// Экзамены с вложенными id (gre и gre-plus) не задевают строки друг друга, даже при одинаковом id записи.
func TestImportKeepsOtherExams(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := t.Context()
	if _, err := pool.Exec(ctx, `INSERT INTO exams (id) VALUES ('gre-plus');
		INSERT INTO exam_sections (exam_id, section, position) VALUES ('gre-plus', 'verbal', 0)`); err != nil {
		t.Fatal(err)
	}
	plus := fixture(t)[0]
	plus.ID, plus.Exam, plus.TopicRu = "gre-plus-1", "gre-plus", "Чужой экзамен"
	if _, err := Import(ctx, pool, "gre-plus", []Recall{plus}); err != nil {
		t.Fatal(err)
	}
	same := fixture(t)[0]
	same.ID = "gre-plus-1"
	res, err := Import(ctx, pool, "gre", []Recall{same})
	if err != nil || res != (Result{Changed: 1}) {
		t.Fatalf("gre import: %+v %v", res, err)
	}
	var topics string
	if err := pool.QueryRow(ctx, `SELECT string_agg(exam_id || '=' || coalesce(topic_ru, ''), ',' ORDER BY exam_id) FROM exam_recalls WHERE id = 'gre-plus-1'`).Scan(&topics); err != nil {
		t.Fatal(err)
	}
	if topics != "gre=Тестовое задание,gre-plus=Чужой экзамен" {
		t.Fatalf("rows: %s", topics)
	}
}

// Два импорта одного экзамена разом: итог — один из файлов целиком, а не их объединение.
func TestImportConcurrent(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := t.Context()
	set := fixture(t)
	for range 10 {
		errs := make(chan error, 2)
		for _, r := range []Recall{set[0], set[1]} {
			go func() {
				_, err := Import(ctx, pool, "gre", []Recall{r})
				errs <- err
			}()
		}
		for range 2 {
			if err := <-errs; err != nil {
				t.Fatal(err)
			}
		}
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM exam_recalls`).Scan(&n); err != nil || n != 1 {
			t.Fatalf("after two concurrent full imports: %d rows %v", n, err)
		}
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
		"key in other case":    func(r map[string]any) { r["Id"] = r["id"]; delete(r, "id") },
		"source key in caps":   func(r map[string]any) { r["sources"] = []any{map[string]string{"URL": "https://e.test"}} },
		"sources not objects":  func(r map[string]any) { r["sources"] = []string{"https://e.test"} },
		"nul in body":          func(r map[string]any) { r["body"] = map[string]any{"text_en": "a\x00b"} },
		"nul in body key":      func(r map[string]any) { r["body"] = map[string]any{"a\x00": []any{"b"}} },
	}
	for name, change := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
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
	for name, input := range map[string]string{
		"empty": "[]", "not array": `{"id":"gre-x"}`, "trailing": string(raw) + "[]", "duplicate": string(data),
		"extra bracket": string(raw) + "]", "extra brace": string(raw) + "\n}", "not objects": `["gre-x"]`,
	} {
		if _, err := ReadJSON(strings.NewReader(input), "gre"); err == nil {
			t.Fatalf("%s must be rejected", name)
		}
	}
	if _, err := ReadJSON(strings.NewReader(string(raw)+"\n\n"), "gre"); err != nil {
		t.Fatalf("trailing whitespace is fine: %v", err)
	}
	// Предел считается по компактному JSON: отступы сборщика не мешают.
	var padded []map[string]any
	if err := json.Unmarshal(raw, &padded); err != nil {
		t.Fatal(err)
	}
	padded[0]["body"] = map[string]string{"text_en": strings.Repeat("z", maxBodyBytes-100)}
	pretty, err := json.MarshalIndent(padded, "", strings.Repeat(" ", 200))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ReadJSON(bytes.NewReader(pretty), "gre"); err != nil {
		t.Fatalf("indented body under the limit: %v", err)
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
	ctx := t.Context()
	insert := `INSERT INTO exam_recalls (id, exam_id, section, task_type, origin, completeness, body, reports, sources)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`
	ok := []any{"gre-x", "gre", "verbal", "text_completion", "reported", "full", `{}`, 1, `[{"url":"https://e.test"}]`}
	for name, c := range map[string]struct {
		at    int
		value any
		code  string
	}{
		"id of another exam": {0, "toefl-x", pgerrcode.CheckViolation},
		"section of another": {2, "writing", pgerrcode.ForeignKeyViolation},
		"origin":             {4, "rumour", pgerrcode.CheckViolation},
		"completeness":       {5, "most", pgerrcode.CheckViolation},
		"body array":         {6, `[]`, pgerrcode.CheckViolation},
		"reports":            {7, 0, pgerrcode.CheckViolation},
		"sources empty":      {8, `[]`, pgerrcode.CheckViolation},
		"sources object":     {8, `{}`, pgerrcode.CheckViolation},
	} {
		args := append([]any{}, ok...)
		args[c.at] = c.value
		_, err := pool.Exec(ctx, insert, args...)
		if pgerr.Code(err) != c.code {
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

// Адрес источника — не длиннее maxSourceURLSize байт: ровно предел проходит, на байт больше — нет.
func TestSourceURLLimit(t *testing.T) {
	t.Parallel()
	raw, err := os.ReadFile("testdata/recalls.json")
	if err != nil {
		t.Fatal(err)
	}
	read := func(size int) error {
		var set []map[string]any
		if err := json.Unmarshal(raw, &set); err != nil {
			t.Fatal(err)
		}
		prefix := "https://e.test/"
		set[0]["sources"] = []any{map[string]string{"url": prefix + strings.Repeat("a", size-len(prefix))}}
		data, err := json.Marshal(set)
		if err != nil {
			t.Fatal(err)
		}
		_, err = ReadJSON(bytes.NewReader(data), "gre")
		return err
	}
	if err := read(maxSourceURLSize); err != nil {
		t.Fatalf("url of exactly %d bytes: %v", maxSourceURLSize, err)
	}
	if err := read(maxSourceURLSize + 1); err == nil {
		t.Fatalf("url of %d bytes accepted", maxSourceURLSize+1)
	}
}
