package main

import (
	"bytes"
	"context"
	"log/slog"
	"os"
	"strings"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
)

const essayTopicsFile = "../../internal/essaytopics/testdata/topics.json"

// Свои темы эссе идут в бой как теория: черновиком по умолчанию, одобренными — только с подтверждением проверки
// на стенде; «--file -» читает stdin.
func TestImportEssayTopicsProduction(t *testing.T) {
	t.Parallel()
	cfg, pool := testConfig(t, config.EnvProduction)
	ctx := context.Background()
	var logs bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&logs, nil))
	data, err := os.ReadFile(essayTopicsFile)
	if err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"--file", essayTopicsFile}, {"--file", "-"}} {
		if err := importEssayTopics(ctx, log, cfg, args, bytes.NewReader(data)); err != nil {
			t.Fatal(err)
		}
	}
	if !strings.Contains(logs.String(), `"msg":"essay topics import","topics":5,"changed":5,"status":"draft"`) ||
		!strings.Contains(logs.String(), `"msg":"essay topics import","topics":5,"changed":0,"status":"draft"`) {
		t.Fatalf("import log: %s", logs.String())
	}
	const statuses = `SELECT string_agg(DISTINCT status, ',') FROM essay_topics`
	if got := read(t, pool, statuses); got != "draft" {
		t.Fatalf("default draft: %s", got)
	}
	err = importEssayTopics(ctx, log, cfg, []string{"--status", "approved", "--file", essayTopicsFile}, nil)
	if err == nil || !strings.Contains(err.Error(), "needs --confirm-reviewed") {
		t.Fatalf("approved without confirmation in production: %v", err)
	}
	if err := importEssayTopics(ctx, log, cfg, []string{"--status", "approved", "--confirm-reviewed", "--file", essayTopicsFile}, nil); err != nil {
		t.Fatal(err)
	}
	if got := read(t, pool, statuses); got != "approved" {
		t.Fatalf("approved: %s", got)
	}
	for _, args := range [][]string{
		{},
		{"--file", essayTopicsFile, "--status", "live"},
		{"--file", essayTopicsFile, "--confirm-reviewed"},
		{"--file", "missing.json"},
		{"--bogus"},
	} {
		if err := importEssayTopics(ctx, log, cfg, args, nil); err == nil {
			t.Errorf("%v: accepted", args)
		}
	}
	if err := importEssayTopics(ctx, log, cfg, []string{"--file", "-"}, strings.NewReader("{")); err == nil {
		t.Error("broken file accepted")
	}
}
