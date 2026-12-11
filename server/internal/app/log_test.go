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
)

// Запись обработчика (отказ из NewError) и строка запроса несут id ответа, хотя вызовы его не передают:
// журнал с id ставит сам Handler. Отказ во входе базы не требует — пул не нужен.
func TestHandlerLogsRequestID(t *testing.T) {
	t.Parallel()
	var logs strings.Builder
	cfg := config.Config{Env: config.EnvTest}
	h, err := Handler(cfg, nil, auth.NewOIDC(nil, cfg.Telegram, cfg.Apple, cfg.Google), slog.New(slog.NewJSONHandler(&logs, nil)), time.Now)
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/me", nil))
	id := rec.Header().Get("X-Request-Id")
	if rec.Code != http.StatusUnauthorized || id == "" {
		t.Fatalf("status %d, request id %q", rec.Code, id)
	}
	var msgs []any
	for line := range strings.Lines(logs.String()) {
		var m map[string]any
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			t.Fatalf("log line is not JSON: %v\n%s", err, line)
		}
		// Ровно один request_id: JSON с двумя одинаковыми ключами разобрался бы в один, и повтор прошёл бы незамеченным.
		if m["request_id"] != id || strings.Count(line, `"request_id"`) != 1 {
			t.Fatalf("log line %s, want one request_id %q", line, id)
		}
		msgs = append(msgs, m["msg"])
	}
	if len(msgs) != 2 || msgs[0] != "client error" || msgs[1] != "request" {
		t.Fatalf("log = %s", logs.String())
	}
}
