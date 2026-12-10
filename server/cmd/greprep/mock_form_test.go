package main

import (
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
)

// realForm — форма пробника не из набора разработки: форма разработки с другими id заданий, текстов, рисунков,
// формы и места. Темы — те же, что в сиде, в тех же разделах (так их и берёт настоящая форма).
func realForm(t *testing.T) string {
	t.Helper()
	raw, err := os.ReadFile("../../internal/devseed/mock-form.json")
	if err != nil {
		t.Fatal(err)
	}
	form := strings.NewReplacer(
		`"d3f10000-`, `"e3f10000-`, `"dev-mock-`, `"test-mock-`, `"dev-practice-1"`, `"practice-test-1"`, `"position": 900,`, `"position": 901,`,
	).Replace(string(raw))
	if strings.Contains(form, "d3f10000-") || strings.Contains(form, "dev-") {
		t.Fatal("the form still shares ids with the dev seed")
	}
	path := filepath.Join(t.TempDir(), "form.json")
	if err := os.WriteFile(path, []byte(form), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

// Форма пробника из приватного репозитория идёт в бой черновиком; одобренной — только проверенная на стенде
// (--confirm-reviewed), как у import-questions, import-theory и import-essay-topics.
func TestImportMockFormProduction(t *testing.T) {
	t.Parallel()
	cfg, pool := testConfig(t, config.EnvProduction)
	ctx := t.Context()
	log := slog.New(slog.DiscardHandler)
	file := realForm(t)
	const state = `SELECT coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY id) FROM questions q), '[]')::text ||
		coalesce((SELECT jsonb_agg(to_jsonb(f) ORDER BY id) FROM mock_forms f), '[]')::text`
	const forms = `SELECT coalesce(string_agg(id || ' ' || status, ',' ORDER BY id), '') FROM mock_forms`
	const statuses = `SELECT coalesce(string_agg(DISTINCT status, ','), '') FROM questions`

	before := read(t, pool, state)
	err := importMockForm(ctx, log, cfg, []string{"--status", "approved", "--file", file}, nil)
	if err == nil || !strings.Contains(err.Error(), "needs --confirm-reviewed") {
		t.Fatalf("approved without confirmation in production: %v", err)
	}
	if read(t, pool, state) != before {
		t.Fatal("refused approved import changed the database")
	}

	if err := importMockForm(ctx, log, cfg, []string{"--file", file}, nil); err != nil {
		t.Fatal(err)
	}
	if got, status := read(t, pool, forms), read(t, pool, statuses); got != "practice-test-1 draft" || status != "draft" {
		t.Fatalf("default draft: forms %q, questions %q", got, status)
	}

	if err := importMockForm(ctx, log, cfg, []string{"--status", "approved", "--confirm-reviewed", "--file", file}, nil); err != nil {
		t.Fatal(err)
	}
	if got, status := read(t, pool, forms), read(t, pool, statuses); got != "practice-test-1 approved" || status != "approved" {
		t.Fatalf("reviewed import: forms %q, questions %q", got, status)
	}
}
