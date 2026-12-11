package testdb

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"os"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/jackc/pgerrcode"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Уборка на своём пространстве имён и своих блокировках: базы и шаблоны других прогонов в общем Postgres этот
// тест не видит, даже со сдвинутыми часами.
func TestSweepRemovesOnlyAbandoned(t *testing.T) {
	t.Parallel()
	admin := os.Getenv("TEST_DATABASE_URL")
	if admin == "" {
		t.Fatal("TEST_DATABASE_URL is not set")
	}
	ctx := t.Context()
	tag := randomSuffix()[:6]
	n := names{
		test: "greprep_sw" + tag + "_test_", template: "greprep_sw" + tag + "_tmpl_",
		build: rand.Int64(), sweep: rand.Int64(),
		// Каждый DROP — контрольная точка Postgres; под нагрузкой гейта 10 с боевого бюджета не хватало на все
		// удаления одного прохода, и тест падал не по своей причине.
		budget: 5 * time.Minute,
	}
	now := time.Now()
	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		t.Fatal(err)
	}
	var created []string
	t.Cleanup(func() {
		// Контекст теста к t.Cleanup уже отменён.
		cctx := context.WithoutCancel(ctx)
		for _, name := range created {
			if _, err := conn.Exec(cctx, "DROP DATABASE IF EXISTS "+pgx.Identifier{name}.Sanitize()+" WITH (FORCE)"); err != nil {
				t.Error(err)
			}
		}
		if err := conn.Close(cctx); err != nil {
			t.Error(err)
		}
	})
	create := func(name, comment string) string {
		t.Helper()
		created = append(created, name)
		if _, err := conn.Exec(ctx, "CREATE DATABASE "+pgx.Identifier{name}.Sanitize()); err != nil {
			t.Fatal(err)
		}
		if comment != "" {
			if _, err := conn.Exec(ctx, fmt.Sprintf("COMMENT ON DATABASE %s IS '%s'", pgx.Identifier{name}.Sanitize(), comment)); err != nil {
				t.Fatal(err)
			}
		}
		return name
	}
	testAt := func(at time.Time) string { return n.test + strconv.FormatInt(at.Unix(), 10) + "_" + randomSuffix() }
	template := func() string { return n.template + randomSuffix() + randomSuffix()[:4] }
	used := func(ago time.Duration) string { return markUsed + strconv.FormatInt(now.Add(-ago).Unix(), 10) }
	connectTo := func(name string) {
		t.Helper()
		cc, err := pgx.ParseConfig(admin)
		if err != nil {
			t.Fatal(err)
		}
		cc.Database = name
		c, err := pgx.ConnectConfig(ctx, cc)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = c.Close(context.WithoutCancel(ctx)) }) // до DROP: t.Cleanup идут в обратном порядке
	}

	abandoned := create(testAt(now.Add(-7*time.Hour)), "")
	fresh := create(testAt(now.Add(-time.Hour)), "")
	busy := create(testAt(now.Add(-7*time.Hour)), "")
	connectTo(busy)
	// Недоудалённую базу даёт только прерванный DROP; здесь её состояние ставится прямо в каталоге (нужен
	// суперпользователь, как у Postgres в compose и CI).
	invalid := create(testAt(now), "")
	if _, err := conn.Exec(ctx, "UPDATE pg_database SET datconnlimit = -2 WHERE datname = $1", invalid); err != nil {
		t.Fatal(err)
	}
	legacy := create(n.test+randomSuffix(), "")
	oldTemplate := create(template(), used(8*24*time.Hour))
	recentTemplate := create(template(), used(24*time.Hour))
	unmarkedTemplate := create(template(), "")
	busyTemplate := create(template(), used(8*24*time.Hour))
	connectTo(busyTemplate)
	building := create(template()+"_build", "")
	invalidTemplate := create(template(), "")
	if _, err := conn.Exec(ctx, "UPDATE pg_database SET datconnlimit = -2 WHERE datname = $1", invalidTemplate); err != nil {
		t.Fatal(err)
	}
	foreign := create("greprep_sw"+tag+"_other", "")

	exists := func(name string) bool {
		t.Helper()
		var ok bool
		if err := conn.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1)", name).Scan(&ok); err != nil {
			t.Fatal(err)
		}
		return ok
	}
	comment := func(name string) string {
		t.Helper()
		var c string
		if err := conn.QueryRow(ctx, "SELECT coalesce(shobj_description(oid, 'pg_database'), '') FROM pg_database WHERE datname = $1", name).Scan(&c); err != nil {
			t.Fatal(err)
		}
		return c
	}

	dropped, err := sweep(ctx, admin, n, now)
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(dropped)
	want := []string{abandoned, invalid, oldTemplate, building, invalidTemplate}
	slices.Sort(want)
	if !slices.Equal(dropped, want) {
		t.Fatalf("dropped %v, want %v", dropped, want)
	}
	for _, name := range []string{fresh, busy, legacy, recentTemplate, unmarkedTemplate, busyTemplate, foreign} {
		if !exists(name) {
			t.Errorf("%s was dropped", name)
		}
	}
	// Без времени в имени и без отметки — отсчёт начинается с первой уборки.
	if comment(legacy) != markSeen+strconv.FormatInt(now.Unix(), 10) || comment(unmarkedTemplate) != used(0) {
		t.Fatalf("marks: legacy %q, template %q", comment(legacy), comment(unmarkedTemplate))
	}

	// Пока идёт прогон прежней версии testdb (её база с подключением), шаблоны не трогаются: она не отмечает, что
	// пользуется шаблоном.
	later := now.Add(8 * 24 * time.Hour)
	oldRun := create(n.test+randomSuffix(), markSeen+strconv.FormatInt(later.Unix(), 10))
	connectTo(oldRun)
	dropped, err = sweep(ctx, admin, n, later)
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(dropped)
	want = []string{fresh, legacy}
	slices.Sort(want)
	if !slices.Equal(dropped, want) || !exists(recentTemplate) || !exists(unmarkedTemplate) {
		t.Fatalf("with an old testdb run: dropped %v, want %v and templates kept", dropped, want)
	}

	// Шаблон, которым пользуется живой прогон, отмечен в ensureTemplate и не уходит.
	if err := mark(ctx, conn, recentTemplate, markUsed, later); err != nil {
		t.Fatal(err)
	}
	// Прогон прежней версии кончился: с таймаутом pg_terminate_backend ждёт, пока процесс подключения завершится.
	if _, err := conn.Exec(ctx, "SELECT pg_terminate_backend(pid, 10000) FROM pg_stat_activity WHERE datname = $1", oldRun); err != nil {
		t.Fatal(err)
	}
	dropped, err = sweep(ctx, admin, n, later)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(dropped, []string{unmarkedTemplate}) || !exists(recentTemplate) || !exists(busyTemplate) || !exists(foreign) || !exists(oldRun) {
		t.Fatalf("templates: dropped %v, want only %s", dropped, unmarkedTemplate)
	}
}

// Шаблон уборка трогает только под блокировкой сборки и по списку, прочитанному под ней. Имя шаблона повторяется:
// недоудалённый шаблон сосед пересобирает под тем же именем, и удаление по списку, прочитанному раньше, снесло бы
// готовый шаблон перед клонированием. Здесь соседнюю сборку изображает блокировка, которую держит тест: пока она
// взята, уборка не трогает даже недоудалённый шаблон, а пересобранный и отмеченный после неё остаётся.
func TestSweepTouchesTemplatesOnlyUnderTheBuildLock(t *testing.T) {
	t.Parallel()
	admin := os.Getenv("TEST_DATABASE_URL")
	if admin == "" {
		t.Fatal("TEST_DATABASE_URL is not set")
	}
	ctx := t.Context()
	n := names{
		test: "greprep_sw" + randomSuffix()[:6] + "_test_", template: "greprep_sw" + randomSuffix()[:6] + "_tmpl_",
		build: rand.Int64(), sweep: rand.Int64(), budget: 5 * time.Minute,
	}
	now := time.Now()
	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		t.Fatal(err)
	}
	name := n.template + randomSuffix() + randomSuffix()[:4]
	t.Cleanup(func() {
		// Контекст теста к t.Cleanup уже отменён.
		cctx := context.WithoutCancel(ctx)
		if _, err := conn.Exec(cctx, "DROP DATABASE IF EXISTS "+pgx.Identifier{name}.Sanitize()+" WITH (FORCE)"); err != nil {
			t.Error(err)
		}
		if err := conn.Close(cctx); err != nil {
			t.Error(err)
		}
	})
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := conn.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	state := func() string {
		t.Helper()
		var s string
		err := conn.QueryRow(ctx, `SELECT coalesce((SELECT CASE WHEN datconnlimit = -2 THEN 'invalid' ELSE 'ready' END
			FROM pg_database WHERE datname = $1), 'gone')`, name).Scan(&s)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}

	exec("CREATE DATABASE " + pgx.Identifier{name}.Sanitize())
	exec("UPDATE pg_database SET datconnlimit = -2 WHERE datname = $1", name)
	exec("SELECT pg_advisory_lock($1)", n.build) // соседняя сборка шаблона
	if dropped, err := sweep(ctx, admin, n, now); err != nil || len(dropped) != 0 || state() != "invalid" {
		t.Fatalf("sweep during a template build: dropped %v, %v; template %s", dropped, err, state())
	}
	// Сосед пересобирает шаблон под тем же именем и отмечает, как ensureTemplate, потом отпускает блокировку.
	exec("DROP DATABASE " + pgx.Identifier{name}.Sanitize())
	exec("CREATE DATABASE " + pgx.Identifier{name}.Sanitize())
	if err := mark(ctx, conn, name, markUsed, now); err != nil {
		t.Fatal(err)
	}
	exec("SELECT pg_advisory_unlock($1)", n.build)
	if dropped, err := sweep(ctx, admin, n, now); err != nil || len(dropped) != 0 || state() != "ready" {
		t.Fatalf("sweep after the rebuild: dropped %v, %v; template %s", dropped, err, state())
	}
}

// Медленное удаление под нагрузкой — не ошибка уборки и не провал теста; остальные ошибки DROP — настоящие.
func TestSlowDropIsSkippedOtherErrorsAreNot(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name       string
		err        error
		slow, skip bool
	}{
		{"deadline", fmt.Errorf("exec: %w", context.DeadlineExceeded), true, true},
		{"server cancel", &pgconn.PgError{Code: pgerrcode.QueryCanceled}, true, true},
		{"database in use", &pgconn.PgError{Code: pgerrcode.ObjectInUse}, false, true},
		{"lock held by another", &pgconn.PgError{Code: pgerrcode.LockNotAvailable}, false, true},
		{"database already gone", fmt.Errorf("drop: %w", &pgconn.PgError{Code: pgerrcode.InvalidCatalogName}), false, true},
		{"permission", &pgconn.PgError{Code: pgerrcode.InsufficientPrivilege}, false, true},
		{"too many clients", &pgconn.PgError{Code: pgerrcode.TooManyConnections}, false, false},
		{"plain error", errors.New("boom"), false, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			if got := slowDrop(c.err); got != c.slow {
				t.Errorf("slowDrop(%v) = %v, want %v", c.err, got, c.slow)
			}
			if got := skippable(c.err); got != c.skip {
				t.Errorf("skippable(%v) = %v, want %v", c.err, got, c.skip)
			}
		})
	}
}
