package migrations_test

import (
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/pgerr"
)

// Шкала и издание перцентилей — неизменяемые версии: строки не меняют и не удаляют (даже пустым оператором),
// опубликованную версию (действующую или уже в попытке) не дополняют, у версии меняется только active, новая версия
// наполняется до включения. Сервер держит версии в памяти по id — на этом правиле. Откат убирает триггеры.
func TestScoreVersionsMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool, provider := migrateTo(t, 26)
	exec, fails := sqlChecks(t, pool)
	const restrict = "23001"

	exec(`INSERT INTO score_scales (id, exam_id, source, half_width_verbal, half_width_quant) VALUES ('sv-unused', 'gre', 'test', 8, 7)`)
	exec(`INSERT INTO score_percentile_editions (id, exam_id, window_start, window_end, source_url)
		VALUES ('sv-unused', 'gre', '2023-07-01', '2026-06-30', 'https://example.com')`)
	for _, q := range []string{
		`UPDATE score_conversions SET scaled = scaled WHERE scale = 'pp1-community'`,
		`DELETE FROM score_conversions WHERE scale = 'no-such-scale'`,
		`TRUNCATE score_conversions`,
		`UPDATE score_percentiles SET percentile = percentile WHERE edition = 'ets-2026-27'`,
		`DELETE FROM score_percentiles WHERE edition = 'no-such-edition'`,
		`UPDATE score_scales SET half_width_verbal = 9 WHERE id = 'pp1-community'`,
		`UPDATE score_scales SET active = false, source = 'changed' WHERE id = 'pp1-community'`,
		`DELETE FROM score_scales WHERE id = 'sv-unused'`,
		`UPDATE score_percentile_editions SET source_url = 'https://example.org' WHERE id = 'ets-2026-27'`,
		`DELETE FROM score_percentile_editions WHERE id = 'sv-unused'`,
	} {
		fails(restrict, q)
	}

	// Действующую версию не дополняют.
	fails(restrict, `INSERT INTO score_conversions (scale, measure, tier, raw, scaled) VALUES ('pp1-community', 'verbal', 'medium', 0, 130)`)
	fails(restrict, `INSERT INTO score_percentiles (edition, measure, score, percentile) VALUES ('ets-2026-27', 'verbal', 129.5, 1)`)
	// Новая версия наполняется до включения; включение ждёт конца наполнения (строка версии занята), смена
	// действующей — только флагом.
	fill := func(insert, activate string) {
		t.Helper()
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if _, err := tx.Exec(ctx, insert); err != nil {
			t.Fatalf("%s: %v", insert, err)
		}
		other, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = other.Rollback(ctx) }()
		if _, err := other.Exec(ctx, `SET LOCAL lock_timeout = '100ms'`); err != nil {
			t.Fatal(err)
		}
		if _, err := other.Exec(ctx, activate); pgerr.Code(err) != "55P03" {
			t.Fatalf("%s while the version is being filled: %v, want lock_not_available", activate, err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
	}
	fill(`INSERT INTO score_conversions (scale, measure, tier, raw, scaled) VALUES ('sv-unused', 'verbal', 'easy', 0, 130)`,
		`UPDATE score_scales SET active = true WHERE id = 'sv-unused'`)
	fill(`INSERT INTO score_percentiles (edition, measure, score, percentile) VALUES ('sv-unused', 'verbal', 130, 1)`,
		`UPDATE score_percentile_editions SET active = true WHERE id = 'sv-unused'`)
	exec(`UPDATE score_scales SET active = false WHERE id = 'pp1-community'`)
	exec(`UPDATE score_scales SET active = true WHERE id = 'sv-unused'`)
	exec(`UPDATE score_percentile_editions SET active = false WHERE id = 'ets-2026-27'`)
	exec(`UPDATE score_percentile_editions SET active = true WHERE id = 'sv-unused'`)
	fails(restrict, `INSERT INTO score_conversions (scale, measure, tier, raw, scaled) VALUES ('sv-unused', 'verbal', 'easy', 1, 130)`)
	// Снятая версия, записанная в попытку, — тоже опубликована: её мог прочитать итог.
	exec(`INSERT INTO users (id, name) VALUES ('00000000-0000-4000-8000-0000000000d1', 'Ученик')`)
	exec(`INSERT INTO mock_forms (id, exam_id, title, position, essay_claim, essay_instructions) VALUES ('sv', 'gre', 'Form', 900, 'Claim.', 'Write.')`)
	exec(`INSERT INTO mock_attempts (user_id, form_id, scope, scale, percentile_edition, essay_claim, essay_instructions, started_at)
		VALUES ('00000000-0000-4000-8000-0000000000d1', 'sv', 'essay', 'pp1-community', 'ets-2026-27', 'Claim.', 'Write.', now())`)
	fails(restrict, `INSERT INTO score_conversions (scale, measure, tier, raw, scaled) VALUES ('pp1-community', 'verbal', 'medium', 0, 130)`)
	fails(restrict, `INSERT INTO score_percentiles (edition, measure, score, percentile) VALUES ('ets-2026-27', 'verbal', 129.5, 1)`)

	if _, err := provider.DownTo(ctx, 25); err != nil {
		t.Fatalf("down: %v", err)
	}
	exec(`UPDATE score_conversions SET scaled = 131 WHERE scale = 'sv-unused'`)
	exec(`DELETE FROM score_percentiles WHERE edition = 'sv-unused'`)
	var left int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_proc WHERE proname IN ('version_rows_immutable', 'version_rows_only_active', 'score_version_unpublished')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("after down: %d functions left, %v", left, err)
	}
}
