package migrations_test

import (
	"testing"

	"github.com/jackc/pgerrcode"
)

// Миграция теории — только новая таблица: темы и задания старого сервера она не трогает, откат убирает только своё.
func TestTheoryMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool, provider := migrateTo(t, 9)
	exec, fails := sqlChecks(t, pool)
	exec(`INSERT INTO topics (id, exam_id, section, title_ru, title_en) VALUES ('geometry', 'gre', 'quant', 'Геометрия', 'Geometry')`)
	applied, err := provider.UpTo(ctx, 10)
	if err != nil || len(applied) != 1 {
		t.Fatalf("theory migration: %d applied, err %v; want 1, nil", len(applied), err)
	}
	exec(`INSERT INTO theory_articles (topic_id, content, minutes, status) VALUES ('geometry', '{"topic":"geometry"}', 2, 'draft')`)
	fails(pgerrcode.UniqueViolation, `INSERT INTO theory_articles (topic_id, content, minutes, status) VALUES ('geometry', '{}', 2, 'draft')`)
	fails(pgerrcode.ForeignKeyViolation, `INSERT INTO theory_articles (topic_id, content, minutes, status) VALUES ('no-such-topic', '{}', 2, 'draft')`)
	fails(pgerrcode.CheckViolation, `UPDATE theory_articles SET status = 'published'`)
	fails(pgerrcode.CheckViolation, `UPDATE theory_articles SET content = '[]'`)
	fails(pgerrcode.NotNullViolation, `UPDATE theory_articles SET content = NULL`)
	// Минуты — столбцом: их читает каждая тренировка (ListTrainingItems), и значение вне договора (1–8, целое) не
	// ложится в базу даже ручным SQL, а не роняет тренировки темы при чтении.
	fails(pgerrcode.NotNullViolation, `UPDATE theory_articles SET minutes = NULL`)
	fails(pgerrcode.CheckViolation, `UPDATE theory_articles SET minutes = 0`)
	fails(pgerrcode.CheckViolation, `UPDATE theory_articles SET minutes = 9`)
	fails(pgerrcode.InvalidTextRepresentation, `UPDATE theory_articles SET minutes = '2.5'`)
	fails(pgerrcode.NotNullViolation, `INSERT INTO theory_articles (topic_id, content, status) VALUES ('geometry', '{}', 'draft') ON CONFLICT DO NOTHING`)
	// Тема со статьёй не удаляется молча: статья держит её внешним ключом.
	fails(pgerrcode.ForeignKeyViolation, `DELETE FROM topics WHERE id = 'geometry'`)

	if _, err := provider.DownTo(ctx, 9); err != nil {
		t.Fatal(err)
	}
	var gone bool
	if err := pool.QueryRow(ctx, "SELECT to_regclass('theory_articles') IS NULL").Scan(&gone); err != nil || !gone {
		t.Fatalf("rollback left the table: %v %v", gone, err)
	}
	var topics int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM topics").Scan(&topics); err != nil || topics != 1 {
		t.Fatalf("rollback touched topics: %d %v", topics, err)
	}
}
