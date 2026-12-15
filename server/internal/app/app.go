// Package app собирает сервер из частей: обработчики, сгенерированный роутер и обвязка HTTP. Тот же
// сборщик используют и бой, и интеграционные тесты — тесты проверяют ровно то, что работает в бою.
package app

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/time/rate"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/auth"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/cspreport"
	"github.com/daryaleushkina/greprepapp/server/internal/httpx"
	"github.com/daryaleushkina/greprepapp/server/internal/service"
)

// maxBody — предел тела запроса. Договор меряет строки в символах, а тело — байты: самое длинное поле — текст эссе,
// 20 000 символов (maxLength), в UTF-8 до 4 байт на символ — до 80 000 байт, плюс JSON вокруг. 128 КиБ пропускают
// любое тело, верное по договору, и держат память сервера под пределом; больше — 413 payload_too_large.
const maxBody = 128 << 10

// App — весь HTTP-сервер API и остановка его фоновой работы (идущих оценок эссе).
type App struct {
	handler http.Handler
	svc     *service.Service
}

func (a *App) ServeHTTP(w http.ResponseWriter, r *http.Request) { a.handler.ServeHTTP(w, r) }

// Drain — остановка: новые оценки эссе получают 503, идущие дорабатывают до срока ctx (service.Drain).
func (a *App) Drain(ctx context.Context) error {
	if err := a.svc.Drain(ctx); err != nil {
		return fmt.Errorf("drain: %w", err)
	}
	return nil
}

// Handler — весь HTTP-сервер API (тесты и места, которым остановка не нужна).
func Handler(cfg config.Config, pool *pgxpool.Pool, oidc *auth.OIDC, log *slog.Logger, now func() time.Time, opts ...service.Option) (http.Handler, error) {
	return New(cfg, pool, oidc, log, now, opts...)
}

// New — сервер API. opts — подмены зависимостей сервиса в тестах (service.Option).
func New(cfg config.Config, pool *pgxpool.Pool, oidc *auth.OIDC, log *slog.Logger, now func() time.Time, opts ...service.Option) (*App, error) {
	// Один журнал на обработчики и обвязку: id запроса в каждую его запись дописывает сам журнал.
	log = httpx.Logger(log)
	svc := service.New(cfg, pool, oidc, log, now, opts...)
	srv, err := api.NewServer(svc, svc,
		api.WithErrorHandler(svc.ErrorHandler),
		// Квоты на аккаунт — после проверки входа, по operationId (service/ratelimit.go).
		api.WithMiddleware(svc.RateLimit, svc.Fingerprint),
		api.WithNotFound(func(w http.ResponseWriter, r *http.Request) {
			httpx.WriteError(w, r, apperr.NotFound, "not found")
		}),
		api.WithMethodNotAllowed(func(w http.ResponseWriter, r *http.Request, allowed string) {
			w.Header().Set("Allow", allowed)
			httpx.WriteError(w, r, apperr.MethodNotAllowed, "method not allowed")
		}),
	)
	if err != nil {
		return nil, fmt.Errorf("build api server: %w", err)
	}
	// Вход и ошибки клиентов открыты без входа — их ограничиваем по частоте с одного адреса. Квоты раздельные:
	// падающий экран, который шлёт отчёты, не запирает вход себе и соседям по адресу (NAT оператора, Wi-Fi вуза).
	// Выход (signOut, signOutOtherSessions) — уже с сессией, под квотой аккаунта, квоту входа он не тратит.
	signIn := httpx.NewLimiter(signInEvery, signInBurst)
	reports := httpx.NewLimiter(clientErrorsEvery, clientErrorsBurst)
	var h http.Handler = srv
	h = httpx.CrossOrigin(h)
	h = signIn.Limit(operations(srv, signInOperations), h)
	h = reports.Limit(operations(srv, map[string]bool{api.ReportClientErrorOperation: true}), h)
	h = httpx.MaxBody(maxBody, h)
	// Отчёты CSP браузеров — мимо договора и проверки межсайтовых запросов (cspreport.Route), но с журналом запросов,
	// заголовками безопасности и квотами.
	h = cspreport.Route(cspreport.Handler(log, httpx.NewLimiter(cspReportsEvery, cspReportsBurst),
		rate.NewLimiter(rate.Every(time.Hour/cspReportsPerHour), cspReportsBurst)), h)
	// Внутри SecureHeaders: свой Cache-Control успешного ответа ложится поверх общего no-store.
	h = browserCache(srv, h)
	h = httpx.SecureHeaders(h)
	h = httpx.Recover(log, h)
	h = httpx.Log(log, h)
	// Снаружи всех обёрток: продление срока доходит до самого соединения.
	h = essayWrites(srv, h)
	return &App{handler: h, svc: svc}, nil
}

// Сроки соединений HTTP-сервера API — одни для боя (greprep serve) и стенда e2e (cmd/e2estack): поломку продления срока
// записи оценки эссе (EssayWriteTimeout) тогда видит и e2e. Сервер стоит за Caddy.
const (
	readHeaderTimeout = 5 * time.Second
	readTimeout       = 15 * time.Second
	// WriteTimeout — общий срок записи ответа; операции оценки эссе продлевают его до EssayWriteTimeout (essayWrites).
	WriteTimeout = 30 * time.Second
	// IdleTimeout дольше keepalive Caddy (2 мин): иначе Go закрывал бы соединение ровно тогда, когда Caddy берёт его под
	// новый запрос, и POST получал бы 502.
	idleTimeout = 5 * time.Minute
)

// NewHTTPServer — HTTP-сервер API со сроками соединений.
func NewHTTPServer(addr string, h http.Handler) *http.Server {
	return &http.Server{
		Addr: addr, Handler: h,
		ReadHeaderTimeout: readHeaderTimeout, ReadTimeout: readTimeout, WriteTimeout: WriteTimeout, IdleTimeout: idleTimeout,
	}
}

// EssayWriteTimeout — срок записи ответа оценки эссе: самый долгий её запрос (service.EssayRequestBudget) с запасом на
// отправку. Он дольше общего срока записи сервера (WriteTimeout), иначе соединение закрылось бы
// посреди оценки; выводится из бюджета сервиса, а не задаётся отдельно (ревью s2b п. 1).
var EssayWriteTimeout = service.EssayRequestBudget() + 5*time.Second

// Квоты открытых путей с одного адреса: вход — 30 в минуту, подряд 10; отчёты об ошибках — 20 в минуту, подряд 20;
// нарушения CSP — строка журнала раз в 30 с, подряд 20 (страница при загрузке шлёт несколько), а всех вместе — не
// больше 600 строк в час: журнал не забьёт ни один адрес, ни тысячи.
const (
	signInEvery       = time.Minute / 30
	signInBurst       = 10
	clientErrorsEvery = time.Minute / 20
	clientErrorsBurst = 20
	cspReportsEvery   = 30 * time.Second
	cspReportsBurst   = 20
	cspReportsPerHour = 600
)

// Наборы операций для обёрток — по имени операции договора, а не по строке пути: переименованный путь или новый вход
// обёртку не потеряет, а опечатку в имени поймает компилятор.
var (
	// essayOperations — ждут модель: им — долгий срок записи ответа.
	essayOperations = map[string]bool{
		api.EvaluateEssayOperation: true, api.RewriteEssayParagraphOperation: true, api.EvaluateMockEssayOperation: true,
	}
	// signInOperations — вход без сессии: под квотой входа с одного адреса.
	signInOperations = map[string]bool{
		api.SignInForDevelopmentOperation: true, api.SignInWithAuthorizationCodeOperation: true,
		api.SignInWithIdTokenOperation: true, api.SignInWithTelegramMiniAppOperation: true,
	}
)

// operations — запрос к одной из операций набора (роутер ogen, как у самого API).
func operations(srv *api.Server, set map[string]bool) func(*http.Request) bool {
	return func(r *http.Request) bool {
		route, ok := srv.FindRoute(r.Method, r.URL.Path)
		return ok && set[route.Name()]
	}
}

// essayWrites продлевает срок записи ответа для операций оценки эссе.
func essayWrites(srv *api.Server, next http.Handler) http.Handler {
	isEssay := operations(srv, essayOperations)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isEssay(r) {
			// Не у всех ResponseWriter есть срок (тестовый рекордер): тогда продлевать нечего.
			_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(EssayWriteTimeout))
		}
		next.ServeHTTP(w, r)
	})
}
