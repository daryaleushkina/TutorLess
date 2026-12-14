package app

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
	"github.com/daryaleushkina/greprepapp/server/internal/service"
)

// Жизненный цикл оценки эссе (ревью s2b пп. 1, 2, 5, 18): любая записанная оценка заканчивается итогом или неудачей,
// неудача оплачена или нет — по вине модели или провайдера, общий потолок трат и предохранитель держат расходы.

// essayLimits — пределы боя с правкой теста.
func essayLimits(change func(*service.EssayLimits)) service.Option {
	return func(o *service.Options) { change(&o.EssayLimits) }
}

// withScorer — свой оценщик эссе вместо выбранного настройками.
func withScorer(sc essay.Scorer) service.Option {
	return func(o *service.Options) { o.EssayScorer = sc }
}

// evaluationRow — что записано об оценке.
type evaluationRow struct {
	status, errText, body string
	cost                  int64
}

// userFault — последняя оценка человека записана в его вину (дневной предел неудач).
func userFault(t *testing.T, e *env, userID string) bool {
	t.Helper()
	var fault bool
	if err := e.pool.QueryRow(t.Context(), `SELECT user_fault FROM essay_evaluations WHERE user_id = $1
		ORDER BY created_at DESC, id DESC LIMIT 1`, userID).Scan(&fault); err != nil {
		t.Fatal(err)
	}
	return fault
}

func lastEvaluation(t *testing.T, e *env, userID string) evaluationRow {
	t.Helper()
	var r evaluationRow
	if err := e.pool.QueryRow(t.Context(), `SELECT status, coalesce(error, ''), essay_body, cost_micros
		FROM essay_evaluations WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`, userID).
		Scan(&r.status, &r.errText, &r.body, &r.cost); err != nil {
		t.Fatal(err)
	}
	return r
}

// retryAfter — секунды из Retry-After; нет заголовка — тест падает.
func retryAfter(t *testing.T, r resp) int {
	t.Helper()
	v, err := strconv.Atoi(r.header.Get("Retry-After"))
	if err != nil || v < 1 {
		t.Fatalf("Retry-After = %q", r.header.Get("Retry-After"))
	}
	return v
}

// Пока модель проверяла абзац, другое устройство вставило перед ним 200 абзацев: номер абзаца стал больше того, что
// хранит проверка (0–199). Проверка записана с прежним номером, текст не тронут, оценка не висит «идущей».
func TestEssayRewriteOfParagraphMovedPastTheLastNumber(t *testing.T) {
	t.Parallel()
	api := newFakeClaude(t)
	e, clock := newEssayEnv(t, api.config("claude-sonnet-5-5"))
	token, userID := e.devSignIn(t, "essay-far", "")
	id := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	text := essayText(300)
	e.writeEssay(t, token, id, text, clock.Now())
	if r := e.essayCall(t, token, "POST", "/api/essays/"+id+"/evaluate", map[string]any{}); r.status != http.StatusOK {
		t.Fatalf("evaluate: %d %s", r.status, r.raw)
	}
	api.hold.Store(true)
	before := api.calls.Load()
	done := make(chan resp, 1)
	go func() {
		done <- e.essayCall(t, token, "POST", "/api/essays/"+id+"/rewrites", map[string]any{"paragraph": 0, "text": "In Oslo, the car-free center doubled foot traffic."})
	}()
	waitUntil(t, func() bool { return api.calls.Load() == before+1 })
	moved := strings.Repeat("Note.\n\n", essay.MaxParagraph+1) + text
	e.writeEssay(t, token, id, moved, clock.Now().Add(time.Minute))
	close(api.release)
	r := <-done
	if r.status != http.StatusOK || obj(r.body["rewrite"])["paragraph"] != 0.0 || r.body["body"] != moved {
		t.Fatalf("rewrite: %d %.300s", r.status, r.raw)
	}
	if got := lastEvaluation(t, e, userID); got.status != "done" || got.cost == 0 {
		t.Fatalf("the rewrite is %+v, want done and paid", got)
	}
	if got := e.essayCall(t, token, "GET", "/api/essays/"+id, nil); got.body["body"] != moved {
		t.Fatal("the text was changed")
	}
}

// NUL в ответе модели: Postgres его не запишет. Ответ отвергается до записи — неудача оплачена (502), лимит цел, и
// она идёт в потолок неудач человека.
func TestEssayModelControlCharacterIsAPaidFailure(t *testing.T) {
	t.Parallel()
	api := newFakeClaude(t)
	api.nul.Store(true)
	e, clock := newEssayEnv(t, api.config("claude-sonnet-5-5"))
	token, userID := e.devSignIn(t, "essay-nul", "")
	id := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	e.writeEssay(t, token, id, essayText(300), clock.Now())
	wantError(t, e.essayCall(t, token, "POST", "/api/essays/"+id+"/evaluate", map[string]any{}), http.StatusBadGateway, "essay_scoring_failed")
	got := lastEvaluation(t, e, userID)
	if got.status != "failed" || got.cost == 0 || got.body != "" || !strings.Contains(got.errText, "control character") {
		t.Fatalf("the evaluation is %+v, want a paid failure without the text", got)
	}
	// Негодный ответ модели на текст человека — в его дневной предел неудач.
	if fault := userFault(t, e, userID); !fault {
		t.Fatal("a bad model answer is not counted against the learner")
	}
	if r := e.essayCall(t, token, "GET", "/api/essays", nil); quotaUsed(t, r) != 0 {
		t.Fatalf("a failure spent the limit: %s", r.raw)
	}
}

// Провайдер лежит: сбои не оплачены и человека не запирают (503, не 502); пять подряд закрывают оценку всем на
// минуту — 503 с Retry-After, модель не зовётся; через минуту оценка снова идёт.
func TestEssayProviderOutageTripsTheBreaker(t *testing.T) {
	t.Parallel()
	api := newFakeClaude(t)
	api.fail.Store(true)
	e, clock := newEssayEnv(t, api.config("claude-sonnet-5-5"))
	token, userID := e.devSignIn(t, "essay-outage", "")
	id := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	e.writeEssay(t, token, id, essayText(300), clock.Now())
	limits := service.DefaultEssayLimits()
	for range limits.BreakerTrips {
		wantError(t, e.essayCall(t, token, "POST", "/api/essays/"+id+"/evaluate", map[string]any{}), http.StatusServiceUnavailable, "essay_scoring_unavailable")
		if got := lastEvaluation(t, e, userID); got.status != "failed" || got.cost != 0 {
			t.Fatalf("a provider failure is %+v, want unpaid", got)
		}
	}
	calls := api.calls.Load()
	r := e.essayCall(t, token, "POST", "/api/essays/"+id+"/evaluate", map[string]any{})
	wantError(t, r, http.StatusServiceUnavailable, "essay_scoring_unavailable")
	if wait := retryAfter(t, r); wait > int(limits.BreakerOpen.Seconds()) {
		t.Fatalf("Retry-After %d s, the breaker opens for %v", wait, limits.BreakerOpen)
	}
	if api.calls.Load() != calls {
		t.Fatal("the model was called while the breaker was open")
	}
	// Сбоев было столько же, сколько потолок неудач человека, но они не оплачены: человек не заперт.
	clock.advance(limits.BreakerOpen)
	api.fail.Store(false)
	if r := e.essayCall(t, token, "POST", "/api/essays/"+id+"/evaluate", map[string]any{}); r.status != http.StatusOK {
		t.Fatalf("after the breaker: %d %s", r.status, r.raw)
	}
}

// Общий потолок трат: за идущей оценкой держится её худшая цена, пока настоящая не известна; кончились сутки —
// оценка недоступна всем до завтра (503 с Retry-After), а записанная цена — настоящая, не резерв.
func TestEssayDailySpendCeiling(t *testing.T) {
	t.Parallel()
	price, _ := essay.PriceOf("claude-sonnet-5-5")
	// Резерв — по размеру запроса этой оценки (тема «cars», текст ниже; язык советов не меняет его заметно).
	reserve := price.ScoreReserve(essay.Task{Claim: "A city that closes its center to cars becomes a better place to live.", Instructions: "Write a response."}, essayText(300), "ru")
	api := newFakeClaude(t)
	e, clock := newEssayEnv(t, func(c *config.Config) {
		api.config("claude-sonnet-5-5")(c)
		// Хватает на одну идущую оценку и на одну настоящую рядом с ней, но не на две идущие.
		c.Essay.DailyBudgetMicros = reserve + reserve/10
	})
	first, _ := e.devSignIn(t, "essay-budget-1", "")
	second, _ := e.devSignIn(t, "essay-budget-2", "")
	firstID := e.startEssay(t, first, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	secondID := e.startEssay(t, second, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	e.writeEssay(t, first, firstID, essayText(300), clock.Now())
	e.writeEssay(t, second, secondID, essayText(300), clock.Now())

	api.hold.Store(true)
	done := make(chan resp, 1)
	go func() { done <- e.essayCall(t, first, "POST", "/api/essays/"+firstID+"/evaluate", map[string]any{}) }()
	waitUntil(t, func() bool { return api.calls.Load() >= 1 })
	r := e.essayCall(t, second, "POST", "/api/essays/"+secondID+"/evaluate", map[string]any{})
	wantError(t, r, http.StatusServiceUnavailable, "essay_scoring_unavailable")
	if wait := retryAfter(t, r); wait > 24*60*60 {
		t.Fatalf("Retry-After %d s is past the end of the day", wait)
	}
	close(api.release)
	if r := <-done; r.status != http.StatusOK {
		t.Fatalf("first: %d %s", r.status, r.raw)
	}
	// Настоящая цена двух вызовов меньше резерва: место освободилось.
	if r := e.essayCall(t, second, "POST", "/api/essays/"+secondID+"/evaluate", map[string]any{}); r.status != http.StatusOK {
		t.Fatalf("second after the first finished: %d %s", r.status, r.raw)
	}
	var spent int64
	if err := e.pool.QueryRow(t.Context(), "SELECT sum(cost_micros) FROM essay_evaluations").Scan(&spent); err != nil {
		t.Fatal(err)
	}
	if want := 2 * price.Micros(essay.Usage{InputTokens: 2000, OutputTokens: 200}); spent != want {
		t.Fatalf("spent %d micros, want %d (two scores with tips)", spent, want)
	}
}

// Месячный потолок меньше одной оценки — оценка недоступна до первого числа.
func TestEssayMonthlySpendCeiling(t *testing.T) {
	t.Parallel()
	api := newFakeClaude(t)
	e, clock := newEssayEnv(t, func(c *config.Config) {
		api.config("claude-sonnet-5-5")(c)
		c.Essay.MonthlyBudgetMicros = 1000
	})
	token, _ := e.devSignIn(t, "essay-month", "")
	id := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	e.writeEssay(t, token, id, essayText(300), clock.Now())
	r := e.essayCall(t, token, "POST", "/api/essays/"+id+"/evaluate", map[string]any{})
	wantError(t, r, http.StatusServiceUnavailable, "essay_scoring_unavailable")
	now := clock.Now().UTC()
	untilMonth := time.Date(now.Year(), now.Month()+1, 1, 0, 0, 0, 0, time.UTC).Sub(clock.Now())
	if wait := retryAfter(t, r); time.Duration(wait)*time.Second < untilMonth-time.Minute || time.Duration(wait)*time.Second > untilMonth+time.Minute {
		t.Fatalf("Retry-After %d s, want about %v", wait, untilMonth)
	}
	if api.calls.Load() != 0 {
		t.Fatal("the model was called over the budget")
	}
}

// Остановка сервера ждёт идущую оценку: Drain не возвращается, пока модель отвечает; новые оценки — 503 с
// Retry-After; идущая записывается и доходит до человека.
func TestEssayDrainWaitsForTheRunningEvaluation(t *testing.T) {
	t.Parallel()
	api := newFakeClaude(t)
	e, clock := newEssayEnv(t, api.config("claude-sonnet-5-5"))
	token, userID := e.devSignIn(t, "essay-drain", "")
	id := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	other := e.startEssay(t, token, map[string]any{"topicId": "experts", "timed": true})["id"].(string)
	e.writeEssay(t, token, id, essayText(300), clock.Now())
	e.writeEssay(t, token, other, essayText(300), clock.Now())

	api.hold.Store(true)
	done := make(chan resp, 1)
	go func() { done <- e.essayCall(t, token, "POST", "/api/essays/"+id+"/evaluate", map[string]any{}) }()
	waitUntil(t, func() bool { return api.calls.Load() >= 1 })
	short, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
	defer cancel()
	if err := e.app.Drain(short); err == nil {
		t.Fatal("Drain returned while an evaluation was running")
	}
	r := e.essayCall(t, token, "POST", "/api/essays/"+other+"/evaluate", map[string]any{})
	wantError(t, r, http.StatusServiceUnavailable, "essay_scoring_unavailable")
	retryAfter(t, r)

	drained := make(chan error, 1)
	go func() { drained <- e.app.Drain(t.Context()) }()
	close(api.release)
	if r := <-done; r.status != http.StatusOK {
		t.Fatalf("the running evaluation: %d %s", r.status, r.raw)
	}
	if err := <-drained; err != nil {
		t.Fatal(err)
	}
	if got := lastEvaluation(t, e, userID); got.status != "done" {
		t.Fatalf("the running evaluation is %+v after Drain", got)
	}
}

// Уборщик закрывает оценку, брошенную остановкой процесса: неудача без цены (человек не виноват), текст стёрт; идущую
// моложе срока не трогает.
func TestEssayAbandonedEvaluationIsClosed(t *testing.T) {
	t.Parallel()
	e, clock := newEssayEnv(t, fakeScorer)
	token, userID := e.devSignIn(t, "essay-abandoned", "")
	id := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	e.writeEssay(t, token, id, essayText(300), clock.Now())
	ctx := t.Context()
	ttl := service.DefaultEssayLimits().PendingTTL
	insert := `INSERT INTO essay_evaluations (essay_id, user_id, kind, status, model, prompt_version, locale, essay_body, created_at)
		VALUES ($1, $2, 'score', 'pending', 'claude-sonnet-5-5', 'v', 'ru', 'the text', $3) RETURNING id`
	var abandoned, running string
	if err := e.pool.QueryRow(ctx, insert, id, userID, time.Now().Add(-ttl-time.Minute)).Scan(&abandoned); err != nil {
		t.Fatal(err)
	}
	if err := e.pool.QueryRow(ctx, insert, id, userID, time.Now()).Scan(&running); err != nil {
		t.Fatal(err)
	}
	n, err := db.New(e.pool).FailAbandonedEssayEvaluations(ctx, time.Now().Add(-ttl))
	if err != nil || n != 1 {
		t.Fatalf("closed %d, %v; want 1", n, err)
	}
	for _, c := range []struct {
		id, status, body string
	}{{abandoned, "failed", ""}, {running, "pending", "the text"}} {
		var status, body string
		var cost int64
		if err := e.pool.QueryRow(ctx, "SELECT status, essay_body, cost_micros FROM essay_evaluations WHERE id = $1", c.id).Scan(&status, &body, &cost); err != nil {
			t.Fatal(err)
		}
		if status != c.status || body != c.body || cost != 0 {
			t.Fatalf("evaluation %s: %s %q %d, want %s %q 0", c.id, status, body, cost, c.status, c.body)
		}
	}
}

// Место модели берётся после резерва и только под записанную оценку: все места заняты — проверки человека (вторая
// вкладка того же эссе) отвечают сразу, а записанная оценка, не дождавшаяся места, закрывается неудачей без цены
// и 503 с Retry-After, лимит цел.
func TestEssayModelSlotIsTakenAfterTheReservation(t *testing.T) {
	t.Parallel()
	api := newFakeClaude(t)
	e, clock := newEssayEnv(t, api.config("claude-sonnet-5-5"), essayLimits(func(l *service.EssayLimits) {
		l.Slots, l.SlotWait = 1, 300*time.Millisecond
	}))
	busy, _ := e.devSignIn(t, "essay-slot-busy", "")
	waiting, waitingID := e.devSignIn(t, "essay-slot-wait", "")
	busyEssay := e.startEssay(t, busy, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	waitingEssay := e.startEssay(t, waiting, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	e.writeEssay(t, busy, busyEssay, essayText(300), clock.Now())
	e.writeEssay(t, waiting, waitingEssay, essayText(300), clock.Now())

	api.hold.Store(true)
	done := make(chan resp, 1)
	go func() { done <- e.essayCall(t, busy, "POST", "/api/essays/"+busyEssay+"/evaluate", map[string]any{}) }()
	waitUntil(t, func() bool { return api.calls.Load() >= 1 })
	// Вторая вкладка того же эссе: отказ человеку — до места модели, а не 503 по сроку ожидания места.
	wantError(t, e.essayCall(t, busy, "POST", "/api/essays/"+busyEssay+"/evaluate", map[string]any{}), http.StatusConflict, "essay_evaluation_pending")

	r := e.essayCall(t, waiting, "POST", "/api/essays/"+waitingEssay+"/evaluate", map[string]any{})
	wantError(t, r, http.StatusServiceUnavailable, "essay_scoring_unavailable")
	retryAfter(t, r)
	if got := lastEvaluation(t, e, waitingID); got.status != "failed" || got.cost != 0 || !strings.Contains(got.errText, "slots") {
		t.Fatalf("the evaluation without a slot is %+v, want an unpaid failure", got)
	}
	if r := e.essayCall(t, waiting, "GET", "/api/essays", nil); quotaUsed(t, r) != 0 {
		t.Fatalf("no slot spent the limit: %s", r.raw)
	}
	close(api.release)
	if r := <-done; r.status != http.StatusOK {
		t.Fatalf("busy: %d %s", r.status, r.raw)
	}
}

// Модель не ответила за срок вызова: провайдер мог выполнить вызов и выставить его к оплате, а токенов не знаем —
// неудача записана с худшей ценой оценки (потолок трат не недосчитывает), человеку 503, лимит цел.
func TestEssayCallPastTheDeadlineReservesTheWorstPrice(t *testing.T) {
	t.Parallel()
	api := newFakeClaude(t)
	api.hold.Store(true)
	t.Cleanup(func() { close(api.release) })
	e, clock := newEssayEnv(t, api.config("claude-sonnet-5-5"), essayLimits(func(l *service.EssayLimits) {
		l.CallTimeout = 300 * time.Millisecond
	}))
	token, userID := e.devSignIn(t, "essay-slow", "")
	id := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	e.writeEssay(t, token, id, essayText(300), clock.Now())
	wantError(t, e.essayCall(t, token, "POST", "/api/essays/"+id+"/evaluate", map[string]any{}), http.StatusServiceUnavailable, "essay_scoring_unavailable")
	var reserve int64
	if err := e.pool.QueryRow(t.Context(), `SELECT reserve_micros FROM essay_evaluations WHERE user_id = $1`, userID).Scan(&reserve); err != nil || reserve == 0 {
		t.Fatalf("reserve %d: %v", reserve, err)
	}
	if got := lastEvaluation(t, e, userID); got.status != "failed" || got.cost != reserve || got.body != "" {
		t.Fatalf("the evaluation past the deadline is %+v, want failed at the worst price %d", got, reserve)
	}
	// Срок провайдера — не вина человека: в его предел неудач не идёт (внешнее ревью).
	if userFault(t, e, userID) {
		t.Fatal("a provider timeout is counted against the learner")
	}
	if r := e.essayCall(t, token, "GET", "/api/essays", nil); quotaUsed(t, r) != 0 {
		t.Fatalf("a timeout spent the limit: %s", r.raw)
	}
}

// panicScorer — подмена, у которой паникует один вызов модели: балл, советы или правка абзаца.
type panicScorer struct {
	essay.Fake
	in string
}

func (p panicScorer) Score(ctx context.Context, t essay.Task, body string) (essay.ScoreResult, essay.Usage, error) {
	if p.in == "score" {
		panic("score exploded")
	}
	return p.Fake.Score(ctx, t, body)
}

func (p panicScorer) Tips(ctx context.Context, t essay.Task, body, locale string) ([]essay.Tip, essay.Usage, error) {
	if p.in == "tips" {
		panic("tips exploded")
	}
	return p.Fake.Tips(ctx, t, body, locale)
}

func (p panicScorer) Rewrite(ctx context.Context, t essay.Task, tip *essay.Tip, before, after, locale string) (essay.RewriteAnswer, essay.Usage, error) {
	if p.in == "rewrite" {
		panic("rewrite exploded")
	}
	return p.Fake.Rewrite(ctx, t, tip, before, after, locale)
}

// Паника в вызове модели — неудача этой оценки (502, без текста и без лимита), а не падение сервера: балл и советы
// идут в своих горутинах (errgroup), и паника оттуда тоже доходит до recover оценки.
func TestEssayModelPanicIsAFailure(t *testing.T) {
	t.Parallel()
	for _, in := range []string{"score", "tips", "rewrite"} {
		t.Run(in, func(t *testing.T) {
			t.Parallel()
			e, clock := newEssayEnv(t, fakeScorer, withScorer(panicScorer{ModelName: "claude-sonnet-5-5", in: in}))
			token, userID := e.devSignIn(t, "essay-panic-"+in, "")
			id := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
			e.writeEssay(t, token, id, essayText(300), clock.Now())
			r := e.essayCall(t, token, "POST", "/api/essays/"+id+"/evaluate", map[string]any{})
			used := 0
			if in == "rewrite" {
				if r.status != http.StatusOK {
					t.Fatalf("evaluate: %d %s", r.status, r.raw)
				}
				used = 1
				clock.advance(time.Minute)
				r = e.essayCall(t, token, "POST", "/api/essays/"+id+"/rewrites", map[string]any{"paragraph": 2, "text": "In Oslo, closing the center cut traffic deaths to zero in 2019."})
			}
			wantError(t, r, http.StatusBadGateway, "essay_scoring_failed")
			got := lastEvaluation(t, e, userID)
			if got.status != "failed" || got.body != "" || !strings.Contains(got.errText, in+" exploded") {
				t.Fatalf("the evaluation is %+v, want a failure that names the panic", got)
			}
			if r := e.essayCall(t, token, "GET", "/api/essays", nil); r.status != http.StatusOK || quotaUsed(t, r) != used {
				t.Fatalf("after the panic: %d %s", r.status, r.raw)
			}
		})
	}
}

// Одновременных оценок у человека — не больше PendingPerUser: оценка второго эссе, пока идёт первая, — 409
// essay_evaluations_busy до модели, без записи и без лимита.
func TestEssayPendingPerUser(t *testing.T) {
	t.Parallel()
	api := newFakeClaude(t)
	e, clock := newEssayEnv(t, api.config("claude-sonnet-5-5"), essayLimits(func(l *service.EssayLimits) {
		l.PendingPerUser = 1
	}))
	token, userID := e.devSignIn(t, "essay-pending-per-user", "")
	first := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	second := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	e.writeEssay(t, token, first, essayText(300), clock.Now())
	e.writeEssay(t, token, second, essayText(310), clock.Now())

	api.hold.Store(true)
	done := make(chan resp, 1)
	go func() { done <- e.essayCall(t, token, "POST", "/api/essays/"+first+"/evaluate", map[string]any{}) }()
	waitUntil(t, func() bool { return api.calls.Load() >= 1 })
	r := e.essayCall(t, token, "POST", "/api/essays/"+second+"/evaluate", map[string]any{})
	// Свой код (#80): у этого эссе оценки нет, ждать нечего — человеку «уже оцениваются два эссе», а не «оценка идёт».
	wantError(t, r, http.StatusConflict, "essay_evaluations_busy")
	var n int
	if err := e.pool.QueryRow(t.Context(), `SELECT count(*) FROM essay_evaluations WHERE user_id = $1`, userID).Scan(&n); err != nil || n != 1 {
		t.Fatalf("evaluations: %d, %v; want only the running one", n, err)
	}
	close(api.release)
	if r := <-done; r.status != http.StatusOK || quotaUsed(t, r) != 1 {
		t.Fatalf("first: %d %s", r.status, r.raw)
	}
	if r := e.essayCall(t, token, "POST", "/api/essays/"+second+"/evaluate", map[string]any{}); r.status != http.StatusOK {
		t.Fatalf("second after the first: %d %s", r.status, r.raw)
	}
}
