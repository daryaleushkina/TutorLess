package migrations_test

import "testing"

// Шкала и издание перцентилей — неизменяемые версии: строки не меняют и не удаляют (даже пустым оператором), у версии
// меняется только active, новая версия добавляется. Сервер держит версии в памяти по id — на этом правиле. Откат
// убирает триггеры.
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

	// Смена действующей версии — только флагом, и новая версия добавляется целиком.
	exec(`UPDATE score_scales SET active = false WHERE id = 'pp1-community'`)
	exec(`UPDATE score_scales SET active = true WHERE id = 'sv-unused'`)
	exec(`INSERT INTO score_conversions (scale, measure, tier, raw, scaled) VALUES ('sv-unused', 'verbal', 'easy', 0, 130)`)
	exec(`UPDATE score_percentile_editions SET active = false WHERE id = 'ets-2026-27'`)
	exec(`UPDATE score_percentile_editions SET active = true WHERE id = 'sv-unused'`)
	exec(`INSERT INTO score_percentiles (edition, measure, score, percentile) VALUES ('sv-unused', 'verbal', 130, 1)`)

	if _, err := provider.DownTo(ctx, 25); err != nil {
		t.Fatalf("down: %v", err)
	}
	exec(`UPDATE score_conversions SET scaled = 131 WHERE scale = 'sv-unused'`)
	exec(`DELETE FROM score_percentiles WHERE edition = 'sv-unused'`)
	var left int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_proc WHERE proname IN ('score_version_immutable', 'score_version_only_active')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("after down: %d functions left, %v", left, err)
	}
}
