package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/essaytopics"
)

// importEssayTopics — свои темы эссе из приватного репозитория контента (gre/essay-topics), как import-theory:
// по умолчанию черновики, видимое черновой импорт не меняет (essaytopics.Apply), в бою approved — только с
// --confirm-reviewed. «--file -» читает файл из stdin: так он идёт на сервер через ssh и не остаётся на его диске.
func importEssayTopics(ctx context.Context, log *slog.Logger, cfg config.Config, args []string, stdin io.Reader) error {
	in, err := parseContentImport(essayTopicsImport, cfg.Env, args, stdin)
	if err != nil {
		return err
	}
	f, err := essaytopics.Parse(in.data)
	if err != nil {
		return fmt.Errorf("essay topics %s: %w", in.source, err)
	}
	ictx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	pool, err := importPool(ictx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	res, err := essaytopics.Apply(ictx, pool, f, in.status)
	if err != nil {
		return err
	}
	log.Info("essay topics import", slog.Int("topics", len(f.Topics)), slog.Int64("changed", res.Changed), slog.String("status", string(in.status)))
	return nil
}
