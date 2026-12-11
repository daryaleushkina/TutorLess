package migrations_test

import (
	"database/sql"
	"errors"
	"testing"

	"github.com/jackc/pgerrcode"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"github.com/daryaleushkina/greprepapp/server/internal/migrations"
	"github.com/daryaleushkina/greprepapp/server/internal/pgerr"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// provider — goose над тестовой базой; версии ниже и выше нужной ставит сам тест.
func provider(t *testing.T, pool *pgxpool.Pool) *goose.Provider {
	t.Helper()
	sqlDB := stdlib.OpenDBFromPool(pool)
	t.Cleanup(func() {
		if err := sqlDB.Close(); err != nil && !errors.Is(err, sql.ErrConnDone) {
			t.Error(err)
		}
	})
	p, err := goose.NewProvider(goose.DialectPostgres, sqlDB, migrations.FS())
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// 00014: прежние пустые ответы (без выбора, числа, предложения и «Не знаю») теряют ложное «неверно»; ответ «Не знаю»
// и настоящий неверный остаются ошибками. Откат возвращает false.
func TestEmptyAnswersMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool := testdb.New(t)
	p := provider(t, pool)
	if _, err := p.DownTo(ctx, 13); err != nil {
		t.Fatal(err)
	}
	exec := func(query string) {
		t.Helper()
		if _, err := pool.Exec(ctx, query); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO users(id,name) VALUES('00000000-0000-4000-8000-000000000001','Ученик')`)
	exec(`INSERT INTO topics(id,section,title_ru,title_en) VALUES('t','verbal','Тема','Topic')`)
	for _, id := range []string{"a", "b", "c", "d"} {
		exec(`INSERT INTO questions(id,question_type,topic_id,difficulty,body,answer,explanation)
 VALUES('00000000-0000-4000-8000-00000000000` + id + `','text_completion','t','easy','{}',ARRAY['A'],'{}')`)
	}
	exec(`INSERT INTO trainings(id,user_id,mode,section,question_types,request,time_limit_seconds)
 VALUES('00000000-0000-4000-8000-0000000000f1','00000000-0000-4000-8000-000000000001','check','verbal',ARRAY['text_completion'],'{}',600)`)
	exec(`INSERT INTO training_items(training_id,position,question_id,option_ids,dont_know,answered_at,correct) VALUES
 ('00000000-0000-4000-8000-0000000000f1',0,'00000000-0000-4000-8000-00000000000a','{}',false,now(),false),
 ('00000000-0000-4000-8000-0000000000f1',1,'00000000-0000-4000-8000-00000000000b','{}',true,now(),false),
 ('00000000-0000-4000-8000-0000000000f1',2,'00000000-0000-4000-8000-00000000000c','{B}',false,now(),false),
 ('00000000-0000-4000-8000-0000000000f1',3,'00000000-0000-4000-8000-00000000000d','{}',false,NULL,NULL)`)
	verdicts := func() string {
		t.Helper()
		var v string
		if err := pool.QueryRow(ctx, `SELECT string_agg(coalesce(correct::text,'null'), ',' ORDER BY position) FROM training_items`).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	if _, err := p.UpTo(ctx, 14); err != nil {
		t.Fatal(err)
	}
	if got := verdicts(); got != "null,false,false,null" {
		t.Fatalf("after 00014: %s, want null,false,false,null", got)
	}
	if _, err := p.DownTo(ctx, 13); err != nil {
		t.Fatal(err)
	}
	if got := verdicts(); got != "false,false,false,null" {
		t.Fatalf("after rollback: %s, want false,false,false,null", got)
	}
}

// 00015: простой не позже абсолютного срока — прежние строки выравниваются, новые с нарушением база отвергает.
func TestSessionExpiryMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool := testdb.New(t)
	p := provider(t, pool)
	if _, err := p.DownTo(ctx, 14); err != nil {
		t.Fatal(err)
	}
	exec := func(query string) error {
		_, err := pool.Exec(ctx, query)
		return err
	}
	if err := exec(`INSERT INTO users(id,name) VALUES('00000000-0000-4000-8000-000000000001','Ученик')`); err != nil {
		t.Fatal(err)
	}
	if err := exec(`INSERT INTO sessions(token_hash,user_id,client_kind,idle_expires_at,absolute_expires_at)
 VALUES(decode(repeat('ab',32),'hex'),'00000000-0000-4000-8000-000000000001','web',now()+interval '2 days',now()+interval '1 day')`); err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 15); err != nil {
		t.Fatal(err)
	}
	var aligned bool
	if err := pool.QueryRow(ctx, `SELECT idle_expires_at = absolute_expires_at FROM sessions`).Scan(&aligned); err != nil || !aligned {
		t.Fatalf("legacy session not aligned: %v %v", aligned, err)
	}
	err := exec(`INSERT INTO sessions(token_hash,user_id,client_kind,idle_expires_at,absolute_expires_at)
 VALUES(decode(repeat('cd',32),'hex'),'00000000-0000-4000-8000-000000000001','web',now()+interval '2 days',now()+interval '1 day')`)
	if pgerr.Code(err) != pgerrcode.CheckViolation {
		t.Fatalf("idle after absolute accepted: %v", err)
	}
	if _, err := p.DownTo(ctx, 14); err != nil {
		t.Fatal(err)
	}
}

// 00017: из одинаковых открытых жалоб без ключа остаётся первая (NULL и пустой текст — одно, как в индексе); другой
// текст, закрытые и с ключом — не трогаются.
func TestOpenReportUniqueMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool := testdb.New(t)
	p := provider(t, pool)
	if _, err := p.DownTo(ctx, 16); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO users(id,name) VALUES('00000000-0000-4000-8000-000000000001','Ученик')`,
		`INSERT INTO topics(id,section,title_ru,title_en) VALUES('t','verbal','Тема','Topic')`,
		`INSERT INTO questions(id,question_type,topic_id,difficulty,body,answer,explanation)
 VALUES('00000000-0000-4000-8000-00000000000a','text_completion','t','easy','{}',ARRAY['A'],'{}')`,
		`INSERT INTO question_reports(user_id,question_id,kind,text,resolved_at,report_id) VALUES
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-00000000000a','answer','Ключ',NULL,NULL),
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-00000000000a','answer','Ключ',NULL,NULL),
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-00000000000a','answer','Ключ',NULL,NULL),
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-00000000000a','answer','Другое',NULL,NULL),
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-00000000000a','answer','Ключ',now(),NULL),
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-00000000000a','answer','Ключ',NULL,'00000000-0000-4000-8000-0000000000c1'),
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-00000000000a','other',NULL,NULL,NULL),
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-00000000000a','other','',NULL,NULL)`,
	} {
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := p.UpTo(ctx, 17); err != nil {
		t.Fatal(err)
	}
	var ids string
	if err := pool.QueryRow(ctx, `SELECT string_agg(id::text, ',' ORDER BY id) FROM question_reports`).Scan(&ids); err != nil {
		t.Fatal(err)
	}
	if ids != "1,4,5,6,7" {
		t.Fatalf("reports left: %s, want 1,4,5,6,7 (NULL and empty text are one report)", ids)
	}
	if _, err := p.DownTo(ctx, 16); err != nil {
		t.Fatal(err)
	}
}
