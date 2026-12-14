// Package essaytopics — импорт своих тем эссе «Analyze an Issue» (greprep import-essay-topics) из приватного
// репозитория контента: формат файла, проверка и запись. Темы ETS сюда не попадают: ETS их не лицензирует
// (решение Даши 10.12.2026), в приложении — только свои темы и ссылка на пул ETS.
package essaytopics

import (
	"bytes"
	"context"
	_ "embed" // темы-образцы
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/content"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/dblock"
)

// Sample — пять своих тем для тестов сервера, стенда e2e и `greprep seed-dev`; тот же файл берут тесты приложений.
//
//go:embed testdata/topics.json
var Sample []byte

// Topic — тема: утверждение и инструкция к нему.
type Topic struct {
	ID           string `json:"id"`
	Claim        string `json:"claim"`
	Instructions string `json:"instructions"`
}

// File — файл тем одного экзамена; порядок в файле — position.
type File struct {
	Exam   string  `json:"exam"`
	Topics []Topic `json:"topics"`
}

var idPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)

// Parse — разбор с запретом лишних полей и проверкой.
func Parse(data []byte) (File, error) {
	var f File
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&f); err != nil {
		return File{}, fmt.Errorf("parse essay topics: %w", err)
	}
	if dec.More() {
		return File{}, errors.New("parse essay topics: trailing data")
	}
	return f, Validate(f)
}

// Validate — экзамен, непустой список, id, длины и повторы. Утверждение — одно-два предложения, инструкция — в
// формате ETS («Write a response in which you…»): экран и модель ждут именно её.
func Validate(f File) error {
	if f.Exam != "gre" {
		return fmt.Errorf("essay topics: exam %q, only gre has essays", f.Exam)
	}
	if len(f.Topics) == 0 {
		return errors.New("essay topics: empty file")
	}
	ids, claims := map[string]bool{}, map[string]bool{}
	for i, t := range f.Topics {
		switch {
		case !idPattern.MatchString(t.ID):
			return fmt.Errorf("essay topic %d: bad id %q", i, t.ID)
		case ids[t.ID]:
			return fmt.Errorf("essay topic %s: id twice", t.ID)
		case strings.TrimSpace(t.Claim) != t.Claim || utf8.RuneCountInString(t.Claim) < 20 || utf8.RuneCountInString(t.Claim) > 600:
			return fmt.Errorf("essay topic %s: claim must be 20–600 characters without spaces at the ends", t.ID)
		case claims[strings.ToLower(t.Claim)]:
			return fmt.Errorf("essay topic %s: the same claim twice", t.ID)
		case strings.TrimSpace(t.Instructions) != t.Instructions || utf8.RuneCountInString(t.Instructions) > 1000 ||
			!strings.HasPrefix(t.Instructions, "Write a response in which you "):
			return fmt.Errorf("essay topic %s: instructions must start with \"Write a response in which you\" and fit 1000 characters", t.ID)
		}
		ids[t.ID], claims[strings.ToLower(t.Claim)] = true, true
	}
	return nil
}

// Result — что сделал импорт; точный повтор — 0.
type Result struct {
	Changed int64
}

// Apply записывает темы одной транзакцией. Правила — как у теории (theory.Apply): draft не меняет видимого людям —
// новая тема черновиком, изменённая одобренная или снятая — отказ всего файла; approved одобряет черновики и
// обновляет текст. Статус только повышается из draft в approved.
func Apply(ctx context.Context, pool *pgxpool.Pool, f File, status content.Status) (Result, error) {
	if err := status.CheckImport(); err != nil {
		return Result{}, err
	}
	if err := Validate(f); err != nil {
		return Result{}, err
	}
	var res Result
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		if err := dblock.Lock(ctx, q, dblock.EssayTopicsImport, ""); err != nil {
			return err
		}
		ids := make([]string, 0, len(f.Topics))
		for _, t := range f.Topics {
			ids = append(ids, t.ID)
		}
		rows, err := q.ListEssayTopicsForImport(ctx, ids)
		if err != nil {
			return fmt.Errorf("existing essay topics: %w", err)
		}
		existing := make(map[string]db.ListEssayTopicsForImportRow, len(rows))
		for _, r := range rows {
			existing[r.ID] = r
		}
		for i, t := range f.Topics {
			next := status
			if old, ok := existing[t.ID]; ok && old.Status != content.Draft {
				changed := old.Claim != t.Claim || old.Instructions != t.Instructions || old.ExamID != f.Exam
				if status == content.Draft && changed {
					return fmt.Errorf("essay topic %s is %s: change it with --status approved after a review on stage", t.ID, old.Status)
				}
				next = old.Status
			}
			n, err := q.UpsertEssayTopic(ctx, db.UpsertEssayTopicParams{
				ID: t.ID, ExamID: f.Exam, Claim: t.Claim, Instructions: t.Instructions, Position: i, Status: next,
			})
			if err != nil {
				return fmt.Errorf("write essay topic %s: %w", t.ID, err)
			}
			res.Changed += n
		}
		return nil
	})
	if err != nil {
		return Result{}, fmt.Errorf("import essay topics: %w", err)
	}
	return res, nil
}
