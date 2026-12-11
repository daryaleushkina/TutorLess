package maintenance_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"reflect"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/maintenance"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// Проход уборки: ключи повторов старше суток, истёкшие сессии и id_token, ошибки клиентов старше 90 дней уходят,
// свежее остаётся.
func TestOnce(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool := testdb.New(t)
	for _, q := range []string{
		`INSERT INTO users(id,name) VALUES('00000000-0000-4000-8000-000000000001','Ученик')`,
		`INSERT INTO idempotency_keys(user_id,operation,key,request_hash,resource_id,created_at) VALUES
 ('00000000-0000-4000-8000-000000000001','startTraining','00000000-0000-4000-8000-0000000000a1',sha256('a'),gen_random_uuid(),now() - interval '25 hours'),
 ('00000000-0000-4000-8000-000000000001','startEssay','00000000-0000-4000-8000-0000000000a2',sha256('a'),gen_random_uuid(),now() - interval '23 hours')`,
		`INSERT INTO sessions(token_hash,user_id,client_kind,idle_expires_at,absolute_expires_at) VALUES
 (sha256('old'),'00000000-0000-4000-8000-000000000001','web',now() - interval '1 minute',now() - interval '1 minute'),
 (sha256('live'),'00000000-0000-4000-8000-000000000001','web',now() + interval '1 day',now() + interval '2 days')`,
		`INSERT INTO used_id_tokens(token_hash,expires_at) VALUES (sha256('old'),now() - interval '1 minute'),(sha256('live'),now() + interval '1 hour')`,
		`INSERT INTO client_errors(message,client_kind,app_version,occurred_at,received_at) VALUES
 ('old','web','1',now() - interval '91 days',now() - interval '91 days'),('live','web','1',now(),now())`,
	} {
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}

	var logged bytes.Buffer
	maintenance.Once(ctx, slog.New(slog.NewJSONHandler(&logged, nil)), db.New(pool))
	// Каждая таблица, где что-то ушло, пишет в журнал число; второй проход ничего не удаляет и молчит.
	if got := deletedLog(t, logged.Bytes()); !reflect.DeepEqual(got, map[string]float64{
		"cleanup idempotency keys": 1, "cleanup sessions": 1, "cleanup used id tokens": 1, "cleanup client errors": 1,
	}) {
		t.Errorf("first pass logged %v", got)
	}
	logged.Reset()
	maintenance.Once(ctx, slog.New(slog.NewJSONHandler(&logged, nil)), db.New(pool))
	if got := deletedLog(t, logged.Bytes()); len(got) != 0 {
		t.Errorf("an empty pass logged %v", got)
	}

	// Осталась только свежая строка каждой таблицы.
	for query, want := range map[string]string{
		`SELECT string_agg(operation, ',') FROM idempotency_keys`:               "startEssay",
		`SELECT string_agg(encode(token_hash, 'hex'), ',') FROM sessions`:       sha256Hex("live"),
		`SELECT string_agg(encode(token_hash, 'hex'), ',') FROM used_id_tokens`: sha256Hex("live"),
		`SELECT string_agg(message, ',') FROM client_errors`:                    "live",
	} {
		var got string
		if err := pool.QueryRow(ctx, query).Scan(&got); err != nil || got != want {
			t.Errorf("%s = %q, %v; want %q", query, got, err, want)
		}
	}
}

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// deletedLog — записи журнала уборки «сколько удалено», по сообщению.
func deletedLog(t *testing.T, raw []byte) map[string]float64 {
	t.Helper()
	out := map[string]float64{}
	for line := range bytes.Lines(raw) {
		var rec struct {
			Msg     string   `json:"msg"`
			Deleted *float64 `json:"deleted"`
		}
		if err := json.Unmarshal(line, &rec); err != nil {
			t.Fatalf("log line %q: %v", line, err)
		}
		if rec.Deleted != nil {
			out[rec.Msg] = *rec.Deleted
		}
	}
	return out
}
