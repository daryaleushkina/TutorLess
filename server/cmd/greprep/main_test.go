package main

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/app"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/devseed"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// Набор для разработки — approved без проверки Даши, поэтому в бою команда отказывается работать ещё до
// подключения к базе (адрес базы здесь нарочно недоступен).
func TestSeedDevRefusesProduction(t *testing.T) {
	t.Parallel()
	cfg := config.Config{Env: config.EnvProduction, DatabaseURL: "postgres://nobody@127.0.0.1:1/none"}
	err := seedDev(t.Context(), slog.New(slog.DiscardHandler), cfg)
	if err == nil || !strings.Contains(err.Error(), "not allowed with APP_ENV=production") {
		t.Fatalf("seed-dev in production: %v", err)
	}
}

// testConfig — настройки команды для своей базы теста (testdb), как их читает config.Load на сервере.
func testConfig(t *testing.T, env config.Env) (config.Config, *pgxpool.Pool) {
	t.Helper()
	pool := testdb.New(t)
	address, err := url.Parse(os.Getenv("TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	address.Path = "/" + pool.Config().ConnConfig.Database
	return config.Config{Env: env, DatabaseURL: address.String()}, pool
}

func TestImportWordsProduction(t *testing.T) {
	t.Parallel()
	cfg, pool := testConfig(t, config.EnvProduction)
	log := slog.New(slog.DiscardHandler)
	args := []string{"--exam", "gre", "--file", "../../internal/words/testdata/words.csv", "--limit", "3"}
	for range 2 {
		if err := importWords(t.Context(), log, cfg, args); err != nil {
			t.Fatal(err)
		}
	}
	var count int
	if err := pool.QueryRow(t.Context(), "SELECT count(*) FROM words WHERE status='draft'").Scan(&count); err != nil || count != 3 {
		t.Fatalf("default draft: %d %v", count, err)
	}
	if err := importWords(t.Context(), log, cfg, append(args, "--status", "approved")); err != nil {
		t.Fatal(err)
	}
	for _, bad := range [][]string{{"--unknown"}, {}, {"--exam", "gre", "--file", "missing.csv"}, {"--exam", "gre", "--file", "../../internal/words/testdata/words.csv", "--status", "retired"}, {"--exam", "gre", "--file", "../../internal/words/testdata/words.csv", "--limit", "0"}} {
		if err := importWords(t.Context(), log, cfg, bad); err == nil {
			t.Fatalf("invalid command: %v", bad)
		}
	}
}

func TestImportRecallsProduction(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	address, err := url.Parse(os.Getenv("TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	address.Path = "/" + pool.Config().ConnConfig.Database
	cfg := config.Config{Env: config.EnvProduction, DatabaseURL: address.String()}
	log := slog.New(slog.DiscardHandler)
	args := []string{"--exam", "gre", "--file", "../../internal/recalls/testdata/recalls.json"}
	for range 2 {
		if err := importRecalls(t.Context(), log, cfg, args); err != nil {
			t.Fatal(err)
		}
	}
	var count int
	if err := pool.QueryRow(t.Context(), "SELECT count(*) FROM exam_recalls WHERE seen_on_exam").Scan(&count); err != nil || count != 2 {
		t.Fatalf("imported recalls seen on exam: %d %v", count, err)
	}
	for _, bad := range [][]string{{"--unknown"}, {}, {"--exam", "gre"}, {"--exam", "gre", "--file", "missing.json"}, {"--exam", "toefl", "--file", "../../internal/recalls/testdata/recalls.json"}, append(args, "extra")} {
		if err := importRecalls(t.Context(), log, cfg, bad); err == nil {
			t.Fatalf("invalid command: %v", bad)
		}
	}
	if err := importRecalls(t.Context(), log, config.Config{DatabaseURL: "::bad"}, args); err == nil {
		t.Fatal("bad database address must fail")
	}
}

// read — одно значение из базы теста.
func read(t *testing.T, pool *pgxpool.Pool, query string) string {
	t.Helper()
	var value string
	if err := pool.QueryRow(t.Context(), query).Scan(&value); err != nil {
		t.Fatal(err)
	}
	return value
}

const questionStatuses = `SELECT coalesce(string_agg(status, ',' ORDER BY id), '') FROM questions`

// Пакет из приватного репозитория идёт в бой черновиками: в конструкторе его нет, пока Даша не одобрит.
func TestImportQuestionsProduction(t *testing.T) {
	t.Parallel()
	cfg, pool := testConfig(t, config.EnvProduction)
	ctx := t.Context()
	log := slog.New(slog.DiscardHandler)
	const file = "../../internal/questionset/testdata/set.json"
	pack, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	// Второй раз — из stdin («--file -»), как пакет приходит на сервер через ssh.
	for _, args := range [][]string{{"--file", file}, {"--file", "-"}} {
		if err := importQuestions(ctx, log, cfg, args, bytes.NewReader(pack)); err != nil {
			t.Fatal(err)
		}
	}
	if got := read(t, pool, questionStatuses); got != "draft,draft,draft,draft" {
		t.Fatalf("default draft: %s", got)
	}
	offered := func() int {
		t.Helper()
		options, err := db.New(pool).CountApprovedQuestions(ctx, "gre")
		if err != nil {
			t.Fatal(err)
		}
		return len(options)
	}
	if n := offered(); n != 0 {
		t.Fatalf("drafts offered in the builder: %d", n)
	}
	const state = `SELECT jsonb_agg(to_jsonb(q) ORDER BY id)::text FROM questions q`
	// В бой одобренным идёт только пакет, проверенный на стенде: без явного флага — отказ, база та же.
	drafts := read(t, pool, state)
	err = importQuestions(ctx, log, cfg, []string{"--status", "approved", "--file", file}, nil)
	if err == nil || !strings.Contains(err.Error(), "needs --confirm-reviewed") {
		t.Fatalf("approved without confirmation in production: %v", err)
	}
	if read(t, pool, state) != drafts {
		t.Fatal("refused approved import changed questions")
	}
	if err := importQuestions(ctx, log, cfg, []string{"--status", "approved", "--confirm-reviewed", "--file", file}, nil); err != nil {
		t.Fatal(err)
	}
	if got := read(t, pool, questionStatuses); got != "approved,approved,approved,approved" {
		t.Fatalf("approved: %s", got)
	}
	if n := offered(); n != 4 {
		t.Fatalf("approved pack in the builder: %d topic rows, want 4", n)
	}
	// Повтор черновиком после одобрения не прячет задания.
	if err := importQuestions(ctx, log, cfg, []string{"--file", file}, nil); err != nil {
		t.Fatal(err)
	}
	if got := read(t, pool, questionStatuses); got != "approved,approved,approved,approved" {
		t.Fatalf("draft repeat downgraded: %s", got)
	}

	before := read(t, pool, state)
	broken := t.TempDir() + "/broken.json"
	if err := os.WriteFile(broken, []byte(`{"topics":[],"questions":[],"extra":1}`), 0o600); err != nil {
		t.Fatal(err)
	}
	// Флаги и чтение файла — общие у команд импорта контента (TestParseContentImport); здесь — свой разбор пакета.
	for _, bad := range [][]string{{"--file", broken}, {"--file", "-"}} {
		if err := importQuestions(ctx, log, cfg, bad, strings.NewReader("")); err == nil {
			t.Fatalf("invalid pack accepted: %v", bad)
		}
	}
	// Ошибка о пакете из stdin называет stdin, а не «-».
	err = importQuestions(ctx, log, cfg, []string{"--file", "-"}, strings.NewReader(`{"extra":1}`))
	if err == nil || !strings.Contains(err.Error(), "question set stdin: ") {
		t.Fatalf("stdin error: %v", err)
	}
	// Пакет с id заданий, текстов и рисунков набора разработки: seed-dev на стенде затёр бы его материалы.
	err = importQuestions(ctx, log, cfg, []string{"--file", "-"}, bytes.NewReader(devPack(t)))
	if err == nil || !strings.Contains(err.Error(), "question set stdin reuses dev seed ids (passage ") {
		t.Fatalf("dev seed ids accepted: %v", err)
	}
	if read(t, pool, state) != before || read(t, pool, `SELECT count(*)::text FROM topics`) != "4" {
		t.Fatal("rejected import changed the database")
	}
}

func devPack(t *testing.T) []byte {
	t.Helper()
	data, err := os.ReadFile("../../internal/devseed/questions.json")
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// Темы с id набора разработки — естественные (geometry и т. п.) — пакету можно: пересечением считаются только
// задания, тексты и рисунки. Черновой импорт видимой темы с другим названием её не трогает и предупреждает.
func TestImportQuestionsTopics(t *testing.T) {
	t.Parallel()
	cfg, pool := testConfig(t, config.EnvStaging)
	ctx := t.Context()
	data, err := os.ReadFile("../../internal/questionset/testdata/set.json")
	if err != nil {
		t.Fatal(err)
	}
	var set map[string]any
	if err := json.Unmarshal(data, &set); err != nil {
		t.Fatal(err)
	}
	encode := func() *bytes.Reader {
		t.Helper()
		pack, err := json.Marshal(set)
		if err != nil {
			t.Fatal(err)
		}
		return bytes.NewReader(pack)
	}
	topic, _ := set["topics"].([]any)[0].(map[string]any)
	question, _ := set["questions"].([]any)[0].(map[string]any)
	topic["id"], question["topic"] = "contrast-signals", "contrast-signals"
	var logs bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&logs, nil))
	if err := importQuestions(ctx, log, cfg, []string{"--status", "approved", "--file", "-"}, encode()); err != nil {
		t.Fatal(err)
	}
	// Журнал считает отдельно задания, темы и материалы: правка одного текста — не «changed: 0».
	if !strings.Contains(logs.String(), `"changed":4,"topics_changed":4,"materials_changed":2,"status":"approved"`) {
		t.Fatalf("import log: %s", logs.String())
	}
	title, _ := topic["title"].(map[string]any)
	title["en"] = "Renamed"
	if err := importQuestions(ctx, log, cfg, []string{"--file", "-"}, encode()); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(logs.String(), `"msg":"topic kept","topic":"contrast-signals"`) {
		t.Fatalf("no warning about the kept topic: %s", logs.String())
	}
	if got := read(t, pool, `SELECT title_en FROM topics WHERE id = 'contrast-signals'`); got == "Renamed" {
		t.Fatal("draft import renamed a live topic")
	}

	// Тема с id набора разработки, но в другом разделе: на чистом стенде импорт её бы принял, а следующий
	// seed-dev отказал бы. Пакет не проходит сразу и ничего не пишет.
	topic["id"], question["topic"] = "geometry", "geometry"
	before := read(t, pool, `SELECT jsonb_agg(to_jsonb(x) ORDER BY id)::text FROM topics x`)
	err = importQuestions(ctx, log, cfg, []string{"--status", "approved", "--file", "-"}, encode())
	if err == nil || !strings.Contains(err.Error(), "question set stdin puts dev seed topics in another section (pack / dev seed — geometry: gre verbal / gre quant)") {
		t.Fatalf("a dev seed topic in another section accepted: %v", err)
	}
	if read(t, pool, `SELECT jsonb_agg(to_jsonb(x) ORDER BY id)::text FROM topics x`) != before {
		t.Fatal("refused import changed topics")
	}
}

// Старая версия исправленного задания снимается по id; неизвестный id — отказ без изменений.
func TestRetireQuestions(t *testing.T) {
	t.Parallel()
	cfg, pool := testConfig(t, config.EnvProduction)
	ctx := t.Context()
	log := slog.New(slog.DiscardHandler)
	const file = "../../internal/questionset/testdata/set.json"
	if err := importQuestions(ctx, log, cfg, []string{"--status", "approved", "--confirm-reviewed", "--file", file}, nil); err != nil {
		t.Fatal(err)
	}
	ids := []string{"a1000000-0000-4000-8000-000000000001", "a1000000-0000-4000-8000-000000000003"}
	for range 2 {
		if err := retireQuestions(ctx, log, cfg, ids); err != nil {
			t.Fatal(err)
		}
		if got := read(t, pool, questionStatuses); got != "retired,approved,retired,approved" {
			t.Fatalf("retire: %s", got)
		}
	}
	for _, bad := range [][]string{{}, {"not-a-uuid"}, {"a1000000-0000-4000-8000-000000000002", "a1000000-0000-4000-8000-0000000000ff"}} {
		if err := retireQuestions(ctx, log, cfg, bad); err == nil {
			t.Fatalf("invalid retire accepted: %v", bad)
		}
	}
	if got := read(t, pool, questionStatuses); got != "retired,approved,retired,approved" {
		t.Fatalf("refused retire changed statuses: %s", got)
	}
	if err := retireQuestions(ctx, log, config.Config{DatabaseURL: "://bad"}, ids); err == nil || !strings.Contains(err.Error(), "import database: parse database url") {
		t.Fatalf("retire with a bad address: %v", err)
	}
}

// rebuild-stats в бою: разошедшиеся сводки исправлены и посчитаны в журнале, повтор — нули; база недоступна — отказ.
func TestRebuildStats(t *testing.T) {
	t.Parallel()
	cfg, pool := testConfig(t, config.EnvProduction)
	ctx := t.Context()
	for _, query := range []string{
		`INSERT INTO users (id, name) VALUES ('00000000-0000-4000-8000-0000000000e1', 'Ученик')`,
		`INSERT INTO topics (id, exam_id, section, title_ru, title_en) VALUES ('rebuild', 'gre', 'verbal', 'Т', 'T')`,
		`INSERT INTO questions (id, question_type, topic_id, difficulty, status, body, answer, explanation)
		 VALUES ('00000000-0000-4000-8000-0000000000a1', 'text_completion', 'rebuild', 'easy', 'approved', '{}', ARRAY['A'], '{}')`,
		`INSERT INTO trainings (id, user_id, mode, section, question_types, request, exam_id)
		 VALUES ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-0000000000e1', 'check', 'verbal',
		         ARRAY['text_completion'], '{}', 'gre')`,
		`INSERT INTO training_items (training_id, position, question_id, answered_at, correct)
		 VALUES ('00000000-0000-4000-8000-0000000000f1', 0, '00000000-0000-4000-8000-0000000000a1', now(), true)`,
		`UPDATE user_answer_stats SET total = 5, correct = 2`,
	} {
		if _, err := pool.Exec(ctx, query); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
	}
	for _, want := range []string{"user_answer_stats=1", "user_answer_stats=0"} {
		var out bytes.Buffer
		if err := rebuildStats(ctx, slog.New(slog.NewTextHandler(&out, nil)), cfg); err != nil {
			t.Fatal(err)
		}
		if line := out.String(); !strings.Contains(line, "trainings=0 word_sessions=0 "+want+" user_question_state=0") {
			t.Fatalf("rebuild log %q, want %s", line, want)
		}
	}
	if got := read(t, pool, `SELECT total || '/' || correct FROM user_answer_stats`); got != "1/1" {
		t.Fatalf("rebuilt counts %s, want 1/1", got)
	}
	err := rebuildStats(ctx, slog.New(slog.DiscardHandler), config.Config{DatabaseURL: "://bad"})
	if err == nil || !strings.Contains(err.Error(), "import database: parse database url") {
		t.Fatalf("rebuild with a bad address: %v", err)
	}
}

// Ошибка базы после разбора — тоже отказ команды, без частичной записи.
func TestImportQuestionsDatabaseFailure(t *testing.T) {
	t.Parallel()
	cfg := config.Config{Env: config.EnvProduction, DatabaseURL: "postgres://nobody@127.0.0.1:1/none?connect_timeout=1"}
	err := importQuestions(t.Context(), slog.New(slog.DiscardHandler), cfg, []string{"--file", "../../internal/questionset/testdata/set.json"}, nil)
	// Пул проверяет соединение сразу: команда падает до разбора пакета в базе, с понятной причиной.
	if err == nil || !strings.Contains(err.Error(), "import database: ping database") {
		t.Fatalf("import without a database: %v", err)
	}
	err = retireDevSeed(t.Context(), slog.New(slog.DiscardHandler), config.Config{DatabaseURL: "://bad"})
	if err == nil || !strings.Contains(err.Error(), "import database: parse database url") {
		t.Fatalf("retire with a bad address: %v", err)
	}
}

// На стенде набор разработки снимается одной командой и возвращается seed-dev; темы остаются.
func TestRetireDevSeed(t *testing.T) {
	t.Parallel()
	cfg, pool := testConfig(t, config.EnvStaging)
	ctx := t.Context()
	log := slog.New(slog.DiscardHandler)
	set, err := devseed.Load()
	if err != nil {
		t.Fatal(err)
	}
	total := strconv.Itoa(len(set.Questions))
	// Задания формы пробника считаются отдельно: снимается сама форма, а не её задания.
	const byStatus = `SELECT string_agg(status || ':' || n, ',' ORDER BY status) FROM (SELECT status, count(*) AS n FROM questions WHERE usage = 'training' GROUP BY status) s`
	const formStatus = `SELECT status FROM mock_forms WHERE id = 'dev-practice-1'`
	if err := seedDev(ctx, log, cfg); err != nil {
		t.Fatal(err)
	}
	topics := read(t, pool, `SELECT count(*)::text FROM topics`)
	for range 2 {
		if err := retireDevSeed(ctx, log, cfg); err != nil {
			t.Fatal(err)
		}
		if got := read(t, pool, byStatus); got != "retired:"+total {
			t.Fatalf("retire: %s", got)
		}
		if got := read(t, pool, formStatus); got != "retired" {
			t.Fatalf("retire left the dev mock form %s", got)
		}
	}
	if got := read(t, pool, `SELECT count(*)::text FROM topics`); got != topics {
		t.Fatalf("retire removed topics: %s, was %s", got, topics)
	}
	if err := seedDev(ctx, log, cfg); err != nil {
		t.Fatal(err)
	}
	if got := read(t, pool, byStatus); got != "approved:"+total {
		t.Fatalf("seed-dev after retire: %s", got)
	}
	if got := read(t, pool, formStatus); got != "approved" {
		t.Fatalf("seed-dev after retire left the dev mock form %s", got)
	}
	// Импорт пакета на стенд не трогает набор разработки, а снятие набора — пакет.
	if err := importQuestions(ctx, log, cfg, []string{"--status", "approved", "--file", "../../internal/questionset/testdata/set.json"}, nil); err != nil {
		t.Fatal(err)
	}
	if err := retireDevSeed(ctx, log, cfg); err != nil {
		t.Fatal(err)
	}
	if got := read(t, pool, byStatus); got != "approved:4,retired:"+total {
		t.Fatalf("retire next to a pack: %s", got)
	}
}

// Выдуманная форма разработки (её ключи в публичном репозитории) в бой не импортируется.
func TestImportMockFormRefusesTheDevForm(t *testing.T) {
	t.Parallel()
	cfg := config.Config{Env: config.EnvProduction, DatabaseURL: "://bad"}
	err := importMockForm(t.Context(), slog.New(slog.DiscardHandler), cfg, []string{"--status", "approved", "--confirm-reviewed", "--file", "../../internal/devseed/mock-form.json"}, nil)
	if err == nil || !strings.Contains(err.Error(), "reuses dev seed ids") {
		t.Fatalf("dev form import: %v", err)
	}
}

// Выкладка (SIGTERM) не обрывает идущие запросы: они дорабатывают со своим контекстом, пока Shutdown ждёт.
func TestShutdownLetsRequestsFinish(t *testing.T) {
	t.Parallel()
	started, release := make(chan struct{}), make(chan struct{})
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release
		if err := r.Context().Err(); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	served := make(chan error, 1)
	go func() {
		served <- serveUntilStopped(ctx, app.NewHTTPServer("", h), ln, func(context.Context) error { return nil })
	}()

	status := make(chan int, 1)
	go func() {
		res, err := http.Get("http://" + ln.Addr().String())
		if err != nil {
			status <- 0
			return
		}
		res.Body.Close()
		status <- res.StatusCode
	}()
	<-started
	stop() // сигнал остановки посреди запроса
	close(release)
	if got := <-status; got != http.StatusNoContent {
		t.Fatalf("request during shutdown: status %d, want 204", got)
	}
	if err := <-served; err != nil {
		t.Fatalf("serve: %v", err)
	}
}

// systemd ждёт остановки дольше, чем сервер дорабатывает запросы и оценки: иначе он убил бы процесс посреди
// оплаченного вызова модели (deploy/server/tutorless-api@.service, внешнее ревью).
func TestSystemdWaitsForShutdown(t *testing.T) {
	t.Parallel()
	unit, err := os.ReadFile("../../../deploy/server/tutorless-api@.service")
	if err != nil {
		t.Fatal(err)
	}
	var stop time.Duration
	for line := range strings.Lines(string(unit)) {
		if v, ok := strings.CutPrefix(strings.TrimSpace(line), "TimeoutStopSec="); ok {
			s, err := strconv.Atoi(v)
			if err != nil {
				t.Fatalf("TimeoutStopSec=%q: %v", v, err)
			}
			stop = time.Duration(s) * time.Second
		}
	}
	if stop < shutdownTimeout+10*time.Second {
		t.Fatalf("TimeoutStopSec %v, want at least shutdownTimeout %v and 10 s for the exit", stop, shutdownTimeout)
	}
}

// serve с уборкой: остановка — и сервер, и уборка заканчиваются, serve возвращается, а не ждёт горутину уборки на
// закрытии пула. Порт занят — ошибка listen до запуска уборки.
func TestServeStopsWithCleanup(t *testing.T) {
	t.Parallel()
	cfg, _ := testConfig(t, config.EnvTest)
	// Свободный порт: serve слушает адрес из настроек, а готовность видна по ответу /api/health.
	free, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	cfg.HTTPAddr = free.Addr().String()
	if err := free.Close(); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- serve(ctx, slog.New(slog.DiscardHandler), cfg) }()
	ready := false
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline) && !ready; time.Sleep(50 * time.Millisecond) {
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://"+cfg.HTTPAddr+"/api/health", nil)
		if err != nil {
			t.Fatal(err)
		}
		if res, err := http.DefaultClient.Do(req); err == nil {
			ready = res.StatusCode == http.StatusOK
			_ = res.Body.Close()
		}
	}
	if !ready {
		cancel()
		t.Fatalf("serve did not become ready: %v", <-done)
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("serve after stop: %v", err)
		}
	case <-time.After(30 * time.Second):
		t.Fatal("serve did not return after stop")
	}

	busy, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Close()
	cfg.HTTPAddr = busy.Addr().String()
	if err := serve(t.Context(), slog.New(slog.DiscardHandler), cfg); err == nil || !strings.Contains(err.Error(), "listen:") {
		t.Fatalf("serve on a busy port: %v", err)
	}
}
