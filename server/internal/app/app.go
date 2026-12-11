// Package app собирает сервер из частей: обработчики, сгенерированный роутер и обвязка HTTP. Тот же
// сборщик используют и бой, и интеграционные тесты — тесты проверяют ровно то, что работает в бою.
package app

import (
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/auth"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/httpx"
	"github.com/daryaleushkina/greprepapp/server/internal/service"
)

// maxBody — предел тела запроса. Договор меряет строки в символах, а тело — байты: самое длинное поле — текст эссе,
// 20 000 символов (maxLength), в UTF-8 до 4 байт на символ — до 80 000 байт, плюс JSON вокруг. 128 КиБ пропускают
// любое тело, верное по договору, и держат память сервера под пределом; больше — 413 payload_too_large.
const maxBody = 128 << 10

// Handler — весь HTTP-сервер API.
func Handler(cfg config.Config, pool *pgxpool.Pool, oidc *auth.OIDC, log *slog.Logger, now func() time.Time) (http.Handler, error) {
	// Один журнал на обработчики и обвязку: id запроса в каждую его запись дописывает сам журнал.
	log = httpx.Logger(log)
	svc := service.New(cfg, pool, oidc, log, now)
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
	signIn := httpx.NewLimiter(30, 10)
	reports := httpx.NewLimiter(20, 20)
	var h http.Handler = srv
	h = httpx.CrossOrigin(h)
	h = signIn.Limit([]string{"/api/auth/"}, h)
	h = reports.Limit([]string{"/api/client-errors"}, h)
	h = httpx.MaxBody(maxBody, h)
	h = httpx.SecureHeaders(h)
	h = httpx.Recover(log, h)
	h = httpx.Log(log, h)
	// Снаружи всех обёрток: продление срока доходит до самого соединения.
	h = essayWrites(h)
	return h, nil
}

// essayWriteTimeout — оценка эссе ждёт модель (service.essayCallTimeout, 75 с) дольше общего срока записи
// сервера (WriteTimeout 30 с в cmd/greprep): без продления соединение закрылось бы посреди оценки.
const essayWriteTimeout = 100 * time.Second

// essayWrites продлевает срок записи ответа для путей оценки эссе.
func essayWrites(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && isEssayEvaluation(r.URL.Path) {
			// Не у всех ResponseWriter есть срок (тестовый рекордер): тогда продлевать нечего.
			_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(essayWriteTimeout))
		}
		next.ServeHTTP(w, r)
	})
}

func isEssayEvaluation(path string) bool {
	switch {
	case strings.HasPrefix(path, "/api/essays/"):
		return strings.HasSuffix(path, "/evaluate") || strings.HasSuffix(path, "/rewrites")
	case strings.HasPrefix(path, "/api/mocks/attempts/"):
		return strings.HasSuffix(path, "/essay/evaluate")
	}
	return false
}
