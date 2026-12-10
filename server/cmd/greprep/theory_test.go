package main

import (
	"bytes"
	"context"
	"log/slog"
	"os"
	"strings"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/devseed"
)

const theoryFile = "../../internal/theory/testdata/theory.json"

const theoryStatuses = `SELECT coalesce(string_agg(status, ',' ORDER BY topic_id), '') FROM theory_articles`

// Теория из приватного репозитория идёт в бой так же, как пакет заданий: черновиком по умолчанию, одобренной —
// только с подтверждением проверки на стенде. Журнал называет число статей и изменённых.
func TestImportTheoryProduction(t *testing.T) {
	t.Parallel()
	cfg, pool := testConfig(t, config.EnvProduction)
	ctx := context.Background()
	set, err := devseed.Load()
	if err != nil {
		t.Fatal(err)
	}
	if err := devseed.Apply(ctx, pool, set); err != nil {
		t.Fatal(err)
	}
	var logs bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&logs, nil))
	data, err := os.ReadFile(theoryFile)
	if err != nil {
		t.Fatal(err)
	}
	// Второй раз — из stdin («--file -»), как файл приходит на сервер через ssh; повтор ничего не меняет.
	for _, args := range [][]string{{"--file", theoryFile}, {"--file", "-"}} {
		if err := importTheory(ctx, log, cfg, args, bytes.NewReader(data)); err != nil {
			t.Fatal(err)
		}
	}
	if !strings.Contains(logs.String(), `"msg":"theory import","articles":2,"changed":2,"status":"draft"`) ||
		!strings.Contains(logs.String(), `"msg":"theory import","articles":2,"changed":0,"status":"draft"`) {
		t.Fatalf("import log: %s", logs.String())
	}
	if got := read(t, pool, theoryStatuses); got != "draft,draft" {
		t.Fatalf("default draft: %s", got)
	}

	const state = `SELECT jsonb_agg(to_jsonb(a) ORDER BY topic_id)::text FROM theory_articles a`
	drafts := read(t, pool, state)
	err = importTheory(ctx, log, cfg, []string{"--status", "approved", "--file", theoryFile}, nil)
	if err == nil || !strings.Contains(err.Error(), "needs --confirm-reviewed") {
		t.Fatalf("approved without confirmation in production: %v", err)
	}
	if read(t, pool, state) != drafts {
		t.Fatal("refused approved import changed theory")
	}
	if err := importTheory(ctx, log, cfg, []string{"--status", "approved", "--confirm-reviewed", "--file", theoryFile}, nil); err != nil {
		t.Fatal(err)
	}
	if got := read(t, pool, theoryStatuses); got != "approved,approved" {
		t.Fatalf("approved: %s", got)
	}

	before := read(t, pool, state)
	broken := t.TempDir() + "/broken.json"
	if err := os.WriteFile(broken, []byte(`{"articles":[],"extra":1}`), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, bad := range [][]string{
		{"--unknown"},
		{},
		{"--file", theoryFile, "extra"},
		{"--file", "missing.json"},
		{"--file", broken},
		{"--file", "-"},
		{"--file", theoryFile, "--status", "retired"},
		{"--file", theoryFile, "--confirm-reviewed"},
	} {
		if err := importTheory(ctx, log, cfg, bad, strings.NewReader("")); err == nil {
			t.Fatalf("invalid command accepted: %v", bad)
		}
	}
	// Ошибка о файле из stdin называет stdin, а не «-».
	err = importTheory(ctx, log, cfg, []string{"--file", "-"}, strings.NewReader(`{"extra":1}`))
	if err == nil || !strings.Contains(err.Error(), "theory stdin: ") {
		t.Fatalf("stdin error: %v", err)
	}
	// Статья темы, которой нет в базе, — отказ всего файла.
	unknown := strings.Replace(string(data), `"topic": "geometry"`, `"topic": "no-such-topic"`, 1)
	err = importTheory(ctx, log, cfg, []string{"--status", "approved", "--confirm-reviewed", "--file", "-"}, strings.NewReader(unknown))
	if err == nil || !strings.Contains(err.Error(), "no such topic in the database") {
		t.Fatalf("unknown topic: %v", err)
	}
	if read(t, pool, state) != before {
		t.Fatal("rejected import changed the database")
	}
	// Ошибка базы после разбора — тоже отказ команды.
	err = importTheory(ctx, log, config.Config{DatabaseURL: "://bad"}, []string{"--file", theoryFile}, nil)
	if err == nil || !strings.Contains(err.Error(), "import database: parse database url") {
		t.Fatalf("import with a bad address: %v", err)
	}
	err = importTheory(ctx, log, config.Config{DatabaseURL: "postgres://nobody@127.0.0.1:1/none?connect_timeout=1"}, []string{"--file", theoryFile}, nil)
	if err == nil || !strings.Contains(err.Error(), "import database: ping database") {
		t.Fatalf("import without a database: %v", err)
	}
}
