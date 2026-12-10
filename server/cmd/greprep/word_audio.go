package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/wordaudio"
)

// importWordAudio разрешён в бою, как import-word-cards: озвучка готовится заранее в приватном репозитории
// контента (TutorLess-content/vocab/audio) и в бинарник не встраивается. Карточки слов импортируются раньше:
// каждый файл сверяется с текстом карточки в базе.
func importWordAudio(ctx context.Context, log *slog.Logger, cfg config.Config, args []string) error {
	flags := flag.NewFlagSet("import-word-audio", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	exam := flags.String("exam", "", "exam id")
	dir := flags.String("dir", "", "audio dir with manifest.jsonl")
	if err := flags.Parse(args); err != nil {
		return fmt.Errorf("import-word-audio arguments: %w", err)
	}
	if flags.NArg() != 0 || *exam == "" || *dir == "" {
		return errors.New("usage: import-word-audio --exam <exam> --dir <audio dir with manifest.jsonl>")
	}
	clips, err := wordaudio.ReadDir(*dir)
	if err != nil {
		return fmt.Errorf("read word audio: %w", err)
	}
	ictx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	pcfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		return fmt.Errorf("parse import database: %w", err)
	}
	pcfg.MaxConns = 2
	pool, err := pgxpool.NewWithConfig(ictx, pcfg)
	if err != nil {
		return fmt.Errorf("connect import database: %w", err)
	}
	defer pool.Close()
	changed, err := wordaudio.Import(ictx, pool, *exam, clips)
	if err != nil {
		return err
	}
	log.Info("word audio import", slog.Int("files", len(clips)), slog.Int64("changed", changed), slog.String("exam", *exam))
	return nil
}
