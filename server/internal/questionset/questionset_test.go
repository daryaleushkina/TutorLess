package questionset

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/content"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/dblock"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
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
		// Веб проверяет format: uuid по RFC 9562 — такое задание сломало бы весь ответ с ним (s3 п. 3).
		"question id of no RFC 9562 version": {mutate(func(_ map[string]any, q func(int) map[string]any) {
			q(0)["id"] = "00000000-0000-0000-0000-000000000042"
		}), "is not an RFC 9562 UUID"},
		"question id of the NCS variant": {mutate(func(_ map[string]any, q func(int) map[string]any) {
			q(0)["id"] = "7e000000-0000-4000-0000-000000000001"
		}), "is not an RFC 9562 UUID"},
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
		"topic without title": {mutate(func(set map[string]any, _ func(int) map[string]any) {
			first(set, "topics")["title"] = map[string]any{"ru": "", "en": "Contrast"}
		}), "both titles are required"},
		"topic without id": {mutate(func(set map[string]any, _ func(int) map[string]any) {
			first(set, "topics")["id"] = ""
		}), "both titles are required"},
		"topic in unknown section": {mutate(func(set map[string]any, _ func(int) map[string]any) {
			first(set, "topics")["section"] = "essay"
		}), `section "essay"`},
		// Задание идёт через training.Validate: одного отказа хватает, правила (включая формулы) проверяет training.
		"invalid question body": {mutate(func(_ map[string]any, q func(int) map[string]any) { q(0)["answer"] = []any{"Z"} }), "invalid question"},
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
	if err := pool.QueryRow(t.Context(), query).Scan(&value); err != nil {
		t.Fatal(err)
	}
	return value
}

// statuses — статусы заданий в порядке id: «draft,draft,…».
func statuses(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	return read(t, pool, `SELECT coalesce(string_agg(status, ',' ORDER BY id), '') FROM questions`)
}

// snapshot — всё, что пишет импорт: после отказа оно обязано совпасть с прежним до байта.
func snapshot(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	return read(t, pool, `SELECT concat_ws('|',
		(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY id), '[]') FROM topics x),
		(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY id), '[]') FROM question_passages x),
		(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY id), '[]') FROM question_figures x),
		(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY id), '[]') FROM questions x))`)
}

// importerTest — Apply на базе теста: удачный импорт с ожидаемым числом изменений и отказ по своей причине,
// после которого база та же, что до него.
type importerTest struct {
	t    *testing.T
	pool *pgxpool.Pool
}

func newImport(t *testing.T) importerTest {
	t.Helper()
	return importerTest{t: t, pool: testdb.New(t)}
}

func (it importerTest) apply(set Set, status content.Status, want int64) Result {
	it.t.Helper()
	res, err := Apply(context.Background(), it.pool, set, status)
	if err != nil {
		it.t.Fatal(err)
	}
	if res.Changed != want {
		it.t.Fatalf("%s: changed %d, want %d", status, res.Changed, want)
	}
	return res
}

func (it importerTest) refused(set Set, status content.Status, want string) {
	it.t.Helper()
	before := snapshot(it.t, it.pool)
	_, err := Apply(context.Background(), it.pool, set, status)
	if err == nil || !strings.Contains(err.Error(), want) {
		it.t.Fatalf("%s import: %v, want a refusal with %q", status, err, want)
	}
	if snapshot(it.t, it.pool) != before {
		it.t.Fatalf("refused %s import changed the database", status)
	}
}

func (it importerTest) exec(sql string, args ...any) {
	it.t.Helper()
	if _, err := it.pool.Exec(context.Background(), sql, args...); err != nil {
		it.t.Fatal(err)
	}
}

// Бой — черновиком: новое ложится черновиком, черновики правятся, а видимое людям не меняется — правка
// одобренного или снятого задания отклоняет весь пакет. Стенд — approved: правка проходит, статус остаётся.
func TestApply(t *testing.T) {
	t.Parallel()
	it := newImport(t)
	it.apply(parsed(t), "draft", 4)
	if got := statuses(t, it.pool); got != "draft,draft,draft,draft" {
		t.Fatalf("draft import: %s", got)
	}
	if got := read(t, it.pool, `SELECT count(*)::text FROM topics`); got != "4" {
		t.Fatalf("topics: %s", got)
	}
	// Точный повтор не трогает ни содержимое, ни метки времени.
	before := snapshot(t, it.pool)
	it.apply(parsed(t), "draft", 0)
	if snapshot(t, it.pool) != before {
		t.Fatal("repeat changed the database")
	}
	// Черновик правится черновым импортом.
	draft := parsed(t)
	draft.Questions[0].Difficulty = "hard"
	it.apply(draft, "draft", 1)
	if got := read(t, it.pool, `SELECT difficulty || '|' || status FROM questions ORDER BY id LIMIT 1`); got != "hard|draft" {
		t.Fatalf("draft edit: %s", got)
	}
	it.apply(parsed(t), "draft", 1)
	it.apply(parsed(t), "approved", 4)
	if got := statuses(t, it.pool); got != "approved,approved,approved,approved" {
		t.Fatalf("approved import: %s", got)
	}
	s := parsed(t)
	it.exec(`UPDATE questions SET status = 'retired' WHERE id = $1`, s.Questions[0].ID)
	// Точный повтор одобренного и снятого черновиком — не ошибка и не изменение.
	it.apply(parsed(t), "draft", 0)

	approved := parsed(t)
	approved.Questions[1].Explanation.Solution.En += " Edited."
	it.refused(approved, "draft", "question "+s.Questions[1].ID.String()+" is approved and its content changed")
	retired := parsed(t)
	retired.Questions[0].Difficulty = "hard"
	it.refused(retired, "draft", "question "+s.Questions[0].ID.String()+" is retired and its content changed")

	// Стенд (и бой после проверки на стенде): правка проходит, approved и retired не меняются.
	both := parsed(t)
	both.Questions[0].Difficulty = "hard"
	both.Questions[1].Explanation.Solution.En += " Edited."
	it.apply(both, "approved", 2)
	if got := statuses(t, it.pool); got != "retired,approved,approved,approved" {
		t.Fatalf("approved import over approved and retired: %s", got)
	}
	if got := read(t, it.pool, `SELECT string_agg(difficulty || '|' || (explanation->'solution'->>'en'), ';' ORDER BY id) FROM questions WHERE id IN ('a1000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000002')`); got != "hard|"+s.Questions[0].Explanation.Solution.En+";"+string(s.Questions[1].Difficulty)+"|"+s.Questions[1].Explanation.Solution.En+" Edited." {
		t.Fatalf("approved import content: %s", got)
	}

	// Новое задание рядом с одобренными ложится черновиком, одобренные не трогаются.
	extra := both
	added := both.Questions[3]
	added.ID = uuid.MustParse("a1000000-0000-4000-8000-000000000005")
	extra.Questions = append(slices.Clone(both.Questions), added)
	it.apply(extra, "draft", 1)
	if got := statuses(t, it.pool); got != "retired,approved,approved,approved,draft" {
		t.Fatalf("new question next to approved: %s", got)
	}
}

// Общий текст Reading и данные рисунка — тоже то, что видит человек: черновой импорт меняет их только под
// черновиками, одобренный — только вместе со всеми видимыми заданиями на них.
func TestApplyMaterials(t *testing.T) {
	t.Parallel()
	it := newImport(t)
	s := parsed(t)
	passageQuestion, figureQuestion := s.Questions[1].ID.String(), s.Questions[2].ID.String()
	editPassage := func(set Set) Set {
		set.Passages[0].Paragraphs[0].Sentences[0].Text += " Edited."
		return set
	}
	editFigure := func(set Set) Set {
		set.Figures[0].Series[0].Values[0]++
		return set
	}

	// Счётчики тем и материалов: правка общего текста меняет задания на нём, хотя сами задания те же.
	if res := it.apply(parsed(t), "draft", 4); res.Topics != 4 || res.Materials != 2 {
		t.Fatalf("first import: %+v, want 4 topics and 2 materials", res)
	}
	// Под черновиком текст правится и черновым импортом.
	if res := it.apply(editPassage(parsed(t)), "draft", 0); res.Topics != 0 || res.Materials != 1 {
		t.Fatalf("edited passage: %+v, want only 1 material", res)
	}
	if got := read(t, it.pool, `SELECT body->'paragraphs'->0->'sentences'->0->>'text' FROM question_passages`); !strings.HasSuffix(got, " Edited.") {
		t.Fatalf("passage under a draft not updated: %s", got)
	}
	// Новый материал — вставка, даже если ни одно задание пакета его не использует.
	withExtra := parsed(t)
	spare := parsed(t).Passages[0]
	spare.ID = "fixture-spare"
	withExtra.Passages = append(withExtra.Passages, spare)
	if res := it.apply(withExtra, "draft", 0); res.Materials != 2 {
		t.Fatalf("spare passage and the passage back: %+v, want 2 materials", res)
	}
	if got := read(t, it.pool, `SELECT string_agg(id, ',' ORDER BY id) FROM question_passages`); got != "fixture-library-hours,fixture-spare" {
		t.Fatalf("passages: %s", got)
	}
	it.apply(parsed(t), "approved", 4)

	// Бой: черновой импорт не меняет текст и рисунок под одобренным заданием.
	it.refused(editPassage(parsed(t)), "draft", "passage fixture-library-hours changed, but approved question "+passageQuestion+" uses it")
	it.refused(editFigure(parsed(t)), "draft", "figure fixture-daily-orders changed, but approved question "+figureQuestion+" uses it")

	// Стенд: правка материала без видимого задания на нём — отказ: с новым текстом его никто не проверял.
	without := editPassage(parsed(t))
	without.Questions = slices.Delete(without.Questions, 1, 2)
	it.refused(without, "approved", "approved question "+passageQuestion+" on it is not in this pack")
	// Снятое до выдачи задание не видит никто, и импорт его не вернёт: текст под ним правится и без него в
	// пакете, и черновиком — так исправленный текст ложится вместе с новой версией задания.
	it.exec(`UPDATE questions SET status = 'retired' WHERE id = $1`, passageQuestion)
	if res := it.apply(without, "draft", 0); res.Materials != 1 {
		t.Fatalf("passage under a retired question: %+v", res)
	}
	if got := read(t, it.pool, `SELECT body->'paragraphs'->0->'sentences'->0->>'text' FROM question_passages WHERE id = 'fixture-library-hours'`); !strings.HasSuffix(got, " Edited.") {
		t.Fatalf("passage under a retired question not updated: %s", got)
	}
	if res := it.apply(without, "approved", 0); res.Materials != 0 || res.Topics != 0 {
		t.Fatalf("repeat: %+v", res)
	}

	// Стенд: правка вместе с заданием проходит, статусы те же.
	it.apply(editFigure(parsed(t)), "approved", 0)
	if got := statuses(t, it.pool); got != "approved,retired,approved,approved" {
		t.Fatalf("approved import of an edited figure: %s", got)
	}
	if got := read(t, it.pool, `SELECT body->'series'->0->'values'->>0 FROM question_figures`); got != strconv.FormatFloat(s.Figures[0].Series[0].Values[0]+1, 'f', -1, 64) {
		t.Fatalf("figure not updated: %s", got)
	}
}

// Тема с видимыми заданиями — тоже видимое: черновой импорт её не переименовывает и не передвигает, а
// оставляет как в базе и сообщает об этом (старый пакет со старым названием должен ложиться черновиком);
// раздел и экзамен темы не меняет никакой импорт. Неиспользуемая тема в пакете допустима.
func TestApplyTopics(t *testing.T) {
	t.Parallel()
	it := newImport(t)
	pack := func() Set {
		set := parsed(t)
		set.Topics = append(set.Topics, Topic{ID: "fixture-spare", Exam: "gre", Section: "verbal", Title: training.Text{Ru: "Запасная", En: "Spare"}, Position: 99})
		return set
	}
	if res := it.apply(pack(), "draft", 4); res.Topics != 5 {
		t.Fatalf("unused topic not counted: %+v", res)
	}
	if got := read(t, it.pool, `SELECT count(*)::text FROM topics`); got != "5" {
		t.Fatalf("unused topic not inserted: %s", got)
	}
	// Тема только с черновиками переименовывается и черновым импортом.
	renamed := pack()
	renamed.Topics[0].Title.Ru += " (черновик)"
	if res := it.apply(renamed, "draft", 0); res.Topics != 1 || res.Materials != 0 {
		t.Fatalf("renamed draft topic: %+v", res)
	}
	if got := read(t, it.pool, `SELECT title_ru FROM topics WHERE id = 'fixture-contrast-signals'`); got != renamed.Topics[0].Title.Ru {
		t.Fatalf("draft topic not renamed: %s", got)
	}
	it.apply(pack(), "approved", 4)

	live := pack()
	live.Topics[0].Title.En += " edited"
	moved := pack()
	moved.Topics[0].Position++
	topics := `SELECT jsonb_agg(to_jsonb(x) ORDER BY id)::text FROM topics x`
	for _, set := range []Set{live, moved} {
		before := read(t, it.pool, topics)
		res, err := Apply(t.Context(), it.pool, set, "draft")
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(res.KeptTopics, []string{"fixture-contrast-signals"}) || res.Changed != 0 || res.Topics != 0 {
			t.Fatalf("draft import of a renamed live topic: %+v", res)
		}
		if read(t, it.pool, topics) != before {
			t.Fatal("draft import changed a live topic")
		}
	}
	// Тема без видимых заданий — можно и черновиком.
	spare := pack()
	spare.Topics[4].Title.En = "Spare topic"
	it.apply(spare, "draft", 0)

	section := pack()
	section.Topics[4].Section = "quant"
	it.refused(section, "draft", "topic fixture-spare is in gre verbal, the pack puts it in gre quant")
	it.refused(section, "approved", "a topic never changes its section")
	exam := pack()
	exam.Topics[4].Exam = "toefl"
	it.refused(exam, "approved", "the pack puts it in toefl verbal")
	// Раздел и у видимой темы — отказ, а не «оставить как было».
	liveSection := pack()
	liveSection.Topics[0].Section = "quant"
	liveSection.Questions = liveSection.Questions[2:]
	it.refused(liveSection, "draft", "topic fixture-contrast-signals is in gre verbal")

	// Стенд переименовывает видимую тему.
	it.apply(live, "approved", 0)
	if got := read(t, it.pool, `SELECT title_en FROM topics WHERE id = 'fixture-contrast-signals'`); got != live.Topics[0].Title.En {
		t.Fatalf("approved import did not rename: %s", got)
	}
}

// По ключу задания из тренировок уже проверены ответы (и ещё придут офлайн-ответы), а прошлые тренировки
// показывают его текст. Никакой импорт его и его материалы не меняет; исправление — новым
// заданием с новым id, старое снимается.
func TestApplyUsedInTrainings(t *testing.T) {
	t.Parallel()
	it := newImport(t)
	ctx := t.Context()
	s := parsed(t)
	it.apply(parsed(t), "approved", 4)
	q := db.New(it.pool)
	u, err := q.CreateUser(ctx, db.CreateUserParams{Name: "Fixture", Role: "user", Locale: "ru"})
	if err != nil {
		t.Fatal(err)
	}
	tr, err := q.CreateTraining(ctx, db.CreateTrainingParams{
		UserID: u.ID, Mode: "practice", Section: "verbal", QuestionTypes: []string{"select_in_passage"},
		Request: []byte(`{}`), StartedAt: time.Now(), ExamID: "gre",
	})
	if err != nil {
		t.Fatal(err)
	}
	used, onFigure := s.Questions[1].ID, s.Questions[2].ID
	if err := q.CreateTrainingItems(ctx, db.CreateTrainingItemsParams{TrainingID: tr.ID, QuestionIds: []uuid.UUID{used, onFigure}}); err != nil {
		t.Fatal(err)
	}

	edited := parsed(t)
	edited.Questions[1].Explanation.Solution.En += " Edited."
	for _, status := range []content.Status{content.Draft, content.Approved} {
		it.refused(edited, status, "question "+used.String()+" is already shown to people (trainings or mock attempts): give the corrected version a new id")
	}
	passage := parsed(t)
	passage.Passages[0].Paragraphs[0].Sentences[0].Text += " Edited."
	figure := parsed(t)
	figure.Figures[0].Series[0].Values[0]++
	for _, status := range []content.Status{content.Draft, content.Approved} {
		it.refused(passage, status, "passage fixture-library-hours changed, but question "+used.String()+" on it is already shown to people (trainings or mock attempts)")
		it.refused(figure, status, "figure fixture-daily-orders changed, but question "+onFigure.String()+" on it is already shown to people (trainings or mock attempts)")
	}
	// Точный повтор — не ошибка.
	it.apply(parsed(t), "draft", 0)
	it.apply(parsed(t), "approved", 0)

	// Исправление — новым id; старое уходит RetireByID, прошлые тренировки видят прежний текст.
	fixed := parsed(t)
	next := fixed.Questions[1]
	next.ID = uuid.MustParse("a1000000-0000-4000-8000-000000000012")
	next.Explanation.Solution.En += " Edited."
	fixed.Questions = append(fixed.Questions, next)
	it.apply(fixed, "approved", 1)
	if n, err := RetireByID(ctx, it.pool, []uuid.UUID{used}); err != nil || n != 1 {
		t.Fatalf("retire the old version: %d %v", n, err)
	}
	if got := statuses(t, it.pool); got != "approved,retired,approved,approved,approved" {
		t.Fatalf("after the new version: %s", got)
	}
	// Снятое, но выданное задание держит свой текст: прошлые тренировки показывают его.
	it.refused(passage, "approved", "passage fixture-library-hours changed, but question "+used.String()+" on it is already shown to people (trainings or mock attempts)")
}

// У ввода числа ключ — numericAnswer, поле answer в файле можно не писать: в базе это пустой массив.
func TestApplyWithoutAnswerField(t *testing.T) {
	t.Parallel()
	it := newImport(t)
	var raw map[string]any
	if err := json.Unmarshal(fixture(t), &raw); err != nil {
		t.Fatal(err)
	}
	numeric, ok := raw["questions"].([]any)[3].(map[string]any)
	if !ok || numeric["type"] != "numeric_entry" {
		t.Fatalf("fixture question 4 is not numeric entry: %v", numeric["type"])
	}
	delete(numeric, "answer")
	data, err := json.Marshal(raw)
	if err != nil {
		t.Fatal(err)
	}
	s, err := Parse(data)
	if err != nil {
		t.Fatal(err)
	}
	it.apply(s, "draft", 4)
	if err := Overwrite(t.Context(), it.pool, s, "approved"); err != nil {
		t.Fatal(err)
	}
	if got := read(t, it.pool, `SELECT cardinality(answer)::text FROM questions WHERE question_type = 'numeric_entry'`); got != "0" {
		t.Fatalf("numeric entry answer: %s", got)
	}
}

// waitForWaiters опрашивает pg_locks, пока в базе теста не наберётся n сеансов, ждущих блокировку вида locktype
// («advisory» — блокировка содержимого; пусто — любую). Каналы mustWait — тех, кто обязан стоять в очереди:
// вернувшийся раньше значит, что блокировки нет.
func (it importerTest) waitForWaiters(ctx context.Context, locktype string, n int, mustWait map[string]chan error) {
	it.t.Helper()
	for waiting := 0; waiting < n; {
		for name, done := range mustWait {
			select {
			case err := <-done:
				it.t.Fatalf("%s did not wait: %v", name, err)
			default:
			}
		}
		err := it.pool.QueryRow(ctx, `SELECT count(DISTINCT l.pid)::integer FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
			WHERE NOT l.granted AND a.datname = current_database() AND ($1 = '' OR l.locktype = $1)`, locktype).Scan(&waiting)
		if err != nil {
			it.t.Fatal(err)
		}
	}
}

// pick — начало транзакции StartTraining: разделяемая блокировка содержимого и подбор заданий.
func pick(ctx context.Context, q *db.Queries, user uuid.UUID) ([]uuid.UUID, error) {
	if err := dblock.Share(ctx, q, dblock.QuestionContent, ""); err != nil {
		return nil, err
	}
	ids, err := q.PickQuestions(ctx, db.PickQuestionsParams{
		ExamID: "gre", Section: "verbal", QuestionTypes: []string{"select_in_passage"}, TopicIds: []string{},
		WithPassage: true, WithFigure: true, MaxCount: 10, UserID: user,
	})
	if err != nil {
		return nil, fmt.Errorf("pick questions: %w", err)
	}
	return ids, nil
}

// finishTraining — остаток транзакции StartTraining после подбора: тренировка, её строки и условия заданий.
func finishTraining(ctx context.Context, q *db.Queries, user uuid.UUID, ids []uuid.UUID) ([]db.ListTrainingItemsRow, error) {
	tr, err := q.CreateTraining(ctx, db.CreateTrainingParams{
		UserID: user, Mode: "practice", Section: "verbal", QuestionTypes: []string{"select_in_passage"},
		Request: []byte(`{}`), StartedAt: time.Now(), ExamID: "gre",
	})
	if err != nil {
		return nil, fmt.Errorf("create training: %w", err)
	}
	if err := q.CreateTrainingItems(ctx, db.CreateTrainingItemsParams{TrainingID: tr.ID, QuestionIds: ids}); err != nil {
		return nil, fmt.Errorf("create training items: %w", err)
	}
	rows, err := q.ListTrainingItems(ctx, tr.ID)
	if err != nil {
		return nil, fmt.Errorf("list training items: %w", err)
	}
	return rows, nil
}

func (it importerTest) user(ctx context.Context) uuid.UUID {
	it.t.Helper()
	u, err := db.New(it.pool).CreateUser(ctx, db.CreateUserParams{Name: "Fixture", Role: "user", Locale: "ru"})
	if err != nil {
		it.t.Fatal(err)
	}
	return u.ID
}

// Тренировка взяла разделяемую блокировку и подобрала задание, но ещё не записала свои строки: импорт ждёт её
// и после коммита видит задание использованным, а не меняет ключ под уже выданным условием. Обратное — старт
// тренировки ждёт начатый импорт — проверяет service.TestStartTrainingWaitsForImport на настоящем StartTraining.
func TestApplyWaitsForTrainingStart(t *testing.T) {
	t.Parallel()
	it := newImport(t)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	s := parsed(t)
	it.apply(parsed(t), "approved", 4)
	user := it.user(ctx)
	before := snapshot(t, it.pool)

	tx, err := it.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		// После Commit откат — пустая операция; нужен, только если тест упал раньше.
		_ = tx.Rollback(context.WithoutCancel(ctx))
	}()
	ids, err := pick(ctx, db.New(tx), user)
	if err != nil {
		t.Fatal(err)
	}
	if len(ids) != 1 || ids[0] != s.Questions[1].ID {
		t.Fatalf("picked %v", ids)
	}

	edited := parsed(t)
	edited.Questions[1].Explanation.Solution.En += " Edited."
	done := make(chan error, 1)
	go func() {
		_, err := Apply(ctx, it.pool, edited, "approved")
		done <- err
	}()
	it.waitForWaiters(ctx, "advisory", 1, map[string]chan error{"import": done})
	if _, err := finishTraining(ctx, db.New(tx), user, ids); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	err = <-done
	if err == nil || !strings.Contains(err.Error(), "question "+ids[0].String()+" is already shown to people") {
		t.Fatalf("import after the training committed: %v", err)
	}
	if snapshot(t, it.pool) != before {
		t.Fatal("refused import changed the database")
	}
}

// Два импорта одного нового задания идут по очереди: строки, которую можно было бы заблокировать, ещё нет,
// поэтому без общей блокировки оба прошли бы проверки, и черновой переписал бы одобренное. Второй ждёт первый
// и после его коммита видит задание одобренным.
func TestConcurrentImports(t *testing.T) {
	t.Parallel()
	it := newImport(t)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	it.apply(parsed(t), "approved", 4)
	withNew := func(text string) Set {
		set := parsed(t)
		added := set.Questions[3]
		added.ID = uuid.MustParse("a1000000-0000-4000-8000-000000000020")
		added.Explanation.Solution.En += text
		set.Questions = append(set.Questions, added)
		return set
	}

	// Держим тему, чтобы импорт A остановился посередине: блокировку содержимого он уже взял, тему ещё не
	// записал.
	holder, err := it.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		// После Commit откат — пустая операция; нужен, только если тест упал раньше.
		_ = holder.Rollback(context.WithoutCancel(ctx))
	}()
	first := withNew(" First.")
	if _, err := holder.Exec(ctx, `SELECT id FROM topics WHERE id = $1 FOR SHARE`, first.Topics[0].ID); err != nil {
		t.Fatal(err)
	}
	first.Topics[0].Title.En += " edited"
	a := make(chan error, 1)
	go func() {
		_, err := Apply(ctx, it.pool, first, "approved")
		a <- err
	}()
	it.waitForWaiters(ctx, "", 1, map[string]chan error{"import A": a})
	b := make(chan error, 1)
	go func() {
		_, err := Apply(ctx, it.pool, withNew(" Second."), "draft")
		b <- err
	}()
	it.waitForWaiters(ctx, "advisory", 1, map[string]chan error{"import A": a, "import B": b})
	if err := holder.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-a; err != nil {
		t.Fatal(err)
	}
	afterA := snapshot(t, it.pool)
	err = <-b
	if err == nil || !strings.Contains(err.Error(), "question a1000000-0000-4000-8000-000000000020 is approved and its content changed") {
		t.Fatalf("import B after A: %v", err)
	}
	if snapshot(t, it.pool) != afterA {
		t.Fatal("refused import B changed the database")
	}
}

// theoryWithCheck — строка статьи теории темы topic с одной мини-проверкой id: в обход импорта теории, как её
// оставил бы импорт теории до пакета с таким заданием.
func theoryWithCheck(topic, id, status string) (string, []any) {
	return `INSERT INTO theory_articles (topic_id, content, minutes, status) VALUES ($1, jsonb_build_object('sections',
		jsonb_build_array(jsonb_build_object('blocks', jsonb_build_array(jsonb_build_object('kind', 'check',
		'question', jsonb_build_object('id', $2::text)))))), 2, $3)`, []any{topic, id, status}
}

// id задания не совпадает с id мини-проверки теории (обзор 07.12.2026): по id клиент держит ответ на проверку, а
// жалоба идёт по id задания. Импорт теории сверяет проверки с заданиями (theory.checkIDs), импорт пакета — задания с
// проверками статей любого статуса; совпадение — отказ всего пакета.
func TestApplyRejectsTheoryCheckIDs(t *testing.T) {
	t.Parallel()
	it := newImport(t)
	it.apply(parsed(t), "approved", 4)
	s := parsed(t)
	const check = "a1000000-0000-4000-8000-000000000030"
	query, args := theoryWithCheck(s.Topics[0].ID, check, "retired")
	it.exec(query, args...)
	withCheck := parsed(t)
	added := withCheck.Questions[3]
	added.ID = uuid.MustParse(check)
	withCheck.Questions = append(withCheck.Questions, added)
	for _, status := range []content.Status{content.Draft, content.Approved} {
		it.refused(withCheck, status, "question "+check+" has the id of a check in the theory of "+s.Topics[0].ID)
	}
	// Без совпадений пакет проходит как обычно.
	it.apply(parsed(t), "approved", 0)
}

// Импорт теории и импорт пакета сверяют id друг с другом под одной блокировкой импорта теории: иначе статья с
// проверкой X и пакет с заданием X, идущие одновременно, не увидели бы друг друга и оба записались бы. Здесь статья
// с проверкой X ещё не закоммичена; пакет с заданием X ждёт её и после коммита отказывает.
func TestApplyWaitsForTheoryImport(t *testing.T) {
	t.Parallel()
	it := newImport(t)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	it.apply(parsed(t), "approved", 4)
	s := parsed(t)
	const check = "a1000000-0000-4000-8000-000000000031"

	theory, err := it.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		// После Commit откат — пустая операция; нужен, только если тест упал раньше.
		_ = theory.Rollback(context.WithoutCancel(ctx))
	}()
	if err := dblock.Lock(ctx, db.New(theory), dblock.TheoryImport, ""); err != nil {
		t.Fatal(err)
	}
	query, args := theoryWithCheck(s.Topics[0].ID, check, "approved")
	if _, err := theory.Exec(ctx, query, args...); err != nil {
		t.Fatal(err)
	}

	withCheck := parsed(t)
	added := withCheck.Questions[3]
	added.ID = uuid.MustParse(check)
	withCheck.Questions = append(withCheck.Questions, added)
	before := snapshot(t, it.pool)
	done := make(chan error, 1)
	go func() {
		_, err := Apply(ctx, it.pool, withCheck, "approved")
		done <- err
	}()
	it.waitForWaiters(ctx, "advisory", 1, map[string]chan error{"import": done})
	if err := theory.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	err = <-done
	if err == nil || !strings.Contains(err.Error(), "question "+check+" has the id of a check in the theory of "+s.Topics[0].ID) {
		t.Fatalf("import after the theory committed: %v", err)
	}
	if snapshot(t, it.pool) != before {
		t.Fatal("refused import changed the database")
	}
}

func TestRetireByID(t *testing.T) {
	t.Parallel()
	it := newImport(t)
	ctx := t.Context()
	s := parsed(t)
	it.apply(s, "approved", 4)
	for _, want := range []int64{2, 0} {
		n, err := RetireByID(ctx, it.pool, []uuid.UUID{s.Questions[0].ID, s.Questions[1].ID})
		if err != nil || n != want {
			t.Fatalf("retire: %d %v, want %d", n, err, want)
		}
	}
	if got := statuses(t, it.pool); got != "retired,retired,approved,approved" {
		t.Fatalf("retire: %s", got)
	}
	unknown := uuid.MustParse("a1000000-0000-4000-8000-0000000000ff")
	before := snapshot(t, it.pool)
	if _, err := RetireByID(ctx, it.pool, []uuid.UUID{s.Questions[2].ID, unknown}); err == nil || !strings.Contains(err.Error(), unknown.String()) {
		t.Fatalf("unknown id: %v", err)
	}
	if _, err := RetireByID(ctx, it.pool, nil); err == nil {
		t.Fatal("empty retire accepted")
	}
	if snapshot(t, it.pool) != before {
		t.Fatal("refused retire changed the database")
	}
}

func TestSharedIDs(t *testing.T) {
	t.Parallel()
	s := parsed(t)
	if got := SharedIDs(s, s); len(got) != 6 {
		t.Fatalf("a set shares every passage, figure and question id with itself: %v", got)
	}
	// Темы не сравниваются, а id текста, совпавший с id рисунка или темы, — не пересечение.
	other := Set{Topics: s.Topics, Questions: s.Questions[3:], Figures: []training.Figure{{ID: s.Passages[0].ID}}}
	want := []string{"question a1000000-0000-4000-8000-000000000004"}
	if got := SharedIDs(s, other); !slices.Equal(got, want) {
		t.Fatalf("shared: %v, want %v", got, want)
	}
}

// Раздел и экзамен общей темы: пакет на чистом стенде мог бы объявить тему с id набора разработки в другом
// разделе, а следующий seed-dev перенёс бы её обратно (находка обзора 07.12.2026).
func TestMovedTopics(t *testing.T) {
	t.Parallel()
	s := parsed(t)
	if got := MovedTopics(s, s); len(got) != 0 {
		t.Fatalf("a set moves no topic against itself: %v", got)
	}
	other := parsed(t)
	other.Topics[0].Section = "quant"
	other.Topics[2].Exam = "toefl"
	other.Topics[3].Title.En = "Renamed"
	other.Topics = append(other.Topics[:1], other.Topics[2:]...)
	want := []string{"fixture-contrast-signals: gre verbal / gre quant", "fixture-numeric-values: gre quant / toefl quant"}
	if got := MovedTopics(s, other); !slices.Equal(got, want) {
		t.Fatalf("moved: %v, want %v", got, want)
	}
}

// seed-dev тоже не переносит тему в другой раздел: импортированная тема пакета с тем же id остаётся, где была,
// а seed-dev отказывает без следа — иначе задания пакета выпали бы из конструктора, а прошлые тренировки
// показали бы их под чужим разделом.
func TestOverwriteKeepsTopicSection(t *testing.T) {
	t.Parallel()
	it := newImport(t)
	it.apply(parsed(t), "approved", 4)
	dev := parsed(t)
	dev.Topics[0].Section = "quant"
	dev.Questions = dev.Questions[1:]
	before := snapshot(t, it.pool)
	err := Overwrite(t.Context(), it.pool, dev, "approved")
	if err == nil || !strings.Contains(err.Error(), "topic fixture-contrast-signals is in gre verbal, the set puts it in gre quant: a topic never changes its section") {
		t.Fatalf("overwrite moved a topic: %v", err)
	}
	if snapshot(t, it.pool) != before {
		t.Fatal("refused overwrite changed the database")
	}
	dev.Topics[0].Exam = "toefl"
	dev.Topics[0].Section = "verbal"
	if err := Overwrite(t.Context(), it.pool, dev, "approved"); err == nil || !strings.Contains(err.Error(), "the set puts it in toefl verbal") {
		t.Fatalf("overwrite changed a topic's exam: %v", err)
	}
	// Название и место seed-dev по-прежнему переписывает.
	same := parsed(t)
	same.Topics[0].Title.En = "Renamed by the seed"
	if err := Overwrite(t.Context(), it.pool, same, "approved"); err != nil {
		t.Fatal(err)
	}
	if got := read(t, it.pool, `SELECT title_en FROM topics WHERE id = 'fixture-contrast-signals'`); got != same.Topics[0].Title.En {
		t.Fatalf("overwrite did not rename: %s", got)
	}
}

// Overwrite — путь seed-dev: каждое задание набора снова approved, даже снятое Retire.
func TestOverwriteAndRetire(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := t.Context()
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
	if res, err := Apply(ctx, pool, s, "approved"); err != nil || res.Changed != 0 {
		t.Fatalf("import over retired: %+v %v", res, err)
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
	ctx := t.Context()
	s := parsed(t)
	const counts = `SELECT concat_ws('/', (SELECT count(*) FROM topics), (SELECT count(*) FROM question_passages),
		(SELECT count(*) FROM question_figures), (SELECT count(*) FROM questions))`
	empty := read(t, pool, counts)
	for _, status := range []content.Status{content.Retired, "", "Approved"} {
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
	// Сбой на правке уже записанных строк — тоже без следа.
	edited := parsed(t)
	edited.Topics[0].Title.En += " edited"
	edited.Passages[0].Paragraphs[0].Sentences[0].Text += " Edited."
	edited.Figures[0].Series[0].Values[0]++
	edited.Questions[3].Explanation.Solution.En += " Edited."
	before := snapshot(t, pool)
	for _, table := range []string{"topics", "question_passages", "question_figures", "questions"} {
		exec(`CREATE TRIGGER fail_write BEFORE UPDATE ON ` + table + ` FOR EACH ROW EXECUTE FUNCTION fail_write()`)
		if _, err := Apply(ctx, pool, edited, "approved"); err == nil || !strings.Contains(err.Error(), "fixture failure") {
			t.Errorf("%s update: %v", table, err)
		}
		exec(`DROP TRIGGER fail_write ON ` + table)
	}
	if snapshot(t, pool) != before {
		t.Fatal("failed updates changed the database")
	}
	exec(`CREATE TRIGGER fail_write BEFORE UPDATE ON questions FOR EACH ROW EXECUTE FUNCTION fail_write()`)
	if _, err := Retire(ctx, pool, s); err == nil {
		t.Fatal("retire ignored a write failure")
	}
	if got := statuses(t, pool); got != "approved,approved,approved,approved" {
		t.Fatalf("failed retire changed statuses: %s", got)
	}
}

// Набор разработки — только задания тренировок: UpsertQuestion места не пишет, и задание пробника легло бы
// тренировочным и попало в подбор.
func TestOverwriteIsForTrainingsOnly(t *testing.T) {
	t.Parallel()
	_, err := ApplyTx(t.Context(), nil, Set{}, Options{Status: content.Approved, Usage: content.UsageMock, Overwrite: true})
	if err == nil || !strings.Contains(err.Error(), "training development set") {
		t.Fatalf("overwrite of mock questions: %v", err)
	}
}
