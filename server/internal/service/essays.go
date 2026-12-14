package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"runtime/debug"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"golang.org/x/sync/errgroup"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
)

const (
	// essayExam — эссе пока только у GRE (Analyze an Issue).
	essayExam = "gre"
	// essaySaveSkew — насколько часы устройства могут расходиться с сервером в отметках сохранения.
	essaySaveSkew = 24 * time.Hour
)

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
		// Подмена называется моделью из настроек: калибровка и цена сверяются у неё так же, как у настоящей.
		return essay.Fake{ModelName: c.Model}
	default:
		return nil
	}
}

// essayQuota — лимит человека на момент now (один момент на всю операцию: период и запись оценки не расходятся на
// границе периода). q — внутри транзакции с блокировкой человека или просто запросы.
func (s *Service) essayQuota(ctx context.Context, q *db.Queries, u db.User, now time.Time) (api.EssayQuota, error) {
	start, next := essay.Period(u.CreatedAt, now)
	used, err := q.CountEssayEvaluations(ctx, db.CountEssayEvaluationsParams{
		UserID: u.ID, Since: start, PendingAfter: now.Add(-s.essays.limits.PendingTTL),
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
	quota, err := s.essayQuota(qctx, s.q, p.user, s.now())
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
	create := db.CreateEssayParams{
		UserID: p.user.ID, Kind: "training", Words: new(0), Timed: req.Timed, StartedAt: now,
		SavedAt: now.Add(-essaySaveSkew).Truncate(time.Second),
	}
	if hasClaim {
		create.Claim = strings.TrimSpace(claim)
		create.Instructions = strings.TrimSpace(instructions)
		if create.Claim == "" {
			return nil, apperr.Invalid("empty claim", nil)
		}
		if err := metaCheck(create.Claim, create.Instructions); err != nil {
			return nil, err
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
		out, err = apiEssay(e, false, nil, nil, s.now())
		return err
	})
	if err != nil {
		return nil, fmt.Errorf("start essay: %w", err)
	}
	return out, nil
}

// SaveEssay — автосохранение текста. С If-Match — правка той версии, что видел клиент (ifmatch.go), и 200 с новой
// версией; без него — самый поздний текст по savedAt и 204 (прежние клиенты).
func (s *Service) SaveEssay(ctx context.Context, req *api.EssayBody, params api.SaveEssayParams) (api.SaveEssayRes, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	var cond *precondition
	if v, ok := params.IfMatch.Get(); ok {
		c, err := parseIfMatch(v)
		if err != nil {
			return nil, err
		}
		cond = &c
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
	// Отметка — по часам устройства как есть: прижатое к началу эссе запоздавшее сохранение сравнялось бы со свежим и
	// затёрло его. Границы — только от нелепых часов (сутки в обе стороны). Целыми секундами: договор отдаёт date-time
	// без долей секунды, и клиент сравнивает свой черновик ровно с тем, что хранится.
	savedAt := clampTime(req.SavedAt, e.StartedAt.Add(-essaySaveSkew), s.now().Add(essaySaveSkew)).Truncate(time.Second)
	words := new(essay.CountWords(req.Body))
	if cond != nil {
		row, err := s.q.SaveEssayBodyIfMatch(qctx, db.SaveEssayBodyIfMatchParams{
			Body: req.Body, Words: words, SavedAt: savedAt, ID: e.ID, UserID: p.user.ID, Revisions: cond.match(),
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, essayRevisionConflict()
		}
		if err != nil {
			return nil, fmt.Errorf("save essay: %w", err)
		}
		return &api.EssaySaved{Revision: api.NewOptInt64(row.Revision), SavedAt: api.NewOptDateTime(row.SavedAt)}, nil
	}
	// Без If-Match — как до версий: самый поздний текст по savedAt и 204 без тела. Установленные приложения ждут
	// именно 204 (их не обновить силой), а версия нужна только тому, кто пишет с If-Match.
	if _, err := s.q.SaveEssayBody(qctx, db.SaveEssayBodyParams{Body: req.Body, Words: words, SavedAt: savedAt, ID: e.ID, UserID: p.user.ID}); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, fmt.Errorf("save essay: %w", err) // ErrNoRows — запоздавшее сохранение: свежее уже записано
	}
	return &api.SaveEssayNoContent{}, nil
}

// ListEssays — «Мои эссе» (решение Даши 09.12.2026) и остаток лимита.
func (s *Service) ListEssays(ctx context.Context) (*api.EssayList, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	now := s.now()
	rows, err := s.q.ListEssays(qctx, db.ListEssaysParams{UserID: p.user.ID, PendingAfter: now.Add(-s.essays.limits.PendingTTL)})
	if err != nil {
		return nil, fmt.Errorf("list essays: %w", err)
	}
	quota, err := s.essayQuota(qctx, s.q, p.user, now)
	if err != nil {
		return nil, err
	}
	out := &api.EssayList{Items: make([]api.EssaySummary, 0, len(rows)), Quota: quota}
	for _, r := range rows {
		item := api.EssaySummary{
			ID: r.ID, Kind: api.EssayKind(r.Kind), Claim: r.Claim, CreatedAt: r.CreatedAt, Words: essayWords(r.Words, r.LegacyBody),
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
	evaluating, err := q.EssayEvaluating(ctx, db.EssayEvaluatingParams{EssayID: e.ID, PendingAfter: s.now().Add(-s.essays.limits.PendingTTL)})
	if err != nil {
		return nil, fmt.Errorf("essay evaluating: %w", err)
	}
	last, err := q.LatestEssayScore(ctx, e.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return apiEssay(e, evaluating, nil, nil, s.now())
	}
	if err != nil {
		return nil, fmt.Errorf("latest essay score: %w", err)
	}
	rewrites, err := q.ListEssayRewritesSince(ctx, db.ListEssayRewritesSinceParams{EssayID: e.ID, Since: last.CreatedAt})
	if err != nil {
		return nil, fmt.Errorf("essay rewrites: %w", err)
	}
	return apiEssay(e, evaluating, &last, rewrites, s.now())
}

// DeleteEssay — удалить эссе тренировки насовсем (#78, решение Даши 14.12.2026): эссе, его текст и всё, что модель о
// нём написала. Оценки остаются без текстов (их стирает база, миграция 00022) и без ссылки на эссе: потраченная оценка
// не возвращается в лимит, её цена остаётся в потолке трат. Под той же блокировкой человека, что резерв оценки: удаление не встанет между проверкой
// «оценка не идёт» и записью новой оценки. Эссе пробника — часть попытки (409 essay_read_only); идёт оценка — 409
// essay_evaluation_pending; чужого или уже удалённого нет — 404.
func (s *Service) DeleteEssay(ctx context.Context, params api.DeleteEssayParams) error {
	// Без прав тренировок — тоже (решение Даши 14.12.2026): удалить свои личные данные можно и после того, как права
	// кончились; смотреть и писать эссе — по-прежнему с правами (s.trainee).
	p, err := principalFrom(ctx)
	if err != nil {
		return err
	}
	tctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	err = pgx.BeginFunc(tctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		if err := q.LockUserScope(tctx, db.LockUserScopeParams{Scope: "essays", UserID: p.user.ID}); err != nil {
			return fmt.Errorf("lock user essays: %w", err)
		}
		e, err := q.GetEssay(tctx, db.GetEssayParams{ID: params.EssayId, UserID: p.user.ID})
		if errors.Is(err, pgx.ErrNoRows) {
			return essayNotFound()
		}
		if err != nil {
			return fmt.Errorf("get essay: %w", err)
		}
		if e.Kind != "training" {
			return essayReadOnly()
		}
		evaluating, err := q.EssayEvaluating(tctx, db.EssayEvaluatingParams{EssayID: e.ID, PendingAfter: s.now().Add(-s.essays.limits.PendingTTL)})
		if err != nil {
			return fmt.Errorf("essay evaluating: %w", err)
		}
		if evaluating {
			return apperr.New(apperr.EssayEvalPending, "this essay is being evaluated", nil)
		}
		n, err := q.DeleteTrainingEssay(tctx, db.DeleteTrainingEssayParams{ID: e.ID, UserID: p.user.ID})
		if err != nil {
			return fmt.Errorf("delete essay: %w", err)
		}
		if n != 1 {
			return essayNotFound()
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("delete essay: %w", err)
	}
	return nil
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
			Instructions: m.EssayInstructions, Body: m.Body, Words: new(essay.CountWords(m.Body)), Timed: true,
			StartedAt: *m.EssayStartedAt, SavedAt: *m.EssayStartedAt,
		})
		if isUniqueViolation(err) {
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

// essayWords — число слов строки «Моих эссе»: из столбца, а у строки без него (до 00019) — по тексту.
func essayWords(words *int, legacyBody string) int {
	if words != nil {
		return *words
	}
	return essay.CountWords(legacyBody)
}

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
	if e.Kind == "mock" {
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
	run, existing, err := s.reserveEssay(ctx, essayReservation{user: u, kind: "score", params: db.CreateEssayEvaluationParams{
		EssayID: e.ID, UserID: u.ID, Kind: "score", Model: scorer.Model(),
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

// RewriteEssayParagraph — «было — стало» с комментарием, без нового балла (решение Даши 09.12.2026: идёт в лимит).
func (s *Service) RewriteEssayParagraph(ctx context.Context, req *api.EssayRewriteRequest, params api.RewriteEssayParagraphParams) (*api.EssayRewritten, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.essayAdmit(ctx); err != nil {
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
	if err := metaCheck(after, before, e.Claim, e.Instructions); err != nil {
		return nil, err
	}
	// Новый текст эссе должен уложиться в предел: иначе оплаченная проверка не записалась бы (CHECK body ≤ 20000).
	if next, ok := essay.ReplaceParagraph(e.Body, req.Paragraph, after); !ok || utf8.RuneCountInString(next) > essay.MaxBody {
		return nil, apperr.Invalid("the essay would be longer than 20000 characters", nil)
	}
	// Тот же абзац — не правка: случайное нажатие не должно стоить оценки.
	if strings.Join(strings.Fields(after), " ") == strings.Join(strings.Fields(before), " ") {
		return nil, apperr.Invalid("the paragraph has not changed", nil)
	}
	var tip *essay.Tip
	if t, found, err := tipOfParagraph(last, before); err != nil {
		return nil, err
	} else if found {
		tip = &t
	}
	paragraph := req.Paragraph
	scorer := s.essays.scorer
	task := essay.Task{Claim: essay.ModelText(e.Claim), Instructions: essay.ModelText(e.Instructions), User: s.essays.caller(p.user)}
	modelBefore, modelAfter := essay.ModelText(before), essay.ModelText(after)
	// Копию эссе проверка абзаца не хранит: её никто не читает, а это треть таблицы и лишние личные данные (п. 14).
	run, _, err := s.reserveEssay(ctx, essayReservation{user: p.user, kind: "rewrite", params: db.CreateEssayEvaluationParams{
		EssayID: e.ID, UserID: p.user.ID, Kind: "rewrite", Model: scorer.Model(), PromptVersion: essay.RewritePromptVersion,
		Locale: string(p.user.Locale), EssayBody: "", Paragraph: &paragraph, BeforeText: &before, AfterText: &after,
		IgnoredFragments: []string{},
		ReserveMicros:    s.essays.price.RewriteReserve(task, tip, modelBefore, modelAfter, string(p.user.Locale)),
	}})
	if err != nil {
		return nil, err
	}
	release, err := s.essaySlot(ctx, run)
	if err != nil {
		return nil, err
	}
	res, err := runEssayEvaluation(ctx, s, run, release,
		func(ctx context.Context) (essay.RewriteAnswer, essay.Usage, error) {
			answer, usage, err := scorer.Rewrite(ctx, task, tip, modelBefore, modelAfter, string(p.user.Locale))
			if err != nil {
				return answer, usage, fmt.Errorf("rewrite: %w", err)
			}
			return answer, usage, nil
		},
		func(ctx context.Context, answer essay.RewriteAnswer, usage essay.Usage) (essayRewritten, error) {
			return s.finishRewrite(ctx, run.id, e, paragraph, before, after, answer, usage)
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
	quota, err := s.essayQuota(qctx2, s.q, p.user, s.now())
	if err != nil {
		return nil, err
	}
	return &api.EssayRewritten{Rewrite: rw, Body: res.body, Revision: api.NewOptInt64(res.revision), Quota: quota}, nil
}

// tipOfParagraph — совет оценки к переписываемому абзацу. Ищется по тексту, а не по номеру: номер совета — абзац
// текста оценки, а номер в запросе — абзац текущего текста, и после правки эссе они расходятся (ревью s2b п. 11).
// Сначала — абзац текста оценки, равный переписываемому; иначе — совет, чья цитата есть в переписываемом абзаце.
// Нет совета (found = false) — модель получает «Tip: none».
func tipOfParagraph(last db.EssayEvaluation, paragraph string) (tip essay.Tip, found bool, err error) {
	var tips []essay.Tip
	if err := json.Unmarshal(last.Tips, &tips); err != nil {
		return essay.Tip{}, false, fmt.Errorf("stored essay tips: %w", err)
	}
	// Текст оценки — тот, что видела модель (essay.ModelText): абзац сверяется в том же виде.
	paragraph = essay.ModelText(paragraph)
	if at := essay.FindParagraph(last.EssayBody, -1, paragraph); at >= 0 {
		for _, t := range tips {
			if t.Paragraph == at {
				return t, true, nil
			}
		}
	}
	for _, t := range tips {
		if essay.QuoteIn(t.Quote, paragraph) {
			return t, true, nil
		}
	}
	return essay.Tip{}, false, nil
}

// essayRewritten — записанная проверка абзаца, текст эссе с новым абзацем и его версия.
type essayRewritten struct {
	row      db.EssayEvaluation
	body     string
	revision int64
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
		revision := cur.Revision
		// Абзац уехал за последний номер, который хранит проверка (CHECK 0–199, как в договоре): текст не трогаем,
		// иначе запись итога упала бы, а оплаченная проверка пропала (ревью s2b п. 1).
		if target >= 0 && target <= essay.MaxParagraph {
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
		in, cacheRead, cacheWrite, outTokens := usage.InputTokens, usage.CacheReadTokens, usage.CacheWriteTokens, usage.OutputTokens
		row, err := q.FinishEssayRewrite(tctx, db.FinishEssayRewriteParams{
			Paragraph: &stored, Comment: &comment, Applied: &applied, InputTokens: &in, CacheReadTokens: &cacheRead,
			CacheWriteTokens: &cacheWrite, OutputTokens: &outTokens, CostMicros: s.essays.price.Micros(usage),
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
			rev, err := q.SetEssayBody(tctx, db.SetEssayBodyParams{Body: body, Words: new(essay.CountWords(body)), SavedAt: saved, ID: e.ID})
			if err != nil {
				return fmt.Errorf("set essay body: %w", err)
			}
			revision = rev
		}
		out.row, out.body, out.revision = row, body, revision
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
