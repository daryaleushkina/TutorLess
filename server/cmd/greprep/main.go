// Команда greprep — сервер GrePrepApp: API (serve), миграции и разовые команды импорта и обслуживания контента.
// Список команд с аргументами — таблица commands ниже; её же печатает greprep без аргументов.
//
// Настройки — переменные окружения (server/.env.example).
package main

import (
	"context"
	"database/sql"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/content"
	"github.com/daryaleushkina/greprepapp/server/internal/seed"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"

	"github.com/daryaleushkina/greprepapp/server/internal/app"
	"github.com/daryaleushkina/greprepapp/server/internal/auth"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/devseed"
	"github.com/daryaleushkina/greprepapp/server/internal/maintenance"
	"github.com/daryaleushkina/greprepapp/server/internal/migrations"
	"github.com/daryaleushkina/greprepapp/server/internal/mockform"
	"github.com/daryaleushkina/greprepapp/server/internal/pgpool"
	"github.com/daryaleushkina/greprepapp/server/internal/questionset"
	"github.com/daryaleushkina/greprepapp/server/internal/recalls"
	"github.com/daryaleushkina/greprepapp/server/internal/service"
	"github.com/daryaleushkina/greprepapp/server/internal/words"
)

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	err := run(ctx, log, os.Args[1:])
	stop()
	if err != nil {
		log.Error("exit", slog.String("error", err.Error()))
		os.Exit(1)
	}
}

// command — команда greprep: аргументы для справки, что делает, и запуск. args — аргументы после имени команды;
// команда без аргументов (args == "") лишние не принимает — проверка общая, в run.
type command struct {
	name, args, about string
	run               func(ctx context.Context, log *slog.Logger, cfg config.Config, args []string) error
}

// commands — все команды greprep по порядку справки. Справка собирается отсюда и не расходится с разбором.
var commands = []command{
	{"serve", "", "API на HTTP_ADDR (за Caddy)", func(ctx context.Context, log *slog.Logger, cfg config.Config, _ []string) error {
		return serve(ctx, log, cfg)
	}},
	{"migrate up", "", "применить новые миграции (выкладка делает это до переключения сборки)", func(ctx context.Context, log *slog.Logger, cfg config.Config, _ []string) error {
		return migrateUp(ctx, log, cfg)
	}},
	{"migrate status", "", "какие миграции применены", func(ctx context.Context, log *slog.Logger, cfg config.Config, _ []string) error {
		return migrateStatus(ctx, log, cfg)
	}},
	{"import-words", "--exam gre --file <csv> --limit 1000 [--status draft|approved]", "импорт приватного CSV словаря", importWords},
	{"import-word-cards", "--exam gre --file <jsonl>", "карточки слов из приватного JSONL; статус не меняется", importWordCards},
	{"import-word-audio", "--exam gre --dir <dir>", "озвучка карточек: папка MP3 с manifest.jsonl; после карточек", importWordAudio},
	{"import-recalls", "--exam gre --file <json>", "задания экзамена со слов сдававших, внутренняя справка", importRecalls},
	{"import-questions", "--file <json|-> [--status draft|approved [--confirm-reviewed]]", "пакет заданий JSON из приватного репозитория контента", withStdin(importQuestions)},
	{"import-mock-form", "--file <json|-> [--status draft|approved [--confirm-reviewed]]", "форма пробника: задания и раскладка секций", withStdin(importMockForm)},
	{"import-theory", "--file <json|-> [--status draft|approved [--confirm-reviewed]]", "статьи теории по темам JSON из приватного репозитория контента", withStdin(importTheory)},
	{"import-essay-topics", "--file <json|-> [--status draft|approved [--confirm-reviewed]]", "свои темы эссе JSON из приватного репозитория контента", withStdin(importEssayTopics)},
	{"essay-reference-check", "--file <essays.jsonl|-> --out <answers.jsonl> [--runs 3] [--jobs 4] [--tiers 1]", "сверка оценщика эссе на эталонах тем же путём, что в бою", withStdin(essayReferenceCheck)},
	{"seed-dev", "", "набор заданий, слов, форма пробника, теория и темы эссе для разработки (локально и на стенде; в бою запрещено)", func(ctx context.Context, log *slog.Logger, cfg config.Config, _ []string) error {
		return seedDev(ctx, log, cfg)
	}},
	{"retire-dev-seed", "", "снять задания и форму пробника набора для разработки с показа (слова остаются); вернуть — seed-dev", func(ctx context.Context, log *slog.Logger, cfg config.Config, _ []string) error {
		return retireDevSeed(ctx, log, cfg)
	}},
	{"retire-questions", "<uuid> [<uuid> ...]", "снять с показа названные задания (старую версию исправленного)", retireQuestions},
	{"rebuild-stats", "", "пересобрать сводки статистики ответов с нуля и сказать, сколько строк расходилось (в бою можно)", func(ctx context.Context, log *slog.Logger, cfg config.Config, _ []string) error {
		return rebuildStats(ctx, log, cfg)
	}},
}

// withStdin — команда, которая читает файл и из stdin («--file -»).
func withStdin(f func(context.Context, *slog.Logger, config.Config, []string, io.Reader) error) func(context.Context, *slog.Logger, config.Config, []string) error {
	return func(ctx context.Context, log *slog.Logger, cfg config.Config, args []string) error {
		return f(ctx, log, cfg, args, os.Stdin)
	}
}

// usage — справка: все команды с аргументами и тем, что они делают.
func usage() error {
	var b strings.Builder
	b.WriteString("usage: greprep <command>")
	for _, c := range commands {
		b.WriteString("\n  " + c.name)
		if c.args != "" {
			b.WriteString(" " + c.args)
		}
		b.WriteString(" — " + c.about)
	}
	return errors.New(b.String())
}

// findCommand — команда по аргументам (имя из одного или двух слов: «migrate up») и её аргументы.
func findCommand(args []string) (command, []string, error) {
	for _, c := range commands {
		words := strings.Fields(c.name)
		if len(args) < len(words) || strings.Join(args[:len(words)], " ") != c.name {
			continue
		}
		rest := args[len(words):]
		if c.args == "" && len(rest) > 0 {
			return command{}, nil, fmt.Errorf("%s takes no arguments, got %q", c.name, rest)
		}
		return c, rest, nil
	}
	return command{}, nil, fmt.Errorf("unknown command %q\n%w", args, usage())
}

func run(ctx context.Context, log *slog.Logger, args []string) error {
	if len(args) == 0 {
		return usage()
	}
	c, rest, err := findCommand(args)
	if err != nil {
		return err
	}
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	return c.run(ctx, log, cfg, rest)
}

// importWords разрешён в бою: CSV приходит из приватного хранилища, без включения в бинарник.
func importWords(ctx context.Context, log *slog.Logger, cfg config.Config, args []string) error {
	flags := flag.NewFlagSet("import-words", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	exam := flags.String("exam", "", "exam id")
	file := flags.String("file", "", "CSV path")
	limit := flags.Int("limit", 1000, "top words by rank")
	status := flags.String("status", string(content.Draft), "draft or approved")
	if err := flags.Parse(args); err != nil {
		return fmt.Errorf("import-words arguments: %w", err)
	}
	st, statusErr := content.ParseImport(*status)
	if flags.NArg() != 0 || *exam == "" || *file == "" || *limit < 1 || statusErr != nil {
		return errors.New("usage: import-words --exam <exam> --file <csv> --limit <positive integer> [--status draft|approved]")
	}
	input, err := os.Open(*file)
	if err != nil {
		return fmt.Errorf("open word CSV: %w", err)
	}
	entries, readErr := words.ReadCSV(input, *limit)
	closeErr := input.Close()
	if err := errors.Join(readErr, closeErr); err != nil {
		return fmt.Errorf("read word CSV: %w", err)
	}
	ictx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	pool, err := importPool(ictx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	changed, err := words.Import(ictx, pool, *exam, entries, st)
	if err != nil {
		return err
	}
	log.Info("word import", slog.Int("selected", len(entries)), slog.Int64("changed", changed), slog.String("exam", *exam), slog.String("status", *status))
	return nil
}

// importRecalls разрешён в бою: файл приходит из приватного репозитория контента и в бинарник не входит.
// Файл — полный набор экзамена: чего в нём нет, удаляется из таблицы.
func importRecalls(ctx context.Context, log *slog.Logger, cfg config.Config, args []string) error {
	flags := flag.NewFlagSet("import-recalls", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	exam := flags.String("exam", "", "exam id")
	file := flags.String("file", "", "JSON path")
	if err := flags.Parse(args); err != nil {
		return fmt.Errorf("import-recalls arguments: %w", err)
	}
	if flags.NArg() != 0 || *exam == "" || *file == "" {
		return errors.New("usage: import-recalls --exam <exam> --file <json>")
	}
	input, err := os.Open(*file)
	if err != nil {
		return fmt.Errorf("open recalls: %w", err)
	}
	set, readErr := recalls.ReadJSON(input, *exam)
	closeErr := input.Close()
	if err := errors.Join(readErr, closeErr); err != nil {
		return fmt.Errorf("read recalls: %w", err)
	}
	ictx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	pool, err := importPool(ictx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	res, err := recalls.Import(ictx, pool, *exam, set)
	if err != nil {
		return err
	}
	log.Info("recall import", slog.String("exam", *exam), slog.Int("in_file", len(set)), slog.Int64("changed", res.Changed), slog.Int64("deleted", res.Deleted))
	return nil
}

// importQuestions разрешён в бою, как import-words: пакет заданий приходит файлом из приватного репозитория
// контента, мимо бинарника и публичного git. По умолчанию — черновики: новое людям не видно, пока его не
// одобрит Даша, а видимое людям черновой импорт не меняет (questionset.Apply); approved — для стенда, где она
// решает задания в приложении (решение Даши 07.12.2026). В бой одобренным идёт только пакет, который она
// проверила на стенде, — поэтому там approved требует явного --confirm-reviewed.
// «--file -» читает пакет из stdin: так он идёт на сервер через ssh и не остаётся на его диске.
func importQuestions(ctx context.Context, log *slog.Logger, cfg config.Config, args []string, stdin io.Reader) error {
	in, err := parseContentImport(questionSetImport, cfg.Env, args, stdin)
	if err != nil {
		return err
	}
	set, err := questionset.Parse(in.data)
	if err != nil {
		return fmt.Errorf("question set %s: %w", in.source, err)
	}
	dev, err := devseed.Load()
	if err != nil {
		return err
	}
	if shared := questionset.SharedIDs(set, dev); len(shared) > 0 {
		return fmt.Errorf("question set %s reuses dev seed ids (%s): seed-dev on stage would overwrite them", in.source, strings.Join(shared[:min(len(shared), 5)], ", "))
	}
	if moved := questionset.MovedTopics(set, dev); len(moved) > 0 {
		return fmt.Errorf("question set %s puts dev seed topics in another section (pack / dev seed — %s): a topic never changes its section, give the pack topic its own id", in.source, strings.Join(moved, "; "))
	}
	ictx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	pool, err := importPool(ictx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	res, err := questionset.Apply(ictx, pool, set, in.status)
	if err != nil {
		return err
	}
	for _, id := range res.KeptTopics {
		log.Warn("topic kept", slog.String("topic", id), slog.String("reason", "people see its questions; a renamed or moved topic goes in with --status approved after review on stage"))
	}
	log.Info("question import", slog.Int("topics", len(set.Topics)), slog.Int("questions", len(set.Questions)),
		slog.Int64("changed", res.Changed), slog.Int64("topics_changed", res.Topics), slog.Int64("materials_changed", res.Materials),
		slog.String("status", string(in.status)))
	return nil
}

// importMockForm — форма пробника из приватного репозитория контента: задания (место — пробник, в тренировки они
// не попадают) и раскладка секций одной транзакцией. Правила статуса — как у import-questions: по умолчанию
// черновик, в бою одобренной идёт только форма, проверенная на стенде (--confirm-reviewed).
func importMockForm(ctx context.Context, log *slog.Logger, cfg config.Config, args []string, stdin io.Reader) error {
	in, err := parseContentImport(mockFormImport, cfg.Env, args, stdin)
	if err != nil {
		return err
	}
	form, err := mockform.Parse(in.data)
	if err != nil {
		return fmt.Errorf("mock form %s: %w", in.source, err)
	}
	dev, err := devseed.Load()
	if err != nil {
		return err
	}
	devForm, err := devseed.LoadMockForm()
	if err != nil {
		return err
	}
	// Ни набор разработки, ни его выдуманная форма (ключи — в публичном репозитории) в бой не попадают.
	shared := append(questionset.SharedIDs(form.Set, dev), questionset.SharedIDs(form.Set, devForm.Set)...)
	// Место формы разработки в списке — тоже её: настоящая форма на нём не встала бы рядом с ней на стенде.
	if form.Layout.Form == devForm.Layout.Form || form.Layout.Order == devForm.Layout.Order {
		shared = append(shared, form.Layout.Form)
	}
	if len(shared) > 0 {
		return fmt.Errorf("mock form %s reuses dev seed ids (%s)", in.source, strings.Join(shared[:min(len(shared), 5)], ", "))
	}
	if moved := questionset.MovedTopics(form.Set, dev); len(moved) > 0 {
		return fmt.Errorf("mock form %s puts dev seed topics in another section (%s)", in.source, strings.Join(moved, "; "))
	}
	ictx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	pool, err := importPool(ictx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	res, err := mockform.Apply(ictx, pool, form, in.status)
	if err != nil {
		return err
	}
	for _, id := range res.KeptTopics {
		log.Warn("topic kept", slog.String("topic", id), slog.String("reason", "people see its questions; a renamed or moved topic goes in with --status approved after review on stage"))
	}
	log.Info("mock form import", slog.String("form", form.Layout.Form), slog.Int("questions", len(form.Set.Questions)),
		slog.Int64("changed", res.Changed), slog.Int64("topics_changed", res.Topics), slog.Int64("materials_changed", res.Materials),
		slog.String("status", string(in.status)))
	return nil
}

// importPool — пул разовой команды: два соединения (Postgres на том же сервере обслуживает бой и стенд), без предела
// запроса — импорт пакета идёт минутами, срок задаёт контекст команды.
func importPool(ctx context.Context, cfg config.Config) (*pgxpool.Pool, error) {
	pool, err := pgpool.Open(ctx, cfg.DatabaseURL, pgpool.Options{Name: "greprep import", MaxConns: 2})
	if err != nil {
		return nil, fmt.Errorf("import database: %w", err)
	}
	return pool, nil
}

// databaseConfig — адрес базы, разобранный для database/sql (goose): соединение открывает вызывающий.
func databaseConfig(cfg config.Config) (*pgx.ConnConfig, error) {
	cc, err := pgx.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		return nil, fmt.Errorf("parse DATABASE_URL: %w", err)
	}
	return cc, nil
}

func migrateUp(ctx context.Context, log *slog.Logger, cfg config.Config) error {
	cc, err := databaseConfig(cfg)
	if err != nil {
		return err
	}
	migrations.Configure(cc)
	sqlDB := stdlib.OpenDB(*cc)
	defer closeDB(log, sqlDB)
	mctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	res, err := migrations.Up(mctx, sqlDB)
	for _, r := range res {
		log.Info("migration", slog.String("source", r.Source.Path), slog.Duration("duration", r.Duration))
	}
	return err
}

func migrateStatus(ctx context.Context, log *slog.Logger, cfg config.Config) error {
	cc, err := databaseConfig(cfg)
	if err != nil {
		return err
	}
	sqlDB := stdlib.OpenDB(*cc)
	defer closeDB(log, sqlDB)
	st, err := migrations.Status(ctx, sqlDB)
	if err != nil {
		return err
	}
	for _, m := range st {
		fmt.Printf("%-8s %s\n", m.State, m.Source.Path)
	}
	return nil
}

// seedDev записывает набор заданий и 30 слов с карточками для разработки (internal/devseed). В бою не
// запускается: контент для людей приходит через админку после проверки Даши.
func seedDev(ctx context.Context, log *slog.Logger, cfg config.Config) error {
	if cfg.Env == config.EnvProduction {
		return errors.New("seed-dev is not allowed with APP_ENV=production")
	}
	sctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	pool, err := pgpool.Open(sctx, cfg.DatabaseURL, pgpool.Options{Name: "greprep seed-dev", MaxConns: 2})
	if err != nil {
		return err
	}
	defer pool.Close()
	sum, err := seed.Seed(sctx, pool)
	if err != nil {
		return err
	}
	// Словарь seed-dev — настоящие карточки; у стенда e2e — свои выдуманные слова (cmd/e2estack/words.go).
	cards, err := devseed.LoadWords()
	if err != nil {
		return err
	}
	if err := devseed.ApplyWords(sctx, pool, cards); err != nil {
		return err
	}
	log.Info("dev seed", slog.Int("topics", sum.Topics), slog.Int("questions", sum.Questions), slog.Int("words", len(cards)),
		slog.String("mock_form", sum.MockForm), slog.Int("theory", sum.Theory), slog.Int("essay_topics", sum.EssayTopics))
	return nil
}

// retireDevSeed снимает задания набора для разработки с показа (retired): на стенде их место занимает настоящий
// пакет (решение Даши 07.12.2026). Вернуть — seed-dev. Темы остаются: конструктор показывает только темы с
// одобренными заданиями. В бою команда разрешена: она только прячет, а набора для разработки там нет.
func retireDevSeed(ctx context.Context, log *slog.Logger, cfg config.Config) error {
	set, err := devseed.Load()
	if err != nil {
		return err
	}
	rctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	pool, err := importPool(rctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	retired, err := questionset.Retire(rctx, pool, set)
	if err != nil {
		return err
	}
	form, err := devseed.LoadMockForm()
	if err != nil {
		return err
	}
	// Форма уходит из списка пробников; её задания и так не видны в тренировках, а начатые попытки доживают.
	formRetired, err := mockform.SetStatus(rctx, pool, form.Layout.Form, content.Retired)
	if err != nil {
		return err
	}
	log.Info("dev seed retired", slog.Int("questions", len(set.Questions)), slog.Int64("retired", retired), slog.Bool("mock_form_retired", formRetired))
	return nil
}

// retireQuestions снимает с показа названные задания пакета (retired): исправленное задание приходит новым id,
// а старая версия, уже попавшая в тренировки, уходит так. Разрешена в бою; неизвестный id — ошибка без
// изменений, повтор — 0.
func retireQuestions(ctx context.Context, log *slog.Logger, cfg config.Config, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: retire-questions <uuid> [<uuid> ...]")
	}
	ids := make([]uuid.UUID, 0, len(args))
	for _, arg := range args {
		id, err := uuid.Parse(arg)
		if err != nil {
			return fmt.Errorf("retire-questions: %q is not a question id: %w", arg, err)
		}
		ids = append(ids, id)
	}
	rctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	pool, err := importPool(rctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	retired, err := questionset.RetireByID(rctx, pool, ids)
	if err != nil {
		return err
	}
	log.Info("questions retired", slog.Int("named", len(ids)), slog.Int64("retired", retired))
	return nil
}

// rebuildStatsTimeout — предел пересборки сводок: на 10 тыс. учеников с 10 млн позиций она идёт минуты, а запись
// ответов всё это время ждёт.
const rebuildStatsTimeout = 30 * time.Minute

// rebuildStats пересобирает сводки статистики ответов с нуля (миграция 00020) на случай, если какая-то разошлась с
// историей, и пишет, сколько строк каждой сводки расходилось. Разрешена в бою: одна транзакция, запись ответов и
// занятий ждёт её конца, чтение идёт; повтор даёт нули.
func rebuildStats(ctx context.Context, log *slog.Logger, cfg config.Config) error {
	rctx, cancel := context.WithTimeout(ctx, rebuildStatsTimeout)
	defer cancel()
	pool, err := importPool(rctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	rows, err := db.New(pool).RebuildAnswerRollups(rctx)
	if err != nil {
		return fmt.Errorf("rebuild answer rollups: %w", err)
	}
	attrs := make([]slog.Attr, 0, len(rows))
	for _, r := range rows {
		attrs = append(attrs, slog.Int64(r.Rollup, r.Diverged))
	}
	log.LogAttrs(rctx, slog.LevelInfo, "answer rollups rebuilt, rows that diverged", attrs...)
	return nil
}

// closeDB закрывает соединение после работы команды; ошибка закрытия — только в журнал.
func closeDB(log *slog.Logger, db *sql.DB) {
	if err := db.Close(); err != nil {
		log.Warn("close database", slog.String("error", err.Error()))
	}
}

func serve(ctx context.Context, log *slog.Logger, cfg config.Config) error {
	// Пул ограничен: Postgres на том же сервере обслуживает и бой, и стенд.
	pool, err := pgpool.Open(ctx, cfg.DatabaseURL, pgpool.Options{
		Name: "greprep serve", MaxConns: 10, StatementTimeout: pgpool.ServeStatementTimeout,
	})
	if err != nil {
		return err
	}
	defer pool.Close()

	oidc := auth.NewOIDC(nil, auth.ProvidersFrom(cfg))
	apiServer, err := app.New(cfg, pool, oidc, log, time.Now)
	if err != nil {
		return err
	}
	srv := app.NewHTTPServer(cfg.HTTPAddr, apiServer)
	ln, err := (&net.ListenConfig{}).Listen(ctx, "tcp", cfg.HTTPAddr)
	if err != nil {
		return fmt.Errorf("listen: %w", err)
	}

	// Уборка живёт, пока живёт serve: и при ошибке сервера она останавливается и дожидается своего запроса до
	// pool.Close (defer выше идёт последним).
	cleanupCtx, stopCleanup := context.WithCancel(ctx)
	cleanupDone := make(chan struct{})
	go func() {
		defer close(cleanupDone)
		maintenance.Run(cleanupCtx, log, db.New(pool))
	}()
	defer func() {
		stopCleanup()
		<-cleanupDone
	}()

	log.Info("listening", slog.String("addr", cfg.HTTPAddr), slog.String("env", string(cfg.Env)), slog.String("version", cfg.Version))
	return serveUntilStopped(ctx, srv, ln, apiServer.Drain)
}

// shutdownTimeout — сколько идущие запросы и фоновые оценки эссе дорабатывают после сигнала остановки: самый долгий
// запрос оценки (service.EssayRequestBudget) с запасом. Оплаченная оценка не обрывается выкладкой (ревью s2b п. 1);
// systemd ждёт дольше (TimeoutStopSec в deploy/server/tutorless-api@.service).
var shutdownTimeout = service.EssayRequestBudget() + 10*time.Second

// serveUntilStopped — до сигнала остановки, потом плавная остановка: новые соединения не принимаем, идущие запросы
// дорабатывают. Выкладка гасит копию сервера, когда Caddy уже переключён на другую (tutorless-activate), поэтому
// ожидание людям не видно. Контекст запросов не связан с сигналом: иначе SIGTERM отменял бы их сразу, и Shutdown
// ждал бы уже оборванные.
//
// drain — фоновая работа обработчиков (оценки эссе, отвязанные от запроса): после Shutdown её ждём в тот же срок,
// иначе процесс вышел бы посреди оплаченного вызова модели, а пул базы закрылся бы под записью итога.
func serveUntilStopped(ctx context.Context, srv *http.Server, ln net.Listener, drain func(context.Context) error) error {
	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(ln) }()
	select {
	case err := <-errc:
		return fmt.Errorf("serve: %w", err)
	case <-ctx.Done():
	}
	sctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), shutdownTimeout)
	defer cancel()
	err := srv.Shutdown(sctx)
	if derr := drain(sctx); derr != nil {
		err = errors.Join(err, derr)
	}
	if err != nil {
		return fmt.Errorf("shutdown: %w", err)
	}
	return nil
}
