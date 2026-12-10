// Package testdb — своя база Postgres на каждый тест, клон шаблона с уже применёнными миграциями.
// Клон создаётся за доли секунды, тесты идут параллельно и не видят данных друг друга.
//
// Адрес сервера — TEST_DATABASE_URL (локально — compose.yaml, в CI — сервис postgres). Нет переменной —
// тест падает, а не пропускается: пропущенный интеграционный тест в гейте — дыра.
//
// Postgres общий у гейтов всех рабочих деревьев (compose «greprep», 55432), поэтому за прерванными прогонами
// убирает следующий прогон (sweep): убитый go test не доходит до t.Cleanup, прерванный DROP оставляет базу
// недоудалённой, а каждая правка миграций — новый шаблон.
package testdb

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"

	"github.com/daryaleushkina/greprepapp/server/internal/migrations"
	"github.com/daryaleushkina/greprepapp/server/internal/pgpool"
)

var (
	templateOnce sync.Once
	templateName string
	templateErr  error
)

// names — пространство имён баз testdb в общем Postgres и блокировки, под которыми с ним работают.
type names struct {
	test     string // префикс баз тестов: <test><unix>_<12 hex>
	template string // префикс шаблонов: <template><16 hex>, при сборке — с хвостом _build
	// build — блокировка сборки шаблона: её берут все версии testdb, и уборка шаблонов идёт под ней же.
	// sweep — уборка: одна на всех, остальные процессы её пропускают, а не ждут.
	build, sweep int64
	// budget — сколько уборка может держать тесты; остальное уберут следующие прогоны.
	budget time.Duration
}

var production = names{
	test: "greprep_test_", template: "greprep_tmpl_",
	build: 726371, sweep: 726372, budget: sweepBudget,
}

const (
	// Тест живёт минуты (go test -timeout по умолчанию 10 минут). База теста без подключений старше этого —
	// от прерванного прогона.
	staleTest = 6 * time.Hour
	// Шаблоном неделю не пользовался ни один прогон: ветки с этими миграциями нет или она давно не запускалась.
	staleTemplate = 7 * 24 * time.Hour
	// Уборка не держит тесты дольше этого: каждый DROP — контрольная точка Postgres (до секунд), а завал после
	// долгого перерыва разберут следующие прогоны.
	sweepBudget = 10 * time.Second
	// Отметка в комментарии базы: «testdb used <unix>» у шаблона, «testdb seen <unix>» у базы без времени в имени.
	markUsed = "testdb used "
	markSeen = "testdb seen "
)

// testName — имя новой базы теста: время создания в имени, потому что даты создания базы у Postgres нет.
func (n names) testName(now time.Time) string {
	return n.test + strconv.FormatInt(now.Unix(), 10) + "_" + randomSuffix()
}

// New — пул соединений к свежей базе для теста; база удаляется после теста.
func New(t testing.TB) *pgxpool.Pool {
	t.Helper()
	admin := os.Getenv("TEST_DATABASE_URL")
	if admin == "" {
		t.Fatal("TEST_DATABASE_URL is not set: start Postgres (docker compose up -d) and export it, see docs/HANDOFF.md, «Бэкенд»")
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()

	templateOnce.Do(func() {
		templateName, templateErr = ensureTemplate(ctx, admin, production, time.Now())
		if templateErr == nil {
			_, templateErr = sweep(ctx, admin, production, time.Now())
		}
	})
	if templateErr != nil {
		t.Fatalf("prepare template database: %v", templateErr)
	}

	name := production.testName(time.Now())
	if err := exec(ctx, admin, fmt.Sprintf("CREATE DATABASE %s TEMPLATE %s", pgx.Identifier{name}.Sanitize(), pgx.Identifier{templateName}.Sanitize())); err != nil {
		t.Fatalf("create test database: %v", err)
	}
	// Настройки пула боя (предел запроса и брошенной транзакции): тесты проверяют то, что работает в бою.
	pool, err := pgpool.Open(ctx, admin, pgpool.Options{
		Name: "greprep test", MaxConns: 4, StatementTimeout: pgpool.ServeStatementTimeout, Database: name,
	})
	if err != nil {
		t.Fatalf("test database: %v", err)
	}
	t.Cleanup(func() {
		pool.Close()
		// Контекст теста к t.Cleanup уже отменён: удаление идёт без отмены, со своим сроком.
		dctx, dcancel := context.WithTimeout(context.WithoutCancel(t.Context()), 30*time.Second)
		defer dcancel()
		if err := exec(dctx, admin, fmt.Sprintf("DROP DATABASE IF EXISTS %s WITH (FORCE)", pgx.Identifier{name}.Sanitize())); err != nil {
			t.Errorf("drop test database: %v", err)
		}
	})
	return pool
}

// NewEmpty — пустая база без миграций для проверки самих миграций с нуля; имя (с временем создания) и удаление
// после теста — как у New, поэтому прогоны разных деревьев не делят одну базу.
func NewEmpty(t testing.TB) *pgx.ConnConfig {
	t.Helper()
	admin := os.Getenv("TEST_DATABASE_URL")
	if admin == "" {
		t.Fatal("TEST_DATABASE_URL is not set: start Postgres (docker compose up -d) and export it, see docs/HANDOFF.md, «Бэкенд»")
	}
	cc, err := pgx.ParseConfig(admin)
	if err != nil {
		t.Fatalf("parse TEST_DATABASE_URL: %v", err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	cc.Database = production.testName(time.Now())
	if err := exec(ctx, admin, "CREATE DATABASE "+pgx.Identifier{cc.Database}.Sanitize()); err != nil {
		t.Fatalf("create empty database: %v", err)
	}
	t.Cleanup(func() {
		// Контекст теста к t.Cleanup уже отменён: удаление идёт без отмены, со своим сроком.
		dctx, dcancel := context.WithTimeout(context.WithoutCancel(t.Context()), 30*time.Second)
		defer dcancel()
		if err := exec(dctx, admin, fmt.Sprintf("DROP DATABASE IF EXISTS %s WITH (FORCE)", pgx.Identifier{cc.Database}.Sanitize())); err != nil {
			t.Errorf("drop empty database: %v", err)
		}
	})
	return cc
}

// ensureTemplate создаёт шаблон с миграциями, если его ещё нет. Имя шаблона — от содержимого миграций:
// поменялась миграция — новый шаблон. Пакеты тестов идут параллельными процессами, поэтому создание
// шаблона — под блокировкой в самом Postgres. Время использования пишется в комментарий шаблона под той же
// блокировкой: по нему уборка отличает шаблон, которым пользуются, от брошенного.
func ensureTemplate(ctx context.Context, admin string, n names, now time.Time) (string, error) {
	sum, err := migrationsHash()
	if err != nil {
		return "", err
	}
	name := n.template + sum[:16]

	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		return "", fmt.Errorf("connect: %w", err)
	}
	// Закрытие и снятие блокировки — уборка после подготовки; их ошибки на результат не влияют
	// (блокировка снимается и с закрытием соединения).
	defer func() { _ = conn.Close(context.WithoutCancel(ctx)) }()
	if _, err := conn.Exec(ctx, "SELECT pg_advisory_lock($1)", n.build); err != nil {
		return "", fmt.Errorf("lock: %w", err)
	}
	defer func() { _, _ = conn.Exec(context.WithoutCancel(ctx), "SELECT pg_advisory_unlock($1)", n.build) }()

	// Готовый шаблон — есть и не недоудалён (прерванный DROP оставляет базу, из которой нельзя клонировать).
	var ready bool
	if err := conn.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1 AND datconnlimit <> -2)", name).Scan(&ready); err != nil {
		return "", fmt.Errorf("check template: %w", err)
	}
	if !ready {
		if err := buildTemplate(ctx, conn, admin, name); err != nil {
			return "", err
		}
	}
	if err := mark(ctx, conn, name, markUsed, now); err != nil {
		return "", fmt.Errorf("mark template used: %w", err)
	}
	return name, nil
}

func buildTemplate(ctx context.Context, conn *pgx.Conn, admin, name string) error {
	building := name + "_build"
	for _, stale := range []string{name, building} {
		if _, err := conn.Exec(ctx, fmt.Sprintf("DROP DATABASE IF EXISTS %s WITH (FORCE)", pgx.Identifier{stale}.Sanitize())); err != nil {
			return fmt.Errorf("drop stale template: %w", err)
		}
	}
	if _, err := conn.Exec(ctx, fmt.Sprintf("CREATE DATABASE %s", pgx.Identifier{building}.Sanitize())); err != nil {
		return fmt.Errorf("create template: %w", err)
	}
	cc, err := pgx.ParseConfig(admin)
	if err != nil {
		return fmt.Errorf("parse url: %w", err)
	}
	cc.Database = building
	sqlDB := stdlib.OpenDB(*cc)
	_, err = migrations.Up(ctx, sqlDB)
	closeErr := sqlDB.Close()
	if err != nil {
		return fmt.Errorf("migrate template: %w", err)
	}
	if closeErr != nil {
		return fmt.Errorf("close template connection: %w", closeErr)
	}
	// Шаблон получает окончательное имя, только когда миграции применились целиком.
	if _, err := conn.Exec(ctx, fmt.Sprintf("ALTER DATABASE %s RENAME TO %s", pgx.Identifier{building}.Sanitize(), pgx.Identifier{name}.Sanitize())); err != nil {
		return fmt.Errorf("rename template: %w", err)
	}
	return nil
}

func mark(ctx context.Context, conn *pgx.Conn, database, kind string, at time.Time) error {
	// COMMENT не принимает параметры запроса; текст отметки — наш, без ввода извне.
	sql := fmt.Sprintf("COMMENT ON DATABASE %s IS '%s%d'", pgx.Identifier{database}.Sanitize(), kind, at.Unix())
	if _, err := conn.Exec(ctx, sql); err != nil {
		return fmt.Errorf("comment on %s: %w", database, err)
	}
	return nil
}

// markTime — время из отметки testdb в комментарии базы; ok=false — отметки нет.
func markTime(comment, kind string) (time.Time, bool) {
	unix, err := strconv.ParseInt(strings.TrimPrefix(comment, kind), 10, 64)
	if !strings.HasPrefix(comment, kind) || err != nil {
		return time.Time{}, false
	}
	return time.Unix(unix, 0), true
}

// database — база из пространства имён testdb, как её видит уборка.
type database struct {
	name    string
	invalid bool // недоудалённая: DROP прервали (datconnlimit = -2), войти в неё нельзя
	busy    bool // к ней есть подключения
	comment string
}

func (n names) list(ctx context.Context, conn *pgx.Conn) ([]database, error) {
	rows, err := conn.Query(ctx, `SELECT d.datname, d.datconnlimit = -2,
		EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.datname = d.datname),
		coalesce(shobj_description(d.oid, 'pg_database'), '')
	FROM pg_database d
	WHERE starts_with(d.datname, $1) OR starts_with(d.datname, $2)
	ORDER BY d.oid`, n.test, n.template)
	if err != nil {
		return nil, fmt.Errorf("list databases: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (database, error) {
		var d database
		return d, r.Scan(&d.name, &d.invalid, &d.busy, &d.comment)
	})
	if err != nil {
		return nil, fmt.Errorf("list databases: %w", err)
	}
	return out, nil
}

// sweep убирает в общем Postgres то, что оставили прерванные прогоны, — и ничего, чем пользуется живой прогон
// любого рабочего дерева (у соседей могут быть другие миграции и прежняя версия testdb):
//   - базы тестов: недоудалённые (datconnlimit = -2) — всегда, остальные — без подключений и старше staleTest.
//     Время создания — из имени; у баз прежнего вида (<test><12 hex>) его нет, поэтому первый проход ставит
//     отметку «seen», а убирает следующий, когда отметка старше staleTest. Имена баз тестов случайные и второй
//     раз не появляются: база, которую видел первый список, не может быть чужой новой базой с тем же именем;
//   - шаблоны — только в sweepTemplates, под блокировкой сборки и по списку, прочитанному под ней. Имя шаблона
//     повторяется: недоудалённый шаблон сосед пересобирает под тем же именем, и удаление по старому списку
//     снесло бы готовый шаблон между его сборкой и клонированием (подключений к шаблону там нет, отказа DROP не
//     будет). Прежняя версия testdb отметку «used» не обновляет, поэтому, пока идёт её прогон (есть база
//     прежнего вида с подключением), шаблоны не трогаются.
//
// DROP — без FORCE: появилось подключение — Postgres откажет, и база останется. Уборку делает один процесс
// (блокировка sweep, без ожидания), не дольше n.budget. Возвращает имена удалённых баз.
func sweep(ctx context.Context, admin string, n names, now time.Time) ([]string, error) {
	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		return nil, fmt.Errorf("sweep: connect: %w", err)
	}
	// Закрытие — уборка после уборки; блокировки снимаются вместе с соединением.
	defer func() { _ = conn.Close(context.WithoutCancel(ctx)) }()
	var mine bool
	if err := conn.QueryRow(ctx, "SELECT pg_try_advisory_lock($1)", n.sweep).Scan(&mine); err != nil {
		return nil, fmt.Errorf("sweep: lock: %w", err)
	}
	if !mine {
		return nil, nil
	}
	// Чужая блокировка базы (идущий DROP или CREATE … TEMPLATE) — пропустить базу, а не ждать.
	if _, err := conn.Exec(ctx, "SET lock_timeout = '2s'"); err != nil {
		return nil, fmt.Errorf("sweep: lock timeout: %w", err)
	}
	all, err := n.list(ctx, conn)
	if err != nil {
		return nil, fmt.Errorf("sweep: %w", err)
	}

	testRe := regexp.MustCompile(`^` + regexp.QuoteMeta(n.test) + `([0-9]+)_[0-9a-f]{12}$`)
	legacyRe := regexp.MustCompile(`^` + regexp.QuoteMeta(n.test) + `[0-9a-f]{12}$`)
	deadline := time.Now().Add(n.budget)
	var dropped []string
	drop := func(name string) error {
		if time.Now().After(deadline) {
			return nil
		}
		gone, err := dropDatabase(ctx, conn, name)
		if gone {
			dropped = append(dropped, name)
		}
		return err
	}

	oldTestdbRunning := false
	for _, d := range all {
		if strings.HasPrefix(d.name, n.template) {
			continue // шаблоны — под блокировкой сборки, в sweepTemplates
		}
		legacy := legacyRe.MatchString(d.name)
		if legacy && d.busy {
			oldTestdbRunning = true
		}
		switch m := testRe.FindStringSubmatch(d.name); {
		case d.invalid:
			err = drop(d.name)
		case d.busy:
		case m != nil:
			if unix, perr := strconv.ParseInt(m[1], 10, 64); perr == nil && now.Sub(time.Unix(unix, 0)) > staleTest {
				err = drop(d.name)
			}
		case legacy:
			err = n.sweepUnmarked(ctx, conn, d, markSeen, staleTest, now, drop)
		}
		if err != nil {
			return dropped, fmt.Errorf("sweep: %w", err)
		}
	}
	if oldTestdbRunning {
		return dropped, nil
	}
	err = n.sweepTemplates(ctx, conn, now, drop)
	return dropped, err
}

func (n names) sweepTemplates(ctx context.Context, conn *pgx.Conn, now time.Time, drop func(string) error) error {
	var locked bool
	if err := conn.QueryRow(ctx, "SELECT pg_try_advisory_lock($1)", n.build).Scan(&locked); err != nil {
		return fmt.Errorf("sweep: build lock: %w", err)
	}
	if !locked {
		return nil // идёт сборка шаблона — уберёт следующий прогон
	}
	defer func() { _, _ = conn.Exec(context.WithoutCancel(ctx), "SELECT pg_advisory_unlock($1)", n.build) }()
	// Список — заново, под блокировкой сборки: отметки, поставленные до неё, уже видны.
	all, err := n.list(ctx, conn)
	if err != nil {
		return fmt.Errorf("sweep: %w", err)
	}
	templateRe := regexp.MustCompile(`^` + regexp.QuoteMeta(n.template) + `[0-9a-f]{16}(_build)?$`)
	for _, d := range all {
		m := templateRe.FindStringSubmatch(d.name)
		switch {
		case m == nil:
		case d.invalid:
			// Прерванный DROP: клонировать из него нельзя, ensureTemplate пересоберёт шаблон под этой же блокировкой.
			err = drop(d.name)
		case d.busy:
		case m[1] != "":
			// Сборка идёт только под этой блокировкой — недособранный шаблон остался от прерванной сборки.
			err = drop(d.name)
		default:
			err = n.sweepUnmarked(ctx, conn, d, markUsed, staleTemplate, now, drop)
		}
		if err != nil {
			return fmt.Errorf("sweep: %w", err)
		}
	}
	return nil
}

// sweepUnmarked — база, возраст которой знает только отметка в комментарии: нет отметки — поставить (отсчёт
// начинается сейчас), отметка старше age — удалить.
func (n names) sweepUnmarked(ctx context.Context, conn *pgx.Conn, d database, kind string, age time.Duration, now time.Time, drop func(string) error) error {
	at, ok := markTime(d.comment, kind)
	if !ok {
		if err := mark(ctx, conn, d.name, kind, now); err != nil && !skippable(err) {
			return err
		}
		return nil
	}
	if now.Sub(at) > age {
		return drop(d.name)
	}
	return nil
}

// dropDatabase удаляет базу, если это возможно без вреда: к ней подключились, её держит чужая команда или её уже
// удалили — gone=false без ошибки.
func dropDatabase(ctx context.Context, conn *pgx.Conn, name string) (gone bool, err error) {
	if _, err := conn.Exec(ctx, fmt.Sprintf("DROP DATABASE IF EXISTS %s", pgx.Identifier{name}.Sanitize())); err != nil {
		if skippable(err) {
			return false, nil
		}
		return false, fmt.Errorf("drop %s: %w", name, err)
	}
	return true, nil
}

// skippable — отказ, который уборка ждёт от общего Postgres: база занята (55006), чужая блокировка (55P03), базы
// уже нет (3D000), база чужого владельца (42501).
func skippable(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && slices.Contains([]string{"55006", "55P03", "3D000", "42501"}, pg.Code)
}

func migrationsHash() (string, error) {
	h := sha256.New()
	var names []string
	err := fs.WalkDir(migrations.FS(), ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() {
			names = append(names, path)
		}
		return nil
	})
	if err != nil {
		return "", fmt.Errorf("list migrations: %w", err)
	}
	sort.Strings(names)
	for _, n := range names {
		b, err := fs.ReadFile(migrations.FS(), n)
		if err != nil {
			return "", fmt.Errorf("read migration %s: %w", n, err)
		}
		h.Write([]byte(n))
		h.Write(b)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func exec(ctx context.Context, admin, sql string) error {
	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		return fmt.Errorf("connect: %w", err)
	}
	_, err = conn.Exec(ctx, sql)
	closeErr := conn.Close(ctx)
	if err != nil {
		return fmt.Errorf("exec: %w", err)
	}
	if closeErr != nil {
		return fmt.Errorf("close: %w", closeErr)
	}
	return nil
}

func randomSuffix() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b) // crypto/rand.Read не возвращает ошибку с Go 1.24
	return hex.EncodeToString(b)
}
