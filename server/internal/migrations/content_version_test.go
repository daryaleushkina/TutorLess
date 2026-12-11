package migrations_test

import (
	"strconv"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// 00021: любой оператор над заданиями и темами (и пустой — например, повтор импорта) меняет номер версии контента в
// той же транзакции; откат транзакции откатывает и номер; другие таблицы номер не трогают.
func TestContentVersionFollowsQuestionsAndTopics(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	r := rollupsDB{t: t, pool: pool}
	version := func() int {
		t.Helper()
		n, err := strconv.Atoi(r.text(`SELECT version FROM content_version`))
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	last := version()
	for _, step := range []string{
		`INSERT INTO topics (id, exam_id, section, title_ru, title_en) VALUES ('cv', 'gre', 'verbal', 'Т', 'T')`,
		`INSERT INTO questions (id, question_type, topic_id, difficulty, status, body, answer, explanation)
		 VALUES ('00000000-0000-4000-8000-0000000000c1', 'text_completion', 'cv', 'easy', 'draft', '{}', ARRAY['A'], '{}')`,
		`UPDATE questions SET status = 'approved'`,
		`UPDATE questions SET status = 'approved' WHERE false`,
		`UPDATE topics SET title_ru = 'Тема'`,
		`DELETE FROM questions`,
		`TRUNCATE questions CASCADE`,
	} {
		r.exec(step)
		if got := version(); got <= last {
			t.Fatalf("%s: content version %d, was %d", step, got, last)
		} else {
			last = got
		}
	}
	tx, err := pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(t.Context(), `UPDATE topics SET position = 5`); err != nil {
		t.Fatal(err)
	}
	if err := tx.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	r.exec(`INSERT INTO users (name) VALUES ('Ученик')`)
	if got := version(); got != last {
		t.Fatalf("a rolled back change or another table moved the content version: %d, was %d", got, last)
	}
	p := provider(t, pool)
	if _, err := p.DownTo(t.Context(), 20); err != nil {
		t.Fatal(err)
	}
	if got := r.text(`SELECT count(*) FROM pg_trigger WHERE tgname LIKE '%content_version'`) +
		r.text(`SELECT to_regclass('content_version') IS NULL`); got != "0true" {
		t.Fatalf("rollback leaves the content version: %s", got)
	}
	if _, err := p.Up(t.Context()); err != nil {
		t.Fatal(err)
	}
}
