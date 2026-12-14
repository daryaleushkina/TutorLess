package migrations_test

import "testing"

// learnable_words — прежнее правило шести запросов «Учить слова»: одобренное слово с карточкой (хотя бы одно значение).
// Черновик и слово без значений в занятие не идут. Откат убирает представление.
func TestLearnableWordsMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool, provider := migrateTo(t, 25)
	exec, _ := sqlChecks(t, pool)
	exec(`INSERT INTO words (exam_id, lemma, rank, status, senses) VALUES
		('gre', 'carded', 1, 'approved', '[{"definition": "d"}]'),
		('gre', 'bare', 2, 'approved', '[]'),
		('gre', 'drafted', 3, 'draft', '[{"definition": "d"}]')`)
	var lemmas []string
	rows, err := pool.Query(ctx, `SELECT lemma FROM learnable_words ORDER BY rank`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var l string
		if err := rows.Scan(&l); err != nil {
			t.Fatal(err)
		}
		lemmas = append(lemmas, l)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if len(lemmas) != 1 || lemmas[0] != "carded" {
		t.Fatalf("learnable words = %v, want only the approved word with a card", lemmas)
	}
	if _, err := provider.DownTo(ctx, 24); err != nil {
		t.Fatalf("down: %v", err)
	}
	var left int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_class WHERE relname = 'learnable_words'`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("after down: %d, %v", left, err)
	}
}
