package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"runtime/debug"
	"sync/atomic"

	"github.com/google/uuid"
	"golang.org/x/sync/errgroup"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
)

func essayTooShort() error {
	return apperr.New(apperr.EssayTooShort,
		fmt.Sprintf("an essay needs at least %d words to be scored", essay.MinWords), nil)
}

// essayInput — то, что уходит модели: текст и тема без невидимых и управляющих символов (essay.ModelText) и
// пометки, вырезанные из эссе пробника.
type essayInput struct {
	body, claim, instructions string
	ignored                   []string
}

// essayGate — проверки текста до модели: ни одна не тратит лимит. Своя тема тоже уходит модели: пометка в ней — та
// же вставка, что в тексте. Эссе тренировки с пометкой не оценивается — человек её уберёт; эссе пробника уже не
// исправить, поэтому пометка вырезается, а эссе оценивается (решение Даши 10.12.2026).
func essayGate(e db.Essay) (essayInput, error) {
	in := essayInput{claim: essay.ModelText(e.Claim), instructions: essay.ModelText(e.Instructions), ignored: []string{}}
	if err := metaCheck(e.Claim, e.Instructions); err != nil {
		return essayInput{}, err
	}
	body := e.Body
	if e.Kind == essay.KindMock {
		var cut []string
		body, cut = essay.CutMetaText(body)
		in.ignored = append(in.ignored, cut...)
	} else if err := metaCheck(body); err != nil {
		return essayInput{}, err
	}
	in.body = essay.ModelText(body)
	if essay.CountWords(in.body) < essay.MinWords {
		return essayInput{}, essayTooShort()
	}
	return in, nil
}

// essayMetaText — 422 с найденной пометкой: экран показывает, что убрать (ревью s2b п. 3).
func essayMetaText(fragment string) error {
	return &apperr.Error{Code: apperr.EssayMetaText, Message: "the text contains scoring notes", Fragment: fragment}
}

// metaCheck — 422, если в тексте есть служебная пометка.
func metaCheck(texts ...string) error {
	for _, t := range texts {
		if f, ok := essay.MetaFragment(t); ok {
			return essayMetaText(f)
		}
	}
	return nil
}

// evaluateEssay — допуск, резерв, балл и советы параллельно, запись итога (essay_eval.go).
func (s *Service) evaluateEssay(ctx context.Context, u db.User, e db.Essay, minutes *int) (*api.EssayEvaluated, error) {
	if err := s.essayAdmit(ctx); err != nil {
		return nil, err
	}
	in, err := essayGate(e)
	if err != nil {
		return nil, err
	}
	scorer := s.essays.scorer
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	cal, err := s.q.GetActiveEssayCalibration(qctx)
	cancel()
	if err != nil {
		return nil, fmt.Errorf("active essay calibration: %w", err)
	}
	// Калибровка переводит баллы своей модели и своего промпта: с другими оценка вышла бы неверной, а не просто неточной.
	if scorer.Model() != cal.Model || cal.PromptVersion != essay.ScorePromptVersion {
		s.log.ErrorContext(ctx, "essay calibration does not match the scorer",
			slog.String("model", scorer.Model()), slog.String("calibration", cal.ID))
		return nil, essayUnavailable()
	}
	task := essay.Task{Claim: in.claim, Instructions: in.instructions, User: s.essays.caller(u)}
	run, existing, err := s.reserveEssay(ctx, essayReservation{user: u, kind: essay.EvaluationScore, params: db.CreateEssayEvaluationParams{
		EssayID: e.ID, UserID: u.ID, Kind: essay.EvaluationScore, Model: scorer.Model(),
		PromptVersion: essay.ScorePromptVersion + "+" + essay.TipsPromptVersion, Locale: string(u.Locale),
		EssayBody: in.body, Minutes: minutes, IgnoredFragments: in.ignored,
		ReserveMicros: s.essays.price.ScoreReserve(task, in.body, string(u.Locale)),
	}})
	if err != nil {
		return nil, err
	}
	if existing != nil {
		return s.essayEvaluated(ctx, u, *existing)
	}
	release, err := s.essaySlot(ctx, run)
	if err != nil {
		return nil, err
	}
	row, err := runEssayEvaluation(ctx, s, run, release,
		func(ctx context.Context) (scored, essay.Usage, error) {
			return scoreAndTips(ctx, scorer, task, in.body, string(u.Locale))
		},
		func(ctx context.Context, v scored, usage essay.Usage) (db.EssayEvaluation, error) {
			return s.finishScore(ctx, run.id, cal, v.score, v.tips, usage)
		})
	if err != nil {
		return nil, err
	}
	return s.essayEvaluated(ctx, u, row)
}

// scored — балл и советы одной оценки.
type scored struct {
	score essay.ScoreResult
	tips  []essay.Tip
}

// scoreAndTips — балл и советы параллельно. Неудача одного отменяет другой: советы к эссе без балла не нужны, а
// оплачивать их незачем (ревью s2b п. 2). Паника вызова поднимается заново здесь, в горутине оценки: errgroup паник
// не передаёт, а в своей горутине она уронила бы весь сервер мимо recover оценки (runEssayEvaluation).
func scoreAndTips(ctx context.Context, scorer essay.Scorer, t essay.Task, body, locale string) (scored, essay.Usage, error) {
	g, gctx := errgroup.WithContext(ctx)
	var out scored
	var su, tu essay.Usage
	var panicked atomic.Pointer[modelPanic]
	guard := func(call func() error) func() error {
		return func() (err error) {
			defer func() {
				if p := recover(); p != nil {
					panicked.CompareAndSwap(nil, &modelPanic{value: p, stack: debug.Stack()})
					err = errModelPanic // отменяет второй вызов
				}
			}()
			return call()
		}
	}
	var scoreErr, tipsErr error
	g.Go(guard(func() error {
		out.score, su, scoreErr = scorer.Score(gctx, t, body)
		return scoreErr
	}))
	g.Go(guard(func() error {
		out.tips, tu, tipsErr = scorer.Tips(gctx, t, body, locale)
		return tipsErr
	}))
	err := g.Wait()
	if p := panicked.Load(); p != nil {
		panic(*p)
	}
	// Модель ответила негодно, и это отменило второй вызов посреди работы: провайдер жив, второй вызов, скорее всего,
	// выполнялся и оплачен, а его цена неизвестна (errCallCut — запись по резерву). При сбое провайдера второй вызов,
	// скорее всего, тоже не выполнен — по резерву не пишем: потолок трат иначе таял бы от сбоев.
	if errors.Is(err, essay.ErrBadAnswer) && ctx.Err() == nil && (errors.Is(scoreErr, context.Canceled) || errors.Is(tipsErr, context.Canceled)) {
		err = errors.Join(err, errCallCut)
	}
	if err != nil {
		return out, su.Add(tu), fmt.Errorf("score and tips: %w", err)
	}
	return out, su.Add(tu), nil
}

// essayDetails — ответ модели целиком для разбора спорных оценок; наружу не отдаётся.
type essayDetails struct {
	Score essay.ScoreResult `json:"score"`
}

func (s *Service) finishScore(ctx context.Context, id uuid.UUID, cal db.EssayCalibration, score essay.ScoreResult, tips []essay.Tip, usage essay.Usage) (db.EssayEvaluation, error) {
	band := essay.BandOf(essay.Calibration{ID: cal.ID, Intercept: cal.Intercept, Slope: cal.Slope, HalfWidth: cal.HalfWidth}, score.Expected)
	details, err := json.Marshal(essayDetails{Score: score})
	if err != nil {
		return db.EssayEvaluation{}, fmt.Errorf("essay details: %w", err)
	}
	tipsJSON, err := json.Marshal(tips)
	if err != nil {
		return db.EssayEvaluation{}, fmt.Errorf("essay tips: %w", err)
	}
	in, cacheRead, cacheWrite, out := usage.InputTokens, usage.CacheReadTokens, usage.CacheWriteTokens, usage.OutputTokens
	now := s.now()
	qctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), dbTimeout)
	defer cancel()
	row, err := s.q.FinishEssayScore(qctx, db.FinishEssayScoreParams{
		CalibrationID: &cal.ID, Expected: &score.Expected, RawScore: &score.Score, Point: &band.Point,
		BandLow: &band.Low, BandHigh: &band.High, Details: details, Tips: tipsJSON,
		InputTokens: &in, CacheReadTokens: &cacheRead, CacheWriteTokens: &cacheWrite, OutputTokens: &out,
		CostMicros: s.essays.price.Micros(usage), FinishedAt: &now, ID: id,
	})
	if err != nil {
		return db.EssayEvaluation{}, fmt.Errorf("finish essay score: %w", err)
	}
	return row, nil
}
