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

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/words"
)

// importWordCards разрешён в бою, как import-words: файл карточек приходит из приватного репозитория контента и
// в бинарник не встраивается. Статус слов не меняется: черновик ждёт проверки Даши, одобренное не понижается.
func importWordCards(ctx context.Context, log *slog.Logger, cfg config.Config, args []string) error {
	flags := flag.NewFlagSet("import-word-cards", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	exam := flags.String("exam", "", "exam id")
	file := flags.String("file", "", "JSONL path")
	if err := flags.Parse(args); err != nil {
		return fmt.Errorf("import-word-cards arguments: %w", err)
	}
	if flags.NArg() != 0 || *exam == "" || *file == "" {
		return errors.New("usage: import-word-cards --exam <exam> --file <jsonl>")
	}
	input, err := os.Open(*file)
	if err != nil {
		return fmt.Errorf("open word cards: %w", err)
	}
	cards, readErr := words.ReadCards(input)
	closeErr := input.Close()
	if err := errors.Join(readErr, closeErr); err != nil {
		return fmt.Errorf("read word cards: %w", err)
	}
	ictx, cancel := context.WithTimeout(ctx, 5*time.Minute)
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
	changed, err := words.ImportCards(ictx, pool, *exam, cards)
	if err != nil {
		return err
	}
	log.Info("word card import", slog.Int("cards", len(cards)), slog.Int64("changed", changed), slog.String("exam", *exam))
	return nil
}
