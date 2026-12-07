package theory

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// Result — что сделал импорт; точный повтор — 0.
type Result struct {
	// Changed — сколько статей добавлено, изменено или одобрено.
	Changed int64
}

// Apply записывает файл статей одной транзакцией, upsert по теме. Ошибка проверки или записи оставляет базу как
// была. Правила — от того, что видят люди (как у пакета заданий, questionset.Apply):
//
//   - status draft: ничего видимого людям не меняется. Новая статья — черновиком, черновик обновляется; изменённая
//     одобренная или снятая статья — отказ всего файла: правка видимого идёт через проверку на стенде.
//   - status approved (стенд, или бой после проверки Даши на стенде): черновики становятся одобренными,
//     содержимое обновляется.
//   - Статус только повышается из draft в approved: approved и retired остаются.
//
// Тема каждой статьи должна быть в базе, мини-проверки — подходить к её экзамену и разделу; иначе отказ всего файла.
func Apply(ctx context.Context, pool *pgxpool.Pool, f File, status string) (Result, error) {
	if status != "draft" && status != "approved" {
		return Result{}, errors.New("status must be draft or approved")
	}
	// Проверка и здесь, а не только в Parse: файл, собранный в коде (стенд e2e), тоже не пройдёт непроверенным.
	if err := Validate(f); err != nil {
		return Result{}, err
	}
	var res Result
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		if err := q.LockTheoryImport(ctx); err != nil {
			return fmt.Errorf("lock theory import: %w", err)
		}
		if err := checkTopics(ctx, q, f); err != nil {
			return err
		}
		for _, a := range f.Articles {
			n, err := write(ctx, q, a, status)
			if err != nil {
				return err
			}
			res.Changed += n
		}
		return nil
	})
	if err != nil {
		return Result{}, fmt.Errorf("import theory: %w", err)
	}
	return res, nil
}

// checkTopics — тема каждой статьи есть в базе, а мини-проверки — её экзамена и раздела.
func checkTopics(ctx context.Context, q *db.Queries, f File) error {
	ids := make([]string, 0, len(f.Articles))
	for _, a := range f.Articles {
		ids = append(ids, a.Topic)
	}
	rows, err := q.TheoryTopics(ctx, ids)
	if err != nil {
		return fmt.Errorf("read topics: %w", err)
	}
	topics := make(map[string]db.TheoryTopicsRow, len(rows))
	for _, r := range rows {
		topics[r.ID] = r
	}
	for _, a := range f.Articles {
		t, ok := topics[a.Topic]
		if !ok {
			return fmt.Errorf("article %s: no such topic in the database: import the question pack with its topics first", a.Topic)
		}
		for _, s := range a.Sections {
			for _, b := range s.Blocks {
				if b.Kind == KindCheck && !FitsTopic(*b.Question, t.ExamID, t.Section) {
					return fmt.Errorf("article %s: check %s is %s, which is not in %s %s", a.Topic, b.Question.ID, b.Question.Type, t.ExamID, t.Section)
				}
			}
		}
	}
	return nil
}

// againOnStage — что делать с правкой, которую нельзя загрузить черновиком.
const againOnStage = "review the theory on stage and import it with --status approved"

func write(ctx context.Context, q *db.Queries, a Article, status string) (int64, error) {
	content, err := json.Marshal(a)
	if err != nil {
		return 0, fmt.Errorf("encode article %s: %w", a.Topic, err)
	}
	state, err := q.TheoryImportState(ctx, db.TheoryImportStateParams{TopicID: a.Topic, Content: content})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return 0, fmt.Errorf("read article %s: %w", a.Topic, err)
	case state.Changed && state.Status != "draft" && status == "draft":
		return 0, fmt.Errorf("article %s is %s and its content changed: %s", a.Topic, state.Status, againOnStage)
	}
	n, err := q.ImportTheoryArticle(ctx, db.ImportTheoryArticleParams{TopicID: a.Topic, Content: content, Status: status})
	if err != nil {
		return 0, fmt.Errorf("write article %s: %w", a.Topic, err)
	}
	return n, nil
}

// Decode — статья из столбца content. Её форму проверил импорт, поэтому здесь только разбор.
func Decode(content []byte) (Article, error) {
	var a Article
	if err := json.Unmarshal(content, &a); err != nil {
		return Article{}, fmt.Errorf("decode theory article: %w", err)
	}
	return a, nil
}
