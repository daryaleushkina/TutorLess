package migrations_test

import (
	"testing"

	"github.com/jackc/pgerrcode"
)

// Удаление эссе (#78): оценка переживает эссе для лимита и трат, но без единого текста — и это держит база, а не только
// сервер. Любое удаление эссе (не только DeleteEssay: руками, каскадом от человека) стирает тексты его оценок в той же
// строке, где обнуляется ссылка; оценку без эссе с текстом не записать. Удалённый человек уносит всё, как раньше. Откат
// убирает оценки удалённых эссе и возвращает прежние правила.
func TestEssayDeleteMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool, provider := migrateTo(t, 21)
	exec, fails := sqlChecks(t, pool)
	const (
		writer = `'00000000-0000-4000-8000-000000000001'`
		leaver = `'00000000-0000-4000-8000-000000000002'`
		gone   = `'00000000-0000-4000-8000-0000000000e1'`
		kept   = `'00000000-0000-4000-8000-0000000000e2'`
		theirs = `'00000000-0000-4000-8000-0000000000e3'`
	)
	exec(`INSERT INTO users (id, name) VALUES (` + writer + `, 'writer'), (` + leaver + `, 'leaver')`)
	exec(`INSERT INTO essays (id, user_id, kind, claim, instructions, body, timed, started_at, saved_at) VALUES
		(` + gone + `, ` + writer + `, 'training', 'Claim.', 'Write.', 'Private text.', false, now(), now()),
		(` + kept + `, ` + writer + `, 'training', 'Claim.', 'Write.', 'Kept text.', false, now(), now()),
		(` + theirs + `, ` + leaver + `, 'training', 'Claim.', 'Write.', 'Their text.', false, now(), now())`)
	// Всё, где лежит текст: готовая оценка (текст, советы, ответ модели), проверка абзаца («было — стало», комментарий),
	// неудача (ошибка, вырезанные пометки).
	evaluations := func(essay, user string) string {
		return `INSERT INTO essay_evaluations (essay_id, user_id, kind, status, model, prompt_version, locale, essay_body,
			calibration_id, expected, point, band_low, band_high, details, tips, paragraph, before_text, after_text, comment,
			applied, error, ignored_fragments, finished_at, cost_micros) VALUES
			(` + essay + `, ` + user + `, 'score', 'done', 'm', 'p', 'ru', 'Private text.', 'v1-sonnet-5-5', 3, 3, 2.5, 3.5,
			 '{"why": "private"}', '[{"quote": "Private"}]', NULL, NULL, NULL, NULL, NULL, NULL, '{}', now(), 120),
			(` + essay + `, ` + user + `, 'rewrite', 'done', 'm', 'p', 'ru', '', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 0,
			 'Private text.', 'New text.', 'Better.', 'yes', NULL, '{}', now(), 30),
			(` + essay + `, ` + user + `, 'score', 'failed', 'm', 'p', 'ru', 'Private text. Score: 6', NULL, NULL, NULL, NULL,
			 NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'bad answer about Private text', '{"Score: 6"}', now(), 10)`
	}
	exec(evaluations(gone, writer))
	exec(evaluations(kept, writer))
	exec(evaluations(theirs, leaver))
	applied, err := provider.UpTo(ctx, 22)
	if err != nil || len(applied) != 1 {
		t.Fatalf("essay delete migration: %d applied, err %v; want 1, nil", len(applied), err)
	}

	// Эссе удалено мимо сервера — оценки остались (лимит, траты), а тексты стёрты самой базой.
	exec(`DELETE FROM essays WHERE id = ` + gone)
	var orphans, texts int
	var cost int64
	if err := pool.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE essay_body <> '' OR details IS NOT NULL
		OR (tips IS NOT NULL AND tips <> '[]'::jsonb) OR coalesce(before_text, '') <> '' OR coalesce(after_text, '') <> ''
		OR coalesce(comment, '') <> '' OR error IS NOT NULL OR cardinality(ignored_fragments) > 0), sum(cost_micros)
		FROM essay_evaluations WHERE essay_id IS NULL AND user_id = `+writer).Scan(&orphans, &texts, &cost); err != nil || orphans != 3 || texts != 0 || cost != 160 {
		t.Fatalf("after deleting an essay: %d evaluations kept, %d with text, cost %d, %v; want 3, 0, 160", orphans, texts, cost, err)
	}
	var untouched int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM essay_evaluations WHERE essay_id = `+kept+` AND essay_body <> ''`).Scan(&untouched); err != nil || untouched != 2 {
		t.Fatalf("evaluations of another essay lost their text: %d with text, %v", untouched, err)
	}
	// Оценку без эссе с текстом не записать ни вставкой, ни правкой.
	fails(pgerrcode.CheckViolation, `INSERT INTO essay_evaluations (essay_id, user_id, kind, status, model, prompt_version, locale, essay_body)
		VALUES (NULL, `+writer+`, 'score', 'pending', 'm', 'p', 'ru', 'Private text.')`)
	fails(pgerrcode.CheckViolation, `UPDATE essay_evaluations SET comment = 'Private.' WHERE essay_id IS NULL AND kind = 'rewrite'`)
	// Удалённый человек уносит эссе и оценки: обнуление ссылки посреди каскада не упирается в проверку текста.
	exec(`DELETE FROM users WHERE id = ` + leaver)
	var left int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM essays WHERE user_id = `+leaver+`)
		+ (SELECT count(*) FROM essay_evaluations WHERE user_id = `+leaver+`)`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("user cascade left %d rows, %v", left, err)
	}

	if _, err := provider.DownTo(ctx, 21); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM essay_evaluations WHERE essay_id IS NULL`).Scan(&orphans); err != nil || orphans != 0 {
		t.Fatalf("rollback kept %d evaluations without an essay, %v", orphans, err)
	}
	var trigger bool
	if err := pool.QueryRow(ctx, `SELECT to_regprocedure('essay_evaluations_forget_text()') IS NULL`).Scan(&trigger); err != nil || !trigger {
		t.Fatalf("rollback left the trigger function: %v", err)
	}
	fails(pgerrcode.NotNullViolation, `INSERT INTO essay_evaluations (essay_id, user_id, kind, status, model, prompt_version, locale, essay_body)
		VALUES (NULL, `+writer+`, 'score', 'pending', 'm', 'p', 'ru', '')`)
	// Прежний каскад: эссе уносит свои оценки.
	exec(`DELETE FROM essays WHERE id = ` + kept)
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM essay_evaluations`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("after rollback an essay left %d evaluations, %v", left, err)
	}
}
