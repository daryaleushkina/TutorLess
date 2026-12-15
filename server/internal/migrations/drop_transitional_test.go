package migrations_test

import "testing"

// 00028: переходное s2b убрано. Срок слова — только due_on: due_at больше не нужен оценённому слову и не переносится
// в due_on, полная память FSRS по-прежнему обязательна; текст эссе без новой версии больше не поднимает её сам, число
// слов обязательно. Откат возвращает due_at из due_on и триггеры старого кода.
func TestDropTransitionalMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool, provider := migrateTo(t, 27)
	exec, fails := sqlChecks(t, pool)
	text := func(query string, args ...any) string {
		t.Helper()
		var v string
		if err := pool.QueryRow(ctx, query, args...).Scan(&v); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
		return v
	}
	const (
		user  = "00000000-0000-4000-8000-0000000000e1"
		word  = "00000000-0000-4000-8000-0000000000e2"
		other = "00000000-0000-4000-8000-0000000000e4"
		essay = "00000000-0000-4000-8000-0000000000e3"
	)
	exec(`INSERT INTO users (id, name) VALUES ('` + user + `', 'Ученик')`)
	exec(`INSERT INTO words (id, exam_id, lemma, rank, status, senses)
		VALUES ('` + word + `', 'gre', 'zorble', 1, 'approved', '[]'), ('` + other + `', 'gre', 'flimble', 2, 'approved', '[]')`)
	exec(`INSERT INTO user_words (user_id, word_id, exam_id, state, stability, difficulty, due_on, due_at, reps, last_review_at)
		VALUES ('` + user + `', '` + word + `', 'gre', 'review', 3, 5, '2026-12-20', '2026-12-20 00:00+00', 1, now())`)
	exec(`INSERT INTO essays (id, user_id, kind, claim, instructions, body, words, timed, started_at, saved_at)
		VALUES ('` + essay + `', '` + user + `', 'training', 'Claim.', 'Write.', 'One two.', 2, true, now(), now())`)

	if _, err := provider.UpTo(ctx, 28); err != nil {
		t.Fatalf("up: %v", err)
	}
	if got := text(`SELECT due_on::text FROM user_words WHERE word_id = $1`, word); got != "2026-12-20" {
		t.Fatalf("due day after up: %s", got)
	}
	// Половинчатая память FSRS и оценённое слово без срока — по-прежнему отказ.
	fails("23514", `UPDATE user_words SET stability = NULL WHERE word_id = '`+word+`'`)
	fails("23514", `UPDATE user_words SET due_on = NULL WHERE word_id = '`+word+`'`)
	fails("23502", `UPDATE essays SET words = NULL WHERE id = '`+essay+`'`)
	// Текст без новой версии — версия та, что записал код (триггера старого кода нет).
	exec(`UPDATE essays SET body = 'Other text.' WHERE id = '` + essay + `'`)
	if got := text(`SELECT revision::text || ' ' || words::text FROM essays WHERE id = $1`, essay); got != "1 2" {
		t.Fatalf("essay after a bare body write: %s", got)
	}
	// Оценка этой сборки — без due_at; запись прежней сборки в due_at срок не трогает.
	exec(`INSERT INTO user_words (user_id, word_id, exam_id, state, stability, difficulty, due_on, reps, last_review_at)
		VALUES ('` + user + `', '` + other + `', 'gre', 'review', 3, 5, '2026-12-21', 1, now())`)
	exec(`UPDATE user_words SET due_at = '2026-12-25 08:00+00' WHERE word_id = '` + word + `'`)
	if got := text(`SELECT due_on::text FROM user_words WHERE word_id = $1`, word); got != "2026-12-20" {
		t.Fatalf("due day after a due_at write: %s", got)
	}

	if _, err := provider.DownTo(ctx, 27); err != nil {
		t.Fatalf("down: %v", err)
	}
	if got := text(`SELECT to_char(due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') FROM user_words WHERE word_id = $1`, other); got != "2026-12-21 00:00" {
		t.Fatalf("due_at after down: %s", got)
	}
	// Старый код снова пишет только due_at и меняет текст без версии — триггеры вернулись.
	exec(`UPDATE user_words SET due_at = '2026-12-25 08:00+00' WHERE word_id = '` + word + `'`)
	exec(`UPDATE essays SET body = 'Old code text.' WHERE id = '` + essay + `'`)
	if got := text(`SELECT (SELECT due_on::text FROM user_words WHERE word_id = $1) || ' ' || revision::text || ' ' || coalesce(words::text, 'null')
		FROM essays WHERE id = $2`, word, essay); got != "2026-12-25 2 null" {
		t.Fatalf("old code writes after down: %s", got)
	}
}
