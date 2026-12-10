package app

import (
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/google/uuid"
)

// fixtureItem — позиция тренировки; at == nil — без ответа.
type fixtureItem struct {
	question string
	at       *time.Time
	correct  bool
}

// fixtureTraining — тренировка напрямую в базе: «Прогресс» и история проверяются на точных моментах ответов,
// которые через API не задать (сервер ограничивает answeredAt своими часами).
type fixtureTraining struct {
	id       string // пусто — новый
	user     string
	exam     string // пусто — gre
	section  string
	mode     string // пусто — practice
	started  time.Time
	finished *time.Time
	limit    *int
	items    []fixtureItem
}

func (e *env) insertTraining(t *testing.T, f fixtureTraining) string {
	t.Helper()
	if f.id == "" {
		f.id = uuid.NewString()
	}
	if f.exam == "" {
		f.exam = "gre"
	}
	if f.mode == "" {
		f.mode = "practice"
	}
	questions := make([]string, 0, len(f.items))
	answered := make([]*time.Time, 0, len(f.items))
	correct := make([]*bool, 0, len(f.items))
	for _, it := range f.items {
		questions = append(questions, it.question)
		answered = append(answered, it.at)
		if it.at == nil {
			correct = append(correct, nil)
		} else {
			correct = append(correct, &it.correct)
		}
	}
	e.exec(t, `INSERT INTO trainings (id, user_id, exam_id, section, mode, question_types, request, time_limit_seconds, started_at, finished_at)
SELECT $1, $2, $3, $4, $5, q.types,
  jsonb_build_object('exam', $3::text, 'section', $4::text, 'questionTypes', to_jsonb(q.types), 'count', cardinality($9::uuid[]), 'mode', $5::text),
  $6, $7, $8
FROM (SELECT array_agg(DISTINCT question_type ORDER BY question_type) AS types FROM questions WHERE id = ANY ($9::uuid[])) q`,
		f.id, f.user, f.exam, f.section, f.mode, f.limit, f.started, f.finished, questions)
	e.exec(t, `INSERT INTO training_items (training_id, position, question_id, answered_at, correct, elapsed_ms)
SELECT $1, (u.n - 1)::smallint, u.question_id, u.answered_at, u.correct, CASE WHEN u.answered_at IS NULL THEN NULL ELSE 1000 END
FROM unnest($2::uuid[], $3::timestamptz[], $4::boolean[]) WITH ORDINALITY AS u (question_id, answered_at, correct, n)`,
		f.id, questions, answered, correct)
	return f.id
}

// answerTopic — n ответов в момент when на задания qs по кругу: новая тренировка на каждый круг, потому что
// задание встречается в тренировке один раз. Верны первые correct ответов.
func (e *env) answerTopic(t *testing.T, user, section string, qs []string, when time.Time, n, correct int) {
	t.Helper()
	for done := 0; done < n; {
		var items []fixtureItem
		for _, q := range qs {
			if done == n {
				break
			}
			items = append(items, fixtureItem{question: q, at: new(when), correct: done < correct})
			done++
		}
		e.insertTraining(t, fixtureTraining{user: user, section: section, started: when.Add(-time.Minute), items: items})
	}
}

// questionIDs — проверенные задания набора для разработки по теме и типу, в устойчивом порядке.
func (e *env) questionIDs(t *testing.T, topic, questionType string) []string {
	t.Helper()
	rows, err := e.pool.Query(t.Context(), "SELECT id::text FROM questions WHERE topic_id=$1 AND question_type=$2 AND status='approved' ORDER BY id", topic, questionType)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		out = append(out, id)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if len(out) == 0 {
		t.Fatalf("no seed questions for %s/%s", topic, questionType)
	}
	return out
}

// Все типы без текстов и рисунков: numeric_entry и multiple_choice_multi есть и без материалов.
const plainTrainingCapabilities = "text_completion,sentence_equivalence,quantitative_comparison,multiple_choice,multiple_choice_multi,numeric_entry,select_in_passage"

func progress(t *testing.T, e *env, token, exam, zone, capabilities string, types ...string) resp {
	t.Helper()
	query := url.Values{"exam": {exam}, "tz": {zone}}
	if len(types) > 0 {
		query["types"] = types
	}
	c := call{method: "GET", path: "/api/progress?" + query.Encode(), bearer: token}
	if capabilities != "" {
		c.header = map[string]string{"X-Training-Capabilities": capabilities}
	}
	r := e.do(t, c)
	if r.status != http.StatusOK {
		t.Fatalf("progress: %d %s", r.status, r.raw)
	}
	return r
}

func calendar(t *testing.T, e *env, token, zone, month string) resp {
	t.Helper()
	query := url.Values{"exam": {"gre"}, "tz": {zone}, "month": {month}}
	return e.do(t, call{method: "GET", path: "/api/progress/calendar?" + query.Encode(), bearer: token})
}

type counts struct{ total, correct int }

func countsOf(v any) counts {
	m, _ := v.(map[string]any)
	return counts{num(m["total"]), num(m["correct"])}
}

func section(t *testing.T, r resp, name string) map[string]any {
	t.Helper()
	for _, raw := range r.body["sections"].([]any) {
		if s := raw.(map[string]any); s["section"] == name {
			return s
		}
	}
	t.Fatalf("no section %s: %s", name, r.raw)
	return nil
}

func weeks(t *testing.T, s map[string]any) (starts []string, points []counts) {
	t.Helper()
	raw, _ := s["weeks"].([]any)
	if len(raw) != 8 {
		t.Fatalf("want 8 weeks: %v", s)
	}
	for _, w := range raw {
		m := w.(map[string]any)
		starts = append(starts, m["start"].(string))
		points = append(points, countsOf(m))
	}
	return starts, points
}

func TestProgressEmptyAndValidation(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 18, 12, 0, 0, 0, time.UTC)
	e := newEnvWithClock(t, nil, func() time.Time { return now })
	token, _ := e.devSignIn(t, "progress-empty", "")
	for exam, names := range map[string][]string{"gre": {"verbal", "quant", "essay"}, "toefl": {"reading", "listening", "writing", "speaking"}} {
		r := progress(t, e, token, exam, "Asia/Saigon", "")
		rows := r.body["sections"].([]any)
		if len(rows) != len(names) || r.body["weakTopic"] != nil || len(r.body["types"].([]any)) != 0 {
			t.Fatalf("%s empty progress: %s", exam, r.raw)
		}
		for i, raw := range rows {
			s := raw.(map[string]any)
			starts, points := weeks(t, s)
			if s["section"] != names[i] || countsOf(s) != (counts{}) || countsOf(s["before"]) != (counts{}) ||
				starts[0] != "2026-09-28" || starts[7] != "2026-11-16" {
				t.Fatalf("%s section %d: %s", exam, i, r.raw)
			}
			for _, p := range points {
				if p != (counts{}) {
					t.Fatalf("nonzero week: %s", r.raw)
				}
			}
		}
	}
	for _, path := range []string{
		"/api/progress?exam=gre", "/api/progress?tz=UTC", "/api/progress?exam=no&tz=UTC", "/api/progress?exam=gre&tz=",
		"/api/progress?exam=gre&tz=Local", "/api/progress?exam=gre&tz=Mars/Olympus", "/api/progress?exam=gre&tz=UTC&types=",
		"/api/progress?exam=gre&tz=UTC&types=not_a_type",
		"/api/progress/calendar?exam=gre&tz=UTC", "/api/progress/calendar?exam=gre&month=2026-11",
		"/api/progress/calendar?exam=gre&tz=Local&month=2026-11", "/api/progress/calendar?exam=gre&tz=Mars/Olympus&month=2026-11",
		"/api/progress/calendar?exam=gre&tz=UTC&month=2026-13", "/api/progress/calendar?exam=gre&tz=UTC&month=2026-1",
		"/api/progress/calendar?exam=gre&tz=UTC&month=2026-11-01",
	} {
		wantError(t, e.do(t, call{method: "GET", path: path, bearer: token}), http.StatusBadRequest, "bad_request")
	}
	wantError(t, e.do(t, call{method: "GET", path: "/api/progress?exam=gre&tz=UTC", bearer: token, header: map[string]string{"X-Training-Capabilities": "numeric_entry,unknown"}}), http.StatusBadRequest, "bad_request")
	wantError(t, e.do(t, call{method: "GET", path: "/api/progress?exam=gre&tz=UTC"}), http.StatusUnauthorized, "unauthorized")
	wantError(t, calendar(t, e, "", "UTC", "2026-11"), http.StatusUnauthorized, "unauthorized")
	r := calendar(t, e, token, "UTC", "2026-11")
	if r.status != http.StatusOK || r.body["month"] != "2026-11" || len(r.body["days"].([]any)) != 0 || num(r.body["minutes"]) != 0 || r.body["firstMonth"] != nil {
		t.Fatalf("empty calendar: %d %s", r.status, r.raw)
	}
}

func TestProgressForbiddenRole(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	token, id := e.devSignIn(t, "progress-without-access", "")
	// Подмена только в базе теста: будущая незнакомая роль не должна видеть статистику тренировок.
	e.exec(t, "ALTER TABLE users DROP CONSTRAINT users_role_check")
	e.exec(t, "UPDATE users SET role='editor' WHERE id=$1", id)
	for _, path := range []string{"/api/progress?exam=gre&tz=UTC", "/api/progress/calendar?exam=gre&tz=UTC&month=2026-11", "/api/history?exam=gre"} {
		wantError(t, e.do(t, call{method: "GET", path: path, bearer: token}), http.StatusForbidden, "forbidden")
	}
}

func TestProgressStorageFailures(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	token, _ := e.devSignIn(t, "progress-stores", "")
	// trainings ломает разделы, questions — типы, topics — слабую тему; имена — значения теста, не ввод.
	for _, table := range []string{"trainings", "questions", "topics"} {
		e.exec(t, "ALTER TABLE "+table+" RENAME TO "+table+"_gone")
		wantError(t, e.do(t, call{method: "GET", path: "/api/progress?exam=gre&tz=UTC", bearer: token}), http.StatusInternalServerError, "internal")
		e.exec(t, "ALTER TABLE "+table+"_gone RENAME TO "+table)
	}
	e.exec(t, "ALTER TABLE training_items RENAME TO training_items_gone")
	wantError(t, calendar(t, e, token, "UTC", "2026-11"), http.StatusInternalServerError, "internal")
	wantError(t, e.do(t, call{method: "GET", path: "/api/history?exam=gre", bearer: token}), http.StatusInternalServerError, "internal")
}

// Неделя 23–30 марта 2026 в Берлине короче на час: 30 марта 00:00 CEST — это 29 марта 22:00 UTC.
func TestProgressSectionsBeforeAndWeeks(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 4, 8, 10, 0, 0, 0, time.UTC)
	e := newEnvWithClock(t, nil, func() time.Time { return now })
	e.seed(t)
	token, user := e.devSignIn(t, "progress-weeks", "")
	_, other := e.devSignIn(t, "progress-weeks-other", "")
	verbal := e.questionIDs(t, "contrast-signals", "text_completion")
	quant := e.questionIDs(t, "percents", "multiple_choice")
	micro := time.Microsecond
	for i, a := range []struct {
		at      time.Time
		correct bool
	}{
		{time.Date(2026, 1, 10, 12, 0, 0, 0, time.UTC), true},
		// Начало второй из восьми недель — понедельник 23 февраля 00:00 CET.
		{time.Date(2026, 2, 22, 23, 0, 0, 0, time.UTC).Add(-micro), false},
		{time.Date(2026, 2, 22, 23, 0, 0, 0, time.UTC), true},
		// «Сейчас − 14 суток» входит в before, микросекундой позже — уже нет.
		{now.Add(-14 * 24 * time.Hour), true},
		{now.Add(-14*24*time.Hour + micro), false},
		{time.Date(2026, 3, 29, 22, 0, 0, 0, time.UTC).Add(-micro), true},
		{time.Date(2026, 3, 29, 22, 0, 0, 0, time.UTC), false},
		// По постоянному CET это ещё воскресенье, по CEST — уже понедельник следующей недели.
		{time.Date(2026, 3, 29, 22, 30, 0, 0, time.UTC), true},
		{now, true},
		// Ответа из будущего сервер не сохранит (answeredAt ограничен его часами); здесь он показывает, что
		// точка текущей недели — «на сейчас», а total — всё сохранённое, как на главной.
		{now.Add(micro), false},
	} {
		e.insertTraining(t, fixtureTraining{
			user: user, section: "verbal", started: a.at.Add(-time.Minute),
			items: []fixtureItem{{question: verbal[i%len(verbal)], at: new(a.at), correct: a.correct}, {question: verbal[(i+1)%len(verbal)]}},
		})
	}
	e.insertTraining(t, fixtureTraining{
		user: user, section: "quant", started: time.Date(2026, 3, 2, 11, 0, 0, 0, time.UTC),
		items: []fixtureItem{{question: quant[0], at: new(time.Date(2026, 3, 2, 12, 0, 0, 0, time.UTC)), correct: true}},
	})
	// Чужие ответы и ответы другого экзамена не считаются.
	e.answerTopic(t, other, "verbal", verbal, now.Add(-time.Hour), 4, 0)
	e.insertTraining(t, fixtureTraining{
		user: user, exam: "toefl", section: "reading", started: now.Add(-time.Hour),
		items: []fixtureItem{{question: verbal[0], at: new(now.Add(-time.Hour)), correct: false}},
	})

	r := progress(t, e, token, "gre", "Europe/Berlin", "")
	home := home(t, e, token, "gre", "Europe/Berlin")
	v := section(t, r, "verbal")
	if countsOf(v) != (counts{10, 6}) || countsOf(v["before"]) != (counts{4, 3}) {
		t.Fatalf("verbal totals: %s", r.raw)
	}
	if homeVerbal := home.body["sections"].([]any)[0].(map[string]any); countsOf(homeVerbal) != countsOf(v) {
		t.Fatalf("progress and home differ: %s / %s", r.raw, home.raw)
	}
	starts, points := weeks(t, v)
	wantStarts := []string{"2026-02-16", "2026-02-23", "2026-03-02", "2026-03-09", "2026-03-16", "2026-03-23", "2026-03-30", "2026-04-06"}
	wantPoints := []counts{{2, 1}, {3, 2}, {3, 2}, {3, 2}, {3, 2}, {6, 4}, {8, 5}, {9, 6}}
	for i := range starts {
		if starts[i] != wantStarts[i] || points[i] != wantPoints[i] {
			t.Fatalf("Berlin week %d: %s %v, want %s %v; %s", i, starts[i], points[i], wantStarts[i], wantPoints[i], r.raw)
		}
	}
	q := section(t, r, "quant")
	_, qp := weeks(t, q)
	if countsOf(q) != (counts{1, 1}) || countsOf(q["before"]) != (counts{1, 1}) || qp[1] != (counts{}) || qp[2] != (counts{1, 1}) || qp[7] != (counts{1, 1}) {
		t.Fatalf("quant: %s", r.raw)
	}
	if essay := section(t, r, "essay"); countsOf(essay) != (counts{}) {
		t.Fatalf("essay: %s", r.raw)
	}
	// В UTC неделя начинается на час позже: ответы 22 февраля 23:00 и 29 марта 22:00–22:30 — в прошлых неделях.
	_, utc := weeks(t, section(t, progress(t, e, token, "gre", "UTC", ""), "verbal"))
	if utc[0] != (counts{3, 2}) || utc[5] != (counts{8, 5}) || utc[7] != (counts{9, 6}) {
		t.Fatalf("UTC weeks: %v", utc)
	}
	// Чужой видит только своё.
	otherToken, _ := e.devSignIn(t, "progress-weeks-other", "")
	if s := section(t, progress(t, e, otherToken, "gre", "UTC", ""), "verbal"); countsOf(s) != (counts{4, 0}) {
		t.Fatalf("other user: %v", s)
	}
}

func TestProgressTypesOrder(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 18, 12, 0, 0, 0, time.UTC)
	e := newEnvWithClock(t, nil, func() time.Time { return now })
	e.seed(t)
	token, user := e.devSignIn(t, "progress-types", "")
	when := now.Add(-24 * time.Hour)
	// Вставляем в порядке, обратном договору: порядок ответа задаёт справочник, а не история.
	e.answerTopic(t, user, "quant", e.questionIDs(t, "numeric-values", "numeric_entry"), when, 3, 1)
	e.answerTopic(t, user, "quant", e.questionIDs(t, "percents", "quantitative_comparison"), when, 1, 1)
	e.answerTopic(t, user, "verbal", e.questionIDs(t, "close-synonyms", "sentence_equivalence"), when, 2, 0)
	e.answerTopic(t, user, "verbal", e.questionIDs(t, "cause-effect", "text_completion"), when, 4, 3)
	// Позиция без ответа не создаёт строку типа.
	e.insertTraining(t, fixtureTraining{
		user: user, section: "quant", started: when,
		items: []fixtureItem{{question: e.questionIDs(t, "geometry", "multiple_choice")[0]}},
	})
	// numeric_entry — новая форма: строку типа получает только клиент, который её знает.
	r := progress(t, e, token, "gre", "UTC", plainTrainingCapabilities)
	want := []struct {
		section, questionType string
		counts
	}{
		{"verbal", "text_completion", counts{4, 3}},
		{"verbal", "sentence_equivalence", counts{2, 0}},
		{"quant", "quantitative_comparison", counts{1, 1}},
		{"quant", "numeric_entry", counts{3, 1}},
	}
	types := r.body["types"].([]any)
	if len(types) != len(want) {
		t.Fatalf("types: %s", r.raw)
	}
	for i, raw := range types {
		got := raw.(map[string]any)
		if got["section"] != want[i].section || got["questionType"] != want[i].questionType || countsOf(got) != want[i].counts {
			t.Fatalf("type %d: %v, want %v; %s", i, got, want[i], r.raw)
		}
	}
}

func weakTopic(t *testing.T, r resp) map[string]any {
	t.Helper()
	w, ok := r.body["weakTopic"].(map[string]any)
	if !ok {
		t.Fatalf("want weak topic: %s", r.raw)
	}
	return w
}

func wantWeakTopic(t *testing.T, e *env, r resp, topic, questionType string, total int, accuracy float64) {
	t.Helper()
	w := weakTopic(t, r)
	var ru, en, sectionName string
	if err := e.pool.QueryRow(t.Context(), "SELECT title_ru, title_en, section FROM topics WHERE id=$1", topic).Scan(&ru, &en, &sectionName); err != nil {
		t.Fatal(err)
	}
	title, _ := w["title"].(map[string]any)
	if w["topicId"] != topic || w["questionType"] != questionType || num(w["total"]) != total || w["accuracy"] != accuracy ||
		w["section"] != sectionName || title["ru"] != ru || title["en"] != en {
		t.Fatalf("want %s/%s %d answers %v%%: %s", topic, questionType, total, accuracy, r.raw)
	}
}

func TestProgressWeakTopic(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 18, 12, 0, 0, 0, time.UTC)
	recent := now.Add(-time.Hour)
	setup := func(t *testing.T, name string) (*env, string, string) {
		t.Helper()
		e := newEnvWithClock(t, nil, func() time.Time { return now })
		e.seed(t)
		token, user := e.devSignIn(t, name, "")
		return e, token, user
	}
	t.Run("min_answers", func(t *testing.T) {
		t.Parallel()
		e, token, user := setup(t, "weak-min")
		qs := e.questionIDs(t, "contrast-signals", "text_completion")
		e.answerTopic(t, user, "verbal", qs, recent, 9, 0)
		if r := progress(t, e, token, "gre", "UTC", ""); r.body["weakTopic"] != nil {
			t.Fatalf("9 answers: %s", r.raw)
		}
		e.answerTopic(t, user, "verbal", qs, recent, 1, 1)
		wantWeakTopic(t, e, progress(t, e, token, "gre", "UTC", ""), "contrast-signals", "text_completion", 10, 10)
	})
	t.Run("below_seventy_percent", func(t *testing.T) {
		t.Parallel()
		e, token, user := setup(t, "weak-seventy")
		e.answerTopic(t, user, "quant", e.questionIDs(t, "numeric-values", "numeric_entry"), recent, 10, 7)
		if r := progress(t, e, token, "gre", "UTC", plainTrainingCapabilities); r.body["weakTopic"] != nil {
			t.Fatalf("70 percent is not weak: %s", r.raw)
		}
		e.exec(t, "UPDATE training_items SET correct=false WHERE training_id=(SELECT id FROM trainings WHERE user_id=$1 ORDER BY id LIMIT 1) AND position=0", user)
		wantWeakTopic(t, e, progress(t, e, token, "gre", "UTC", plainTrainingCapabilities), "numeric-values", "numeric_entry", 10, 60)
	})
	t.Run("lowest_accuracy", func(t *testing.T) {
		t.Parallel()
		e, token, user := setup(t, "weak-lowest")
		e.answerTopic(t, user, "verbal", e.questionIDs(t, "contrast-signals", "text_completion"), recent, 12, 8)
		// 7 из 10 — ровно 70 %, не кандидат.
		e.answerTopic(t, user, "verbal", e.questionIDs(t, "cause-effect", "text_completion"), recent, 10, 7)
		wantWeakTopic(t, e, progress(t, e, token, "gre", "UTC", ""), "contrast-signals", "text_completion", 12, float64(800)/12)
		e.answerTopic(t, user, "verbal", e.questionIDs(t, "cause-effect", "text_completion"), recent, 3, 0)
		wantWeakTopic(t, e, progress(t, e, token, "gre", "UTC", ""), "cause-effect", "text_completion", 13, float64(700)/13)
	})
	t.Run("tie_smaller_id", func(t *testing.T) {
		t.Parallel()
		e, token, user := setup(t, "weak-tie")
		// 3 из 10 и 6 из 20 — одинаковые 30 %: побеждает меньший id, а не объём ответов или порядок вставки.
		e.answerTopic(t, user, "verbal", e.questionIDs(t, "contrast-signals", "text_completion"), recent, 10, 3)
		e.answerTopic(t, user, "verbal", e.questionIDs(t, "cause-effect", "text_completion"), recent, 20, 6)
		wantWeakTopic(t, e, progress(t, e, token, "gre", "UTC", ""), "cause-effect", "text_completion", 20, 30)
	})
	t.Run("rolling_thirty_days", func(t *testing.T) {
		t.Parallel()
		e, token, user := setup(t, "weak-window")
		qs := e.questionIDs(t, "contrast-signals", "text_completion")
		boundary := now.Add(-30 * 24 * time.Hour)
		e.answerTopic(t, user, "verbal", qs, boundary, 10, 0)
		wantWeakTopic(t, e, progress(t, e, token, "gre", "UTC", ""), "contrast-signals", "text_completion", 10, 0)
		e.exec(t, "UPDATE training_items SET answered_at=$2 WHERE training_id=(SELECT id FROM trainings WHERE user_id=$1 ORDER BY id LIMIT 1) AND position=0", user, boundary.Add(-time.Microsecond))
		if r := progress(t, e, token, "gre", "UTC", ""); r.body["weakTopic"] != nil {
			t.Fatalf("answer older than 30 days counted: %s", r.raw)
		}
	})
	t.Run("client_capabilities", func(t *testing.T) {
		t.Parallel()
		e, token, user := setup(t, "weak-capabilities")
		var reading []string
		for _, qt := range []string{"select_in_passage", "multiple_choice_multi", "multiple_choice"} {
			reading = append(reading, e.questionIDs(t, "reading-evidence", qt)...)
		}
		// 10 ответов: select_in_passage — 6, multiple_choice_multi — 3, multiple_choice — 1.
		e.answerTopic(t, user, "verbal", reading, recent, 10, 1)
		e.answerTopic(t, user, "verbal", e.questionIDs(t, "contrast-signals", "text_completion"), recent, 10, 5)
		// Без заголовка — старые формы без текста: тема с текстом не предлагается.
		wantWeakTopic(t, e, progress(t, e, token, "gre", "UTC", ""), "contrast-signals", "text_completion", 10, 50)
		wantWeakTopic(t, e, progress(t, e, token, "gre", "UTC", plainTrainingCapabilities), "contrast-signals", "text_completion", 10, 50)
		wantWeakTopic(t, e, progress(t, e, token, "gre", "UTC", allTrainingCapabilities), "reading-evidence", "select_in_passage", 10, 10)
		// types сужает возможности: в теме остаются 3 ответа multiple_choice_multi — меньше порога.
		wantWeakTopic(t, e, progress(t, e, token, "gre", "UTC", allTrainingCapabilities, "multiple_choice_multi", "text_completion"), "contrast-signals", "text_completion", 10, 50)
		if r := progress(t, e, token, "gre", "UTC", allTrainingCapabilities, "numeric_entry"); r.body["weakTopic"] != nil {
			t.Fatalf("weak topic outside requested types: %s", r.raw)
		}
		// Точность разделов от возможностей клиента не зависит. Строки типов — только те, что клиент знает (заголовок;
		// без него — четыре прежних: text_completion и multiple_choice из этих ответов), query types их не сужает.
		r := progress(t, e, token, "gre", "UTC", "", "numeric_entry")
		if countsOf(section(t, r, "verbal")) != (counts{20, 6}) || len(r.body["types"].([]any)) != 2 {
			t.Fatalf("sections filtered or unknown types sent to a legacy client: %s", r.raw)
		}
		r = progress(t, e, token, "gre", "UTC", allTrainingCapabilities, "numeric_entry")
		if countsOf(section(t, r, "verbal")) != (counts{20, 6}) || len(r.body["types"].([]any)) != 4 {
			t.Fatalf("sections or types filtered by query types: %s", r.raw)
		}
	})
	t.Run("question_type", func(t *testing.T) {
		t.Parallel()
		e, token, user := setup(t, "weak-question-type")
		tc := e.questionIDs(t, "contrast-signals", "text_completion")
		se := e.questionIDs(t, "contrast-signals", "sentence_equivalence")[0]
		for i := range 5 {
			e.insertTraining(t, fixtureTraining{user: user, section: "verbal", started: recent.Add(-time.Minute), items: []fixtureItem{
				{question: tc[i%len(tc)], at: new(recent), correct: i == 0}, {question: se, at: new(recent), correct: false},
			}})
		}
		// Поровну — первый в перечислении договора, а не по алфавиту (sentence_… < text_…).
		wantWeakTopic(t, e, progress(t, e, token, "gre", "UTC", ""), "contrast-signals", "text_completion", 10, 10)
		e.insertTraining(t, fixtureTraining{user: user, section: "verbal", started: recent.Add(-time.Minute), items: []fixtureItem{{question: se, at: new(recent)}}})
		r := progress(t, e, token, "gre", "UTC", "")
		w := weakTopic(t, r)
		if w["questionType"] != "sentence_equivalence" || num(w["total"]) != 11 {
			t.Fatalf("majority type: %s", r.raw)
		}
	})
}

func calendarDays(t *testing.T, r resp) []int {
	t.Helper()
	if r.status != http.StatusOK {
		t.Fatalf("calendar: %d %s", r.status, r.raw)
	}
	var out []int
	for _, d := range r.body["days"].([]any) {
		out = append(out, num(d.(map[string]any)["day"]))
	}
	return out
}

// calendarMinutes — минуты по дням календаря в порядке days.
func calendarMinutes(t *testing.T, r resp) []int {
	t.Helper()
	var out []int
	for _, d := range r.body["days"].([]any) {
		out = append(out, num(d.(map[string]any)["minutes"]))
	}
	return out
}

func sameInts(a, b []int) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestProgressCalendar(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	e := newEnvWithClock(t, nil, func() time.Time { return now })
	e.seed(t)
	token, user := e.devSignIn(t, "progress-calendar", "")
	_, other := e.devSignIn(t, "progress-calendar-other", "")
	verbal := e.questionIDs(t, "contrast-signals", "text_completion")
	quant := append(e.questionIDs(t, "percents", "multiple_choice"), e.questionIDs(t, "geometry", "multiple_choice")...)
	one := func(started, answered time.Time) {
		t.Helper()
		e.insertTraining(t, fixtureTraining{user: user, section: "verbal", started: started, items: []fixtureItem{{question: verbal[0], at: new(answered)}}})
	}
	utc := func(month time.Month, day, hour, minute, second int) time.Time {
		return time.Date(2026, month, day, hour, minute, second, 0, time.UTC)
	}
	// Самый ранний ответ: 1 октября 00:30 в Токио, но ещё 30 сентября в UTC.
	one(utc(9, 30, 15, 29, 0), utc(9, 30, 15, 30, 0))
	// Интервал через полночь 1 ноября по Токио (15:00 UTC): ноябрю — только две минуты после полуночи.
	e.insertTraining(t, fixtureTraining{user: user, section: "verbal", started: utc(10, 31, 14, 58, 0), items: []fixtureItem{
		{question: verbal[0], at: new(utc(10, 31, 14, 59, 0))}, {question: verbal[1], at: new(utc(10, 31, 15, 2, 0))},
	}})
	// По 30 секунд около местной полуночи 5 ноября: минуты округляются после сложения.
	one(utc(11, 4, 14, 59, 29), utc(11, 4, 14, 59, 59))
	one(utc(11, 4, 14, 59, 30), utc(11, 4, 15, 0, 0))
	// «Проверка» с двумя Quant — лимит 210 секунд из 360 по интервалам.
	e.insertTraining(t, fixtureTraining{user: user, section: "quant", mode: "check", limit: new(210), started: utc(11, 10, 1, 0, 0), items: []fixtureItem{
		{question: quant[0], at: new(utc(11, 10, 1, 4, 0))}, {question: quant[1], at: new(utc(11, 10, 1, 6, 0))},
	}})
	one(utc(11, 30, 14, 58, 0), utc(11, 30, 14, 59, 0))
	// 1 декабря 00:00 по Токио — уже следующий месяц.
	one(utc(11, 30, 14, 59, 0), utc(11, 30, 15, 0, 0))
	// Без ответа, чужое и другой экзамен не считаются.
	e.insertTraining(t, fixtureTraining{user: user, section: "verbal", started: utc(11, 20, 1, 0, 0), items: []fixtureItem{{question: verbal[0]}}})
	e.answerTopic(t, other, "verbal", verbal, utc(11, 21, 1, 0, 0), 2, 0)
	e.insertTraining(t, fixtureTraining{user: user, exam: "toefl", section: "reading", started: utc(1, 5, 1, 0, 0), items: []fixtureItem{{question: verbal[0], at: new(utc(11, 22, 1, 0, 0))}}})

	r := calendar(t, e, token, "Asia/Tokyo", "2026-11")
	if days := calendarDays(t, r); !sameInts(days, []int{1, 4, 5, 10, 30}) || num(r.body["minutes"]) != 7 || r.body["month"] != "2026-11" || r.body["firstMonth"] != "2026-10" {
		t.Fatalf("Tokyo November: want days 1 4 5 10 30, 7 minutes (120+30+30+210+60 s), first 2026-10: %s", r.raw)
	}
	// Минуты дня — те же правила с окном в местные сутки: 1-е — две минуты после полуночи, 4-е — 30 секунд,
	// 5-е — 0 (старт до полуночи, ответ после — время до первого ответа из чужих суток не берётся), 10-е — лимит
	// 210 секунд, 30-е — минута. Сумма дней может быть меньше месяца: округление и края суток.
	if minutes := calendarMinutes(t, r); !sameInts(minutes, []int{2, 0, 0, 3, 1}) {
		t.Fatalf("Tokyo November day minutes: want 2 0 0 3 1: %s", r.raw)
	}
	r = calendar(t, e, token, "Asia/Tokyo", "2026-10")
	if days := calendarDays(t, r); !sameInts(days, []int{1, 31}) || num(r.body["minutes"]) != 2 || !sameInts(calendarMinutes(t, r), []int{1, 1}) {
		t.Fatalf("Tokyo October: %s", r.raw)
	}
	r = calendar(t, e, token, "UTC", "2026-11")
	if days := calendarDays(t, r); !sameInts(days, []int{4, 10, 30}) || r.body["firstMonth"] != "2026-09" {
		t.Fatalf("UTC November: %s", r.raw)
	}
	// Старт в ноябре, первый ответ в декабре: время до первого ответа из чужого окна не угадываем (WeekStats).
	if r := calendar(t, e, token, "Asia/Tokyo", "2026-12"); !sameInts(calendarDays(t, r), []int{1}) || num(r.body["minutes"]) != 0 {
		t.Fatalf("Tokyo December: %s", r.raw)
	}
	// Края диапазона месяцев договора — пустой ответ, а не ошибка.
	for _, month := range []string{"0000-01", "9999-12"} {
		if r := calendar(t, e, token, "Asia/Tokyo", month); len(calendarDays(t, r)) != 0 || num(r.body["minutes"]) != 0 || r.body["firstMonth"] != "2026-10" {
			t.Fatalf("month %s: %s", month, r.raw)
		}
	}
}

// Лимит «Проверки» кончился до полуночи, а интервал ответа идёт через неё: учтённая часть интервала — та, что до
// конца лимита, поэтому новым суткам не достаётся ничего, хотя по часам ответ уже в них.
func TestProgressCalendarDayLimitAcrossMidnight(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seed(t)
	token, user := e.devSignIn(t, "progress-calendar-day-limit", "")
	verbal := e.questionIDs(t, "contrast-signals", "text_completion")
	at := func(day, hour, minute int) time.Time { return time.Date(2026, 8, day, hour, minute, 0, 0, time.UTC) }
	// Лимит 120 секунд со старта 23:58: ответ в 23:59 — минута, ответ в 00:02 — остаток лимита 60 секунд, весь до
	// полуночи. Месяц — 120 секунд, 9-е — 60, 10-е — 0.
	e.insertTraining(t, fixtureTraining{user: user, section: "verbal", mode: "check", limit: new(120), started: at(9, 23, 58), items: []fixtureItem{
		{question: verbal[0], at: new(at(9, 23, 59))}, {question: verbal[1], at: new(at(10, 0, 2))},
	}})
	r := calendar(t, e, token, "UTC", "2026-08")
	if days := calendarDays(t, r); !sameInts(days, []int{9, 10}) || !sameInts(calendarMinutes(t, r), []int{1, 0}) || num(r.body["minutes"]) != 2 {
		t.Fatalf("want days 9 10 with 1 and 0 minutes, month 2: %s", r.raw)
	}
}

func TestProgressCalendarClockChanges(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seed(t)
	token, user := e.devSignIn(t, "progress-calendar-dst", "")
	verbal := e.questionIDs(t, "contrast-signals", "text_completion")
	for _, answered := range []time.Time{
		// 1 марта 00:00 CET, 30 марта 00:30 CEST (по CET это ещё 29-е), 31 марта 23:59 CEST, 1 апреля 00:00 CEST.
		time.Date(2026, 2, 28, 23, 0, 0, 0, time.UTC), time.Date(2026, 3, 29, 22, 30, 0, 0, time.UTC),
		time.Date(2026, 3, 31, 21, 59, 0, 0, time.UTC), time.Date(2026, 3, 31, 22, 0, 0, 0, time.UTC),
		// Apia перешла через линию дат: после 29 декабря 2011 года (UTC−10) сразу 31-е (UTC+14), 30-го не было.
		time.Date(2011, 12, 29, 10, 0, 0, 0, time.UTC), time.Date(2011, 12, 30, 10, 30, 0, 0, time.UTC),
	} {
		e.insertTraining(t, fixtureTraining{user: user, section: "verbal", started: answered.Add(-time.Minute), items: []fixtureItem{{question: verbal[0], at: new(answered)}}})
	}
	if days := calendarDays(t, calendar(t, e, token, "Europe/Berlin", "2026-03")); !sameInts(days, []int{1, 30, 31}) {
		t.Fatalf("Berlin March: %v", days)
	}
	if days := calendarDays(t, calendar(t, e, token, "Europe/Berlin", "2026-04")); !sameInts(days, []int{1}) {
		t.Fatalf("Berlin April: %v", days)
	}
	r := calendar(t, e, token, "Pacific/Apia", "2011-12")
	if days := calendarDays(t, r); !sameInts(days, []int{29, 31}) || r.body["firstMonth"] != "2011-12" {
		t.Fatalf("Apia December 2011: %s", r.raw)
	}
}
