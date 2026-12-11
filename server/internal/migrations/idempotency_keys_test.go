package migrations_test

import (
	"testing"

	"github.com/jackc/pgerrcode"

	"github.com/daryaleushkina/greprepapp/server/internal/pgerr"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// 00017: ключ один на человека, операцию и значение; операции — только три старта, отпечаток — SHA-256; удаление
// человека уносит его ключи, чистке есть индекс по created_at. Откат убирает таблицу.
func TestIdempotencyKeysMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool := testdb.New(t)
	p := provider(t, pool)
	if _, err := p.DownTo(ctx, 15); err != nil {
		t.Fatal(err)
	}
	table := func() bool {
		t.Helper()
		var exists bool
		if err := pool.QueryRow(ctx, `SELECT to_regclass('idempotency_keys') IS NOT NULL`).Scan(&exists); err != nil {
			t.Fatal(err)
		}
		return exists
	}
	if table() {
		t.Fatal("idempotency_keys before 00017")
	}
	if _, err := p.UpTo(ctx, 16); err != nil {
		t.Fatal(err)
	}
	exec := func(query string) error {
		_, err := pool.Exec(ctx, query)
		return err
	}
	wantCode := func(err error, code, what string) {
		t.Helper()
		if pgerr.Code(err) != code {
			t.Fatalf("%s: %v, want SQLSTATE %s", what, err, code)
		}
	}
	for _, q := range []string{
		`INSERT INTO users(id,name) VALUES('00000000-0000-4000-8000-000000000001','Первый'),('00000000-0000-4000-8000-000000000002','Второй')`,
		// Тот же ключ у другой операции и у другого человека — отдельные строки.
		`INSERT INTO idempotency_keys(user_id,operation,key,request_hash) VALUES
 ('00000000-0000-4000-8000-000000000001','startTraining','00000000-0000-4000-8000-0000000000a1',sha256('a')),
 ('00000000-0000-4000-8000-000000000001','startEssay','00000000-0000-4000-8000-0000000000a1',sha256('a')),
 ('00000000-0000-4000-8000-000000000002','startTraining','00000000-0000-4000-8000-0000000000a1',sha256('a')),
 ('00000000-0000-4000-8000-000000000002','startWordSession','00000000-0000-4000-8000-0000000000a1',sha256('a'))`,
	} {
		if err := exec(q); err != nil {
			t.Fatal(err)
		}
	}
	wantCode(exec(`INSERT INTO idempotency_keys(user_id,operation,key,request_hash)
 VALUES('00000000-0000-4000-8000-000000000001','startTraining','00000000-0000-4000-8000-0000000000a1',sha256('b'))`), pgerrcode.UniqueViolation, "same user, operation and key")
	wantCode(exec(`INSERT INTO idempotency_keys(user_id,operation,key,request_hash)
 VALUES('00000000-0000-4000-8000-000000000001','submitTrainingAnswers','00000000-0000-4000-8000-0000000000a2',sha256('a'))`), pgerrcode.CheckViolation, "unknown operation")
	wantCode(exec(`INSERT INTO idempotency_keys(user_id,operation,key,request_hash)
 VALUES('00000000-0000-4000-8000-000000000001','startEssay','00000000-0000-4000-8000-0000000000a3','\x00')`), pgerrcode.CheckViolation, "hash is not SHA-256")
	wantCode(exec(`INSERT INTO idempotency_keys(user_id,operation,key,request_hash)
 VALUES('00000000-0000-4000-8000-000000000009','startEssay','00000000-0000-4000-8000-0000000000a4',sha256('a'))`), pgerrcode.ForeignKeyViolation, "unknown user")

	if err := exec(`DELETE FROM users WHERE id = '00000000-0000-4000-8000-000000000001'`); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM idempotency_keys`).Scan(&left); err != nil || left != 2 {
		t.Fatalf("keys after deleting a user: %d %v, want 2", left, err)
	}
	var indexed bool
	if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'idempotency_keys'
 AND indexdef LIKE '%(created_at)%')`).Scan(&indexed); err != nil || !indexed {
		t.Fatalf("no index on created_at: %v", err)
	}

	if _, err := p.DownTo(ctx, 15); err != nil {
		t.Fatal(err)
	}
	if table() {
		t.Fatal("idempotency_keys after rollback")
	}
}
