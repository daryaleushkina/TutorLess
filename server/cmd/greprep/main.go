// Команда greprep — сервер GrePrepApp.
//
//	greprep serve             — API на HTTP_ADDR (за Caddy)
//	greprep migrate up        — применить новые миграции (выкладка делает это до переключения сборки)
//	greprep migrate status    — какие миграции применены
//	greprep import-words      — импорт приватного CSV словаря (--exam, --file, --limit, --status)
//	greprep import-word-cards — карточки слов из приватного JSONL (--exam, --file); статус не меняется
//	greprep import-word-audio — озвучка карточек: папка MP3 с manifest.jsonl (--exam, --dir); после карточек
//	greprep import-recalls    — набор заданий экзамена со слов сдававших, внутренняя справка (--exam, --file)
//	greprep import-questions  — импорт пакета заданий JSON из приватного репозитория контента (--file, --status, --confirm-reviewed)
//	greprep import-mock-form  — импорт формы пробника: задания и раскладка секций (--file, --status, --confirm-reviewed)
//	greprep import-theory     — импорт статей теории по темам JSON из приватного репозитория контента (--file, --status, --confirm-reviewed)
//	greprep import-essay-topics — импорт своих тем эссе JSON из приватного репозитория контента (--file, --status, --confirm-reviewed)
//	greprep essay-reference-check — сверка оценщика эссе на эталонах тем же путём, что в бою (--file, --out, --runs, --tiers)
//	greprep seed-dev          — набор заданий, слов, форма пробника и статьи-образцы теории для разработки (локально и на стенде; в бою запрещено)
//	greprep retire-dev-seed   — снять задания и форму пробника набора для разработки с показа (слова набора остаются); вернуть — seed-dev
//	greprep retire-questions  — снять с показа названные задания (старую версию исправленного)
//	greprep rebuild-stats     — пересобрать сводки статистики ответов с нуля и сказать, сколько строк расходилось (в бою можно)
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

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"

	"github.com/daryaleushkina/greprepapp/server/internal/app"
	"github.com/daryaleushkina/greprepapp/server/internal/auth"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/devseed"
	"github.com/daryaleushkina/greprepapp/server/internal/essaytopics"
	"github.com/daryaleushkina/greprepapp/server/internal/maintenance"
	"github.com/daryaleushkina/greprepapp/server/internal/migrations"
	"github.com/daryaleushkina/greprepapp/server/internal/mockform"
	"github.com/daryaleushkina/greprepapp/server/internal/pgpool"
	"github.com/daryaleushkina/greprepapp/server/internal/questionset"
	"github.com/daryaleushkina/greprepapp/server/internal/recalls"
	"github.com/daryaleushkina/greprepapp/server/internal/service"
	"github.com/daryaleushkina/greprepapp/server/internal/theory"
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

func run(ctx context.Context, log *slog.Logger, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: greprep serve | migrate up | migrate status | seed-dev | retire-dev-seed | import-words --exam gre --file <csv> --limit 1000 [--status draft|approved] | import-word-cards --exam gre --file <jsonl> | import-word-audio --exam gre --dir <dir> | import-recalls --exam gre --file <json> | import-questions --file <json|-> [--status draft|approved [--confirm-reviewed]] | import-mock-form --file <json|-> [--status draft|approved [--confirm-reviewed]] | import-theory --file <json|-> [--status draft|approved [--confirm-reviewed]] | import-essay-topics --file <json|-> [--status draft|approved [--confirm-reviewed]] | essay-reference-check --file <essays.jsonl|-> --out <answers.jsonl> [--runs 3] [--jobs 4] [--tiers 1] | retire-questions <uuid> [<uuid> ...] | rebuild-stats")
	}
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	switch {
	case args[0] == "import-words":
		return importWords(ctx, log, cfg, args[1:])
	case args[0] == "import-word-cards":
		return importWordCards(ctx, log, cfg, args[1:])
	case args[0] == "import-word-audio":
		return importWordAudio(ctx, log, cfg, args[1:])
	case args[0] == "import-recalls":
		return importRecalls(ctx, log, cfg, args[1:])
	case args[0] == "import-questions":
		return importQuestions(ctx, log, cfg, args[1:], os.Stdin)
	case args[0] == "import-mock-form":
		return importMockForm(ctx, log, cfg, args[1:], os.Stdin)
	case args[0] == "essay-reference-check":
		return essayReferenceCheck(ctx, log, cfg, args[1:], os.Stdin)
	case args[0] == "import-essay-topics":
		return importEssayTopics(ctx, log, cfg, args[1:], os.Stdin)
	case args[0] == "import-theory":
		return importTheory(ctx, log, cfg, args[1:], os.Stdin)
	case args[0] == "serve":
		return serve(ctx, log, cfg)
	case args[0] == "migrate" && len(args) == 2 && args[1] == "up":
		return migrateUp(ctx, log, cfg)
	case args[0] == "migrate" && len(args) == 2 && args[1] == "status":
		return migrateStatus(ctx, log, cfg)
	case args[0] == "seed-dev" && len(args) == 1:
		return seedDev(ctx, log, cfg)
	case args[0] == "retire-dev-seed" && len(args) == 1:
		return retireDevSeed(ctx, log, cfg)
	case args[0] == "retire-questions":
		return retireQuestions(ctx, log, cfg, args[1:])
	case args[0] == "rebuild-stats" && len(args) == 1:
		return rebuildStats(ctx, log, cfg)
	default:
		return fmt.Errorf("unknown command %q", args)
	}
}

// importWords разрешён в бою: CSV приходит из приватного хранилища, без включения в бинарник.
func importWords(ctx context.Context, log *slog.Logger, cfg config.Config, args []string) error {
	flags := flag.NewFlagSet("import-words", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	exam := flags.String("exam", "", "exam id")
	file := flags.String("file", "", "CSV path")
	limit := flags.Int("limit", 1000, "top words by rank")
	status := flags.String("status", "draft", "draft or approved")
	if err := flags.Parse(args); err != nil {
		return fmt.Errorf("import-words arguments: %w", err)
	}
	if flags.NArg() != 0 || *exam == "" || *file == "" || *limit < 1 || (*status != "draft" && *status != "approved") {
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
	changed, err := words.Import(ictx, pool, *exam, entries, *status)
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
	flags := flag.NewFlagSet("import-questions", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	file := flags.String("file", "", "JSON path or - for stdin")
	status := flags.String("status", "draft", "draft or approved")
	reviewed := flags.Bool("confirm-reviewed", false, "the pack was reviewed on stage")
	if err := flags.Parse(args); err != nil {
		return fmt.Errorf("import-questions arguments: %w", err)
	}
	if flags.NArg() != 0 || *file == "" || (*status != "draft" && *status != "approved") || (*reviewed && *status != "approved") {
		return errors.New("usage: import-questions --file <json|-> [--status draft|approved [--confirm-reviewed]]")
	}
	if cfg.Env == config.EnvProduction && *status == "approved" && !*reviewed {
		return errors.New("import-questions: --status approved in production needs --confirm-reviewed: only a pack reviewed on stage goes live as approved")
	}
	var data []byte
	var err error
	// В сообщениях об ошибке — «stdin», а не «-».
	source := *file
	if *file == "-" {
		source = "stdin"
		data, err = io.ReadAll(stdin)
	} else {
		data, err = os.ReadFile(*file)
	}
	if err != nil {
		return fmt.Errorf("read question set %s: %w", source, err)
	}
	set, err := questionset.Parse(data)
	if err != nil {
		return fmt.Errorf("question set %s: %w", source, err)
	}
	dev, err := devseed.Load()
	if err != nil {
		return err
	}
	if shared := questionset.SharedIDs(set, dev); len(shared) > 0 {
		return fmt.Errorf("question set %s reuses dev seed ids (%s): seed-dev on stage would overwrite them", source, strings.Join(shared[:min(len(shared), 5)], ", "))
	}
	if moved := questionset.MovedTopics(set, dev); len(moved) > 0 {
		return fmt.Errorf("question set %s puts dev seed topics in another section (pack / dev seed — %s): a topic never changes its section, give the pack topic its own id", source, strings.Join(moved, "; "))
	}
	ictx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	pool, err := importPool(ictx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	res, err := questionset.Apply(ictx, pool, set, *status)
	if err != nil {
		return err
	}
	for _, id := range res.KeptTopics {
		log.Warn("topic kept", slog.String("topic", id), slog.String("reason", "people see its questions; a renamed or moved topic goes in with --status approved after review on stage"))
	}
	log.Info("question import", slog.Int("topics", len(set.Topics)), slog.Int("questions", len(set.Questions)),
		slog.Int64("changed", res.Changed), slog.Int64("topics_changed", res.Topics), slog.Int64("materials_changed", res.Materials),
		slog.String("status", *status))
	return nil
}

// importMockForm — форма пробника из приватного репозитория контента: задания (место — пробник, в тренировки они
// не попадают) и раскладка секций одной транзакцией. Правила статуса — как у import-questions: по умолчанию
// черновик, в бою одобренной идёт только форма, проверенная на стенде (--confirm-reviewed).
func importMockForm(ctx context.Context, log *slog.Logger, cfg config.Config, args []string, stdin io.Reader) error {
	flags := flag.NewFlagSet("import-mock-form", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	file := flags.String("file", "", "JSON path or - for stdin")
	status := flags.String("status", "draft", "draft or approved")
	reviewed := flags.Bool("confirm-reviewed", false, "the form was reviewed on stage")
	if err := flags.Parse(args); err != nil {
		return fmt.Errorf("import-mock-form arguments: %w", err)
	}
	if flags.NArg() != 0 || *file == "" || (*status != "draft" && *status != "approved") || (*reviewed && *status != "approved") {
		return errors.New("usage: import-mock-form --file <json|-> [--status draft|approved [--confirm-reviewed]]")
	}
	if cfg.Env == config.EnvProduction && *status == "approved" && !*reviewed {
		return errors.New("import-mock-form: --status approved in production needs --confirm-reviewed: only a form reviewed on stage goes live as approved")
	}
	source := *file
	var data []byte
	var err error
	if *file == "-" {
		source = "stdin"
		data, err = io.ReadAll(stdin)
	} else {
		data, err = os.ReadFile(*file)
	}
	if err != nil {
		return fmt.Errorf("read mock form %s: %w", source, err)
	}
	form, err := mockform.Parse(data)
	if err != nil {
		return fmt.Errorf("mock form %s: %w", source, err)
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
		return fmt.Errorf("mock form %s reuses dev seed ids (%s)", source, strings.Join(shared[:min(len(shared), 5)], ", "))
	}
	if moved := questionset.MovedTopics(form.Set, dev); len(moved) > 0 {
		return fmt.Errorf("mock form %s puts dev seed topics in another section (%s)", source, strings.Join(moved, "; "))
	}
	ictx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	pool, err := importPool(ictx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	res, err := mockform.Apply(ictx, pool, form, *status)
	if err != nil {
		return err
	}
	for _, id := range res.KeptTopics {
		log.Warn("topic kept", slog.String("topic", id), slog.String("reason", "people see its questions; a renamed or moved topic goes in with --status approved after review on stage"))
	}
	log.Info("mock form import", slog.String("form", form.Layout.Form), slog.Int("questions", len(form.Set.Questions)),
		slog.Int64("changed", res.Changed), slog.Int64("topics_changed", res.Topics), slog.Int64("materials_changed", res.Materials),
		slog.String("status", *status))
	return nil
}

// importPool — небольшой пул для разовой команды: Postgres на том же сервере обслуживает бой и стенд.
// importPool — пул команд импорта: два соединения, без предела запроса (импорт пакета идёт минутами), срок задаёт
// контекст команды.
func importPool(ctx context.Context, cfg config.Config) (*pgxpool.Pool, error) {
	pool, err := pgpool.Open(ctx, cfg.DatabaseURL, pgpool.Options{Name: "greprep import", MaxConns: 2})
	if err != nil {
		return nil, fmt.Errorf("import database: %w", err)
	}
	return pool, nil
}

func openSQL(cfg config.Config) (*pgx.ConnConfig, error) {
	cc, err := pgx.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		return nil, fmt.Errorf("parse DATABASE_URL: %w", err)
	}
	return cc, nil
}

func migrateUp(ctx context.Context, log *slog.Logger, cfg config.Config) error {
	cc, err := openSQL(cfg)
	if err != nil {
		return err
	}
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
	cc, err := openSQL(cfg)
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
	set, err := devseed.Load()
	if err != nil {
		return err
	}
	sctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	pool, err := pgpool.Open(sctx, cfg.DatabaseURL, pgpool.Options{Name: "greprep seed-dev", MaxConns: 2})
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := devseed.Apply(sctx, pool, set); err != nil {
		return err
	}
	form, err := devseed.LoadMockForm()
	if err != nil {
		return err
	}
	if err := devseed.ApplyMockForm(sctx, pool, form); err != nil {
		return err
	}
	cards, err := devseed.LoadWords()
	if err != nil {
		return err
	}
	if err := devseed.ApplyWords(sctx, pool, cards); err != nil {
		return err
	}
	// Статьи-образцы теории (две свои, темы набора): гейт Apple заполняет сервер только seed-dev, а сценарии
	// «разбор → теория → Потренировать» ждут статью у contrast-signals и geometry.
	sample, err := theory.Parse(theory.Sample)
	if err != nil {
		return fmt.Errorf("dev theory: %w", err)
	}
	if _, err := theory.Apply(sctx, pool, sample, "approved"); err != nil {
		return err
	}
	// Свои темы эссе (пять образцов): экран тем X8 и сценарии приложений ждут одобренные темы.
	topics, err := essaytopics.Parse(essaytopics.Sample)
	if err != nil {
		return fmt.Errorf("dev essay topics: %w", err)
	}
	if _, err := essaytopics.Apply(sctx, pool, topics, "approved"); err != nil {
		return err
	}
	log.Info("dev seed", slog.Int("topics", len(set.Topics)), slog.Int("questions", len(set.Questions)), slog.Int("words", len(cards)), slog.String("mock_form", form.Layout.Form), slog.Int("theory", len(sample.Articles)), slog.Int("essay_topics", len(topics.Topics)))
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
	formRetired, err := mockform.SetStatus(rctx, pool, form.Layout.Form, "retired")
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

	oidc := auth.NewOIDC(nil, cfg.Telegram, cfg.Apple, cfg.Google)
	apiServer, err := app.New(cfg, pool, oidc, log, time.Now)
	if err != nil {
		return err
	}
	srv := newHTTPServer(cfg.HTTPAddr, apiServer)
	ln, err := (&net.ListenConfig{}).Listen(ctx, "tcp", cfg.HTTPAddr)
	if err != nil {
		return fmt.Errorf("listen: %w", err)
	}

	cleanupDone := make(chan struct{})
	go func() {
		defer close(cleanupDone)
		maintenance.Run(ctx, log, db.New(pool))
	}()

	log.Info("listening", slog.String("addr", cfg.HTTPAddr), slog.String("env", string(cfg.Env)), slog.String("version", cfg.Version))
	if err := serveUntilStopped(ctx, srv, ln, apiServer.Drain); err != nil {
		return err
	}
	<-cleanupDone
	return nil
}

// shutdownTimeout — сколько идущие запросы и фоновые оценки эссе дорабатывают после сигнала остановки: самый долгий
// запрос оценки (service.EssayRequestBudget) с запасом. Оплаченная оценка не обрывается выкладкой (ревью s2b п. 1);
// systemd ждёт дольше (TimeoutStopSec в deploy/server/tutorless-api@.service).
var shutdownTimeout = service.EssayRequestBudget() + 10*time.Second

// newHTTPServer — сроки соединений за Caddy. IdleTimeout дольше keepalive Caddy (2 мин): иначе Go закрывал бы
// соединение ровно тогда, когда Caddy берёт его под новый запрос, и POST получал бы 502.
func newHTTPServer(addr string, h http.Handler) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           h,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       5 * time.Minute,
	}
}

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
