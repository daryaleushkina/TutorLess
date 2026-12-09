package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
)

// referenceEssay — эссе эталонного набора (TutorLess-content, research/essay-scores/essays.jsonl); лишние поля
// набора не нужны и пропускаются.
type referenceEssay struct {
	ID           string  `json:"id"`
	Prompt       string  `json:"prompt"`
	Instructions string  `json:"instructions"`
	Essay        string  `json:"essay"`
	Score        float64 `json:"score"`
	Tier         int     `json:"tier"`
	TaskFormat   string  `json:"task_format"`
}

// referenceAnswer — строка ответа в формате пробной оценки (trial/score.py): её разбирает trial/analyze.py.
type referenceAnswer struct {
	ID         string  `json:"id"`
	Run        int     `json:"run"`
	Model      string  `json:"model"`
	TrueScore  float64 `json:"true_score"`
	Tier       int     `json:"tier"`
	TaskFormat string  `json:"task_format"`
	essay.ScoreResult
	Prompt       string  `json:"prompt_version"`
	InputTokens  int     `json:"input_tokens"`
	OutputTokens int     `json:"output_tokens"`
	Seconds      float64 `json:"seconds"`
}

// essayReferenceCheck — сверка оценщика на эталонных эссе (AGENTS.md, «Контент заданий»: при каждой правке промпта
// или модели, каждое эссе трижды) ровно тем путём, что в бою: промпт балла, формат сообщения, модель и ключ из
// окружения. Ответы — строками JSON в --out; согласие и калибровку считает trial/analyze.py. Тексты эталонов —
// из приватного репозитория контента, мимо публичного git.
func essayReferenceCheck(ctx context.Context, log *slog.Logger, cfg config.Config, args []string, stdin io.Reader) error {
	flags := flag.NewFlagSet("essay-reference-check", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	file := flags.String("file", "", "essays.jsonl path or - for stdin")
	out := flags.String("out", "", "answers JSONL path")
	runs := flags.Int("runs", 3, "runs per essay")
	jobs := flags.Int("jobs", 4, "parallel calls")
	tiers := flags.String("tiers", "1", "comma-separated tiers")
	if err := flags.Parse(args); err != nil {
		return fmt.Errorf("essay-reference-check arguments: %w", err)
	}
	if flags.NArg() != 0 || *file == "" || *out == "" || *runs < 1 || *runs > 5 || *jobs < 1 || *jobs > 16 {
		return errors.New("usage: essay-reference-check --file <essays.jsonl|-> --out <answers.jsonl> [--runs 3] [--jobs 4] [--tiers 1,2]")
	}
	if cfg.Essay.Scorer != config.ScorerAnthropic {
		return errors.New("essay-reference-check needs ESSAY_SCORER=anthropic and ANTHROPIC_API_KEY: the check measures the real model")
	}
	want := map[int]bool{}
	for part := range strings.SplitSeq(*tiers, ",") {
		n, err := strconv.Atoi(strings.TrimSpace(part))
		if err != nil {
			return fmt.Errorf("essay-reference-check --tiers: %w", err)
		}
		want[n] = true
	}
	src := stdin
	if *file != "-" {
		f, err := os.Open(*file)
		if err != nil {
			return fmt.Errorf("open reference essays: %w", err)
		}
		defer func() { _ = f.Close() }() // только чтение
		src = f
	}
	set, err := readReferenceEssays(src, want)
	if err != nil {
		return err
	}
	scorer := essay.NewAnthropic(cfg.Essay.APIKey, cfg.Essay.BaseURL, cfg.Essay.Model, nil)
	answers, failed := scoreReference(ctx, log, scorer, set, *runs, *jobs)
	if err := writeReferenceAnswers(*out, answers); err != nil {
		return err
	}
	log.Info("essay reference check", slog.Int("essays", len(set)), slog.Int("answers", len(answers)), slog.Int("failed", failed), slog.String("out", *out))
	if failed > 0 {
		return fmt.Errorf("essay-reference-check: %d calls failed, see the log", failed)
	}
	return nil
}

func readReferenceEssays(r io.Reader, tiers map[int]bool) ([]referenceEssay, error) {
	var out []referenceEssay
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 1<<20), 1<<22)
	for n := 1; sc.Scan(); n++ {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var e referenceEssay
		if err := json.Unmarshal([]byte(line), &e); err != nil {
			return nil, fmt.Errorf("reference essays line %d: %w", n, err)
		}
		if e.ID == "" || strings.TrimSpace(e.Essay) == "" || e.Score < 0 || e.Score > 6 {
			return nil, fmt.Errorf("reference essays line %d: needs id, essay and a score 0–6", n)
		}
		if tiers[e.Tier] {
			out = append(out, e)
		}
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("read reference essays: %w", err)
	}
	if len(out) == 0 {
		return nil, errors.New("reference essays: none in the chosen tiers")
	}
	return out, nil
}

// scoreReference — каждое эссе runs раз, jobs вызовов разом; неудачный вызов пишется в журнал и считается.
func scoreReference(ctx context.Context, log *slog.Logger, scorer essay.Scorer, set []referenceEssay, runs, jobs int) ([]referenceAnswer, int) {
	type task struct {
		e   referenceEssay
		run int
	}
	tasks := make(chan task)
	var (
		mu      sync.Mutex
		answers []referenceAnswer
		failed  int
		wg      sync.WaitGroup
	)
	for range jobs {
		wg.Go(func() {
			for t := range tasks {
				cctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
				start := time.Now()
				res, usage, err := scorer.Score(cctx, essay.Task{Claim: t.e.Prompt, Instructions: t.e.Instructions}, t.e.Essay)
				cancel()
				mu.Lock()
				if err != nil {
					failed++
					log.ErrorContext(ctx, "reference essay failed", slog.String("id", t.e.ID), slog.Int("run", t.run), slog.String("error", err.Error()))
				} else {
					answers = append(answers, referenceAnswer{
						ID: t.e.ID, Run: t.run, Model: scorer.Model(), TrueScore: t.e.Score, Tier: t.e.Tier, TaskFormat: t.e.TaskFormat,
						ScoreResult: res, Prompt: essay.ScorePromptVersion, InputTokens: usage.InputTokens, OutputTokens: usage.OutputTokens,
						Seconds: time.Since(start).Round(100 * time.Millisecond).Seconds(),
					})
				}
				mu.Unlock()
			}
		})
	}
	for _, e := range set {
		for run := range runs {
			tasks <- task{e, run}
		}
	}
	close(tasks)
	wg.Wait()
	slices.SortFunc(answers, func(a, b referenceAnswer) int {
		if c := strings.Compare(a.ID, b.ID); c != 0 {
			return c
		}
		return a.Run - b.Run
	})
	return answers, failed
}

func writeReferenceAnswers(path string, answers []referenceAnswer) error {
	f, err := os.Create(filepath.Clean(path))
	if err != nil {
		return fmt.Errorf("create %s: %w", path, err)
	}
	w := bufio.NewWriter(f)
	enc := json.NewEncoder(w)
	for _, a := range answers {
		if err := enc.Encode(a); err != nil {
			_ = f.Close() // запись уже не удалась, ошибка выше важнее
			return fmt.Errorf("write %s: %w", path, err)
		}
	}
	if err := w.Flush(); err != nil {
		_ = f.Close() // запись уже не удалась, ошибка выше важнее
		return fmt.Errorf("write %s: %w", path, err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("close %s: %w", path, err)
	}
	return nil
}
