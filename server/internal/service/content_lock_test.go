package service

import (
	"context"
	"log/slog"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/questionset"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// Старт тренировки во время импорта пакета ждёт его коммита и выдаёт уже новое условие и новый текст, а не
// старое условие, ответы на которое потом проверятся по новому ключу. Обратное — импорт ждёт идущий старт —
// проверяет questionset.TestApplyWaitsForTrainingStart.
func TestStartTrainingWaitsForImport(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	pool := testdb.New(t)
	pack := func() questionset.Set {
		t.Helper()
		data, err := os.ReadFile("../questionset/testdata/set.json")
		if err != nil {
			t.Fatal(err)
		}
		set, err := questionset.Parse(data)
		if err != nil {
			t.Fatal(err)
		}
		return set
	}
	if _, err := questionset.Apply(ctx, pool, pack(), "approved"); err != nil {
		t.Fatal(err)
	}
	u, err := db.New(pool).CreateUser(ctx, db.CreateUserParams{Name: "Fixture", Role: "user", Locale: "ru"})
	if err != nil {
		t.Fatal(err)
	}

	// Держим текст, чтобы импорт остановился посередине: блокировку содержимого он уже взял, текст ещё не
	// записал.
	holder, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		// После Commit откат — пустая операция; нужен, только если тест упал раньше.
		_ = holder.Rollback(context.WithoutCancel(ctx))
	}()
	edited := pack()
	if _, err := holder.Exec(ctx, `SELECT id FROM question_passages WHERE id = $1 FOR SHARE`, edited.Passages[0].ID); err != nil {
		t.Fatal(err)
	}
	edited.Passages[0].Paragraphs[0].Sentences[0].Text += " Edited."
	imported := make(chan error, 1)
	go func() {
		_, err := questionset.Apply(ctx, pool, edited, "approved")
		imported <- err
	}()
	waitForWaiters(ctx, t, pool, "", map[string]chan error{"import": imported})

	s := &Service{pool: pool, q: db.New(pool), now: time.Now, log: slog.New(slog.DiscardHandler)}
	trainee := context.WithValue(ctx, principalKey{}, principal{user: u})
	started := make(chan error, 1)
	var session *api.TrainingSession
	go func() {
		var err error
		session, err = s.StartTraining(trainee, &api.TrainingRequest{
			Exam: api.ExamGre, Section: api.SectionVerbal, QuestionTypes: []api.QuestionType{api.QuestionTypeSelectInPassage},
			Count: 1, Mode: api.TrainingModePractice,
		}, api.StartTrainingParams{XTrainingCapabilities: api.NewOptString("select_in_passage,passage")})
		started <- err
	}()
	waitForWaiters(ctx, t, pool, "advisory", map[string]chan error{"import": imported, "training": started})
	if err := holder.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-imported; err != nil {
		t.Fatal(err)
	}
	if err := <-started; err != nil {
		t.Fatal(err)
	}
	body, err := session.MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(body), edited.Passages[0].Paragraphs[0].Sentences[0].Text) {
		t.Fatalf("training got the old passage: %s", body)
	}
}

// waitForWaiters опрашивает pg_locks, пока в базе теста не появится сеанс, ждущий блокировку вида locktype
// (пусто — любую). Каналы mustWait — тех, кто обязан стоять в очереди: вернувшийся раньше значит, что
// блокировки нет.
func waitForWaiters(ctx context.Context, t *testing.T, pool *pgxpool.Pool, locktype string, mustWait map[string]chan error) {
	t.Helper()
	for waiting := false; !waiting; {
		for name, done := range mustWait {
			select {
			case err := <-done:
				t.Fatalf("%s did not wait: %v", name, err)
			default:
			}
		}
		err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
			WHERE NOT l.granted AND a.datname = current_database() AND ($1 = '' OR l.locktype = $1))`, locktype).Scan(&waiting)
		if err != nil {
			t.Fatal(err)
		}
	}
}
