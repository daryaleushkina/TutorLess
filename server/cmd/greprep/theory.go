package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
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
	in, err := parseContentImport(theoryImport, cfg.Env, args, stdin)
	if err != nil {
		return err
	}
	f, err := theory.Parse(in.data)
	if err != nil {
		return fmt.Errorf("theory %s: %w", in.source, err)
	}
	ictx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	pool, err := importPool(ictx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	res, err := theory.Apply(ictx, pool, f, in.status)
	if err != nil {
		return err
	}
	log.Info("theory import", slog.Int("articles", len(f.Articles)), slog.Int64("changed", res.Changed), slog.String("status", string(in.status)))
	return nil
}
