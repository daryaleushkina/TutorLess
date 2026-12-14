package seed

import (
	"context"
	"strings"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// Общая часть набора: всё одобренное, повтор ничего не ломает. Тот же Seed наполняет seed-dev и стенд e2e.
func TestSeed(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	first, err := Seed(t.Context(), pool)
	if err != nil {
		t.Fatal(err)
	}
	if first.Questions == 0 || first.Topics == 0 || first.MockForm == "" || first.Theory == 0 || first.EssayTopics == 0 {
		t.Fatalf("summary: %+v", first)
	}
	again, err := Seed(t.Context(), pool)
	if err != nil || again != first {
		t.Fatalf("second seed: %+v, %v; first %+v", again, err, first)
	}
	var notApproved int
	if err := pool.QueryRow(t.Context(), `SELECT
		(SELECT count(*) FROM questions WHERE status <> 'approved') + (SELECT count(*) FROM mock_forms WHERE status <> 'approved') +
		(SELECT count(*) FROM theory_articles WHERE status <> 'approved') + (SELECT count(*) FROM essay_topics WHERE status <> 'approved')`).Scan(&notApproved); err != nil {
		t.Fatal(err)
	}
	if notApproved != 0 {
		t.Fatalf("%d seeded rows are not approved", notApproved)
	}
	// Отменённый контекст — ошибка первого шага, а не паника посреди набора.
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Seed(ctx, pool); err == nil {
		t.Fatal("seed with a cancelled context succeeded")
	}
}

// Сбой записи любого шага — ошибка с его именем: набор не делает вид, что база наполнена.
func TestSeedStepFailures(t *testing.T) {
	t.Parallel()
	for _, step := range []struct{ table, want string }{
		{"questions", "dev questions"}, {"mock_forms", "dev mock form"}, {"theory_articles", "dev theory"}, {"essay_topics", "dev essay topics"},
	} {
		t.Run(step.table, func(t *testing.T) {
			t.Parallel()
			pool := testdb.New(t)
			// Запись в таблицу шага отклоняется, чтение работает: соседние шаги читают её (форма пробника — проверки теории).
			if _, err := pool.Exec(t.Context(), `CREATE FUNCTION reject_seed() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test write failure'; END $$;
				CREATE TRIGGER reject_seed BEFORE INSERT OR UPDATE ON `+step.table+` FOR EACH ROW EXECUTE FUNCTION reject_seed()`); err != nil {
				t.Fatal(err)
			}
			if _, err := Seed(t.Context(), pool); err == nil || !strings.HasPrefix(err.Error(), step.want+": ") {
				t.Fatalf("seed without %s: %v, want %q", step.table, err, step.want)
			}
		})
	}
}
