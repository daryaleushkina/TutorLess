package main

import (
	"context"
	"log/slog"
	"net/url"
	"os"
	"path/filepath"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

func commandConfig(t *testing.T, env config.Env) (config.Config, *pgxpool.Pool) {
	t.Helper()
	pool := testdb.New(t)
	address, err := url.Parse(os.Getenv("TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	address.Path = "/" + pool.Config().ConnConfig.Database
	return config.Config{Env: env, DatabaseURL: address.String()}, pool
}

// Карточки — в бою, как и список слов: файл приходит из приватного репозитория, статус не меняется.
func TestImportWordCardsProduction(t *testing.T) {
	t.Parallel()
	cfg, pool := commandConfig(t, config.EnvProduction)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `INSERT INTO words (exam_id, lemma, rank) VALUES ('gre', 'zorble', 1)`); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(t.TempDir(), "cards.jsonl")
	card := `{"rank":1,"lemma":"zorble","partOfSpeech":"noun","senses":[{"definition":"An imaginary fixture.","translation":"выдуманный предмет"}],"synonyms":[],"antonyms":[],"check":"two dictionaries agree"}` + "\n"
	if err := os.WriteFile(file, []byte(card), 0o600); err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.DiscardHandler)
	if err := importWordCards(ctx, log, cfg, []string{"--exam", "gre", "--file", file}); err != nil {
		t.Fatal(err)
	}
	var status, translation string
	if err := pool.QueryRow(ctx, `SELECT status, senses->0->>'translation' FROM words`).Scan(&status, &translation); err != nil || status != "draft" || translation != "выдуманный предмет" {
		t.Fatalf("imported card: %s %s %v", status, translation, err)
	}
	for _, bad := range [][]string{{}, {"--exam", "gre"}, {"--file", file}, {"--exam", "gre", "--file", file, "extra"}, {"--unknown"}, {"--exam", "gre", "--file", "missing.jsonl"}, {"--exam", "toefl", "--file", file}} {
		if err := importWordCards(ctx, log, cfg, bad); err == nil {
			t.Fatalf("invalid command accepted: %v", bad)
		}
	}
}

func TestSeedDevAddsWords(t *testing.T) {
	t.Parallel()
	cfg, pool := commandConfig(t, config.EnvTest)
	if err := seedDev(context.Background(), slog.New(slog.DiscardHandler), cfg); err != nil {
		t.Fatal(err)
	}
	var n int
	err := pool.QueryRow(context.Background(), `SELECT count(*) FROM words WHERE exam_id = 'gre' AND status = 'approved' AND jsonb_array_length(senses) > 0`).Scan(&n)
	if err != nil || n != 30 {
		t.Fatalf("dev words: %d %v", n, err)
	}
}
