package questionset

import (
	"context"
	"encoding/json"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// testdata/set.json — малый набор всех видов материалов: текст, рисунок, ввод числа и формула в разборе.
func fixture(t *testing.T) []byte {
	t.Helper()
	data, err := os.ReadFile("testdata/set.json")
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func parsed(t *testing.T) Set {
	t.Helper()
	s, err := Parse(fixture(t))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestParse(t *testing.T) {
	t.Parallel()
	s := parsed(t)
	if len(s.Topics) != 4 || len(s.Passages) != 1 || len(s.Figures) != 1 || len(s.Questions) != 4 {
		t.Fatalf("fixture: %d topics, %d passages, %d figures, %d questions", len(s.Topics), len(s.Passages), len(s.Figures), len(s.Questions))
	}
}

// Каждая поломка файла — отказ разбора целиком, а не пропуск одного задания.
func TestParseRejects(t *testing.T) {
	t.Parallel()
	mutate := func(change func(set map[string]any, q func(int) map[string]any)) []byte {
		t.Helper()
		var set map[string]any
		if err := json.Unmarshal(fixture(t), &set); err != nil {
			t.Fatal(err)
		}
		question := func(i int) map[string]any {
			item, ok := set["questions"].([]any)[i].(map[string]any)
			if !ok {
				t.Fatalf("question %d is not an object", i)
			}
			return item
		}
		change(set, question)
		data, err := json.Marshal(set)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	first := func(set map[string]any, key string) map[string]any {
		item, ok := set[key].([]any)[0].(map[string]any)
		if !ok {
			t.Fatalf("%s[0] is not an object", key)
		}
		return item
	}
	appendFirst := func(set map[string]any, key string) {
		set[key] = append(set[key].([]any), first(set, key))
	}
	type reject struct {
		data []byte
		want string // часть ошибки: отказ должен быть по своей причине, а не по соседней
	}
	cases := map[string]reject{
		"not JSON":       {[]byte(`{"topics":`), "decode question set"},
		"trailing data":  {append(fixture(t), []byte(`{}`)...), "trailing data"},
		"unknown field":  {mutate(func(set map[string]any, _ func(int) map[string]any) { set["extra"] = 1 }), `unknown field "extra"`},
		"unknown nested": {mutate(func(_ map[string]any, q func(int) map[string]any) { q(0)["status"] = "approved" }), `unknown field "status"`},
		"no questions":   {mutate(func(set map[string]any, _ func(int) map[string]any) { set["questions"] = []any{} }), "no questions"},
		"question without id": {mutate(func(_ map[string]any, q func(int) map[string]any) {
			delete(q(0), "id")
		}), "question without id"},
		"duplicate question": {mutate(func(_ map[string]any, q func(int) map[string]any) { q(1)["id"] = q(0)["id"] }), "duplicate question"},
		"duplicate topic":    {mutate(func(set map[string]any, _ func(int) map[string]any) { appendFirst(set, "topics") }), "duplicate topic"},
		"duplicate passage":  {mutate(func(set map[string]any, _ func(int) map[string]any) { appendFirst(set, "passages") }), "duplicate passage"},
		"duplicate figure":   {mutate(func(set map[string]any, _ func(int) map[string]any) { appendFirst(set, "figures") }), "duplicate figure"},
		"invalid passage": {mutate(func(set map[string]any, _ func(int) map[string]any) {
			first(set, "passages")["paragraphs"] = []any{}
		}), "passage id or paragraphs"},
		"invalid figure": {mutate(func(set map[string]any, _ func(int) map[string]any) {
			first(set, "figures")["kind"] = "pie"
		}), "figure metadata"},
		"unknown topic":        {mutate(func(_ map[string]any, q func(int) map[string]any) { q(0)["topic"] = "missing" }), "is not in the section"},
		"type outside section": {mutate(func(_ map[string]any, q func(int) map[string]any) { q(0)["topic"] = "fixture-numeric-values" }), "is not in the section"},
		"unknown difficulty":   {mutate(func(_ map[string]any, q func(int) map[string]any) { q(0)["difficulty"] = "brutal" }), "difficulty"},
		"unknown passage":      {mutate(func(_ map[string]any, q func(int) map[string]any) { q(1)["passageId"] = "missing" }), "unknown passage"},
		"unknown figure":       {mutate(func(_ map[string]any, q func(int) map[string]any) { q(2)["figureId"] = "missing" }), "unknown figure"},
		"inline material": {mutate(func(set map[string]any, q func(int) map[string]any) {
			body, _ := q(1)["body"].(map[string]any)
			body["passage"] = first(set, "passages")
		}), "shared ids"},
		"material outside section": {mutate(func(_ map[string]any, q func(int) map[string]any) {
			q(3)["passageId"] = "fixture-library-hours"
		}), "do not fit"},
		"invalid question body": {mutate(func(_ map[string]any, q func(int) map[string]any) { q(0)["answer"] = []any{"Z"} }), "invalid question"},
		"broken formula": {mutate(func(_ map[string]any, q func(int) map[string]any) {
			explanation, _ := q(3)["explanation"].(map[string]any)
			solution, _ := explanation["solution"].(map[string]any)
			solution["en"] = `Each piece is \(\frac{14}{\) meters long.`
		}), "invalid formula"},
	}
	for name, c := range cases {
		if _, err := Parse(c.data); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v, want an error with %q", name, err, c.want)
		}
	}
}

func read(t *testing.T, pool *pgxpool.Pool, query string) string {
	t.Helper()
	var value string
	if err := pool.QueryRow(context.Background(), query).Scan(&value); err != nil {
		t.Fatal(err)
	}
	return value
}

// statuses — статусы заданий в порядке id: «draft,draft,…».
func statuses(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	return read(t, pool, `SELECT coalesce(string_agg(status, ',' ORDER BY id), '') FROM questions`)
}

func TestApply(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := context.Background()
	s := parsed(t)
	apply := func(set Set, status string, want int64) {
		t.Helper()
		changed, err := Apply(ctx, pool, set, status)
		if err != nil {
			t.Fatal(err)
		}
		if changed != want {
			t.Fatalf("%s: changed %d, want %d", status, changed, want)
		}
	}

	// Бой: пакет ложится черновиками, конструктор их не видит.
	apply(s, "draft", 4)
	if got := statuses(t, pool); got != "draft,draft,draft,draft" {
		t.Fatalf("draft import: %s", got)
	}
	if got := read(t, pool, `SELECT count(*)::text FROM topics`); got != "4" {
		t.Fatalf("topics: %s", got)
	}
	// Точный повтор не трогает ни содержимое, ни метки времени.
	const state = `SELECT jsonb_agg(to_jsonb(q) ORDER BY id)::text FROM questions q`
	before := read(t, pool, state)
	apply(s, "draft", 0)
	if read(t, pool, state) != before {
		t.Fatal("repeat changed questions")
	}
	// approved поднимает черновики.
	apply(s, "approved", 4)
	if got := statuses(t, pool); got != "approved,approved,approved,approved" {
		t.Fatalf("approved import: %s", got)
	}

	// Одно задание снято, у снятого и у одобренного поправлено содержимое. Повтор черновиками обновляет
	// содержимое; снятое остаётся снятым, неизменённые одобренные — одобренными, а одобренное с новым
	// содержимым возвращается в черновики: Даша одобряла прежний текст, новый к людям без её проверки
	// не идёт (AGENTS.md, «Контент заданий»).
	if _, err := pool.Exec(ctx, `UPDATE questions SET status = 'retired' WHERE id = $1`, s.Questions[0].ID); err != nil {
		t.Fatal(err)
	}
	edited := s
	edited.Questions = slices.Clone(s.Questions)
	edited.Questions[0].Difficulty = "hard"
	edited.Questions[1].Explanation.Solution.En += " Edited."
	apply(edited, "draft", 2)
	if got := statuses(t, pool); got != "retired,draft,approved,approved" {
		t.Fatalf("draft over approved and retired: %s", got)
	}
	if got := read(t, pool, `SELECT difficulty || '|' || (explanation->'solution'->>'en') FROM questions ORDER BY id LIMIT 1`); got != "hard|"+s.Questions[0].Explanation.Solution.En {
		t.Fatalf("retired content not updated: %s", got)
	}
	if got := read(t, pool, `SELECT explanation->'solution'->>'en' FROM questions ORDER BY id OFFSET 1 LIMIT 1`); !strings.HasSuffix(got, " Edited.") {
		t.Fatalf("approved content not updated: %s", got)
	}
	// Повторное одобрение поднимает только поправленное, снятое не возвращается.
	apply(edited, "approved", 1)
	if got := statuses(t, pool); got != "retired,approved,approved,approved" {
		t.Fatalf("approved import revived retired: %s", got)
	}
	// Стенд: правка, загруженная сразу одобренной, одобренной и остаётся.
	edited.Questions[2].Explanation.Solution.Ru += " Правка."
	apply(edited, "approved", 1)
	if got := statuses(t, pool); got != "retired,approved,approved,approved" {
		t.Fatalf("approved edit on stage: %s", got)
	}
}

// Общий текст Reading и данные рисунка — тоже то, что видит человек: их правка возвращает одобренные задания
// на этом материале в черновики так же, как правка самого задания. Задания без него не трогаются.
func TestApplyMaterials(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := context.Background()
	apply := func(set Set, status string, want int64) {
		t.Helper()
		changed, err := Apply(ctx, pool, set, status)
		if err != nil {
			t.Fatal(err)
		}
		if changed != want {
			t.Fatalf("%s: changed %d, want %d", status, changed, want)
		}
	}
	apply(parsed(t), "approved", 4)

	text := parsed(t)
	text.Passages[0].Paragraphs[0].Sentences[0].Text += " Edited."
	apply(text, "draft", 1)
	if got := statuses(t, pool); got != "approved,draft,approved,approved" {
		t.Fatalf("draft import of an edited passage: %s", got)
	}
	if got := read(t, pool, `SELECT body->'paragraphs'->0->'sentences'->0->>'text' FROM question_passages`); !strings.HasSuffix(got, " Edited.") {
		t.Fatalf("passage not updated: %s", got)
	}
	apply(text, "draft", 0)
	apply(text, "approved", 1)

	// Стенд: правка рисунка, загруженная одобренной, статусы не меняет; бой: черновиком — снимает с показа.
	figure := parsed(t)
	figure.Passages = text.Passages
	figure.Figures[0].Series[0].Values[0]++
	apply(figure, "approved", 0)
	if got := statuses(t, pool); got != "approved,approved,approved,approved" {
		t.Fatalf("approved import of an edited figure: %s", got)
	}
	figure.Figures[0].Series[0].Values[0]++
	apply(figure, "draft", 1)
	if got := statuses(t, pool); got != "approved,approved,draft,approved" {
		t.Fatalf("draft import of an edited figure: %s", got)
	}
}

// Overwrite — путь seed-dev: каждое задание набора снова approved, даже снятое Retire.
func TestOverwriteAndRetire(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := context.Background()
	s := parsed(t)
	if err := Overwrite(ctx, pool, s, "approved"); err != nil {
		t.Fatal(err)
	}
	for i, want := range []int64{4, 0} {
		n, err := Retire(ctx, pool, s)
		if err != nil {
			t.Fatal(err)
		}
		if n != want {
			t.Fatalf("retire %d: %d, want %d", i, n, want)
		}
	}
	if got := statuses(t, pool); got != "retired,retired,retired,retired" {
		t.Fatalf("retire: %s", got)
	}
	if got := read(t, pool, `SELECT count(*)::text FROM topics`); got != "4" {
		t.Fatalf("retire removed topics: %s", got)
	}
	if changed, err := Apply(ctx, pool, s, "approved"); err != nil || changed != 0 {
		t.Fatalf("import over retired: %d %v", changed, err)
	}
	if err := Overwrite(ctx, pool, s, "approved"); err != nil {
		t.Fatal(err)
	}
	if got := statuses(t, pool); got != "approved,approved,approved,approved" {
		t.Fatalf("overwrite: %s", got)
	}
}

// Любая ошибка — проверки или записи на любом шаге — оставляет базу как была.
func TestWriteRejects(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := context.Background()
	s := parsed(t)
	const counts = `SELECT concat_ws('/', (SELECT count(*) FROM topics), (SELECT count(*) FROM question_passages),
		(SELECT count(*) FROM question_figures), (SELECT count(*) FROM questions))`
	empty := read(t, pool, counts)
	for _, status := range []string{"retired", "", "Approved"} {
		if _, err := Apply(ctx, pool, s, status); err == nil {
			t.Errorf("apply status %q accepted", status)
		}
		if err := Overwrite(ctx, pool, s, status); err == nil {
			t.Errorf("overwrite status %q accepted", status)
		}
	}
	broken := s
	broken.Questions = slices.Clone(s.Questions)
	broken.Questions[3].Explanation.Solution.En = `\(\frac{14}{\)`
	if _, err := Apply(ctx, pool, broken, "draft"); err == nil {
		t.Error("broken formula accepted")
	}

	exec := func(sql string) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	exec(`CREATE FUNCTION fail_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture failure'; END $$`)
	// Сбой на последнем задании — после того как всё остальное уже записано в той же транзакции.
	last := s.Questions[len(s.Questions)-1].ID.String()
	for table, when := range map[string]string{
		"topics": "true", "question_passages": "true", "question_figures": "true",
		"questions": "NEW.id = '" + last + "'",
	} {
		exec(`CREATE TRIGGER fail_write BEFORE INSERT ON ` + table + ` FOR EACH ROW WHEN (` + when + `) EXECUTE FUNCTION fail_write()`)
		if _, err := Apply(ctx, pool, s, "draft"); err == nil || !strings.Contains(err.Error(), "fixture failure") {
			t.Errorf("%s: apply: %v", table, err)
		}
		if err := Overwrite(ctx, pool, s, "approved"); err == nil || !strings.Contains(err.Error(), "fixture failure") {
			t.Errorf("%s: overwrite: %v", table, err)
		}
		exec(`DROP TRIGGER fail_write ON ` + table)
	}
	if got := read(t, pool, counts); got != empty {
		t.Fatalf("failed writes left rows: %s, want %s", got, empty)
	}

	if err := Overwrite(ctx, pool, s, "approved"); err != nil {
		t.Fatal(err)
	}
	exec(`CREATE TRIGGER fail_write BEFORE UPDATE ON questions FOR EACH ROW EXECUTE FUNCTION fail_write()`)
	if _, err := Retire(ctx, pool, s); err == nil {
		t.Fatal("retire ignored a write failure")
	}
	if got := statuses(t, pool); got != "approved,approved,approved,approved" {
		t.Fatalf("failed retire changed statuses: %s", got)
	}
}
