package migrations_test

import (
	"testing"

	"github.com/jackc/pgerrcode"
)

func TestQuestionReportsMigrationPreservesLegacyWrites(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool, provider := migrateTo(t, 4)
	exec, fails := sqlChecks(t, pool)
	exec(`INSERT INTO users(id,name) VALUES('00000000-0000-4000-8000-000000000001','Reporter')`)
	exec(`INSERT INTO topics(id,section,title_ru,title_en) VALUES('old','quant','Тема','Topic')`)
	exec(`INSERT INTO questions(id,question_type,topic_id,difficulty,body,answer,explanation)
 VALUES('00000000-0000-4000-8000-000000000002','multiple_choice','old','easy','{}',ARRAY['A'],'{}')`)
	const legacy = `INSERT INTO question_reports(user_id,question_id,kind,text)
 VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','other','Legacy')`
	exec(legacy)
	// Проверяем именно миграцию жалоб, независимо от более новых миграций.
	applied, err := provider.UpTo(ctx, 5)
	if err != nil || len(applied) != 1 {
		t.Fatalf("report migration: %d applied, err %v; want 1, nil", len(applied), err)
	}
	// Старое тело INSERT не меняется; NULL не ограничивает повторные жалобы.
	exec(legacy)
	exec(legacy)
	var n int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM question_reports WHERE report_id IS NULL").Scan(&n); err != nil || n != 3 {
		t.Fatalf("legacy reports: %d %v", n, err)
	}
	const identified = `INSERT INTO question_reports(user_id,question_id,kind,report_id)
 VALUES('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','other','00000000-0000-4000-8000-000000000003')`
	exec(identified)
	fails(pgerrcode.UniqueViolation, identified) // повтор нарушает уникальный индекс
	if _, err := provider.DownTo(ctx, 4); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM question_reports").Scan(&n); err != nil || n != 4 {
		t.Fatalf("rollback discarded reports: %d %v", n, err)
	}
}
