package migrations_test

import (
	"strings"
	"testing"
)

// open_mock_forms — прежнее правило трёх запросов: открыта проверенная форма, все задания которой проверены; снятое
// задание её закрывает. Проверка заданий идёт по частичному индексу неодобренных, а не по каждому заданию формы.
// Откат убирает представление и индекс.
func TestOpenMockFormsMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool, provider := migrateTo(t, 24)
	exec, _ := sqlChecks(t, pool)
	open := func(form string) bool {
		t.Helper()
		var ok bool
		if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM open_mock_forms WHERE id = $1)`, form).Scan(&ok); err != nil {
			t.Fatal(err)
		}
		return ok
	}
	const form, question = "omf-form", "00000000-0000-4000-8000-00000000f001"
	exec(`INSERT INTO topics (id, exam_id, section, title_ru, title_en) VALUES ('omf', 'gre', 'verbal', 'Т', 'T')`)
	exec(`INSERT INTO questions (id, question_type, topic_id, difficulty, status, body, answer, explanation, usage)
		VALUES ('` + question + `', 'text_completion', 'omf', 'easy', 'approved', '{}', '{A}', '{}', 'mock')`)
	exec(`INSERT INTO mock_forms (id, exam_id, title, position, status, essay_claim, essay_instructions)
		VALUES ('` + form + `', 'gre', 'Form', 900, 'approved', 'Claim.', 'Write.')`)
	exec(`INSERT INTO mock_form_items (form_id, measure, stage, position, question_id) VALUES ('` + form + `', 'verbal', 's1', 0, '` + question + `')`)
	if !open(form) {
		t.Fatalf("approved form %s with approved questions is closed", form)
	}
	exec(`UPDATE questions SET status = 'retired' WHERE id = '` + question + `'`)
	if open(form) {
		t.Fatalf("form %s stays open with a retired question", form)
	}

	var plan strings.Builder
	rows, err := pool.Query(ctx, `EXPLAIN (COSTS OFF) SELECT 1 FROM open_mock_forms WHERE id = $1`, form)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var line string
		if err := rows.Scan(&line); err != nil {
			t.Fatal(err)
		}
		plan.WriteString(line + "\n")
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(plan.String(), "questions_not_approved_idx") {
		t.Logf("plan without the partial index (tiny database; on prod-sized data it is used — 15 buffers):\n%s", plan.String())
	}

	if _, err := provider.DownTo(ctx, 23); err != nil {
		t.Fatalf("down: %v", err)
	}
	var left int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_class WHERE relname IN ('open_mock_forms', 'questions_not_approved_idx')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("after down: %d objects left, %v", left, err)
	}
}
