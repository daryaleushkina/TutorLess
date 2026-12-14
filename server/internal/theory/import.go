package theory

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/content"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/dblock"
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
// Тема каждой статьи должна быть в базе, мини-проверки — подходить к её экзамену и разделу, а их id — не совпадать с
// заданиями и с проверками статей других тем (checkIDs); иначе отказ всего файла.
func Apply(ctx context.Context, pool *pgxpool.Pool, f File, status content.Status) (Result, error) {
	if err := status.CheckImport(); err != nil {
		return Result{}, err
	}
	// Проверка и здесь, а не только в Parse: файл, собранный в коде (стенд e2e), тоже не пройдёт непроверенным.
	if err := Validate(f); err != nil {
		return Result{}, err
	}
	var res Result
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		if err := dblock.Lock(ctx, q, dblock.TheoryImport, ""); err != nil {
			return err
		}
		if err := checkTopics(ctx, q, f); err != nil {
			return err
		}
		if err := checkIDs(ctx, q, f); err != nil {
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
				if b.Kind == KindCheck && !fitsTopic(*b.Question, t.ExamID, t.Section) {
					return fmt.Errorf("article %s: check %s is %s, which is not in %s %s", a.Topic, b.Question.ID, b.Question.Type, t.ExamID, t.Section)
				}
			}
		}
	}
	return nil
}

// checkIDs — id мини-проверки свой: не совпадает ни с заданием, ни с проверкой статьи другой темы в базе (обзор
// 07.12.2026). По id клиент держит ответ на проверку, а жалоба на задание идёт по id задания: общий id смешал бы их.
// Проверки статей из файла сравнены между собой в Validate, а их прежние версии в базе импорт перепишет.
func checkIDs(ctx context.Context, q *db.Queries, f File) error {
	owner := map[string]string{}
	var ids []uuid.UUID
	var texts, topics []string
	for _, a := range f.Articles {
		topics = append(topics, a.Topic)
		for _, s := range a.Sections {
			for _, b := range s.Blocks {
				if b.Kind == KindCheck {
					ids = append(ids, b.Question.ID)
					texts = append(texts, b.Question.ID.String())
					owner[b.Question.ID.String()] = a.Topic
				}
			}
		}
	}
	questions, err := q.QuestionsWithIDs(ctx, ids)
	if err != nil {
		return fmt.Errorf("read questions with check ids: %w", err)
	}
	if len(questions) > 0 {
		id := questions[0].String()
		return fmt.Errorf("article %s: check %s has the id of a question: give the check its own id", owner[id], id)
	}
	elsewhere, err := q.TheoryChecksWithIDs(ctx, db.TheoryChecksWithIDsParams{ExcludeTopics: topics, Ids: texts})
	if err != nil {
		return fmt.Errorf("read checks of other articles: %w", err)
	}
	if len(elsewhere) > 0 {
		r := elsewhere[0]
		return fmt.Errorf("article %s: check %s is already in the article of %s: give the check its own id", owner[r.CheckID], r.CheckID, r.TopicID)
	}
	return nil
}

// againOnStage — что делать с правкой, которую нельзя загрузить черновиком.
const againOnStage = "review the theory on stage and import it with --status approved"

func write(ctx context.Context, q *db.Queries, a Article, status content.Status) (int64, error) {
	doc, err := json.Marshal(a)
	if err != nil {
		return 0, fmt.Errorf("encode article %s: %w", a.Topic, err)
	}
	// Минуты — ещё и столбцом theory_articles.minutes: их читают тренировки, не распаковывая документ.
	state, err := q.TheoryImportState(ctx, db.TheoryImportStateParams{TopicID: a.Topic, Content: doc, Minutes: a.Minutes})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return 0, fmt.Errorf("read article %s: %w", a.Topic, err)
	case state.Changed && state.Status != content.Draft && status == content.Draft:
		return 0, fmt.Errorf("article %s is %s and its content changed: %s", a.Topic, state.Status, againOnStage)
	}
	n, err := q.ImportTheoryArticle(ctx, db.ImportTheoryArticleParams{TopicID: a.Topic, Content: doc, Minutes: a.Minutes, Status: status})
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
