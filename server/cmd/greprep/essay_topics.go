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
	"github.com/daryaleushkina/greprepapp/server/internal/essaytopics"
)

// importEssayTopics — свои темы эссе из приватного репозитория контента (gre/essay-topics), как import-theory:
// по умолчанию черновики, видимое черновой импорт не меняет (essaytopics.Apply), в бою approved — только с
// --confirm-reviewed. «--file -» читает файл из stdin: так он идёт на сервер через ssh и не остаётся на его диске.
func importEssayTopics(ctx context.Context, log *slog.Logger, cfg config.Config, args []string, stdin io.Reader) error {
	flags := flag.NewFlagSet("import-essay-topics", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	file := flags.String("file", "", "JSON path or - for stdin")
	status := flags.String("status", "draft", "draft or approved")
	reviewed := flags.Bool("confirm-reviewed", false, "the topics were reviewed on stage")
	if err := flags.Parse(args); err != nil {
		return fmt.Errorf("import-essay-topics arguments: %w", err)
	}
	if flags.NArg() != 0 || *file == "" || (*status != "draft" && *status != "approved") || (*reviewed && *status != "approved") {
		return errors.New("usage: import-essay-topics --file <json|-> [--status draft|approved [--confirm-reviewed]]")
	}
	if cfg.Env == config.EnvProduction && *status == "approved" && !*reviewed {
		return errors.New("import-essay-topics: --status approved in production needs --confirm-reviewed: only topics reviewed on stage go live as approved")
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
		return fmt.Errorf("read essay topics %s: %w", source, err)
	}
	f, err := essaytopics.Parse(data)
	if err != nil {
		return fmt.Errorf("essay topics %s: %w", source, err)
	}
	ictx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	pool, err := importPool(ictx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	res, err := essaytopics.Apply(ictx, pool, f, *status)
	if err != nil {
		return err
	}
	log.Info("essay topics import", slog.Int("topics", len(f.Topics)), slog.Int64("changed", res.Changed), slog.String("status", *status))
	return nil
}
