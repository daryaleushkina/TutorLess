package migrations_test

import (
	"testing"

	"github.com/jackc/pgx/v5/stdlib"

	"github.com/daryaleushkina/greprepapp/server/internal/migrations"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// Миграции на пустой базе: всё применяется, повторный запуск ничего не делает, статус — всё применено.
// Шаблон testdb этого не проверяет: он создаётся один раз и потом переиспользуется. База — своя на прогон:
// Postgres общий у гейтов всех деревьев, и постоянное имя давало двум гейтам снести базу друг друга.
func TestUpFromScratch(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := stdlib.OpenDB(*testdb.NewEmpty(t))
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	})

	first, err := migrations.Up(ctx, db)
	if err != nil {
		t.Fatalf("Up: %v", err)
	}
	if len(first) == 0 {
		t.Fatal("no migrations applied to an empty database")
	}
	again, err := migrations.Up(ctx, db)
	if err != nil || len(again) != 0 {
		t.Fatalf("second Up: %d applied, err %v; want 0, nil", len(again), err)
	}
	st, err := migrations.Status(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range st {
		if m.State != "applied" {
			t.Fatalf("%s is %s", m.Source.Path, m.State)
		}
	}
}
