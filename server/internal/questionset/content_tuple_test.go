package questionset

import (
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// Кортеж «содержимое задания» повторён в запросах импорта трижды (questions.sql): каждый список — ровно все столбцы
// questions, кроме служебных. Новый столбец, забытый в одном месте, иначе молча пропускался бы при сверке импорта.
func TestContentTupleCoversQuestionColumns(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	rows, err := pool.Query(t.Context(), `SELECT column_name FROM information_schema.columns
		WHERE table_schema = current_schema() AND table_name = 'questions' ORDER BY ordinal_position`)
	if err != nil {
		t.Fatal(err)
	}
	var want []string
	for rows.Next() {
		var c string
		if err := rows.Scan(&c); err != nil {
			t.Fatal(err)
		}
		if !slices.Contains([]string{"id", "status", "usage", "created_at", "updated_at"}, c) {
			want = append(want, c)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	slices.Sort(want)

	raw, err := os.ReadFile("../db/queries/questions.sql")
	if err != nil {
		t.Fatal(err)
	}
	sql := string(raw)
	// Списки после «WHERE (» и «IS DISTINCT FROM (» в ImportQuestion и «SELECT status,\n  (» в QuestionImportState.
	tuples := regexp.MustCompile(`(?s)(?:WHERE|IS DISTINCT FROM|SELECT status,)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)`).FindAllStringSubmatch(sql, -1)
	if len(tuples) != 4 {
		t.Fatalf("found %d content tuples in questions.sql, want ImportQuestion's two and QuestionImportState's two", len(tuples))
	}
	for _, m := range tuples {
		var got []string
		for part := range strings.SplitSeq(m[1], ",") {
			col := strings.TrimSpace(part)
			col = strings.TrimPrefix(strings.TrimPrefix(col, "questions."), "excluded.")
			if i := strings.Index(col, "sqlc.narg("); i >= 0 {
				col = col[i+len("sqlc.narg("):]
			} else if i := strings.Index(col, "sqlc.arg("); i >= 0 {
				col = col[i+len("sqlc.arg("):]
			}
			col, _, _ = strings.Cut(col, ")")
			got = append(got, col)
		}
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Errorf("content tuple %q\n  has %v\n want %v", strings.Join(strings.Fields(m[1]), " "), got, want)
		}
	}
}
