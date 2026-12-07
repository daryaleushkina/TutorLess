package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/theory"
)

// importTheory разрешён в бою, как import-questions: статьи теории — платный контент из приватного репозитория
// контента (gre/theory), мимо бинарника и публичного git. По умолчанию — черновики: новое людям не видно, а
// видимое черновой импорт не меняет (theory.Apply). В бой одобренной идёт только теория, проверенная на стенде,
// поэтому там approved требует явного --confirm-reviewed (решение Даши 07.12.2026: пока учеников нет, теория идёт
// на стенд и в бой одобренной сразу). «--file -» читает файл из stdin: так он идёт на сервер через ssh и не
// остаётся на его диске.
func importTheory(ctx context.Context, log *slog.Logger, cfg config.Config, args []string, stdin io.Reader) error {
	flags := flag.NewFlagSet("import-theory", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	file := flags.String("file", "", "JSON path or - for stdin")
	status := flags.String("status", "draft", "draft or approved")
	reviewed := flags.Bool("confirm-reviewed", false, "the theory was reviewed on stage")
	if err := flags.Parse(args); err != nil {
		return fmt.Errorf("import-theory arguments: %w", err)
	}
	if flags.NArg() != 0 || *file == "" || (*status != "draft" && *status != "approved") || (*reviewed && *status != "approved") {
		return errors.New("usage: import-theory --file <json|-> [--status draft|approved [--confirm-reviewed]]")
	}
	if cfg.Env == config.EnvProduction && *status == "approved" && !*reviewed {
		return errors.New("import-theory: --status approved in production needs --confirm-reviewed: only theory reviewed on stage goes live as approved")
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
		return fmt.Errorf("read theory %s: %w", source, err)
	}
	f, err := theory.Parse(data)
	if err != nil {
		return fmt.Errorf("theory %s: %w", source, err)
	}
	ictx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	pool, err := importPool(ictx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	res, err := theory.Apply(ictx, pool, f, *status)
	if err != nil {
		return err
	}
	log.Info("theory import", slog.Int("articles", len(f.Articles)), slog.Int64("changed", res.Changed), slog.String("status", *status))
	return nil
}
