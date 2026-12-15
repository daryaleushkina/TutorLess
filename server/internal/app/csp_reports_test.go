package app

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/auth"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/cspreport"
)

// Отчёт CSP проходит всю обвязку сервера, кроме договора и проверки межсайтовых запросов: браузеры шлют его с разными
// Origin и Sec-Fetch-Site, а пути нет в api/openapi.yaml. Журнал — с id запроса, ответ — с заголовками безопасности.
func TestCSPReportThroughTheServer(t *testing.T) {
	t.Parallel()
	var logs strings.Builder
	cfg := config.Config{Env: config.EnvTest}
	h, err := Handler(cfg, nil, auth.NewOIDC(nil, auth.ProvidersFrom(cfg)), slog.New(slog.NewJSONHandler(&logs, nil)), time.Now)
	if err != nil {
		t.Fatal(err)
	}
	body := `{"csp-report":{"document-uri":"https://tutorless.app/training","effective-directive":"img-src","blocked-uri":"data"}}`
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, cspreport.Path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/csp-report")
	req.Header.Set("Origin", "https://elsewhere.example")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent || rec.Header().Get("X-Content-Type-Options") != "nosniff" || rec.Header().Get("X-Request-Id") == "" {
		t.Fatalf("status %d, headers %v", rec.Code, rec.Header())
	}
	var violation map[string]any
	for line := range strings.Lines(logs.String()) {
		var m map[string]any
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			t.Fatalf("log line is not JSON: %v\n%s", err, line)
		}
		if m["msg"] == "csp violation" {
			violation = m
		}
	}
	if violation == nil || violation["directive"] != "img-src" || violation["page"] != "/training" ||
		violation["request_id"] != rec.Header().Get("X-Request-Id") {
		t.Fatalf("log = %s", logs.String())
	}

	// Другой метод — не приёмник: договор такого пути не знает.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, cspreport.Path, nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("GET %s: %d", cspreport.Path, rec.Code)
	}
}
