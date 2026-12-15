// Package service — обработчики API: реализация интерфейсов, сгенерированных ogen по договору
// (api.Handler и api.SecurityHandler).
package service

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/auth"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
	"github.com/daryaleushkina/greprepapp/server/internal/httpx"
	"github.com/daryaleushkina/greprepapp/server/internal/mock"
	"github.com/daryaleushkina/greprepapp/server/internal/today"
)

// dbTimeout — срок любого запроса к базе из обработчика.
const dbTimeout = 5 * time.Second

// Service — все обработчики API.
type Service struct {
	cfg   config.Config
	pool  *pgxpool.Pool
	q     *db.Queries
	oidc  *auth.OIDC
	log   *slog.Logger
	now   func() time.Time
	zones locationCache
	// essays — оценка эссе: оценщик, пределы, потолок трат, предохранитель, идущие оценки (essay_eval.go).
	essays *essayRuntime
	// approved — счёт заданий конструктора по экзамену до смены версии контента (approved_cache.go).
	approved approvedCache
	// scales и percentiles — шкалы пересчёта и издания перцентилей пробника по id (version_cache.go).
	scales      versionCache[mock.Scale]
	percentiles versionCache[percentileEdition]

	// clientErrors — сколько отчётов об ошибках клиентов записывать (client_errors.go).
	clientErrors *clientErrorGate
	// limits — квоты на аккаунт по группам операций (ratelimit.go).
	limits *userLimits
}

var (
	_ api.Handler         = (*Service)(nil)
	_ api.SecurityHandler = (*Service)(nil)
)

// Options — подмены зависимостей сервиса в тестах: оценщика и пределов оценки эссе. Бой собирает сервис без них, а
// тесты пишут свои Option рядом с собой: функция, нужная только тестам, в коде сервиса была бы мёртвой (deadcode в
// гейте).
type Options struct {
	// EssayScorer — свой оценщик эссе вместо выбранного настройками; nil — по настройкам (выключенная оценка — пустой
	// cfg.Essay.Scorer).
	EssayScorer essay.Scorer
	// EssayLimits — сроки и пределы оценки; до подмен — DefaultEssayLimits.
	EssayLimits EssayLimits
}

// Option — подмена в Options.
type Option func(*Options)

// New — обработчики поверх пула соединений. now — часы (в тестах подменяются).
func New(cfg config.Config, pool *pgxpool.Pool, oidc *auth.OIDC, log *slog.Logger, now func() time.Time, opts ...Option) *Service {
	if now == nil {
		now = time.Now
	}
	o := Options{EssayLimits: DefaultEssayLimits()}
	for _, opt := range opts {
		opt(&o)
	}
	if o.EssayScorer == nil {
		o.EssayScorer = newEssayScorer(cfg.Essay)
	}
	return &Service{
		cfg: cfg, pool: pool, q: db.New(pool), oidc: oidc, now: now,
		// Обёртка идемпотентна: request_id из контекста в каждой записи сервиса, кто бы ни собрал журнал.
		log:          httpx.Logger(log),
		essays:       newEssayRuntime(cfg.Essay, o.EssayScorer, o.EssayLimits),
		clientErrors: newClientErrorGate(),
		limits:       newUserLimits(),
	}
}

// GetHealth — сервер жив и база отвечает.
func (s *Service) GetHealth(ctx context.Context) (*api.Health, error) {
	pctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := s.pool.Ping(pctx); err != nil {
		return nil, apperr.New(apperr.Unavailable, "database unavailable", err)
	}
	return &api.Health{Status: api.HealthStatusOk, Version: s.cfg.Version}, nil
}

func (s *Service) apiUser(ctx context.Context, u db.User) (api.User, error) {
	activeExam := api.NilActiveExam{Null: true}
	if u.ActiveExam != nil {
		activeExam.SetTo(api.ActiveExam(*u.ActiveExam))
	}
	ids, err := s.q.ListIdentities(ctx, u.ID)
	if err != nil {
		return api.User{}, fmt.Errorf("list identities: %w", err)
	}
	linked := make([]api.LinkedIdentity, 0, len(ids))
	for _, id := range ids {
		linked = append(linked, api.LinkedIdentity{Provider: api.IdentityProvider(id.Provider), LinkedAt: id.CreatedAt})
	}
	return api.User{
		ID:         u.ID,
		Name:       u.Name,
		Role:       u.Role,
		Locale:     u.Locale,
		Identities: linked,
		ActiveExam: activeExam,
	}, nil
}

// GetMe — кто вошёл.
func (s *Service) GetMe(ctx context.Context) (*api.User, error) {
	p, err := principalFrom(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	u, err := s.apiUser(qctx, p.user)
	if err != nil {
		return nil, err
	}
	return &u, nil
}

// GetToday — лента шагов на сегодня.
func (s *Service) GetToday(ctx context.Context) (*api.Today, error) {
	p, err := principalFrom(ctx)
	if err != nil {
		return nil, err
	}
	plan := today.ForNewUser(s.now(), string(p.user.Locale))
	steps := make([]api.TodayStep, 0, len(plan.Steps))
	for _, st := range plan.Steps {
		steps = append(steps, api.TodayStep{
			ID:      st.ID,
			Section: api.Section(st.Section),
			Title:   st.Title,
			Minutes: st.Minutes,
			State:   api.StepState(st.State),
		})
	}
	return &api.Today{Date: plan.Date, Steps: steps}, nil
}

// GetReviewQueue — очередь контента на проверку; только для роли admin.
func (s *Service) GetReviewQueue(ctx context.Context) (*api.ReviewQueue, error) {
	p, err := principalFrom(ctx)
	if err != nil {
		return nil, err
	}
	if p.user.Role != api.RoleAdmin {
		return nil, apperr.Denied("admin only")
	}
	return &api.ReviewQueue{Items: []api.ReviewItem{}}, nil
}
