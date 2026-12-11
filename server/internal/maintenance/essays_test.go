package maintenance_test

import (
	"log/slog"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
	"github.com/daryaleushkina/greprepapp/server/internal/maintenance"
	"github.com/daryaleushkina/greprepapp/server/internal/service"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// Уборка эссе: число слов считается у всех строк без него — больше одной пачки за проход; брошенная оценка
// закрывается неудачей без текста и с ценой резерва (вызов мог быть оплачен), не в вину человеку; идущая моложе срока —
// нет (ревью s2b пп. 1, 9, внешнее ревью).
func TestOnceCleansEssays(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool := testdb.New(t)
	const user = "00000000-0000-4000-8000-000000000001"
	if _, err := pool.Exec(ctx, `INSERT INTO users (id, name) VALUES ($1, 'Ученик')`, user); err != nil {
		t.Fatal(err)
	}
	// 1200 строк без числа слов (как до 00019): пачка уборщика — 500.
	if _, err := pool.Exec(ctx, `INSERT INTO essays (user_id, kind, claim, instructions, body, timed, started_at, saved_at)
		SELECT $1, 'training', 'Claim.', 'Write.', 'One two three ' || i, true, now(), now() FROM generate_series(1, 1200) i`, user); err != nil {
		t.Fatal(err)
	}
	var essayID string
	if err := pool.QueryRow(ctx, `SELECT id FROM essays LIMIT 1`).Scan(&essayID); err != nil {
		t.Fatal(err)
	}
	ttl := service.DefaultEssayLimits().PendingTTL
	insert := `INSERT INTO essay_evaluations (essay_id, user_id, kind, status, model, prompt_version, locale, essay_body, reserve_micros, created_at)
		VALUES ($1, $2, 'score', 'pending', 'claude-sonnet-5-5', 'v', 'ru', 'the text', 250000, $3)`
	for _, at := range []time.Time{time.Now().Add(-ttl - time.Minute), time.Now()} {
		if _, err := pool.Exec(ctx, insert, essayID, user, at); err != nil {
			t.Fatal(err)
		}
	}

	maintenance.Once(ctx, slog.New(slog.DiscardHandler), db.New(pool))

	var missing, wrong int
	if err := pool.QueryRow(ctx, `SELECT count(*) FILTER (WHERE words IS NULL), count(*) FILTER (WHERE words <> $1)
		FROM essays`, essay.CountWords("One two three 1")).Scan(&missing, &wrong); err != nil {
		t.Fatal(err)
	}
	if missing != 0 || wrong != 0 {
		t.Fatalf("after cleanup: %d essays without words, %d with a wrong count", missing, wrong)
	}
	var failed, pending int
	if err := pool.QueryRow(ctx, `SELECT count(*) FILTER (WHERE status = 'failed' AND essay_body = '' AND cost_micros = reserve_micros AND NOT user_fault),
		count(*) FILTER (WHERE status = 'pending' AND essay_body = 'the text') FROM essay_evaluations`).Scan(&failed, &pending); err != nil {
		t.Fatal(err)
	}
	if failed != 1 || pending != 1 {
		t.Fatalf("after cleanup: %d closed, %d running; want 1 and 1", failed, pending)
	}
}
