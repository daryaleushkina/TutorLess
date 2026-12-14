package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
)

// ownEssay — эссе человека; чужое — 404, как несуществующее.
func ownEssay(ctx context.Context, q *db.Queries, userID, id uuid.UUID) (db.Essay, error) {
	e, err := q.GetEssay(ctx, db.GetEssayParams{ID: id, UserID: userID})
	if errors.Is(err, pgx.ErrNoRows) {
		return db.Essay{}, essayNotFound()
	}
	if err != nil {
		return db.Essay{}, fmt.Errorf("get essay: %w", err)
	}
	return e, nil
}

// ownTrainingEssay — своё эссе тренировки: его можно править и оценивать, эссе пробника — только читать (409).
func ownTrainingEssay(ctx context.Context, q *db.Queries, userID, id uuid.UUID) (db.Essay, error) {
	e, err := ownEssay(ctx, q, userID, id)
	if err != nil {
		return db.Essay{}, err
	}
	if e.Kind != essay.KindTraining {
		return db.Essay{}, essayReadOnly()
	}
	return e, nil
}

// essayView — эссе человека с последней оценкой и проверенными после неё абзацами: одно правило для чтения и повтора
// старта. Чужое — 404, как несуществующее.
func (s *Service) essayView(ctx context.Context, q *db.Queries, userID, id uuid.UUID) (*api.Essay, error) {
	e, err := ownEssay(ctx, q, userID, id)
	if err != nil {
		return nil, err
	}
	// Одни часы на ответ: «идёт оценка» и serverNow сверяются с одним моментом (ревью s2b п. 40).
	now := s.now()
	evaluating, err := q.EssayEvaluating(ctx, db.EssayEvaluatingParams{EssayID: e.ID, PendingAfter: now.Add(-s.essays.limits.PendingTTL)})
	if err != nil {
		return nil, fmt.Errorf("essay evaluating: %w", err)
	}
	last, err := q.LatestEssayScore(ctx, e.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return apiEssay(e, evaluating, nil, nil, now)
	}
	if err != nil {
		return nil, fmt.Errorf("latest essay score: %w", err)
	}
	rewrites, err := q.ListEssayRewritesSince(ctx, db.ListEssayRewritesSinceParams{EssayID: e.ID, Since: last.CreatedAt})
	if err != nil {
		return nil, fmt.Errorf("essay rewrites: %w", err)
	}
	return apiEssay(e, evaluating, &last, rewrites, now)
}

// essayWords — число слов строки «Моих эссе»: из столбца, а у строки без него (до 00019) — по тексту.
func essayWords(words *int, legacyBody string) int {
	if words != nil {
		return *words
	}
	return essay.CountWords(legacyBody)
}

// essayEvaluated — ответ оценки: сама оценка и остаток лимита на сейчас.
func (s *Service) essayEvaluated(ctx context.Context, u db.User, row db.EssayEvaluation) (*api.EssayEvaluated, error) {
	ev, err := apiEvaluation(row)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	quota, err := s.essayQuota(qctx, s.q, u, s.now())
	if err != nil {
		return nil, err
	}
	return &api.EssayEvaluated{Evaluation: ev, Quota: quota}, nil
}

// storedBand — полоса из столбцов оценки; «ближе к» — от точки, как при оценке.
func storedBand(low, high, point *float64) (api.EssayBand, bool) {
	if low == nil || high == nil || point == nil {
		return api.EssayBand{}, false
	}
	return api.EssayBand{Low: *low, High: *high, Nearest: essay.Nearest(*point)}, true
}

func apiEvaluation(r db.EssayEvaluation) (api.EssayScore, error) {
	band, ok := storedBand(r.BandLow, r.BandHigh, r.Point)
	if !ok || r.FinishedAt == nil {
		return api.EssayScore{}, fmt.Errorf("essay evaluation %s: not a finished score", r.ID)
	}
	var tips []essay.Tip
	if err := json.Unmarshal(r.Tips, &tips); err != nil {
		return api.EssayScore{}, fmt.Errorf("essay evaluation %s tips: %w", r.ID, err)
	}
	if r.EssayID == nil {
		// Оценка удалённого эссе (#78) наружу не отдаётся: её тексты стёрты, а эссе нет.
		return api.EssayScore{}, fmt.Errorf("essay evaluation %s: the essay is deleted", r.ID)
	}
	out := api.EssayScore{
		ID: r.ID, EssayId: *r.EssayID, CreatedAt: r.CreatedAt, Body: r.EssayBody, Words: essay.CountWords(r.EssayBody),
		Band: band, Tips: make([]api.EssayTip, 0, len(tips)),
	}
	// Поле — только у эссе пробника, из которого что-то вырезано: пустой список ничего не говорит человеку.
	if len(r.IgnoredFragments) > 0 {
		out.IgnoredFragments = r.IgnoredFragments
	}
	for _, t := range tips {
		out.Tips = append(out.Tips, api.EssayTip{
			Kind: api.EssayTipKind(t.Kind), Title: t.Title, Quote: t.Quote, Body: t.Body, Paragraph: t.Paragraph, More: t.More,
		})
	}
	if r.Minutes != nil {
		out.Minutes = api.NewOptInt(*r.Minutes)
		out.OverTime = *r.Minutes > essay.TimedMinutes
	}
	return out, nil
}

func apiRewrite(r db.EssayEvaluation) (api.EssayRewrite, error) {
	if r.Paragraph == nil || r.BeforeText == nil || r.AfterText == nil || r.Comment == nil || r.Applied == nil {
		return api.EssayRewrite{}, fmt.Errorf("essay rewrite %s: not finished", r.ID)
	}
	return api.EssayRewrite{
		ID: r.ID, Paragraph: *r.Paragraph, Before: *r.BeforeText, After: *r.AfterText, Comment: *r.Comment,
		Applied: api.EssayRewriteApplied(*r.Applied), CreatedAt: r.CreatedAt,
	}, nil
}

// apiEssay — эссе для ответа; now — часы сервера в момент ответа (serverNow): по ним клиент ведёт таймер 30 минут (#79).
func apiEssay(e db.Essay, evaluating bool, last *db.EssayEvaluation, rewrites []db.EssayEvaluation, now time.Time) (*api.Essay, error) {
	out := &api.Essay{
		ID: e.ID, Kind: api.EssayKind(e.Kind), Claim: e.Claim, Instructions: e.Instructions, Body: e.Body,
		Revision: api.NewOptInt64(e.Revision), Timed: e.Timed, StartedAt: e.StartedAt, ServerNow: api.NewOptDateTime(now),
		SavedAt: e.SavedAt, Words: essay.CountWords(e.Body), Evaluating: evaluating,
		Rewrites: make([]api.EssayRewrite, 0, len(rewrites)),
	}
	if e.TopicID != nil {
		out.TopicId = api.NewOptString(*e.TopicID)
	}
	if last != nil {
		ev, err := apiEvaluation(*last)
		if err != nil {
			return nil, err
		}
		out.Evaluation = api.NewOptEssayScore(ev)
	}
	for _, r := range rewrites {
		rw, err := apiRewrite(r)
		if err != nil {
			return nil, err
		}
		out.Rewrites = append(out.Rewrites, rw)
	}
	return out, nil
}
