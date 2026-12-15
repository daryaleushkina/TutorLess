package migrations_test

import (
	"testing"
)

// 00029 (#119): мостики к прежней сборке убраны — копий раскладки пробника и их триггера нет, у слов нет audio_key, у
// слов ученика нет due_at, learnable_words работает без audio_key. Откат возвращает их для сборки 00028: due_at — из
// due_on, копии — из версий раскладки.
func TestDropBridgesMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool, provider := migrateTo(t, 28)
	exec, _ := sqlChecks(t, pool)
	text := func(query string, args ...any) string {
		t.Helper()
		var v string
		if err := pool.QueryRow(ctx, query, args...).Scan(&v); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
		return v
	}
	const (
		user = "00000000-0000-4000-8000-0000000000f1"
		word = "00000000-0000-4000-8000-0000000000f2"
	)
	exec(`INSERT INTO users (id, name) VALUES ('` + user + `', 'Ученик')`)
	exec(`INSERT INTO words (id, exam_id, lemma, rank, status, senses, audio_key)
		VALUES ('` + word + `', 'gre', 'zorble', 1, 'approved', '[{"definition":"A fixture.","translation":"Объект."}]', 'gre/zorble')`)
	exec(`INSERT INTO user_words (user_id, word_id, exam_id, state, stability, difficulty, due_on, reps, last_review_at)
		VALUES ('` + user + `', '` + word + `', 'gre', 'review', 3, 5, '2026-12-20', 1, now())`)

	present := `SELECT concat_ws(',',
		to_regclass('mock_attempt_items')::text,
		(SELECT tgname FROM pg_trigger WHERE tgname = 'mock_attempts_layout_default'),
		(SELECT 'words.audio_key' FROM information_schema.columns WHERE table_name = 'words' AND column_name = 'audio_key'),
		(SELECT 'user_words.due_at' FROM information_schema.columns WHERE table_name = 'user_words' AND column_name = 'due_at'))`

	if _, err := provider.UpTo(ctx, 29); err != nil {
		t.Fatal(err)
	}
	if got := text(present); got != "" {
		t.Fatalf("after 00029 still present: %s", got)
	}
	if got := text(`SELECT lemma FROM learnable_words WHERE id = $1`, word); got != "zorble" {
		t.Fatalf("learnable_words after 00029: %s", got)
	}
	if got := text(`SELECT due_on::text FROM user_words WHERE word_id = $1`, word); got != "2026-12-20" {
		t.Fatalf("due day after 00029: %s", got)
	}

	if _, err := provider.DownTo(ctx, 28); err != nil {
		t.Fatal(err)
	}
	if got := text(present); got != "mock_attempt_items,mock_attempts_layout_default,words.audio_key,user_words.due_at" {
		t.Fatalf("after down: %s", got)
	}
	if got := text(`SELECT to_char(due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') FROM user_words WHERE word_id = $1`, word); got != "2026-12-20 00:00" {
		t.Fatalf("due_at after down: %s", got)
	}
	// Представление снова со всеми столбцами слов: прежняя сборка читала его через w.*.
	if got := text(`SELECT count(*)::text FROM information_schema.columns WHERE table_name = 'learnable_words' AND column_name = 'audio_key'`); got != "1" {
		t.Fatalf("learnable_words.audio_key after down: %s", got)
	}
}
