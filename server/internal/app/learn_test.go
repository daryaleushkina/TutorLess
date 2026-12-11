package app

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/devseed"
	"github.com/daryaleushkina/greprepapp/server/internal/wordlearn"
)

// seedWords — 30 слов GRE с карточками из набора разработки (как seed-dev).
func (e *env) seedWords(t *testing.T) {
	t.Helper()
	cards, err := devseed.LoadWords()
	if err != nil {
		t.Fatal(err)
	}
	if err := devseed.ApplyWords(t.Context(), e.pool, cards); err != nil {
		t.Fatal(err)
	}
}

// testClock — часы сервера, которые тест двигает: сроки FSRS и время ответов проверяются на точных моментах.
type testClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *testClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *testClock) set(t time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = t
}

func (e *env) wordID(t *testing.T, lemma string) string {
	t.Helper()
	var id string
	if err := e.pool.QueryRow(t.Context(), `SELECT id::text FROM words WHERE exam_id = 'gre' AND lemma = $1`, lemma).Scan(&id); err != nil {
		t.Fatalf("word %s: %v", lemma, err)
	}
	return id
}

func (e *env) startWords(t *testing.T, token string) map[string]any {
	t.Helper()
	r := e.do(t, call{method: "POST", path: "/api/words/sessions", bearer: token, body: map[string]any{"exam": "gre"}})
	if r.status != http.StatusCreated {
		t.Fatalf("start words: %d %s", r.status, r.raw)
	}
	return r.body
}

func objects(t *testing.T, v any) []map[string]any {
	t.Helper()
	raw, _ := v.([]any)
	out := make([]map[string]any, 0, len(raw))
	for _, x := range raw {
		m, ok := x.(map[string]any)
		if !ok {
			t.Fatalf("not an object: %v", x)
		}
		out = append(out, m)
	}
	return out
}

func lemmas(t *testing.T, session map[string]any) []string {
	t.Helper()
	var out []string
	for _, w := range objects(t, session["words"]) {
		out = append(out, w["lemma"].(string))
	}
	return out
}

func wordAnswer(position, attempt int, value string, at time.Time) map[string]any {
	return map[string]any{"position": position, "attempt": attempt, "value": value, "answeredAt": at.UTC().Format(time.RFC3339Nano)}
}

// rightAnswer — верный ответ на шаг по его же ключу, как его собрал бы клиент.
func rightAnswer(t *testing.T, step map[string]any) string {
	t.Helper()
	switch step["kind"] {
	case "choose_translation", "choose_definition", "fill_sentence", "choose_synonym":
		return strs(step["options"])[num(step["answerIndex"])]
	case "assemble_letters", "write_meaning", "translate_to_en", "translate_to_ru":
		return strs(step["accepted"])[0]
	case "assemble_phrase":
		tiles := strs(step["tiles"])
		var parts []string
		for _, i := range step["tileOrder"].([]any) {
			parts = append(parts, tiles[num(i)])
		}
		return strings.Join(parts, " ")
	}
	t.Fatalf("no answer for step %v", step)
	return ""
}

// wrongAnswer — ответ из этого же шага, но неверный.
func wrongAnswer(t *testing.T, step map[string]any) string {
	t.Helper()
	switch step["kind"] {
	case "choose_translation", "choose_definition", "fill_sentence", "choose_synonym":
		return strs(step["options"])[(num(step["answerIndex"])+1)%4]
	case "assemble_letters":
		return strings.Join(strs(step["letters"]), "")
	case "write_meaning", "translate_to_en", "translate_to_ru":
		return "qqqqqqqq"
	case "assemble_phrase":
		tiles := strs(step["tiles"])
		var parts []string
		for _, i := range slices.Backward(step["tileOrder"].([]any)) {
			parts = append(parts, tiles[num(i)])
		}
		return strings.Join(parts, " ")
	}
	t.Fatalf("no answer for step %v", step)
	return ""
}

func (e *env) submitWords(t *testing.T, token, id string, answers ...map[string]any) resp {
	t.Helper()
	return e.do(t, call{method: "POST", path: "/api/words/sessions/" + id + "/answers", bearer: token, body: map[string]any{"answers": answers}})
}

func (e *env) finishWords(t *testing.T, token, id string, at time.Time) resp {
	t.Helper()
	return e.do(t, call{method: "POST", path: "/api/words/sessions/" + id + "/finish", bearer: token, body: map[string]any{"finishedAt": at.UTC().Format(time.RFC3339Nano)}})
}

func (e *env) wordsToday(t *testing.T, token string) (due, fresh, queued int) {
	t.Helper()
	r := e.do(t, call{method: "GET", path: "/api/words/today?exam=gre", bearer: token})
	if r.status != http.StatusOK {
		t.Fatalf("today: %d %s", r.status, r.raw)
	}
	return num(r.body["due"]), num(r.body["newAvailable"]), num(r.body["queued"])
}

type memoryRow struct {
	state             string
	reps, lapses      int
	stability         float64
	due, lastReview   time.Time
	queued, introduce *time.Time
}

func (e *env) memory(t *testing.T, user, lemma string) memoryRow {
	t.Helper()
	var m memoryRow
	var stability *float64
	var due, last *time.Time
	// Срок — местный день (date), без времени суток (ревью s2b п. 22).
	err := e.pool.QueryRow(t.Context(), `SELECT uw.state, uw.reps, uw.lapses, uw.stability, uw.due_on::timestamp AT TIME ZONE 'UTC', uw.last_review_at, uw.queued_at, uw.introduced_at
		FROM user_words uw JOIN words w ON w.id = uw.word_id WHERE uw.user_id = $1 AND w.lemma = $2`, user, lemma).
		Scan(&m.state, &m.reps, &m.lapses, &stability, &due, &last, &m.queued, &m.introduce)
	if err != nil {
		t.Fatalf("memory of %s: %v", lemma, err)
	}
	if stability != nil {
		m.stability, m.due, m.lastReview = *stability, *due, *last
	}
	return m
}

// stepsOf — шаги занятия по словам (в порядке занятия).
func stepsOf(t *testing.T, session map[string]any) map[string][]map[string]any {
	t.Helper()
	words := map[string]string{}
	for _, w := range objects(t, session["words"]) {
		words[w["id"].(string)] = w["lemma"].(string)
	}
	out := map[string][]map[string]any{}
	for i, s := range objects(t, session["steps"]) {
		if num(s["position"]) != i {
			t.Fatalf("step %d has position %v", i, s["position"])
		}
		lemma := words[s["wordId"].(string)]
		out[lemma] = append(out[lemma], s)
	}
	return out
}

func TestLearnWordsFlow(t *testing.T) {
	t.Parallel()
	start := time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)
	clock := &testClock{t: start}
	e := newEnvWithClock(t, nil, clock.now)
	e.seedWords(t)
	token, user := e.devSignIn(t, "learner", "")

	if due, fresh, queued := e.wordsToday(t, token); due != 0 || fresh != 30 || queued != 0 {
		t.Fatalf("today before: %d %d %d", due, fresh, queued)
	}
	// «Учить» на карточке: слово 29-го рейтинга встаёт первым; повтор не сдвигает время добавления.
	dichotomy := e.wordID(t, "dichotomy")
	learn := func() {
		t.Helper()
		if r := e.do(t, call{method: "POST", path: "/api/words/" + dichotomy + "/learn?exam=gre", bearer: token}); r.status != http.StatusNoContent {
			t.Fatalf("learn: %d %s", r.status, r.raw)
		}
	}
	learn()
	queuedAt := *e.memory(t, user, "dichotomy").queued
	clock.set(start.Add(time.Minute))
	learn()
	if got := *e.memory(t, user, "dichotomy").queued; !got.Equal(queuedAt) {
		t.Fatalf("repeated learn moved queued_at: %v -> %v", queuedAt, got)
	}
	if _, _, queued := e.wordsToday(t, token); queued != 1 {
		t.Fatalf("queued = %d", queued)
	}
	card := e.do(t, call{method: "GET", path: "/api/words/" + dichotomy + "?exam=gre", bearer: token})
	other := e.do(t, call{method: "GET", path: "/api/words/" + e.wordID(t, "zeal") + "?exam=gre", bearer: token})
	if card.body["inStudy"] != true || other.body["inStudy"] != false {
		t.Fatalf("inStudy: %s / %s", card.raw, other.raw)
	}

	session := e.startWords(t, token)
	id := session["id"].(string)
	if got := lemmas(t, session); !slices.Equal(got, []string{"dichotomy", "laconic", "ephemeral", "obdurate", "prodigal"}) {
		t.Fatalf("first session words: %v", got)
	}
	if session["exam"] != "gre" || session["finishedAt"] != nil || len(objects(t, session["answers"])) != 0 {
		t.Fatalf("new session: %s", session)
	}
	for _, w := range objects(t, session["words"]) {
		if w["isNew"] != true || len(objects(t, w["senses"])) == 0 {
			t.Fatalf("word %v", w)
		}
	}
	steps := stepsOf(t, session)
	for lemma, ss := range steps {
		var kinds []string
		for _, s := range ss {
			kinds = append(kinds, s["kind"].(string))
		}
		if len(kinds) != 5 || kinds[0] != "intro" || kinds[2] != "assemble_letters" || kinds[3] != "write_meaning" {
			t.Fatalf("%s kinds %v", lemma, kinds)
		}
	}
	all := objects(t, session["steps"])
	for i := 1; i < len(all); i++ {
		if all[i]["wordId"] == all[i-1]["wordId"] {
			t.Fatalf("steps %d and %d of one word", i-1, i)
		}
	}
	// Слово уже в изучении, но ещё без оценки: новых по-прежнему 30.
	if _, fresh, _ := e.wordsToday(t, token); fresh != 30 {
		t.Fatalf("new before finish = %d", fresh)
	}

	at := start.Add(2 * time.Minute)
	tick := func() time.Time { at = at.Add(10 * time.Second); return at }
	var answers []map[string]any
	answer := func(s map[string]any, attempt int, value string, hinted bool) {
		a := wordAnswer(num(s["position"]), attempt, value, tick())
		if hinted {
			a["hinted"] = true
		}
		answers = append(answers, a)
	}
	// dichotomy — всё верно с первой попытки.
	for _, s := range steps["dichotomy"][1:] {
		answer(s, 1, rightAnswer(t, s), false)
	}
	// laconic — первое задание с ошибкой, вторая попытка верна.
	for i, s := range steps["laconic"][1:] {
		if i == 0 {
			answer(s, 1, wrongAnswer(t, s), false)
			answer(s, 2, rightAnswer(t, s), false)
		} else {
			answer(s, 1, rightAnswer(t, s), false)
		}
	}
	// ephemeral — «почти верно» в написании.
	for _, s := range steps["ephemeral"][1:] {
		if s["kind"] == "write_meaning" {
			answer(s, 1, "ephemerl", false)
			answer(s, 2, "Ephemeral", false)
		} else {
			answer(s, 1, rightAnswer(t, s), false)
		}
	}
	// obdurate — верно, но написание с подсказкой.
	for _, s := range steps["obdurate"][1:] {
		answer(s, 1, rightAnswer(t, s), s["kind"] == "write_meaning")
	}
	// prodigal — только первое задание.
	answer(steps["prodigal"][1], 1, rightAnswer(t, steps["prodigal"][1]), false)
	clock.set(at.Add(time.Minute))
	if r := e.submitWords(t, token, id, answers...); r.status != http.StatusNoContent {
		t.Fatalf("answers: %d %s", r.status, r.raw)
	}
	// Повтор очереди безопасен: те же попытки, не новые.
	if r := e.submitWords(t, token, id, answers...); r.status != http.StatusNoContent {
		t.Fatalf("repeat answers: %d %s", r.status, r.raw)
	}
	got := e.do(t, call{method: "GET", path: "/api/words/sessions/" + id, bearer: token})
	stored := objects(t, got.body["answers"])
	if got.status != http.StatusOK || len(stored) != len(answers) {
		t.Fatalf("stored answers: %d of %d: %s", len(stored), len(answers), got.raw)
	}
	verdicts := map[string]int{}
	for _, a := range stored {
		verdicts[a["verdict"].(string)]++
	}
	if verdicts["almost"] != 1 || verdicts["wrong"] != 1 || verdicts["correct"] != len(answers)-2 {
		t.Fatalf("verdicts %v", verdicts)
	}

	end := at.Add(30 * time.Second)
	clock.set(end.Add(time.Minute))
	summary := e.finishWords(t, token, id, end)
	if summary.status != http.StatusOK {
		t.Fatalf("finish: %d %s", summary.status, summary.raw)
	}
	results := map[string]string{}
	for _, w := range objects(t, summary.body["words"]) {
		results[w["lemma"].(string)] = w["result"].(string)
		if w["translation"] == "" {
			t.Fatalf("summary word without translation: %v", w)
		}
	}
	want := map[string]string{"dichotomy": "learned", "laconic": "again", "ephemeral": "again", "obdurate": "again", "prodigal": "unfinished"}
	if fmt.Sprint(results) != fmt.Sprint(want) || num(summary.body["newCount"]) != 4 || num(summary.body["reviewedCount"]) != 0 {
		t.Fatalf("summary: %s", summary.raw)
	}
	// Время — промежутки между ответами (по 10 секунд) и первый от старта занятия (минута 10 секунд).
	if d := num(summary.body["durationSeconds"]); d != 60+10*len(answers) {
		t.Fatalf("duration %d, want %d", d, 60+10*len(answers))
	}
	again := e.finishWords(t, token, id, end.Add(time.Hour))
	if again.status != http.StatusOK || again.raw != summary.raw {
		t.Fatalf("repeated finish: %s vs %s", again.raw, summary.raw)
	}
	wantError(t, e.submitWords(t, token, id, answers[0]), http.StatusConflict, "word_session_finished")

	// Расписание по местным дням (без зоны — UTC, сутки с 04:00): Good у нового — через 3 дня, Again — на следующий
	// день; prodigal остаётся новым.
	endDay := wordlearn.DayOf(end, time.UTC)
	m := e.memory(t, user, "dichotomy")
	if m.state != "review" || m.reps != 1 || m.lapses != 0 || !m.lastReview.Equal(end) || !m.due.Equal(endDay.AddDate(0, 0, 3)) {
		t.Fatalf("dichotomy memory %+v", m)
	}
	for _, lemma := range []string{"laconic", "ephemeral", "obdurate"} {
		if m := e.memory(t, user, lemma); m.state != "review" || !m.due.Equal(endDay.AddDate(0, 0, 1)) || m.lapses != 0 {
			t.Fatalf("%s memory %+v", lemma, m)
		}
	}
	if m := e.memory(t, user, "prodigal"); m.state != "new" || m.introduce == nil || m.reps != 0 {
		t.Fatalf("prodigal memory %+v", m)
	}
	if due, fresh, queued := e.wordsToday(t, token); due != 0 || fresh != 26 || queued != 0 {
		t.Fatalf("today after: %d %d %d", due, fresh, queued)
	}

	// Через сутки: три слова с ошибкой пришли знакомыми, новые — prodigal и дальше по рейтингу.
	next := end.Add(24*time.Hour + time.Minute)
	clock.set(next)
	if due, _, _ := e.wordsToday(t, token); due != 3 {
		t.Fatalf("due next day = %d", due)
	}
	second := e.startWords(t, token)
	if got := lemmas(t, second); !slices.Equal(got, []string{"prodigal", "laconic", "garrulous", "ephemeral", "equivocal", "obdurate", "ubiquitous", "candid"}) {
		t.Fatalf("second session words: %v", got)
	}
	steps = stepsOf(t, second)
	answers = nil
	at = next
	for _, lemma := range []string{"laconic", "ephemeral", "obdurate"} {
		if steps[lemma][0]["kind"] == "intro" || len(steps[lemma]) != 3 {
			t.Fatalf("familiar %s steps %v", lemma, steps[lemma])
		}
		for i, s := range steps[lemma] {
			if lemma == "obdurate" && i == 1 {
				answer(s, 1, wrongAnswer(t, s), false)
				continue
			}
			answer(s, 1, rightAnswer(t, s), false)
		}
	}
	clock.set(at.Add(time.Minute))
	if r := e.submitWords(t, token, second["id"].(string), answers...); r.status != http.StatusNoContent {
		t.Fatalf("second answers: %d %s", r.status, r.raw)
	}
	before := e.memory(t, user, "laconic")
	end2 := at.Add(time.Second)
	if r := e.finishWords(t, token, second["id"].(string), end2); r.status != http.StatusOK || num(r.body["reviewedCount"]) != 3 || num(r.body["newCount"]) != 0 {
		t.Fatalf("second finish: %d %s", r.status, r.raw)
	}
	end2Day := wordlearn.DayOf(end2, time.UTC)
	if m := e.memory(t, user, "laconic"); m.reps != 2 || m.lapses != 0 || m.stability <= before.stability || !m.due.After(end2Day.AddDate(0, 0, 1)) {
		t.Fatalf("laconic after Good: %+v (before %+v)", m, before)
	}
	if m := e.memory(t, user, "obdurate"); m.reps != 2 || m.lapses != 1 || !m.due.Equal(end2Day.AddDate(0, 0, 1)) {
		t.Fatalf("obdurate after lapse: %+v", m)
	}
}

func TestLearnWordsComposition(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	e := newEnvWithClock(t, nil, func() time.Time { return now })
	e.seedWords(t)
	token, user := e.devSignIn(t, "composer", "")
	// Не годятся: черновик с карточкой, одобренное без карточки, снятое, слово другого экзамена.
	card := `[{"definition":"An imaginary fixture.","translation":"выдуманный предмет","example":"A zorble glows.","exampleTranslation":"Зорбл светится."}]`
	e.exec(t, `INSERT INTO words (exam_id, lemma, rank, status, part_of_speech, senses) VALUES
		('gre', 'zdraft', 1, 'draft', 'adjective', $1), ('gre', 'zbare', 1, 'approved', 'adjective', '[]'),
		('gre', 'zretired', 1, 'retired', 'adjective', $1), ('toefl', 'zforeign', 1, 'approved', 'adjective', $1)`, card)
	// Знакомые: шесть со сроком в прошлые дни (у рейтинга 15 — самый ранний), одно — завтра. Срок — день: старый код
	// пишет только due_at, триггер 00018 ставит due_on по дате UTC.
	for rank := 10; rank <= 16; rank++ {
		due := now.AddDate(0, 0, -(rank - 9))
		if rank == 16 {
			due = now.AddDate(0, 0, 1)
		}
		e.exec(t, `INSERT INTO user_words (user_id, word_id, exam_id, state, stability, difficulty, due_at, reps, last_review_at)
			SELECT $1, id, exam_id, 'review', 3, 5, $2::timestamptz, 1, $2::timestamptz - interval '3 days' FROM words WHERE exam_id = 'gre' AND rank = $3`, user, due, rank)
	}
	// «Учить»: рейтинг 28 добавлен позже рейтинга 27.
	for rank, ago := range map[int]time.Duration{27: 2 * time.Hour, 28: time.Hour} {
		e.exec(t, `INSERT INTO user_words (user_id, word_id, exam_id, queued_at) SELECT $1, id, exam_id, $2 FROM words WHERE exam_id = 'gre' AND rank = $3`, user, now.Add(-ago), rank)
	}
	if due, fresh, queued := e.wordsToday(t, token); due != 6 || fresh != 23 || queued != 2 {
		t.Fatalf("today: %d %d %d", due, fresh, queued)
	}
	session := e.startWords(t, token)
	var ranks []int
	for _, w := range objects(t, session["words"]) {
		var rank int
		if err := e.pool.QueryRow(t.Context(), `SELECT rank FROM words WHERE id = $1`, w["id"]).Scan(&rank); err != nil {
			t.Fatal(err)
		}
		ranks = append(ranks, rank)
	}
	// Новое, знакомое… Новые: добавленные по времени, затем по рейтингу; знакомые: раньше срок — раньше.
	if !slices.Equal(ranks, []int{27, 15, 28, 14, 1, 13, 2, 12, 3, 11}) {
		t.Fatalf("ranks %v", ranks)
	}
	for _, bad := range []string{"zdraft", "zbare", "zretired", "zforeign", "выдуманный предмет", "An imaginary fixture."} {
		if strings.Contains(fmt.Sprint(session), bad) {
			t.Fatalf("unsuitable word %q in session", bad)
		}
	}
	// Лишние варианты — из слов той же части речи: у прилагательного в вариантах перевода только прилагательные.
	adjectives := map[string]bool{}
	rows, err := e.pool.Query(t.Context(), `SELECT senses->0->>'translation' FROM words WHERE part_of_speech = 'adjective' AND jsonb_array_length(senses) > 0`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var tr string
		if err := rows.Scan(&tr); err != nil {
			t.Fatal(err)
		}
		adjectives[tr] = true
	}
	rows.Close()
	for _, s := range objects(t, session["steps"]) {
		if s["kind"] != "choose_translation" {
			continue
		}
		answer := strs(s["options"])[num(s["answerIndex"])]
		if !adjectives[answer] {
			continue
		}
		for _, o := range strs(s["options"]) {
			if !adjectives[o] {
				t.Fatalf("non-adjective option %q for %q", o, answer)
			}
		}
	}
}

func TestLearnWordsRejections(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	token, _ := e.devSignIn(t, "rejected", "")
	other, _ := e.devSignIn(t, "rejected-other", "")
	// Слов нет — 409, счётчики нулевые.
	wantError(t, e.do(t, call{method: "POST", path: "/api/words/sessions", bearer: token, body: map[string]any{"exam": "gre"}}), http.StatusConflict, "no_words")
	if due, fresh, queued := e.wordsToday(t, token); due+fresh+queued != 0 {
		t.Fatalf("empty today: %d %d %d", due, fresh, queued)
	}
	e.seedWords(t)
	e.exec(t, `INSERT INTO words (id, exam_id, lemma, rank, status) VALUES
		('d3f00000-0000-4000-8000-000000000001', 'gre', 'zdraft', 1, 'draft'), ('d3f00000-0000-4000-8000-000000000002', 'toefl', 'zforeign', 1, 'approved')`)
	session := e.startWords(t, token)
	id := session["id"].(string)
	steps := objects(t, session["steps"])
	now := time.Now()
	var choice, intro map[string]any
	for _, s := range steps {
		switch s["kind"] {
		case "intro":
			intro = s
		case "choose_translation", "choose_definition", "fill_sentence", "choose_synonym":
			choice = s
		}
	}
	right := wordAnswer(num(choice["position"]), 1, rightAnswer(t, choice), now)

	// Чужое и несуществующее занятие — 404 на всё.
	for _, sid := range []string{id, "d3f00000-0000-4000-8000-000000000099"} {
		tok := other
		if sid != id {
			tok = token
		}
		wantError(t, e.do(t, call{method: "GET", path: "/api/words/sessions/" + sid, bearer: tok}), http.StatusNotFound, "not_found")
		wantError(t, e.submitWords(t, tok, sid, right), http.StatusNotFound, "not_found")
		wantError(t, e.finishWords(t, tok, sid, now), http.StatusNotFound, "not_found")
	}
	// Неверный ввод — 400, и пачка не записывается целиком: верный ответ рядом с неверным тоже не сохранён.
	long := strings.Repeat("a", 513)
	for name, bad := range map[string]map[string]any{
		"intro":            wordAnswer(num(intro["position"]), 1, "", now),
		"outside":          wordAnswer(len(steps), 1, "x", now),
		"not an option":    wordAnswer(num(choice["position"]), 1, "not an option", now),
		"attempt zero":     wordAnswer(num(choice["position"]), 0, rightAnswer(t, choice), now),
		"attempt too high": wordAnswer(num(choice["position"]), 101, rightAnswer(t, choice), now),
		"too long":         wordAnswer(num(choice["position"]), 1, long, now),
		"extra field":      {"position": num(choice["position"]), "attempt": 1, "value": "x", "answeredAt": now.Format(time.RFC3339), "correct": true},
		"no time":          {"position": num(choice["position"]), "attempt": 1, "value": "x"},
	} {
		// По очереди, без подтестов: что пачка не сохранилась, проверяется ниже, после всех.
		if r := e.submitWords(t, token, id, right, bad); r.status != http.StatusBadRequest || r.body["code"] != "bad_request" {
			t.Errorf("%s: %d %s", name, r.status, r.raw)
		}
	}
	wantError(t, e.submitWords(t, token, id), http.StatusBadRequest, "bad_request")
	if got := e.do(t, call{method: "GET", path: "/api/words/sessions/" + id, bearer: token}); len(objects(t, got.body["answers"])) != 0 {
		t.Fatalf("rejected batch was saved: %s", got.raw)
	}
	for _, body := range []map[string]any{{}, {"exam": "sat"}, {"exam": "gre", "extra": 1}} {
		wantError(t, e.do(t, call{method: "POST", path: "/api/words/sessions", bearer: token, body: body}), http.StatusBadRequest, "bad_request")
	}
	wantError(t, e.do(t, call{method: "POST", path: "/api/words/sessions/" + id + "/finish", bearer: token, body: map[string]any{}}), http.StatusBadRequest, "bad_request")
	// «Учить»: черновик, слово другого экзамена и неизвестное — 404; без exam и с чужим id — 400.
	for _, path := range []string{
		"/api/words/d3f00000-0000-4000-8000-000000000001/learn?exam=gre",
		"/api/words/d3f00000-0000-4000-8000-000000000002/learn?exam=gre",
		"/api/words/d3f00000-0000-4000-8000-000000000099/learn?exam=gre",
	} {
		wantError(t, e.do(t, call{method: "POST", path: path, bearer: token}), http.StatusNotFound, "not_found")
	}
	for _, path := range []string{"/api/words/d3f00000-0000-4000-8000-000000000002/learn", "/api/words/no/learn?exam=gre", "/api/words/today", "/api/words/today?exam=sat"} {
		method := "POST"
		if strings.Contains(path, "today") {
			method = "GET"
		}
		wantError(t, e.do(t, call{method: method, path: path, bearer: token}), http.StatusBadRequest, "bad_request")
	}
	// Без входа — 401 на всё.
	for _, c := range []call{
		{method: "GET", path: "/api/words/today?exam=gre"},
		{method: "POST", path: "/api/words/sessions", body: map[string]any{"exam": "gre"}},
		{method: "GET", path: "/api/words/sessions/" + id},
		{method: "POST", path: "/api/words/d3f00000-0000-4000-8000-000000000001/learn?exam=gre"},
		{method: "GET", path: "/api/words/audio/" + strings.Repeat("0", 64) + "?exam=gre"},
	} {
		wantError(t, e.do(t, c), http.StatusUnauthorized, "unauthorized")
	}
}

// Повтор попытки заменяется только более поздним ответом: очередь без сети приходит не по порядку.
func TestWordAnswerReplacedOnlyByLater(t *testing.T) {
	t.Parallel()
	start := time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)
	clock := &testClock{t: start}
	e := newEnvWithClock(t, nil, clock.now)
	e.seedWords(t)
	token, _ := e.devSignIn(t, "learn-replace", "")
	session := e.startWords(t, token)
	id := session["id"].(string)
	clock.set(start.Add(10 * time.Minute))
	var step map[string]any
	for _, s := range objects(t, session["steps"]) {
		if s["kind"] == "write_meaning" {
			step = s
			break
		}
	}
	pos := num(step["position"])
	read := func() map[string]any {
		t.Helper()
		got := objects(t, e.do(t, call{method: "GET", path: "/api/words/sessions/" + id, bearer: token}).body["answers"])
		if len(got) != 1 {
			t.Fatalf("answers %v", got)
		}
		return got[0]
	}
	for _, c := range []struct {
		value   string
		at      time.Duration
		verdict string
	}{
		{"qqqqqqqq", 5 * time.Minute, "wrong"},
		// Более ранний ответ на ту же попытку пришёл позже — не заменяет.
		{rightAnswer(t, step), 3 * time.Minute, "wrong"},
		{rightAnswer(t, step), 6 * time.Minute, "correct"},
		// Ответ из «будущего» устройства ограничен часами сервера.
		{"qqqqqqqq", time.Hour, "wrong"},
	} {
		if r := e.submitWords(t, token, id, wordAnswer(pos, 1, c.value, start.Add(c.at))); r.status != http.StatusNoContent {
			t.Fatalf("answer: %d %s", r.status, r.raw)
		}
		if got := read(); got["verdict"] != c.verdict {
			t.Fatalf("after %v: %v", c.at, got)
		}
	}
	got, err := time.Parse(time.RFC3339, read()["answeredAt"].(string))
	if err != nil || !got.Equal(start.Add(10*time.Minute)) {
		t.Fatalf("future answer not clamped: %v %v", got, err)
	}
}

func TestLearnWordsStorageFailure(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seedWords(t)
	token, _ := e.devSignIn(t, "learn-broken", "")
	session := e.startWords(t, token)
	id := session["id"].(string)
	// Испорченный снимок шагов — ошибка сервера, а не занятие с дырами.
	e.exec(t, `UPDATE word_sessions SET steps = '[{"position":0,"wordId":"d3f00000-0000-4000-8000-000000000001","kind":"intro"}]' WHERE id = $1`, id)
	wantError(t, e.do(t, call{method: "GET", path: "/api/words/sessions/" + id, bearer: token}), http.StatusInternalServerError, "internal")
	wantError(t, e.finishWords(t, token, id, time.Now()), http.StatusInternalServerError, "internal")
	// Испорченная карточка в словаре ломает старт, а не отдаёт пустые варианты.
	e.exec(t, `UPDATE words SET senses = '[{"definition":""}]' WHERE lemma = 'zeal'`)
	wantError(t, e.do(t, call{method: "POST", path: "/api/words/sessions", bearer: token, body: map[string]any{"exam": "gre"}}), http.StatusInternalServerError, "internal")
}

// Часть речи у значения (решение Даши 07.12.2026) доходит до карточки занятия и карточки словаря; у значения без
// своей части речи поля нет — клиент берёт часть речи слова.
func TestLearnWordsSensePartOfSpeech(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seedWords(t)
	token, _ := e.devSignIn(t, "pos-reader", "")
	e.exec(t, `UPDATE words SET senses = senses || '[{"definition":"to say very little","translation":"молчать","partOfSpeech":"verb"}]'::jsonb
		WHERE exam_id = 'gre' AND lemma = 'laconic'`)
	check := func(where string, senses []map[string]any) {
		t.Helper()
		if len(senses) != 2 || senses[1]["partOfSpeech"] != "verb" {
			t.Fatalf("%s: senses %v", where, senses)
		}
		if _, ok := senses[0]["partOfSpeech"]; ok {
			t.Fatalf("%s: first meaning got its own part of speech: %v", where, senses[0])
		}
	}
	session := e.startWords(t, token)
	found := false
	for _, w := range objects(t, session["words"]) {
		if w["lemma"] == "laconic" {
			check("session", objects(t, w["senses"]))
			found = true
		}
	}
	if !found {
		t.Fatalf("laconic (rank 1) is not in the first session: %v", lemmas(t, session))
	}
	card := e.do(t, call{method: "GET", path: "/api/words/" + e.wordID(t, "laconic") + "?exam=gre", bearer: token})
	if card.status != http.StatusOK {
		t.Fatalf("card: %d %s", card.status, card.raw)
	}
	check("card", objects(t, card.body["senses"]))
}

// «Уже знаю» (решение Даши 07.12.2026): отметка на новом слове убирает его из изучения сразу, без конца занятия;
// другое устройство видит её в занятии; «Учить» на карточке возвращает слово первым, а повтор старой отметки из
// очереди устройства его снова не убирает.
func TestLearnWordsKnown(t *testing.T) {
	t.Parallel()
	start := time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)
	clock := &testClock{t: start}
	e := newEnvWithClock(t, nil, clock.now)
	e.seedWords(t)
	token, user := e.devSignIn(t, "knower", "")
	session := e.startWords(t, token)
	id := session["id"].(string)
	var fresh, familiar []map[string]any
	for _, w := range objects(t, session["words"]) {
		if w["isNew"] == true {
			fresh = append(fresh, w)
		} else {
			familiar = append(familiar, w)
		}
	}
	if len(fresh) != 5 || len(familiar) != 0 {
		t.Fatalf("first session: %d new, %d familiar", len(fresh), len(familiar))
	}
	known := fresh[0]["id"].(string)
	lemma := fresh[0]["lemma"].(string)
	mark := func(at time.Time) resp {
		t.Helper()
		return e.do(t, call{
			method: "POST", path: "/api/words/sessions/" + id + "/answers", bearer: token,
			body: map[string]any{"answers": []any{}, "known": []any{map[string]any{"wordId": known, "markedAt": at.UTC().Format(time.RFC3339Nano)}}},
		})
	}
	card := func() map[string]any {
		t.Helper()
		r := e.do(t, call{method: "GET", path: "/api/words/" + known + "?exam=gre", bearer: token})
		if r.status != http.StatusOK {
			t.Fatalf("card: %d %s", r.status, r.raw)
		}
		return r.body
	}
	if c := card(); c["known"] != false || c["inStudy"] != true {
		t.Fatalf("card before: known %v inStudy %v", c["known"], c["inStudy"])
	}
	clock.set(start.Add(time.Minute))
	if r := mark(start.Add(30 * time.Second)); r.status != http.StatusNoContent {
		t.Fatalf("mark known: %d %s", r.status, r.raw)
	}
	// Повтор той же отметки — не ошибка и время отметки не сдвигает.
	if r := mark(start.Add(50 * time.Second)); r.status != http.StatusNoContent {
		t.Fatalf("repeat mark: %d %s", r.status, r.raw)
	}
	got := e.do(t, call{method: "GET", path: "/api/words/sessions/" + id, bearer: token})
	marks := objects(t, got.body["known"])
	if len(marks) != 1 || marks[0]["wordId"] != known {
		t.Fatalf("session known marks: %v", got.body["known"])
	}
	if at, err := time.Parse(time.RFC3339Nano, marks[0]["markedAt"].(string)); err != nil || !at.Equal(start.Add(30*time.Second)) {
		t.Fatalf("mark time %v (%v), want the first mark", marks[0]["markedAt"], err)
	}
	if c := card(); c["known"] != true || c["inStudy"] != false {
		t.Fatalf("card after mark: known %v inStudy %v", c["known"], c["inStudy"])
	}
	if _, fresh, _ := e.wordsToday(t, token); fresh != 29 {
		t.Fatalf("new available after mark: %d", fresh)
	}
	// Слово убрано сразу: следующее занятие (прежнее не закончено) его не берёт.
	if slices.Contains(lemmas(t, e.startWords(t, token)), lemma) {
		t.Fatalf("known word %s in the next session", lemma)
	}
	// «Учить» возвращает слово первым среди новых; повтор старой отметки из очереди его снова не убирает.
	clock.set(start.Add(2 * time.Minute))
	if r := e.do(t, call{method: "POST", path: "/api/words/" + known + "/learn?exam=gre", bearer: token}); r.status != http.StatusNoContent {
		t.Fatalf("learn: %d %s", r.status, r.raw)
	}
	if r := mark(start.Add(30 * time.Second)); r.status != http.StatusNoContent {
		t.Fatalf("late repeat of the mark: %d %s", r.status, r.raw)
	}
	if c := card(); c["known"] != false || c["inStudy"] != true {
		t.Fatalf("card after learn: known %v inStudy %v", c["known"], c["inStudy"])
	}
	if _, _, queued := e.wordsToday(t, token); queued != 1 {
		t.Fatalf("queued after learn: %d", queued)
	}
	// Итог занятия, где отметили: слово «уже знали», без оценки FSRS и не в счёте новых.
	fin := e.finishWords(t, token, id, start.Add(3*time.Minute))
	if fin.status != http.StatusOK {
		t.Fatalf("finish: %d %s", fin.status, fin.raw)
	}
	for _, w := range objects(t, fin.body["words"]) {
		want := "unfinished"
		if w["wordId"] == known {
			want = "known"
		}
		if w["result"] != want {
			t.Fatalf("result of %v: %v, want %s", w["lemma"], w["result"], want)
		}
	}
	if num(fin.body["newCount"]) != 0 {
		t.Fatalf("newCount %v", fin.body["newCount"])
	}
	if m := e.memory(t, user, lemma); m.state != "new" || m.reps != 0 {
		t.Fatalf("known word got a review: %+v", m)
	}
	if got := lemmas(t, e.startWords(t, token)); got[0] != lemma {
		t.Fatalf("returned word is not first: %v", got)
	}
}

func TestLearnWordsKnownRejections(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	e := newEnvWithClock(t, nil, func() time.Time { return now })
	e.seedWords(t)
	token, user := e.devSignIn(t, "known-rejects", "")
	// Знакомое слово занятия: срок наступил.
	e.exec(t, `INSERT INTO user_words (user_id, word_id, exam_id, state, stability, difficulty, due_at, reps, last_review_at)
		SELECT $1, id, exam_id, 'review', 3, 5, $2::timestamptz, 1, $2::timestamptz - interval '3 days' FROM words WHERE exam_id = 'gre' AND lemma = 'zeal'`, user, now.Add(-time.Hour))
	session := e.startWords(t, token)
	id := session["id"].(string)
	var familiar, fresh string
	for _, w := range objects(t, session["words"]) {
		if w["isNew"] == true && fresh == "" {
			fresh = w["id"].(string)
		}
		if w["isNew"] == false {
			familiar = w["id"].(string)
		}
	}
	at := now.Format(time.RFC3339Nano)
	send := func(body map[string]any) resp {
		t.Helper()
		return e.do(t, call{method: "POST", path: "/api/words/sessions/" + id + "/answers", bearer: token, body: body})
	}
	for name, body := range map[string]map[string]any{
		"empty batch":       {"answers": []any{}},
		"empty known":       {"answers": []any{}, "known": []any{}},
		"familiar word":     {"answers": []any{}, "known": []any{map[string]any{"wordId": familiar, "markedAt": at}}},
		"word not in it":    {"answers": []any{}, "known": []any{map[string]any{"wordId": e.wordID(t, "hubris"), "markedAt": at}}},
		"unknown field":     {"answers": []any{}, "known": []any{map[string]any{"wordId": fresh, "markedAt": at, "x": 1}}},
		"with a bad answer": {"answers": []any{wordAnswer(49, 1, "x", now)}, "known": []any{map[string]any{"wordId": fresh, "markedAt": at}}},
	} {
		if r := send(body); r.status != http.StatusBadRequest {
			t.Fatalf("%s: %d %s", name, r.status, r.raw)
		}
	}
	// Отклонённая пачка ничего не записала.
	if got := e.do(t, call{method: "GET", path: "/api/words/" + fresh + "?exam=gre", bearer: token}); got.body["known"] != false {
		t.Fatalf("rejected batch marked the word: %v", got.body)
	}
	if r := e.finishWords(t, token, id, now); r.status != http.StatusOK {
		t.Fatalf("finish: %d %s", r.status, r.raw)
	}
	// После конца отклоняются ответы; поздняя отметка «Уже знаю» принимается — TestLearnWordsKnownAfterFinishAndCardless.
	if r := send(map[string]any{"answers": []any{wordAnswer(1, 1, "x", now)}}); r.status != http.StatusConflict {
		t.Fatalf("answers after finish: %d %s", r.status, r.raw)
	}
	// Чужое занятие — 404.
	other, _ := e.devSignIn(t, "known-stranger", "")
	if r := e.do(t, call{
		method: "POST", path: "/api/words/sessions/" + id + "/answers", bearer: other,
		body: map[string]any{"answers": []any{}, "known": []any{map[string]any{"wordId": fresh, "markedAt": at}}},
	}); r.status != http.StatusNotFound {
		t.Fatalf("stranger: %d %s", r.status, r.raw)
	}
}

// Ревью 07.12.2026: слово, убранное «Уже знаю» во втором занятии, не ломает конец первого — брошенное занятие оставляет
// новые слова новыми, второе берёт их снова. Отметка человека главнее ответов старого занятия: оценки нет, итог «known».
func TestLearnWordsKnownInAnotherSession(t *testing.T) {
	t.Parallel()
	start := time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)
	clock := &testClock{t: start}
	e := newEnvWithClock(t, nil, clock.now)
	e.seedWords(t)
	token, user := e.devSignIn(t, "two-sessions", "")
	first := e.startWords(t, token)
	second := e.startWords(t, token)
	lemma := lemmas(t, first)[0]
	if !slices.Contains(lemmas(t, second), lemma) {
		t.Fatalf("an abandoned session's new word %s is not offered again: %v", lemma, lemmas(t, second))
	}
	clock.set(start.Add(time.Minute))
	known := e.do(t, call{method: "POST", path: "/api/words/sessions/" + second["id"].(string) + "/answers", bearer: token, body: map[string]any{
		"answers": []any{}, "known": []any{map[string]any{"wordId": e.wordID(t, lemma), "markedAt": start.Add(time.Minute).Format(time.RFC3339Nano)}},
	}})
	if known.status != http.StatusNoContent {
		t.Fatalf("mark known: %d %s", known.status, known.raw)
	}
	var answers []map[string]any
	for _, s := range stepsOf(t, first)[lemma] {
		if s["kind"] != "intro" {
			answers = append(answers, wordAnswer(num(s["position"]), 1, rightAnswer(t, s), start.Add(2*time.Minute)))
		}
	}
	if r := e.submitWords(t, token, first["id"].(string), answers...); r.status != http.StatusNoContent {
		t.Fatalf("answers in the first session: %d %s", r.status, r.raw)
	}
	fin := e.finishWords(t, token, first["id"].(string), start.Add(3*time.Minute))
	if fin.status != http.StatusOK {
		t.Fatalf("finish the first session: %d %s", fin.status, fin.raw)
	}
	for _, w := range objects(t, fin.body["words"]) {
		if w["lemma"] == lemma && w["result"] != "known" {
			t.Fatalf("%s result %v, want known", lemma, w["result"])
		}
	}
	if m := e.memory(t, user, lemma); m.state != "new" || m.reps != 0 {
		t.Fatalf("known word got a review: %+v", m)
	}
	// Повтор finish (ответ потерялся) — тот же итог: known закреплён в занятии, а не вычислен заново.
	again := e.finishWords(t, token, first["id"].(string), start.Add(4*time.Minute))
	if again.status != http.StatusOK || fmt.Sprint(again.body["words"]) != fmt.Sprint(fin.body["words"]) || num(again.body["newCount"]) != num(fin.body["newCount"]) {
		t.Fatalf("repeated finish changed the summary:\n%v\n%v", fin.body, again.body)
	}
}

// Ревью 07.12.2026: «Уже знаю» из очереди устройства доходит и после конца занятия (его закончили на другом
// устройстве), а ответы после конца — по-прежнему 409. «Учить» на слове без карточки — 409: в занятие оно не придёт.
func TestLearnWordsKnownAfterFinishAndCardless(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	e := newEnvWithClock(t, nil, func() time.Time { return now })
	e.seedWords(t)
	token, _ := e.devSignIn(t, "late-known", "")
	session := e.startWords(t, token)
	id := session["id"].(string)
	word := objects(t, session["words"])[0]["id"].(string)
	first := e.finishWords(t, token, id, now)
	if first.status != http.StatusOK {
		t.Fatalf("finish: %d %s", first.status, first.raw)
	}
	mark := map[string]any{"wordId": word, "markedAt": now.Format(time.RFC3339Nano)}
	send := func(body map[string]any) resp {
		t.Helper()
		return e.do(t, call{method: "POST", path: "/api/words/sessions/" + id + "/answers", bearer: token, body: body})
	}
	if r := send(map[string]any{"answers": []any{wordAnswer(1, 1, "x", now)}, "known": []any{mark}}); r.status != http.StatusConflict {
		t.Fatalf("answers with a mark after finish: %d %s", r.status, r.raw)
	}
	if r := send(map[string]any{"answers": []any{}, "known": []any{mark}}); r.status != http.StatusNoContent {
		t.Fatalf("a late mark after finish: %d %s", r.status, r.raw)
	}
	if card := e.do(t, call{method: "GET", path: "/api/words/" + word + "?exam=gre", bearer: token}); card.body["known"] != true {
		t.Fatalf("late mark did not take the word out: %v", card.body)
	}
	// Итог закреплён первым finish: поздняя отметка его не меняет.
	if r := e.finishWords(t, token, id, now); r.status != http.StatusOK || fmt.Sprint(r.body["words"]) != fmt.Sprint(first.body["words"]) {
		t.Fatalf("late mark changed the summary:\n%v\n%v", first.body["words"], r.body["words"])
	}
	e.exec(t, `INSERT INTO words (exam_id, lemma, rank, status, senses) VALUES ('gre', 'zcardless', 1, 'approved', '[]')`)
	if r := e.do(t, call{method: "POST", path: "/api/words/" + e.wordID(t, "zcardless") + "/learn?exam=gre", bearer: token}); r.status != http.StatusConflict || r.body["code"] != "no_words" {
		t.Fatalf("learn a word without a card: %d %s", r.status, r.raw)
	}
}

// Ответы занятия словами тоже берут замок сводок (миграция 00020) раньше строки занятия, как ответы тренировки
// (TestSubmitAnswersTakesRollupLockFirst): пересборка, правя границы занятия, не ждёт его строку.
func TestSubmitWordAnswersTakesRollupLockFirst(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seedWords(t)
	token, _ := e.devSignIn(t, "word-rollup-lock", "")
	session := e.startWords(t, token)
	id, _ := session["id"].(string)
	var step map[string]any
	for _, s := range objects(t, session["steps"]) {
		if s["kind"] != "intro" { // знакомство со словом ответа не ждёт
			step = s
			break
		}
	}
	ctx := t.Context()
	holder, watcher, probe := e.conn(t), e.conn(t), e.conn(t)
	rebuild, err := holder.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := rebuild.Exec(ctx, `SELECT pg_advisory_xact_lock(73001, 0)`); err != nil {
		t.Fatal(err)
	}
	var submitted resp
	var wg sync.WaitGroup
	wg.Go(func() {
		submitted = e.submitWords(t, token, id, wordAnswer(num(step["position"]), 1, rightAnswer(t, step), time.Now()))
	})
	waitForLockWaiters(t, watcher, 1)
	tx, err := probe.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `SELECT 1 FROM word_sessions WHERE id = $1 FOR UPDATE NOWAIT`, id); err != nil {
		t.Fatalf("the waiting request already holds the word session row: %v", err)
	}
	if err := tx.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	if err := rebuild.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	wg.Wait()
	if submitted.status != http.StatusNoContent {
		t.Fatalf("word answers after the rebuild: %s", submitted.raw)
	}
}
