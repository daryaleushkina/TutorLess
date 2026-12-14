package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"runtime/debug"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgerrcode"
	"github.com/jackc/pgx/v5"
	"golang.org/x/sync/semaphore"

	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
	"github.com/daryaleushkina/greprepapp/server/internal/pgerr"
	"github.com/daryaleushkina/greprepapp/server/internal/truncate"
)

// Жизненный цикл оценки эссе (ревью 10.12.2026, s2b пп. 1, 2, 5, 6, 18): допуск → резерв в базе → место модели →
// вызовы модели вне запроса → итог или неудача. Инвариант: созданная оценка всегда заканчивается — итогом или
// неудачей; даже процесс, остановленный посреди вызова, оставляет её уборщику (FailAbandonedEssayEvaluations), а
// остановка выкладки ждёт идущие оценки (Drain).

// EssayLimits — сроки и пределы оценки. Тесты ставят свои (Options.EssayLimits).
type EssayLimits struct {
	// CallTimeout — все вызовы модели одной оценки с повторами SDK.
	CallTimeout time.Duration
	// PendingTTL — идущая оценка держит место в лимите; брошенную старше него закрывает уборщик.
	PendingTTL time.Duration
	// SlotWait — сколько ждать места модели.
	SlotWait time.Duration
	// Slots — одновременных вызовов модели со всего сервера: лимит запросов организации общий для всех.
	Slots int
	// FailedPerDay — оплаченных неудач человека за сутки: неудача лимит не тратит, но модель за неё оплачена.
	FailedPerDay int
	// PendingPerUser — одновременных оценок человека.
	PendingPerUser int
	// BreakerTrips — подряд сбоев провайдера, после которых оценка закрыта всем на BreakerOpen: человек не тратит
	// попытки на лежащего провайдера, а провайдер не получает поток заведомо неудачных запросов.
	BreakerTrips int
	BreakerOpen  time.Duration
}

// DefaultEssayLimits — пределы боя.
func DefaultEssayLimits() EssayLimits {
	return EssayLimits{
		CallTimeout: 75 * time.Second, PendingTTL: 3 * time.Minute, SlotWait: 10 * time.Second, Slots: 16,
		FailedPerDay: 5, PendingPerUser: 2, BreakerTrips: 5, BreakerOpen: time.Minute,
	}
}

// EssayRequestBudget — самый долгий запрос оценки: калибровка, резерв, место модели, вызовы, запись итога и квота.
// Срок записи ответа (app) и ожидание при остановке (cmd/greprep) выводятся отсюда, а не задаются отдельно: иначе
// они расходились (ревью s2b п. 1: худший путь 105 с при сроке записи 100 с).
func EssayRequestBudget() time.Duration {
	l := DefaultEssayLimits()
	return l.SlotWait + l.CallTimeout + 4*dbTimeout
}

// essayRuntime — состояние оценки эссе на сервере.
type essayRuntime struct {
	scorer essay.Scorer // nil — оценка выключена
	price  essay.Price
	limits EssayLimits
	slots  *semaphore.Weighted
	// callerKey — ключ HMAC непрозрачного id человека для провайдера (metadata.user_id).
	callerKey                  []byte
	dailyBudget, monthlyBudget int64
	breaker                    essayBreaker
	work                       sync.WaitGroup
	closing                    atomic.Bool
}

func newEssayRuntime(c config.EssayScoring, scorer essay.Scorer, limits EssayLimits) *essayRuntime {
	price, _ := essay.PriceOf(c.Model) // без цены — 0: подмена разработки; настоящую модель без цены не пускает config
	key := sha256.Sum256([]byte("tutorless essay caller\x00" + c.APIKey))
	return &essayRuntime{
		scorer: scorer, price: price, limits: limits, slots: semaphore.NewWeighted(int64(limits.Slots)),
		callerKey: key[:], dailyBudget: c.DailyBudgetMicros, monthlyBudget: c.MonthlyBudgetMicros,
	}
}

// caller — непрозрачный id человека для провайдера: HMAC, по нему нельзя узнать ни человека, ни его id.
func (r *essayRuntime) caller(u db.User) string {
	m := hmac.New(sha256.New, r.callerKey)
	_, _ = m.Write(u.ID[:]) // запись в hash.Hash ошибок не возвращает
	return hex.EncodeToString(m.Sum(nil))
}

// essayBreaker — предохранитель от сбоев провайдера: после BreakerTrips сбоев подряд оценка закрыта на BreakerOpen.
type essayBreaker struct {
	mu        sync.Mutex
	failures  int
	openUntil time.Time
}

// openFor — сколько ещё закрыто; 0 — открыто.
func (b *essayBreaker) openFor(now time.Time) time.Duration {
	b.mu.Lock()
	defer b.mu.Unlock()
	return max(0, b.openUntil.Sub(now))
}

// record — исход вызова: сбой провайдера считается, любой ответ модели сбрасывает счёт.
func (b *essayBreaker) record(err error, now time.Time, l EssayLimits) (tripped bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !errors.Is(err, essay.ErrUnavailable) {
		b.failures = 0
		return false
	}
	b.failures++
	if b.failures >= l.BreakerTrips {
		b.failures = 0
		b.openUntil = now.Add(l.BreakerOpen)
		return true
	}
	return false
}

// Drain — остановка сервера: новые оценки получают 503, идущие дорабатывают до срока ctx. Оплаченный вызов модели,
// оборванный выкладкой, был бы потерян (ревью s2b п. 1).
func (s *Service) Drain(ctx context.Context) error {
	s.essays.closing.Store(true)
	done := make(chan struct{})
	go func() {
		s.essays.work.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("essay evaluations still running: %w", ctx.Err())
	}
}

// essayAdmit — допуск до резерва: оценка включена, сервер не останавливается, провайдер не лежит.
func (s *Service) essayAdmit(ctx context.Context) error {
	if s.essays.scorer == nil {
		return essayUnavailable()
	}
	if s.essays.closing.Load() {
		return &apperr.Error{Code: apperr.EssayScoringOff, Message: "the server is restarting", RetryAfter: 5 * time.Second}
	}
	if wait := s.essays.breaker.openFor(s.now()); wait > 0 {
		s.log.WarnContext(ctx, "essay scoring breaker open", slog.Duration("for", wait))
		return &apperr.Error{Code: apperr.EssayScoringOff, Message: "the model provider is failing", RetryAfter: wait}
	}
	return nil
}

// essayRun — записанная идущая оценка: её id и вид («score» | «rewrite»), по виду — худшая цена.
type essayRun struct {
	id      uuid.UUID
	kind    string
	reserve int64 // худшая цена по размеру запроса (reserve_micros)
}

// essayReservation — что резервирует оценка.
type essayReservation struct {
	user   db.User
	kind   string // "score" | "rewrite"
	params db.CreateEssayEvaluationParams
}

// reserveEssay — допуск человека, лимит, потолок трат и запись идущей оценки одной короткой транзакцией под
// рекомендательной блокировкой человека (и общей — потолка трат). У оценки текста, который уже оценён, отдаёт прежнюю
// оценку (existing) и ничего не записывает: тот же текст — та же оценка, без модели и без списания, так что повтор
// после потерянного ответа не платит дважды. Место модели берётся после — под уже записанную оценку (ревью s2b п. 18).
func (s *Service) reserveEssay(ctx context.Context, r essayReservation) (run essayRun, existing *db.EssayEvaluation, err error) {
	l := s.essays.limits
	tctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	err = pgx.BeginFunc(tctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		if err := q.LockUserScope(tctx, db.LockUserScopeParams{Scope: "essays", UserID: r.user.ID}); err != nil {
			return fmt.Errorf("lock user essays: %w", err)
		}
		// Эссе прочитано до блокировки, и удаление (#78, под той же блокировкой) могло встать между: под ней эссе
		// перечитывается — удалённое отвечает 404, как любое удалённое, а не 500 на внешнем ключе записи оценки.
		if _, err := q.GetEssay(tctx, db.GetEssayParams{ID: r.params.EssayID, UserID: r.user.ID}); errors.Is(err, pgx.ErrNoRows) {
			return essayNotFound()
		} else if err != nil {
			return fmt.Errorf("get essay: %w", err)
		}
		if r.kind == "score" {
			last, err := q.LatestEssayScore(tctx, r.params.EssayID)
			switch {
			case err == nil && last.EssayBody == r.params.EssayBody:
				existing = &last
				return nil
			case err != nil && !errors.Is(err, pgx.ErrNoRows):
				return fmt.Errorf("latest essay score: %w", err)
			}
		}
		now := s.now()
		quota, err := s.essayQuota(tctx, q, r.user, now)
		if err != nil {
			return err
		}
		// Две вкладки или повтор после потерянного ответа не запустят вторую оценку, пока идёт первая, — клиент ждёт её
		// через getEssay (Essay.evaluating).
		pending, err := q.EssayEvaluationPending(tctx, db.EssayEvaluationPendingParams{
			EssayID: r.params.EssayID, Kind: r.kind, PendingAfter: now.Add(-l.PendingTTL),
		})
		if err != nil {
			return fmt.Errorf("essay evaluation pending: %w", err)
		}
		if pending {
			return apperr.New(apperr.EssayEvalPending, "this essay is being evaluated", nil)
		}
		load, err := q.CountUserEssayLoad(tctx, db.CountUserEssayLoadParams{
			PendingAfter: now.Add(-l.PendingTTL), FailedAfter: now.Add(-24 * time.Hour), UserID: r.user.ID,
		})
		if err != nil {
			return fmt.Errorf("essay load: %w", err)
		}
		if load.Pending >= l.PendingPerUser {
			return apperr.New(apperr.EssayEvalBusy, "other essays are being evaluated", nil)
		}
		if load.Failed >= l.FailedPerDay {
			s.log.WarnContext(tctx, "essay failures limit", slog.String("user", r.user.ID.String()), slog.Int("failed", load.Failed))
			return apperr.New(apperr.EssayScoringOff, "too many failed evaluations today", nil)
		}
		if quota.Remaining <= 0 {
			return apperr.New(apperr.EssayLimitReached, "the essay evaluation limit is used up", nil)
		}
		if err := s.essayBudget(tctx, q, r.params.ReserveMicros, now); err != nil {
			return err
		}
		r.params.CreatedAt = now
		row, err := q.CreateEssayEvaluation(tctx, r.params)
		if pgerr.Is(err, pgerrcode.ForeignKeyViolation) {
			// Эссе или человека удалили в обход блокировки (удаление человека каскадом, правка руками): их уже нет.
			return essayNotFound()
		}
		if err != nil {
			return fmt.Errorf("create essay evaluation: %w", err)
		}
		run = essayRun{id: row.ID, kind: r.kind, reserve: r.params.ReserveMicros}
		return nil
	})
	if err != nil {
		return essayRun{}, nil, fmt.Errorf("reserve essay evaluation: %w", err)
	}
	return run, existing, nil
}

// essayBudget — общий потолок трат (решение Даши 10.12.2026: $5 в сутки, $50 в месяц UTC). Под общей блокировкой:
// две оценки разом не проскочат вдвоём последний доллар. За идущими оценками держится их худшая цена.
func (s *Service) essayBudget(ctx context.Context, q *db.Queries, reserve int64, now time.Time) error {
	r := s.essays
	if r.price == (essay.Price{}) {
		return nil // подмена разработки ничего не стоит
	}
	if err := q.LockScope(ctx, "essay-budget"); err != nil {
		return fmt.Errorf("lock essay budget: %w", err)
	}
	u := now.UTC()
	day := time.Date(u.Year(), u.Month(), u.Day(), 0, 0, 0, 0, time.UTC)
	month := time.Date(u.Year(), u.Month(), 1, 0, 0, 0, 0, time.UTC)
	spend, err := q.EssaySpend(ctx, db.EssaySpendParams{DayStart: day, MonthStart: month, PendingAfter: now.Add(-r.limits.PendingTTL)})
	if err != nil {
		return fmt.Errorf("essay spend: %w", err)
	}
	held := spend.PendingMicros + reserve
	switch {
	case spend.MonthMicros+held > r.monthlyBudget:
		s.log.ErrorContext(ctx, "essay monthly budget exhausted", slog.Int64("spent_micros", spend.MonthMicros), slog.Int64("budget_micros", r.monthlyBudget))
		return &apperr.Error{Code: apperr.EssayScoringOff, Message: "the monthly essay budget is used up", RetryAfter: month.AddDate(0, 1, 0).Sub(now)}
	case spend.DayMicros+held > r.dailyBudget:
		s.log.ErrorContext(ctx, "essay daily budget exhausted", slog.Int64("spent_micros", spend.DayMicros), slog.Int64("budget_micros", r.dailyBudget))
		return &apperr.Error{Code: apperr.EssayScoringOff, Message: "the daily essay budget is used up", RetryAfter: day.AddDate(0, 0, 1).Sub(now)}
	}
	return nil
}

// essaySlot — место модели под уже записанную оценку. Все места заняты дольше SlotWait — оценка закрывается неудачей
// без цены (человек не виноват) и отвечает 503.
func (s *Service) essaySlot(ctx context.Context, run essayRun) (release func(), err error) {
	l := s.essays.limits
	wctx, cancel := context.WithTimeout(ctx, l.SlotWait)
	defer cancel()
	if err := s.essays.slots.Acquire(wctx, 1); err != nil {
		cause := fmt.Errorf("essay slot: %w", err)
		if ctx.Err() == nil {
			s.log.WarnContext(ctx, "essay scoring busy: all model slots taken")
			cause = &apperr.Error{Code: apperr.EssayScoringOff, Message: "all model slots are taken", RetryAfter: l.SlotWait}
		}
		if ferr := s.closeEssay(ctx, run, essay.Usage{}, cause); ferr != nil {
			return nil, errors.Join(cause, ferr)
		}
		return nil, cause
	}
	return func() { s.essays.slots.Release(1) }, nil
}

// modelPanic — паника вызова модели в горутине errgroup со стеком той горутины: поднимается заново в горутине оценки,
// где её ловит recover runEssayEvaluation (scoreAndTips).
type modelPanic struct {
	value any
	stack []byte
}

// errModelPanic — ошибка запаниковавшего вызова для errgroup: она отменяет второй вызов, а сама паника поднимается
// после Wait.
var errModelPanic = errors.New("essay model call panicked")

// errCallCut — вызов модели оборван посреди работы (отменён провалом соседнего вызова или паникой): провайдер мог его
// выполнить и выставить к оплате, а токенов мы не знаем — неудача записывается не дешевле резерва (внешнее ревью).
var errCallCut = errors.New("a model call was cut short")

// runEssayEvaluation — вызовы модели и запись итога вне запроса: оценка оплачена и должна сохраниться, даже если
// человек закрыл экран (она появится в getEssay). Работа учтена в Drain; срок — свой (CallTimeout). Любой исход без
// итога — неудача, в том числе ошибка записи итога и паника: оценка не остаётся «идущей» (ревью s2b п. 1).
func runEssayEvaluation[T, R any](
	ctx context.Context, s *Service, run essayRun, release func(),
	call func(ctx context.Context) (T, essay.Usage, error),
	finish func(ctx context.Context, v T, u essay.Usage) (R, error),
) (R, error) {
	type result struct {
		v   R
		err error
	}
	done := make(chan result, 1)
	s.essays.work.Go(func() {
		defer release()
		wctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.essays.limits.CallTimeout)
		defer cancel()
		var usage essay.Usage
		settled := false
		defer func() {
			if p := recover(); p != nil {
				value, stack := p, debug.Stack()
				if mp, ok := p.(modelPanic); ok {
					value, stack = mp.value, mp.stack
				}
				err := fmt.Errorf("essay evaluation panic: %v: %w", value, errCallCut)
				s.log.ErrorContext(wctx, "essay evaluation panic", slog.String("evaluation", run.id.String()), slog.Any("panic", value),
					slog.String("stack", string(stack)))
				if !settled {
					err = errors.Join(err, s.closeEssay(wctx, run, usage, err))
				}
				done <- result{err: err}
			}
		}()
		v, u, err := call(wctx)
		usage = u
		if s.essays.breaker.record(err, s.now(), s.essays.limits) {
			s.log.ErrorContext(wctx, "essay scoring breaker tripped: the model provider keeps failing", slog.String("error", err.Error()))
		}
		if err != nil {
			settled = true
			done <- result{err: s.closeEssay(wctx, run, usage, err)}
			return
		}
		r, err := finish(wctx, v, u)
		settled = true
		if err != nil {
			// Модель ответила и за вызов заплачено: неудача записи — тоже неудача оценки, с ценой.
			done <- result{err: s.closeEssay(wctx, run, usage, err)}
			return
		}
		done <- result{v: r}
	})
	select {
	case r := <-done:
		return r.v, r.err
	case <-ctx.Done():
		var zero R
		return zero, fmt.Errorf("essay request: %w", ctx.Err())
	}
}

// closeEssay — оценка не удалась: она не тратит лимит, человек пробует ещё раз. Возвращает ошибку для клиента:
// провайдер недоступен — 503, ответ модели не годится или не записан — 502.
func (s *Service) closeEssay(ctx context.Context, run essayRun, usage essay.Usage, cause error) error {
	msg := truncate.Runes(cause.Error(), 1000)
	cost := s.essays.price.Micros(usage)
	// Сорванный по сроку вызов провайдер мог выполнить и выставить к оплате, а его токенов мы не знаем (известны
	// только у вызовов, которые успели ответить): записываем худшую цену этого запроса (резерв), чтобы потолок трат не
	// недосчитывал.
	if errors.Is(cause, context.DeadlineExceeded) || errors.Is(cause, errCallCut) {
		cost = max(cost, run.reserve)
	}
	// В дневной предел неудач человека идёт только негодный ответ модели на его текст; сбой и срок провайдера, оборванный
	// вызов и ошибка записи — не его вина.
	userFault := errors.Is(cause, essay.ErrBadAnswer) && !errors.Is(cause, context.DeadlineExceeded)
	now := s.now()
	in, cacheRead, cacheWrite, out := usage.InputTokens, usage.CacheReadTokens, usage.CacheWriteTokens, usage.OutputTokens
	// Запись — и после срока вызова: иначе оплаченная попытка повисла бы идущей.
	qctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), dbTimeout)
	defer cancel()
	if err := s.q.FailEssayEvaluation(qctx, db.FailEssayEvaluationParams{
		Error: &msg, InputTokens: &in, CacheReadTokens: &cacheRead, CacheWriteTokens: &cacheWrite, OutputTokens: &out,
		CostMicros: cost, UserFault: userFault, FinishedAt: &now, ID: run.id,
	}); err != nil {
		return fmt.Errorf("fail essay evaluation: %w (after %w)", err, cause)
	}
	s.log.WarnContext(ctx, "essay evaluation failed", slog.String("evaluation", run.id.String()), slog.Int64("cost_micros", cost), slog.String("error", msg))
	if app, ok := errors.AsType[*apperr.Error](cause); ok {
		return app
	}
	if errors.Is(cause, essay.ErrUnavailable) {
		return &apperr.Error{Code: apperr.EssayScoringOff, Message: "the model provider is unavailable", Err: cause}
	}
	return essayFailed(cause)
}
