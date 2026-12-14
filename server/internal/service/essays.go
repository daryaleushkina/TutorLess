package service

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/dblock"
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
	out := &api.EssayTopics{Topics: make([]api.EssayTopic, 0, len(rows)), PoolUrl: essayPoolURL, Quota: quota}
	for _, r := range rows {
		out.Topics = append(out.Topics, api.EssayTopic{ID: r.ID, Claim: r.Claim, Instructions: r.Instructions})
	}
	return out, nil
}

// essayPoolURL — адрес пула тем ETS, разобранный один раз: постоянная, а не ввод.
var essayPoolURL = func() url.URL {
	u, err := url.Parse(essay.PoolURL)
	if err != nil {
		panic(fmt.Sprintf("essay.PoolURL is not a URL: %v", err))
	}
	return *u
}()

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
		UserID: p.user.ID, Kind: essay.KindTraining, Words: new(0), Timed: req.Timed, StartedAt: now,
		SavedAt: now.Add(-essaySaveSkew).Truncate(time.Second),
	}
	if hasClaim {
		topic := essay.UserTopic(claim, instructions)
		if err := topic.Validate(); err != nil {
			if meta, ok := errors.AsType[*essay.MetaTextError](err); ok {
				return nil, essayMetaText(meta.Fragment)
			}
			return nil, apperr.Invalid(err.Error(), err)
		}
		create.Claim, create.Instructions = topic.Claim, topic.Instructions
	}
	idem, err := newIdempotency(ctx, opStartEssay, params.IdempotencyKey)
	if err != nil {
		return nil, err
	}
	var out *api.Essay
	err = s.inTx(ctx, func(tctx context.Context, q *db.Queries) error {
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
		out, err = apiEssay(e, false, nil, nil, now)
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
	e, err := ownTrainingEssay(qctx, s.q, p.user.ID, params.EssayId)
	if err != nil {
		return nil, err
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
	err = s.inTx(ctx, func(tctx context.Context, q *db.Queries) error {
		if err := dblock.Lock(tctx, q, dblock.Essays, p.user.ID.String()); err != nil {
			return err
		}
		e, err := ownTrainingEssay(tctx, q, p.user.ID, params.EssayId)
		if err != nil {
			return err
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
	e, err := ownTrainingEssay(qctx, s.q, p.user.ID, params.EssayId)
	if err != nil {
		return nil, err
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
			UserID: p.user.ID, Kind: essay.KindMock, MockAttemptID: &m.ID, Claim: m.EssayClaim,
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
