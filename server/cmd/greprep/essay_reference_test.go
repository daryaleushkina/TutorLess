package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
)

// claudeStub — подменный Claude API: «ожидаемый» балл — длина эссе в сотнях слов; fail отвечает 400.
func claudeStub(t *testing.T, fail *atomic.Bool) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}
		if fail.Load() {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"type":"error","error":{"type":"invalid_request_error","message":"bad"}}`) // ответ подменного сервера
			return
		}
		if !strings.Contains(string(raw), "Analyze an Issue") {
			t.Error("not the production score message")
		}
		answer := `{"rationale":"r","position":3,"development":3,"organization":3,"language":3,"score":3,"expected":3.2}`
		b, err := json.Marshal(map[string]any{
			"id": "m", "type": "message", "role": "assistant", "model": "claude-sonnet-5-5",
			"content": []map[string]any{{"type": "text", "text": answer}}, "stop_reason": "end_turn", "stop_sequence": nil,
			"usage": map[string]any{"input_tokens": 700, "output_tokens": 60, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0},
		})
		if err != nil {
			t.Error(err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(b) // ответ подменного сервера
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestEssayReferenceCheck(t *testing.T) {
	t.Parallel()
	var fail atomic.Bool
	srv := claudeStub(t, &fail)
	dir := t.TempDir()
	in := filepath.Join(dir, "essays.jsonl")
	lines := `{"id":"ets-1","prompt":"Claim.","instructions":"Write.","essay":"An essay.","score":4,"tier":1,"task_format":"issue_2011","also_in":[]}
{"id":"ets-2","prompt":"Claim.","instructions":"Write.","essay":"Another essay.","score":2,"tier":1,"task_format":"perspective_pre2011"}

{"id":"forum-1","prompt":"Claim.","instructions":"Write.","essay":"Forum essay.","score":5,"tier":4,"task_format":"issue_2011"}
`
	if err := os.WriteFile(in, []byte(lines), 0o600); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(dir, "answers.jsonl")
	cfg := config.Config{Essay: config.EssayScoring{Scorer: config.ScorerAnthropic, APIKey: "k", BaseURL: srv.URL, Model: "claude-sonnet-5-5"}}
	log := slog.New(slog.DiscardHandler)
	if err := essayReferenceCheck(context.Background(), log, cfg, []string{"--file", in, "--out", out, "--runs", "2"}, nil); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(out)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	var got []map[string]any
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		var m map[string]any
		if err := json.Unmarshal(sc.Bytes(), &m); err != nil {
			t.Fatal(err)
		}
		got = append(got, m)
	}
	// Ярус 1 — два эссе по два прогона, по порядку; поля — как у пробной оценки (trial/analyze.py).
	if len(got) != 4 || got[0]["id"] != "ets-1" || got[0]["run"] != 0.0 || got[1]["run"] != 1.0 || got[3]["id"] != "ets-2" {
		t.Fatalf("answers: %v", got)
	}
	for _, key := range []string{"model", "true_score", "tier", "task_format", "score", "expected", "rationale", "prompt_version", "input_tokens"} {
		if _, ok := got[0][key]; !ok {
			t.Fatalf("answer lacks %s: %v", key, got[0])
		}
	}
	if got[0]["true_score"] != 4.0 || got[0]["prompt_version"] != "issue-rubric-v1" {
		t.Fatalf("answer: %v", got[0])
	}

	// Ярусы по выбору, stdin, отказы.
	if err := essayReferenceCheck(context.Background(), log, cfg, []string{"--file", "-", "--out", out, "--tiers", "4", "--runs", "1"}, strings.NewReader(lines)); err != nil {
		t.Fatal(err)
	}
	fail.Store(true)
	if err := essayReferenceCheck(context.Background(), log, cfg, []string{"--file", in, "--out", out, "--runs", "1"}, nil); err == nil || !strings.Contains(err.Error(), "2 calls failed") {
		t.Fatalf("failures: %v", err)
	}
	for _, args := range [][]string{
		{"--out", out},
		{"--file", in},
		{"--file", in, "--out", out, "--runs", "9"},
		{"--file", in, "--out", out, "--tiers", "x"},
		{"--file", in, "--out", out, "--tiers", "3"},
		{"--file", filepath.Join(dir, "missing.jsonl"), "--out", out},
		{"--file", in, "--out", out, "extra"},
		{"--bogus"},
	} {
		if err := essayReferenceCheck(context.Background(), log, cfg, args, nil); err == nil {
			t.Errorf("%v: accepted", args)
		}
	}
	if err := essayReferenceCheck(context.Background(), log, config.Config{Essay: config.EssayScoring{Scorer: config.ScorerFake}}, []string{"--file", in, "--out", out}, nil); err == nil {
		t.Error("the fake scorer was accepted")
	}
	broken := filepath.Join(dir, "broken.jsonl")
	if err := os.WriteFile(broken, []byte("{not json\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := essayReferenceCheck(context.Background(), log, cfg, []string{"--file", broken, "--out", out}, nil); err == nil {
		t.Error("broken input accepted")
	}
	if err := essayReferenceCheck(context.Background(), log, cfg, []string{"--file", in, "--out", filepath.Join(dir, "no", "such", "dir.jsonl")}, nil); err == nil {
		t.Error("unwritable output accepted")
	}
}
