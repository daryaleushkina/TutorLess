package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
)

const (
	// essayCallTimeout — срок вызовов модели одной оценки, с повторами SDK. Запись ответа для этих путей
	// продлена в app.Handler (essayWriteTimeout), иначе соединение закрылось бы раньше.
	essayCallTimeout = 75 * time.Second
	// essayPendingTTL — идущая оценка держит место в лимите, пока не истёк её срок; зависшая (сервер упал
	// посреди вызова) после этого лимит не тратит.
	essayPendingTTL = 3 * time.Minute
	// essayExam — эссе пока только у GRE (Analyze an Issue).
	essayExam = "gre"
	// essaySaveSkew — насколько часы устройства могут расходиться с сервером в отметках сохранения.
	essaySaveSkew = 24 * time.Hour
	// Защита расходов (проверка безопасности 10.12.2026). Неудачная оценка лимит не тратит, но модель за неё
	// оплачена, поэтому неудачи человека за сутки и его одновременные оценки ограничены, а вызовы модели со всего
	// сервера идут не больше essayModelSlots разом (лимит запросов организации общий для всех).
	essayFailedPerDay   = 5
	essayPendingPerUser = 2
	essayModelSlots     = 16
)

// essaySlotWait — сколько ждать места для вызова модели; переменная — чтобы тест не ждал 10 с.
var essaySlotWait = 10 * time.Second

// Ошибки эссе — коды договора (api/openapi.yaml, Error.code).
func essayUnavailable() error {
	return apperr.New(apperr.EssayScoringOff, "essay scoring is off", nil)
}

func essayFailed(err error) error {
	return apperr.New(apperr.EssayScoringFailed, "essay scoring failed", err)
}

func essayReadOnly() error {
	return apperr.New(apperr.EssayReadOnly, "this essay can't be changed", nil)
}

func essayNotFound() error {
	return apperr.New(apperr.NotFound, "essay not found", nil)
}

// newEssayScorer — оценщик по настройкам; nil — оценка выключена (нет ключа до выкладки, решение Даши 09.12.2026).
func newEssayScorer(c config.EssayScoring) essay.Scorer {
	switch c.Scorer {
	case config.ScorerAnthropic:
		return essay.NewAnthropic(c.APIKey, c.BaseURL, c.Model, nil)
	case config.ScorerFake:
		return essay.Fake{}
	default:
		return nil
	}
}

// essayQuota — лимит человека на сейчас. q — внутри транзакции с блокировкой человека или просто запросы.
func (s *Service) essayQuota(ctx context.Context, q *db.Queries, u db.User) (api.EssayQuota, error) {
	now := s.now()
	start, next := essay.Period(u.CreatedAt, now)
	used, err := q.CountEssayEvaluations(ctx, db.CountEssayEvaluationsParams{
		UserID: u.ID, Since: start, PendingAfter: now.Add(-essayPendingTTL),
	})
	if err != nil {
		return api.EssayQuota{}, fmt.Errorf("count essay evaluations: %w", err)
	}
	return api.EssayQuota{
		Limit: essay.MonthlyLimit, Used: used, Remaining: max(0, essay.MonthlyLimit-used), ResetsAt: next,
	}, nil
}

// ListEssayTopics — три темы на выбор (X8) и остаток лимита.
func (s *Service) ListEssayTopics(ctx context.Context) (*api.EssayTopics, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	rows, err := s.q.SuggestEssayTopics(qctx, db.SuggestEssayTopicsParams{ExamID: essayExam, UserID: p.user.ID, Lim: 3})
	if err != nil {
		return nil, fmt.Errorf("suggest essay topics: %w", err)
	}
	quota, err := s.essayQuota(qctx, s.q, p.user)
	if err != nil {
		return nil, err
	}
	pool, err := url.Parse(essay.PoolURL)
	if err != nil {
		return nil, fmt.Errorf("essay pool url: %w", err)
	}
	out := &api.EssayTopics{Topics: make([]api.EssayTopic, 0, len(rows)), PoolUrl: *pool, Quota: quota}
	for _, r := range rows {
		out.Topics = append(out.Topics, api.EssayTopic{ID: r.ID, Claim: r.Claim, Instructions: r.Instructions})
	}
	return out, nil
}

// StartEssay — новое эссе тренировки: тема из списка, случайная или своя.
func (s *Service) StartEssay(ctx context.Context, req *api.EssayStart, params api.StartEssayParams) (*api.Essay, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	topicID, hasTopic := req.TopicId.Get()
	random := req.Random.Or(false)
	claim, hasClaim := req.Claim.Get()
	instructions, hasInstructions := req.Instructions.Get()
	chosen := 0
	for _, b := range []bool{hasTopic, random, hasClaim} {
		if b {
			chosen++
		}
	}
	if chosen != 1 || hasInstructions && !hasClaim {
		return nil, apperr.Invalid("exactly one of topicId, random or claim", nil)
	}
	// Первое сохранение — по часам устройства (saveEssay): отстающие на минуты часы не должны проиграть началу эссе
	// по часам сервера, иначе сервер молча отбросил бы первые сохранения. Поэтому начальная отметка — на нижней
	// границе сохранений.
	now := s.now()
	create := db.CreateEssayParams{UserID: p.user.ID, Kind: "training", Timed: req.Timed, StartedAt: now, SavedAt: now.Add(-essaySaveSkew).Truncate(time.Second)}
	if hasClaim {
		create.Claim = strings.TrimSpace(claim)
		create.Instructions = strings.TrimSpace(instructions)
		if create.Claim == "" {
			return nil, apperr.Invalid("empty claim", nil)
		}
		if essay.HasMetaText(create.Claim) || essay.HasMetaText(create.Instructions) {
			return nil, essayMetaText()
		}
		if create.Instructions == "" {
			create.Instructions = essay.DefaultInstructions
		}
	}
	idem, err := newIdempotency(ctx, opStartEssay, params.IdempotencyKey)
	if err != nil {
		return nil, err
	}
	tctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	var out *api.Essay
	err = pgx.BeginFunc(tctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		// Повтор с тем же ключом — уже начатое эссе, как его отдаёт чтение, даже если тему с тех пор сняли: второе
		// эссе осталось бы в «Моих эссе» пустым.
		if id, replay, err := idem.claim(tctx, q, p.user.ID); err != nil {
			return err
		} else if replay {
			out, err = s.essayView(tctx, q, p.user.ID, id)
			return err
		}
		switch {
		case hasTopic:
			t, err := q.GetApprovedEssayTopic(tctx, topicID)
			if errors.Is(err, pgx.ErrNoRows) {
				return apperr.New(apperr.NotFound, "essay topic not found", nil)
			}
			if err != nil {
				return fmt.Errorf("get essay topic: %w", err)
			}
			create.TopicID, create.Claim, create.Instructions = &t.ID, t.Claim, t.Instructions
		case random:
			rows, err := q.SuggestEssayTopics(tctx, db.SuggestEssayTopicsParams{ExamID: essayExam, UserID: p.user.ID, Lim: 1})
			if err != nil {
				return fmt.Errorf("random essay topic: %w", err)
			}
			if len(rows) == 0 {
				return apperr.New(apperr.NoEssayTopics, "no essay topics yet", nil)
			}
			create.TopicID, create.Claim, create.Instructions = &rows[0].ID, rows[0].Claim, rows[0].Instructions
		}
		e, err := q.CreateEssay(tctx, create)
		if err != nil {
			return fmt.Errorf("create essay: %w", err)
		}
		if err := idem.complete(tctx, q, p.user.ID, e.ID); err != nil {
			return err
		}
		out, err = apiEssay(e, false, nil, nil)
		return err
	})
	if err != nil {
		return nil, fmt.Errorf("start essay: %w", err)
	}
	return out, nil
}

// SaveEssay — автосохранение текста; остаётся самый поздний по savedAt.
func (s *Service) SaveEssay(ctx context.Context, req *api.EssayBody, params api.SaveEssayParams) error {
	p, err := s.trainee(ctx)
	if err != nil {
		return err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	e, err := s.q.GetEssay(qctx, db.GetEssayParams{ID: params.EssayId, UserID: p.user.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		return essayNotFound()
	}
	if err != nil {
		return fmt.Errorf("get essay: %w", err)
	}
	if e.Kind != "training" {
		return essayReadOnly()
	}
	// Порядок сохранений — по часам устройства как есть: прижатое к началу эссе запоздавшее сохранение сравнялось
	// бы со свежим и затёрло его. Границы — только от нелепых часов (сутки в обе стороны).
	// Отметка — целыми секундами: договор отдаёт date-time без долей секунды, и клиент сравнивает свой черновик ровно
	// с тем, что хранится, — иначе черновик из той же секунды выглядел бы новее записанного текста.
	savedAt := clampTime(req.SavedAt, e.StartedAt.Add(-essaySaveSkew), s.now().Add(essaySaveSkew)).Truncate(time.Second)
	if _, err := s.q.SaveEssayBody(qctx, db.SaveEssayBodyParams{Body: req.Body, SavedAt: savedAt, ID: e.ID, UserID: p.user.ID}); err != nil {
		return fmt.Errorf("save essay: %w", err)
	}
	return nil // 0 строк — запоздавшее сохранение, свежее уже записано
}

// ListEssays — «Мои эссе» (решение Даши 09.12.2026) и остаток лимита.
func (s *Service) ListEssays(ctx context.Context) (*api.EssayList, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	rows, err := s.q.ListEssays(qctx, db.ListEssaysParams{UserID: p.user.ID, PendingAfter: s.now().Add(-essayPendingTTL)})
	if err != nil {
		return nil, fmt.Errorf("list essays: %w", err)
	}
	quota, err := s.essayQuota(qctx, s.q, p.user)
	if err != nil {
		return nil, err
	}
	out := &api.EssayList{Items: make([]api.EssaySummary, 0, len(rows)), Quota: quota}
	for _, r := range rows {
		item := api.EssaySummary{
			ID: r.ID, Kind: api.EssayKind(r.Kind), Claim: r.Claim, CreatedAt: r.CreatedAt, Words: essay.CountWords(r.Body),
			Evaluating: r.Evaluating,
		}
		if b, ok := storedBand(r.BandLow, r.BandHigh, r.Point); ok {
			item.Band = api.NewOptEssayBand(b)
		}
		if r.EvaluatedAt != nil {
			item.EvaluatedAt = api.NewOptDateTime(*r.EvaluatedAt)
		}
		out.Items = append(out.Items, item)
	}
	return out, nil
}

// GetEssay — эссе с последней оценкой и проверенными после неё абзацами.
func (s *Service) GetEssay(ctx context.Context, params api.GetEssayParams) (*api.Essay, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	return s.essayView(qctx, s.q, p.user.ID, params.EssayId)
}

// essayView — эссе человека с последней оценкой и проверенными после неё абзацами: одно правило для чтения и повтора
// старта. Чужое — 404, как несуществующее.
func (s *Service) essayView(ctx context.Context, q *db.Queries, userID, id uuid.UUID) (*api.Essay, error) {
	e, err := q.GetEssay(ctx, db.GetEssayParams{ID: id, UserID: userID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, essayNotFound()
	}
	if err != nil {
		return nil, fmt.Errorf("get essay: %w", err)
	}
	evaluating := false
	for _, kind := range []string{"score", "rewrite"} {
		pending, err := q.EssayEvaluationPending(ctx, db.EssayEvaluationPendingParams{
			EssayID: e.ID, Kind: kind, PendingAfter: s.now().Add(-essayPendingTTL),
		})
		if err != nil {
			return nil, fmt.Errorf("essay evaluation pending: %w", err)
		}
		evaluating = evaluating || pending
	}
	last, err := q.LatestEssayScore(ctx, e.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return apiEssay(e, evaluating, nil, nil)
	}
	if err != nil {
		return nil, fmt.Errorf("latest essay score: %w", err)
	}
	rewrites, err := q.ListEssayRewritesSince(ctx, db.ListEssayRewritesSinceParams{EssayID: e.ID, Since: last.CreatedAt})
	if err != nil {
		return nil, fmt.Errorf("essay rewrites: %w", err)
	}
	return apiEssay(e, evaluating, &last, rewrites)
}

// EvaluateEssay — оценка эссе тренировки (X10).
func (s *Service) EvaluateEssay(ctx context.Context, req *api.EssayEvaluate, params api.EvaluateEssayParams) (*api.EssayEvaluated, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	e, err := s.q.GetEssay(qctx, db.GetEssayParams{ID: params.EssayId, UserID: p.user.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, essayNotFound()
	}
	if err != nil {
		return nil, fmt.Errorf("get essay: %w", err)
	}
	if e.Kind != "training" {
		return nil, essayReadOnly()
	}
	// Минуты — только с таймером: без него человек сам выбрал писать без ограничения, и пометки «дольше 30» нет
	// (решение Даши 10.12.2026).
	var minutes *int
	if m, ok := req.Minutes.Get(); ok && e.Timed {
		minutes = &m
	}
	return s.evaluateEssay(ctx, p.user, e, minutes)
}

// EvaluateMockEssay — оценка эссе законченного пробника; повтор отдаёт уже поставленную.
func (s *Service) EvaluateMockEssay(ctx context.Context, params api.EvaluateMockEssayParams) (*api.EssayEvaluated, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	m, err := s.q.GetMockEssayForScoring(qctx, db.GetMockEssayForScoringParams{ID: params.AttemptId, UserID: p.user.ID})
	if err != nil {
		return nil, mockLookupError(err)
	}
	if m.FinishedAt == nil {
		return nil, apperr.New(apperr.MockInProgress, "this mock attempt is not finished", nil)
	}
	e, err := s.q.GetEssayByMockAttempt(qctx, db.GetEssayByMockAttemptParams{MockAttemptID: &m.ID, UserID: p.user.ID})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		if m.EssayStartedAt == nil || essay.CountWords(m.Body) < essay.MinWords {
			return nil, essayTooShort()
		}
		e, err = s.q.CreateEssay(qctx, db.CreateEssayParams{
			UserID: p.user.ID, Kind: "mock", MockAttemptID: &m.ID, Claim: m.EssayClaim,
			Instructions: m.EssayInstructions, Body: m.Body, Timed: true, StartedAt: *m.EssayStartedAt, SavedAt: *m.EssayStartedAt,
		})
		var pg *pgconn.PgError
		if errors.As(err, &pg) && pg.Code == "23505" {
			// Две вкладки разом: эссе пробника уже снято соседним запросом.
			e, err = s.q.GetEssayByMockAttempt(qctx, db.GetEssayByMockAttemptParams{MockAttemptID: &m.ID, UserID: p.user.ID})
		}
		if err != nil {
			return nil, fmt.Errorf("mock essay: %w", err)
		}
	case err != nil:
		return nil, fmt.Errorf("get mock essay: %w", err)
	default:
		last, err := s.q.LatestEssayScore(qctx, e.ID)
		if err == nil {
			return s.essayEvaluated(ctx, p.user, last)
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, fmt.Errorf("latest mock essay score: %w", err)
		}
	}
	return s.evaluateEssay(ctx, p.user, e, nil)
}

func essayTooShort() error {
	return apperr.New(apperr.EssayTooShort,
		fmt.Sprintf("an essay needs at least %d words to be scored", essay.MinWords), nil)
}

// essayGate — проверки до модели: ни одна не тратит лимит.
func (s *Service) essayGate(e db.Essay) error {
	if s.scorer == nil {
		return essayUnavailable()
	}
	if essay.CountWords(e.Body) < essay.MinWords {
		return essayTooShort()
	}
	// Своя тема тоже уходит модели: пометки об оценке в ней — та же вставка, что в тексте.
	if essay.HasMetaText(e.Body) || essay.HasMetaText(e.Claim) || essay.HasMetaText(e.Instructions) {
		return essayMetaText()
	}
	return nil
}

func essayMetaText() error {
	return apperr.New(apperr.EssayMetaText, "the text contains scoring notes", nil)
}

// essaySlot — место для вызова модели из общих essayModelSlots; release освобождает его. Все места заняты дольше
// essaySlotWait — оценка недоступна, ничего не записано и не списано.
func (s *Service) essaySlot(ctx context.Context) (release func(), err error) {
	t := time.NewTimer(essaySlotWait)
	defer t.Stop()
	select {
	case s.essaySlots <- struct{}{}:
		return func() { <-s.essaySlots }, nil
	case <-t.C:
		s.log.WarnContext(ctx, "essay scoring busy: all model slots taken")
		return nil, essayUnavailable()
	case <-ctx.Done():
		return nil, fmt.Errorf("essay slot: %w", ctx.Err())
	}
}

// reserveEssay — проверка лимита и запись идущей оценки под блокировкой человека. У оценки текста, который уже
// оценён, отдаёт прежнюю оценку (existing) и ничего не записывает: тот же текст — та же оценка, без модели и без
// списания, так что повтор после потерянного ответа не платит дважды ни на одном клиенте. Проверка — здесь, под
// блокировкой, а не до неё: запрос, вставший в очередь, пока первая оценка заканчивалась, увидит её готовой.
func (s *Service) reserveEssay(ctx context.Context, u db.User, params db.CreateEssayEvaluationParams) (id uuid.UUID, existing *db.EssayEvaluation, err error) {
	tctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	err = pgx.BeginFunc(tctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		if err := q.LockUserForEssays(tctx, u.ID); err != nil {
			return fmt.Errorf("lock user: %w", err)
		}
		if params.Kind == "score" {
			last, err := q.LatestEssayScore(tctx, params.EssayID)
			switch {
			case err == nil && last.EssayBody == params.EssayBody:
				existing = &last
				return nil
			case err != nil && !errors.Is(err, pgx.ErrNoRows):
				return fmt.Errorf("latest essay score: %w", err)
			}
		}
		quota, err := s.essayQuota(tctx, q, u)
		if err != nil {
			return err
		}
		// Под той же блокировкой: две вкладки или повтор после потерянного ответа не запустят вторую оценку,
		// пока идёт первая, — клиент ждёт её через getEssay (Essay.evaluating).
		pending, err := q.EssayEvaluationPending(tctx, db.EssayEvaluationPendingParams{
			EssayID: params.EssayID, Kind: params.Kind, PendingAfter: s.now().Add(-essayPendingTTL),
		})
		if err != nil {
			return fmt.Errorf("essay evaluation pending: %w", err)
		}
		if pending {
			return apperr.New(apperr.EssayEvalPending, "this essay is being evaluated", nil)
		}
		now := s.now()
		load, err := q.CountUserEssayLoad(tctx, db.CountUserEssayLoadParams{
			PendingAfter: now.Add(-essayPendingTTL), FailedAfter: now.Add(-24 * time.Hour), UserID: u.ID,
		})
		if err != nil {
			return fmt.Errorf("essay load: %w", err)
		}
		if load.Pending >= essayPendingPerUser {
			return apperr.New(apperr.EssayEvalPending, "other essays are being evaluated", nil)
		}
		if load.Failed >= essayFailedPerDay {
			s.log.WarnContext(tctx, "essay failures limit", slog.String("user", u.ID.String()), slog.Int("failed", load.Failed))
			return apperr.New(apperr.EssayScoringOff, "too many failed evaluations today", nil)
		}
		if quota.Remaining <= 0 {
			return apperr.New(apperr.EssayLimitReached, "the essay evaluation limit is used up", nil)
		}
		params.CreatedAt = s.now()
		row, err := q.CreateEssayEvaluation(tctx, params)
		if err != nil {
			return fmt.Errorf("create essay evaluation: %w", err)
		}
		id = row.ID
		return nil
	})
	if err != nil {
		return uuid.Nil, nil, fmt.Errorf("reserve essay evaluation: %w", err)
	}
	return id, existing, nil
}

// detached — работа с вызовом модели, которая переживает обрыв соединения: оценка оплачена моделью и должна
// сохраниться, даже если человек закрыл экран (она появится в getEssay). Срок — свой, essayCallTimeout.
func detached[T any](ctx context.Context, work func(context.Context) (T, error)) (T, error) {
	type result struct {
		v   T
		err error
	}
	done := make(chan result, 1)
	go func() {
		wctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), essayCallTimeout)
		defer cancel()
		v, err := work(wctx)
		done <- result{v, err}
	}()
	select {
	case r := <-done:
		return r.v, r.err
	case <-ctx.Done():
		var zero T
		return zero, fmt.Errorf("essay request: %w", ctx.Err())
	}
}

// evaluateEssay — проверки, место в лимите, балл и советы параллельно, запись результата.
func (s *Service) evaluateEssay(ctx context.Context, u db.User, e db.Essay, minutes *int) (*api.EssayEvaluated, error) {
	if err := s.essayGate(e); err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	cal, err := s.q.GetActiveEssayCalibration(qctx)
	cancel()
	if err != nil {
		return nil, fmt.Errorf("active essay calibration: %w", err)
	}
	// Калибровка переводит баллы своей модели: с другой оценка вышла бы неверной, а не просто неточной.
	if s.scorer.Model() != essay.FakeModel && (s.scorer.Model() != cal.Model || cal.PromptVersion != essay.ScorePromptVersion) {
		s.log.ErrorContext(ctx, "essay calibration does not match the scorer",
			slog.String("model", s.scorer.Model()), slog.String("calibration", cal.ID))
		return nil, essayUnavailable()
	}
	release, err := s.essaySlot(ctx)
	if err != nil {
		return nil, err
	}
	id, existing, err := s.reserveEssay(ctx, u, db.CreateEssayEvaluationParams{
		EssayID: e.ID, UserID: u.ID, Kind: "score", Model: s.scorer.Model(),
		PromptVersion: essay.ScorePromptVersion + "+" + essay.TipsPromptVersion, Locale: u.Locale,
		EssayBody: e.Body, Minutes: minutes,
	})
	if err != nil || existing != nil {
		release()
	}
	if err != nil {
		return nil, err
	}
	if existing != nil {
		return s.essayEvaluated(ctx, u, *existing)
	}
	task := essay.Task{Claim: e.Claim, Instructions: e.Instructions}
	row, err := detached(ctx, func(ctx context.Context) (db.EssayEvaluation, error) {
		defer release()
		var (
			wg         sync.WaitGroup
			score      essay.ScoreResult
			tips       []essay.Tip
			su, tu     essay.Usage
			serr, terr error
		)
		wg.Go(func() { score, su, serr = s.scorer.Score(ctx, task, e.Body) })
		wg.Go(func() { tips, tu, terr = s.scorer.Tips(ctx, task, e.Body, u.Locale) })
		wg.Wait()
		usage := su.Add(tu)
		if err := errors.Join(serr, terr); err != nil {
			return db.EssayEvaluation{}, s.failEssay(ctx, id, usage, err)
		}
		return s.finishScore(ctx, id, cal, score, tips, usage)
	})
	if err != nil {
		return nil, err
	}
	return s.essayEvaluated(ctx, u, row)
}

// essayEvaluated — ответ оценки: сама оценка и остаток лимита на сейчас.
func (s *Service) essayEvaluated(ctx context.Context, u db.User, row db.EssayEvaluation) (*api.EssayEvaluated, error) {
	ev, err := apiEvaluation(row)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	quota, err := s.essayQuota(qctx, s.q, u)
	if err != nil {
		return nil, err
	}
	return &api.EssayEvaluated{Evaluation: ev, Quota: quota}, nil
}

// failEssay — оценка не удалась: она не тратит лимит, человек пробует ещё раз.
func (s *Service) failEssay(ctx context.Context, id uuid.UUID, usage essay.Usage, cause error) error {
	msg := cause.Error()
	if utf8.RuneCountInString(msg) > 1000 {
		msg = string([]rune(msg)[:1000])
	}
	in, out := usage.InputTokens, usage.OutputTokens
	now := s.now()
	// Запись — и после срока вызова: иначе оплаченная попытка повисла бы идущей.
	qctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), dbTimeout)
	defer cancel()
	if err := s.q.FailEssayEvaluation(qctx, db.FailEssayEvaluationParams{
		Error: &msg, InputTokens: &in, OutputTokens: &out, FinishedAt: &now, ID: id,
	}); err != nil {
		return fmt.Errorf("fail essay evaluation: %w (after %w)", err, cause)
	}
	s.log.WarnContext(ctx, "essay evaluation failed", slog.String("evaluation", id.String()), slog.String("error", msg))
	return essayFailed(cause)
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
	in, out := usage.InputTokens, usage.OutputTokens
	now := s.now()
	qctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), dbTimeout)
	defer cancel()
	row, err := s.q.FinishEssayScore(qctx, db.FinishEssayScoreParams{
		CalibrationID: &cal.ID, Expected: &score.Expected, RawScore: &score.Score, Point: &band.Point,
		BandLow: &band.Low, BandHigh: &band.High, Details: details, Tips: tipsJSON,
		InputTokens: &in, OutputTokens: &out, FinishedAt: &now, ID: id,
	})
	if err != nil {
		return db.EssayEvaluation{}, fmt.Errorf("finish essay score: %w", err)
	}
	return row, nil
}

// RewriteEssayParagraph — «было — стало» с комментарием, без нового балла (решение Даши 09.12.2026: идёт в лимит).
func (s *Service) RewriteEssayParagraph(ctx context.Context, req *api.EssayRewriteRequest, params api.RewriteEssayParagraphParams) (*api.EssayRewritten, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	if s.scorer == nil {
		return nil, essayUnavailable()
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	e, err := s.q.GetEssay(qctx, db.GetEssayParams{ID: params.EssayId, UserID: p.user.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, essayNotFound()
	}
	if err != nil {
		return nil, fmt.Errorf("get essay: %w", err)
	}
	if e.Kind != "training" {
		return nil, essayReadOnly()
	}
	last, err := s.q.LatestEssayScore(qctx, e.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apperr.New(apperr.EssayNotScored, "score the essay first", nil)
	}
	if err != nil {
		return nil, fmt.Errorf("latest essay score: %w", err)
	}
	after := strings.TrimSpace(req.Text)
	paragraphs := essay.Paragraphs(e.Body)
	if req.Paragraph >= len(paragraphs) || after == "" || strings.Contains(after, "\n") {
		return nil, apperr.Invalid("no such paragraph, or the new text is not one paragraph", nil)
	}
	before := paragraphs[req.Paragraph]
	if essay.HasMetaText(after) || essay.HasMetaText(before) {
		return nil, essayMetaText()
	}
	// Новый текст эссе должен уложиться в предел: иначе оплаченная проверка не записалась бы (CHECK body ≤ 20000).
	if next, ok := essay.ReplaceParagraph(e.Body, req.Paragraph, after); !ok || utf8.RuneCountInString(next) > essay.MaxBody {
		return nil, apperr.Invalid("the essay would be longer than 20000 characters", nil)
	}
	// Тот же абзац — не правка: случайное нажатие не должно стоить оценки.
	if strings.Join(strings.Fields(after), " ") == strings.Join(strings.Fields(before), " ") {
		return nil, apperr.Invalid("the paragraph has not changed", nil)
	}
	var tips []essay.Tip
	if err := json.Unmarshal(last.Tips, &tips); err != nil {
		return nil, fmt.Errorf("stored essay tips: %w", err)
	}
	var tip *essay.Tip
	for i := range tips {
		if tips[i].Paragraph == req.Paragraph {
			tip = &tips[i]
			break
		}
	}
	paragraph := req.Paragraph
	release, err := s.essaySlot(ctx)
	if err != nil {
		return nil, err
	}
	id, _, err := s.reserveEssay(ctx, p.user, db.CreateEssayEvaluationParams{
		EssayID: e.ID, UserID: p.user.ID, Kind: "rewrite", Model: s.scorer.Model(), PromptVersion: essay.RewritePromptVersion,
		Locale: p.user.Locale, EssayBody: e.Body, Paragraph: &paragraph, BeforeText: &before, AfterText: &after,
	})
	if err != nil {
		release()
		return nil, err
	}
	task := essay.Task{Claim: e.Claim, Instructions: e.Instructions}
	res, err := detached(ctx, func(ctx context.Context) (essayRewritten, error) {
		defer release()
		answer, usage, err := s.scorer.Rewrite(ctx, task, tip, before, after, p.user.Locale)
		if err != nil {
			return essayRewritten{}, s.failEssay(ctx, id, usage, err)
		}
		return s.finishRewrite(ctx, id, e, paragraph, before, after, answer, usage)
	})
	if err != nil {
		return nil, err
	}
	rw, err := apiRewrite(res.row)
	if err != nil {
		return nil, err
	}
	qctx2, cancel2 := context.WithTimeout(ctx, dbTimeout)
	defer cancel2()
	quota, err := s.essayQuota(qctx2, s.q, p.user)
	if err != nil {
		return nil, err
	}
	return &api.EssayRewritten{Rewrite: rw, Body: res.body, Quota: quota}, nil
}

// essayRewritten — записанная проверка абзаца и текст эссе с новым абзацем.
type essayRewritten struct {
	row  db.EssayEvaluation
	body string
}

// finishRewrite — проверка записана, абзац заменён в тексте эссе; одной транзакцией, чтобы «было — стало» и
// текст не разошлись.
func (s *Service) finishRewrite(ctx context.Context, id uuid.UUID, e db.Essay, paragraph int, before, after string, answer essay.RewriteAnswer, usage essay.Usage) (essayRewritten, error) {
	var out essayRewritten
	tctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), dbTimeout)
	defer cancel()
	err := pgx.BeginFunc(tctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		cur, err := q.LockEssay(tctx, db.LockEssayParams{ID: e.ID, UserID: e.UserID})
		if err != nil {
			return fmt.Errorf("lock essay: %w", err)
		}
		// Текст мог измениться, пока шёл вызов (автосохранение с другого устройства): заменяем тот же абзац, а не
		// абзац с тем же номером — вставленное вступление сдвинуло бы номер и правка затёрла бы чужой абзац. Нет его
		// больше или он не один — текст не трогаем, «было — стало» всё равно записано.
		body, ok, target := cur.Body, false, essay.FindParagraph(cur.Body, paragraph, before)
		if target >= 0 {
			// Под блокировкой — снова предел длины: другое устройство могло удлинить текст за время вызова.
			if next, replaced := essay.ReplaceParagraph(cur.Body, target, after); replaced && utf8.RuneCountInString(next) <= essay.MaxBody {
				body, ok = next, true
			}
		}
		// В проверке — номер абзаца там, где он теперь: «было — стало» показывается у него.
		stored := paragraph
		if ok {
			stored = target
		}
		now := s.now()
		comment, applied := strings.TrimSpace(answer.Comment), answer.Applied
		in, outTokens := usage.InputTokens, usage.OutputTokens
		row, err := q.FinishEssayRewrite(tctx, db.FinishEssayRewriteParams{
			Paragraph: &stored, Comment: &comment, Applied: &applied, InputTokens: &in, OutputTokens: &outTokens,
			FinishedAt: &now, ID: id,
		})
		if err != nil {
			return fmt.Errorf("finish essay rewrite: %w", err)
		}
		if ok {
			// Отметка только растёт: сохранения идут по часам устройства, и спешащие часы ставят их позже «сейчас»
			// сервера — с меньшей отметкой запоздавшее автосохранение старого текста затёрло бы проверенный абзац.
			saved := now.Truncate(time.Second)
			if !cur.SavedAt.Before(saved) {
				saved = cur.SavedAt.Truncate(time.Second).Add(time.Second)
			}
			if err := q.SetEssayBody(tctx, db.SetEssayBodyParams{Body: body, SavedAt: saved, ID: e.ID}); err != nil {
				return fmt.Errorf("set essay body: %w", err)
			}
		}
		out.row, out.body = row, body
		return nil
	})
	if err != nil {
		return out, fmt.Errorf("finish essay rewrite: %w", err)
	}
	return out, nil
}

// storedBand — полоса из столбцов оценки; «ближе к» — от точки, как при оценке.
func storedBand(low, high, point *float64) (api.EssayBand, bool) {
	if low == nil || high == nil || point == nil {
		return api.EssayBand{}, false
	}
	b := essay.BandOf(essay.Calibration{Slope: 1, HalfWidth: 0.5}, *point)
	return api.EssayBand{Low: *low, High: *high, Nearest: b.Nearest}, true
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
	out := api.EssayScore{
		ID: r.ID, EssayId: r.EssayID, CreatedAt: r.CreatedAt, Body: r.EssayBody, Words: essay.CountWords(r.EssayBody),
		Band: band, Tips: make([]api.EssayTip, 0, len(tips)),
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

func apiEssay(e db.Essay, evaluating bool, last *db.EssayEvaluation, rewrites []db.EssayEvaluation) (*api.Essay, error) {
	out := &api.Essay{
		ID: e.ID, Kind: api.EssayKind(e.Kind), Claim: e.Claim, Instructions: e.Instructions, Body: e.Body,
		Timed: e.Timed, StartedAt: e.StartedAt, SavedAt: e.SavedAt, Words: essay.CountWords(e.Body), Evaluating: evaluating,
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
