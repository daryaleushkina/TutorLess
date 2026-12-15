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

// Двухключевой замок держит очередь сам: процесс, взявший его, ждут и Lock, и Share.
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
