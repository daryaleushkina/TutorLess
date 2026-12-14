package migrations_test

import (
	"strings"
	"testing"
)

// question_fits — прежнее правило шести запросов слово в слово, и планировщик встраивает функцию: в плане условие по
// столбцам q, а не вызов, поэтому индексы и оценки строк у запросов прежние. Откат убирает функцию.
func TestQuestionFitsMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool, provider := migrateTo(t, 23)
	for _, c := range []struct {
		typ, passage, figure string // пусто — NULL
		withPassage, figures bool
		want                 bool
	}{
		{"text_completion", "", "", false, false, true},
		{"numeric_entry", "", "", false, false, false}, // тип не объявлен
		{"multiple_choice", "p1", "", false, false, false},
		{"multiple_choice", "p1", "", true, false, true},
		{"multiple_choice", "", "f1", true, false, false},
		{"multiple_choice", "", "f1", false, true, true},
	} {
		var got bool
		err := pool.QueryRow(ctx, `SELECT question_fits($1, NULLIF($2, ''), NULLIF($3, ''),
			ARRAY['text_completion', 'multiple_choice'], $4, $5)`, c.typ, c.passage, c.figure, c.withPassage, c.figures).Scan(&got)
		if err != nil || got != c.want {
			t.Errorf("question_fits(%+v) = %v, %v; want %v", c, got, err, c.want)
		}
	}

	var plan strings.Builder
	rows, err := pool.Query(ctx, `EXPLAIN (VERBOSE, COSTS OFF) SELECT q.id FROM questions q
		WHERE question_fits(q.question_type, q.passage_id, q.figure_id, ARRAY['text_completion'], false, true)`)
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
	if strings.Contains(plan.String(), "question_fits") || !strings.Contains(plan.String(), "passage_id IS NULL") {
		t.Fatalf("question_fits is not inlined:\n%s", plan.String())
	}

	if _, err := provider.DownTo(ctx, 22); err != nil {
		t.Fatalf("down: %v", err)
	}
	var exists bool
	if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'question_fits')`).Scan(&exists); err != nil || exists {
		t.Fatalf("after down: function exists = %v, %v", exists, err)
	}
}
