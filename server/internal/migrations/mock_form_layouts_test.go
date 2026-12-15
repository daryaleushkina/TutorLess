package migrations_test

import (
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// 00027: раскладки — версии. Перенос: форма и попытки с той же раскладкой делят версию, попытки с прежней раскладкой —
// свою, попытка без копии — пустую. Попытка прежней сборки (без layout_id) получает действующую версию формы; версия
// неизменна и принадлежит своей форме. Раскладку, записанную кем угодно (импорт прежней сборки пишет только
// mock_form_items), база при коммите снимает новой версией — если она изменилась. Откат возвращает копию попыткам,
// созданным без неё.
func TestMockFormLayoutsMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool, provider := migrateTo(t, 26)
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
		q1, q2, q3 = "00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000000a2", "00000000-0000-4000-8000-0000000000a3"
		q4, q5     = "00000000-0000-4000-8000-0000000000a4", "00000000-0000-4000-8000-0000000000a5"
		user       = "00000000-0000-4000-8000-0000000000b1"
		same       = "00000000-0000-4000-8000-0000000000c1" // копия = действующая раскладка
		old1, old2 = "00000000-0000-4000-8000-0000000000c2", "00000000-0000-4000-8000-0000000000c3"
		bare       = "00000000-0000-4000-8000-0000000000c4" // без копии
	)
	exec(`INSERT INTO topics (id, exam_id, section, title_ru, title_en) VALUES ('mfl', 'gre', 'verbal', 'Т', 'T')`)
	for _, q := range []string{q1, q2, q3, q4, q5} {
		exec(`INSERT INTO questions (id, question_type, topic_id, difficulty, status, body, answer, explanation, usage)
			VALUES ('` + q + `', 'text_completion', 'mfl', 'easy', 'approved', '{}', '{A}', '{}', 'mock')`)
	}
	exec(`INSERT INTO mock_forms (id, exam_id, title, position, status, essay_claim, essay_instructions)
		VALUES ('mfl', 'gre', 'Form', 900, 'approved', 'Claim.', 'Write.'),
		       ('other', 'gre', 'Other', 901, 'approved', 'Claim.', 'Write.')`)
	exec(`INSERT INTO mock_form_items (form_id, measure, stage, position, question_id)
		VALUES ('mfl', 'verbal', 's1', 0, '` + q1 + `'), ('mfl', 'verbal', 's1', 1, '` + q2 + `')`)
	exec(`INSERT INTO users (id, name) VALUES ('` + user + `', 'Ученик')`)
	for _, a := range []string{same, old1, old2, bare} {
		finished := "now()"
		if a == bare {
			finished = "NULL"
		}
		exec(`INSERT INTO mock_attempts (id, user_id, form_id, scope, scale, percentile_edition, essay_claim, essay_instructions, started_at, finished_at)
			VALUES ('` + a + `', '` + user + `', 'mfl', 'verbal', 'pp1-community', 'ets-2026-27', 'Claim.', 'Write.', now(), ` + finished + `)`)
	}
	exec(`INSERT INTO mock_attempt_items (attempt_id, measure, stage, position, question_id)
		VALUES ('` + same + `', 'verbal', 's1', 0, '` + q1 + `'), ('` + same + `', 'verbal', 's1', 1, '` + q2 + `'),
		       ('` + old1 + `', 'verbal', 's1', 0, '` + q1 + `'), ('` + old1 + `', 'verbal', 's1', 1, '` + q3 + `'),
		       ('` + old2 + `', 'verbal', 's1', 0, '` + q1 + `'), ('` + old2 + `', 'verbal', 's1', 1, '` + q3 + `')`)

	if _, err := provider.UpTo(ctx, 27); err != nil {
		t.Fatalf("up: %v", err)
	}
	layoutOf := func(attempt string) string {
		t.Helper()
		return text(`SELECT layout_id::text FROM mock_attempts WHERE id = $1`, attempt)
	}
	itemsOf := func(layout string) string {
		t.Helper()
		return text(`SELECT coalesce(string_agg(question_id::text, ',' ORDER BY position), '') FROM mock_layout_items WHERE layout_id::text = $1`, layout)
	}
	current := text(`SELECT layout_id::text FROM mock_forms WHERE id = 'mfl'`)
	if itemsOf(current) != q1+","+q2 || layoutOf(same) != current {
		t.Fatalf("form layout %s = %s, attempt with the same copy on %s", current, itemsOf(current), layoutOf(same))
	}
	if layoutOf(old1) == current || layoutOf(old1) != layoutOf(old2) || itemsOf(layoutOf(old1)) != q1+","+q3 {
		t.Fatalf("attempts with the previous layout: %s and %s (%s)", layoutOf(old1), layoutOf(old2), itemsOf(layoutOf(old1)))
	}
	if l := layoutOf(bare); l == current || l == layoutOf(old1) || itemsOf(l) != "" {
		t.Fatalf("attempt without a copy: layout %s (%s)", l, itemsOf(l))
	}
	if got := text(`SELECT count(*)::text FROM mock_form_layouts`); got != "3" {
		t.Fatalf("%s layout versions, want 3", got)
	}

	// Попытка без layout_id (прежняя сборка) — действующая версия формы.
	exec(`UPDATE mock_attempts SET finished_at = now() WHERE id = '` + bare + `'`)
	const legacy = "00000000-0000-4000-8000-0000000000c5"
	exec(`INSERT INTO mock_attempts (id, user_id, form_id, scope, scale, percentile_edition, essay_claim, essay_instructions, started_at)
		VALUES ('` + legacy + `', '` + user + `', 'mfl', 'verbal', 'pp1-community', 'ets-2026-27', 'Claim.', 'Write.', now())`)
	if layoutOf(legacy) != current {
		t.Fatalf("legacy attempt on layout %s, want %s", layoutOf(legacy), current)
	}
	// Новые версии получают id после перенесённых; версия неизменна и только своей формы.
	if next := text(`INSERT INTO mock_form_layouts (form_id) VALUES ('other') RETURNING id::text`); next != "4" {
		t.Fatalf("next layout id = %s, want 4", next)
	}
	fails("23001", `UPDATE mock_layout_items SET position = position`)
	fails("23001", `DELETE FROM mock_form_layouts WHERE form_id = 'other'`)
	fails("23503", `UPDATE mock_forms SET layout_id = `+current+` WHERE id = 'other'`)
	fails("23503", `UPDATE mock_attempts SET layout_id = 4 WHERE id = '`+same+`'`)

	// Импорт прежней сборки (только mock_form_items) во время создания её попытки: попытка берёт версию из снимка своего
	// оператора — той раскладки, которую копирует, а форма после коммита импорта — новую версию.
	// Оператор попытки берёт снимок, затем ждёт рекомендательный замок, а импорт тем временем фиксируется.
	exec(`UPDATE mock_attempts SET finished_at = now() WHERE id = '` + legacy + `'`)
	const racer = "00000000-0000-4000-8000-0000000000c6"
	hold, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(ctx) }()
	if _, err := hold.Exec(ctx, `SELECT pg_advisory_xact_lock(727027)`); err != nil {
		t.Fatal(err)
	}
	created := make(chan error, 1)
	go func() {
		_, err := pool.Exec(ctx, `INSERT INTO mock_attempts (id, user_id, form_id, scope, scale, percentile_edition, essay_claim, essay_instructions, started_at)
			SELECT '`+racer+`', '`+user+`', 'mfl', 'verbal', 'pp1-community', 'ets-2026-27', 'Claim.', 'Write.', now()
			FROM (SELECT pg_advisory_xact_lock(727027)) l`)
		created <- err
	}()
	waitForAdvisoryWaiter(t, pool, "the attempt of the previous build", created)
	reimport := func(second string) {
		t.Helper()
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		for _, q := range []string{
			`DELETE FROM mock_form_items WHERE form_id = 'mfl'`,
			`INSERT INTO mock_form_items (form_id, measure, stage, position, question_id)
				VALUES ('mfl', 'verbal', 's1', 0, '` + q1 + `'), ('mfl', 'verbal', 's1', 1, '` + second + `')`,
		} {
			if _, err := tx.Exec(ctx, q); err != nil {
				t.Fatalf("%s: %v", q, err)
			}
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
	}
	reimport(q3)
	if err := hold.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-created; err != nil {
		t.Fatal(err)
	}
	reimported := text(`SELECT layout_id::text FROM mock_forms WHERE id = 'mfl'`)
	if layoutOf(racer) != current || itemsOf(reimported) != q1+","+q3 {
		t.Fatalf("attempt during an import on %s (want %s); form after it on %s (%s)", layoutOf(racer), current, reimported, itemsOf(reimported))
	}
	// Та же раскладка заново — версия прежняя; раскладка новой формы — её первая версия.
	reimport(q3)
	if got := text(`SELECT layout_id::text FROM mock_forms WHERE id = 'mfl'`); got != reimported {
		t.Fatalf("an unchanged layout got version %s, want %s", got, reimported)
	}
	exec(`INSERT INTO mock_form_items (form_id, measure, stage, position, question_id) VALUES ('other', 'verbal', 's1', 0, '` + q2 + `')`)
	if l := text(`SELECT coalesce(layout_id::text, '') FROM mock_forms WHERE id = 'other'`); itemsOf(l) != q2 {
		t.Fatalf("new form layout %q (%s)", l, itemsOf(l))
	}
	// Две транзакции правят разные места одной формы и фиксируются разом (форма занята третьей, пока обе не дошли до
	// снимка): снимки идут по очереди, и версия формы — обе правки.
	busy, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = busy.Rollback(ctx) }()
	if _, err := busy.Exec(ctx, `SELECT 1 FROM mock_forms WHERE id = 'mfl' FOR UPDATE`); err != nil {
		t.Fatal(err)
	}
	edits := make(chan error, 2)
	for position, q := range []string{q4, q5} {
		go func() {
			tx, err := pool.Begin(ctx)
			if err == nil {
				if _, err = tx.Exec(ctx, `UPDATE mock_form_items SET question_id = $1 WHERE form_id = 'mfl' AND position = $2`, q, position); err == nil {
					err = tx.Commit(ctx)
				}
				_ = tx.Rollback(ctx)
			}
			edits <- err
		}()
	}
	waitForLockWaiters(t, pool, 2, edits)
	if err := busy.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := <-edits; err != nil {
			t.Fatal(err)
		}
	}
	if l := text(`SELECT layout_id::text FROM mock_forms WHERE id = 'mfl'`); itemsOf(l) != q4+","+q5 {
		t.Fatalf("form after two concurrent edits on %s (%s), want both", l, itemsOf(l))
	}

	if _, err := provider.DownTo(ctx, 26); err != nil {
		t.Fatalf("down: %v", err)
	}
	// Попытка, созданная без копии, получила её из своей версии; копии остальных — прежние.
	for _, a := range []string{legacy, old1} {
		if got := text(`SELECT count(*)::text FROM mock_attempt_items WHERE attempt_id = $1`, a); got != "2" {
			t.Fatalf("after down: attempt %s has %s items, want 2", a, got)
		}
	}
	if got := text(`SELECT count(*)::text FROM open_mock_forms WHERE id = 'mfl'`); got != "1" {
		t.Fatalf("after down: open forms view %s", got)
	}
	if got := text(`SELECT count(*)::text FROM pg_class WHERE relname IN ('mock_form_layouts', 'mock_layout_items')`); got != "0" {
		t.Fatalf("after down: %s layout tables left", got)
	}
}

// waitForLockWaiters ждёт, пока в базе теста n сеансов не встанут в очередь за замком; done — их итоги: вернувшийся
// раньше значит, что ждать было нечего.
func waitForLockWaiters(t *testing.T, pool *pgxpool.Pool, n int, done <-chan error) {
	t.Helper()
	for waiting := 0; waiting < n; {
		select {
		case err := <-done:
			t.Fatalf("a transaction did not wait for the form: %v", err)
		default:
		}
		err := pool.QueryRow(t.Context(), `SELECT count(DISTINCT l.pid) FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
			WHERE NOT l.granted AND a.datname = current_database()`).Scan(&waiting)
		if err != nil {
			t.Fatal(err)
		}
	}
}
