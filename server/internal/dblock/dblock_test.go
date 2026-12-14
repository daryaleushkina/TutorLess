package dblock

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// Реестр: пространства не повторяются и не занимают 73001 и 73002 функций сводок (миграция 00020).
func TestSpacesAreDistinct(t *testing.T) {
	t.Parallel()
	seen := map[Space]bool{73001: true, 73002: true}
	for _, s := range []Space{QuestionContent, TheoryImport, RecallImport, EssayTopicsImport, MockAttempts, Essays, EssayBudget} {
		if seen[s] {
			t.Fatalf("space %d is taken twice", s)
		}
		seen[s] = true
	}
}

// Одна очередь — только один ключ одного пространства: тот же ключ в другом пространстве и другой ключ не ждут;
// разделяемые не ждут друг друга, исключительная ждёт разделяемую.
func TestLockQueues(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := t.Context()
	holder, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = holder.Rollback(context.WithoutCancel(ctx)) }()
	held := db.New(holder)
	if err := Lock(ctx, held, MockAttempts, "user-1"); err != nil {
		t.Fatal(err)
	}
	if err := Share(ctx, held, QuestionContent, ""); err != nil {
		t.Fatal(err)
	}
	// try — взять блокировку во второй транзакции за wait: true — взяла, false — ждала. Свободную ждём долго (под
	// нагрузкой Мака и начало транзакции бывает небыстрым), занятую — коротко.
	try := func(take func(context.Context, *db.Queries) error, wait time.Duration) bool {
		t.Helper()
		tctx, cancel := context.WithTimeout(ctx, wait)
		defer cancel()
		err := pgx.BeginFunc(tctx, pool, func(tx pgx.Tx) error { return take(tctx, db.New(tx)) })
		if err != nil && !errors.Is(err, context.DeadlineExceeded) && tctx.Err() == nil {
			t.Fatal(err)
		}
		return err == nil
	}
	for _, c := range []struct {
		name string
		take func(context.Context, *db.Queries) error
		want bool
	}{
		{"same key, same space", func(c context.Context, q *db.Queries) error { return Lock(c, q, MockAttempts, "user-1") }, false},
		{"another key", func(c context.Context, q *db.Queries) error { return Lock(c, q, MockAttempts, "user-2") }, true},
		{"same key, another space", func(c context.Context, q *db.Queries) error { return Lock(c, q, Essays, "user-1") }, true},
		{"shared with shared", func(c context.Context, q *db.Queries) error { return Share(c, q, QuestionContent, "") }, true},
		{"exclusive after shared", func(c context.Context, q *db.Queries) error { return Lock(c, q, QuestionContent, "") }, false},
	} {
		wait := 300 * time.Millisecond
		if c.want {
			wait = 15 * time.Second
		}
		if got := try(c.take, wait); got != c.want {
			t.Errorf("%s: took = %v, want %v", c.name, got, c.want)
		}
	}
}

// Переход blue-green: замки прежней версии сервера (одноключевые, как их брал старый процесс) и новые встают в одну
// очередь — старый процесс держит свой, новый ждёт; и наоборот.
func TestLegacyLocksQueueWithTheOldServer(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := t.Context()
	user := "00000000-0000-4000-8000-000000000001"
	for _, c := range []struct {
		name, old string
		space     Space
		key       string
	}{
		{"essays", `SELECT pg_advisory_xact_lock(hashtextextended('essays:' || '` + user + `'::uuid::text, 0))`, Essays, user},
		{"mock attempts", `SELECT pg_advisory_xact_lock(hashtextextended('mock-attempts:' || '` + user + `'::uuid::text, 0))`, MockAttempts, user},
		{"essay budget", `SELECT pg_advisory_xact_lock(hashtextextended('essay-budget', 0))`, EssayBudget, ""},
		{"question content", `SELECT pg_advisory_xact_lock(500186771314)`, QuestionContent, ""},
		{"theory", `SELECT pg_advisory_xact_lock(hashtext('theory_articles'))`, TheoryImport, ""},
		{"recalls", `SELECT pg_advisory_xact_lock(hashtext('exam_recalls:' || 'gre'))`, RecallImport, "gre"},
		{"essay topics", `SELECT pg_advisory_xact_lock(hashtext('essay_topics_import'))`, EssayTopicsImport, ""},
	} {
		old, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := old.Exec(ctx, c.old); err != nil {
			t.Fatal(err)
		}
		tctx, cancel := context.WithTimeout(ctx, 300*time.Millisecond)
		err = pgx.BeginFunc(tctx, pool, func(tx pgx.Tx) error { return Lock(tctx, db.New(tx), c.space, c.key) })
		waited := tctx.Err() != nil
		cancel()
		// Ждать — значит дойти до срока; другая ошибка (нет соединения, SQL) ничего не доказывает.
		if err == nil || !waited {
			t.Errorf("%s: want a wait for the lock the old server holds, got %v", c.name, err)
		}
		if err := old.Rollback(ctx); err != nil {
			t.Fatal(err)
		}
	}
}

// Новый двухключевой замок берётся и после прежнего: процесс, взявший только новый ключ (после #119 — все), держит
// очередь сам, и Lock и Share его ждут.
func TestNewKeyHoldsTheQueueAlone(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := t.Context()
	for _, c := range []struct {
		name string
		hold string
		take func(context.Context, *db.Queries) error
	}{
		{"lock", `SELECT pg_advisory_xact_lock(6, hashtext('user-1'))`, func(c context.Context, q *db.Queries) error { return Lock(c, q, Essays, "user-1") }},
		{"share", `SELECT pg_advisory_xact_lock(1, hashtext(''))`, func(c context.Context, q *db.Queries) error { return Share(c, q, QuestionContent, "") }},
	} {
		holder, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := holder.Exec(ctx, c.hold); err != nil {
			t.Fatal(err)
		}
		tctx, cancel := context.WithTimeout(ctx, 300*time.Millisecond)
		err = pgx.BeginFunc(tctx, pool, func(tx pgx.Tx) error { return c.take(tctx, db.New(tx)) })
		waited := tctx.Err() != nil
		cancel()
		if err == nil || !waited {
			t.Errorf("%s: want a wait for the lock held under the new key, got %v", c.name, err)
		}
		if err := holder.Rollback(ctx); err != nil {
			t.Fatal(err)
		}
	}
}
