package httpx

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"golang.org/x/time/rate"
)

func TestRecoverWritesContractError(t *testing.T) {
	t.Parallel()
	var logs strings.Builder
	log := slog.New(slog.NewJSONHandler(&logs, nil))
	h := Log(log, Recover(log, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("boom") })))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/x", nil))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d", rec.Code)
	}
	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	id := rec.Header().Get(RequestIDHeader)
	if body["code"] != "internal" || body["requestId"] == "" || body["requestId"] != id {
		t.Fatalf("body = %v, header id = %q", body, id)
	}
	if strings.Contains(rec.Body.String(), "boom") {
		t.Fatal("panic value leaked to the client")
	}
	// И паника, и строка запроса — с id ответа: по нему ошибку клиента находят в журнале.
	lines := logLines(t, logs.String())
	if len(lines) != 2 || lines[0]["msg"] != "panic" || lines[1]["msg"] != "request" {
		t.Fatalf("log = %s", logs.String())
	}
	for _, line := range lines {
		if line["request_id"] != id {
			t.Fatalf("log line %v, want request_id %q", line, id)
		}
	}
}

func TestRecoverRepanicsAbortHandler(t *testing.T) {
	t.Parallel()
	h := Recover(slog.New(slog.DiscardHandler), http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) }))
	defer func() {
		err, ok := recover().(error)
		if !ok || !errors.Is(err, http.ErrAbortHandler) {
			t.Fatalf("recovered %v, want http.ErrAbortHandler re-panicked", err)
		}
	}()
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
}

func TestLogLine(t *testing.T) {
	t.Parallel()
	var buf strings.Builder
	log := slog.New(slog.NewJSONHandler(&buf, nil))
	h := Log(log, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		FromContext(r.Context()).SetUser("user-1")
		w.WriteHeader(http.StatusTeapot)
		_, _ = io.WriteString(w, "hi")
	}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/me?token=secret", nil))
	var line map[string]any
	if err := json.Unmarshal([]byte(buf.String()), &line); err != nil {
		t.Fatalf("log line is not JSON: %v\n%s", err, buf.String())
	}
	id := rec.Header().Get(RequestIDHeader)
	if line["status"] != float64(418) || line["bytes"] != float64(2) || line["user_id"] != "user-1" || line["path"] != "/api/me" || id == "" || line["request_id"] != id {
		t.Fatalf("log line = %v, header id = %q", line, id)
	}
	if strings.Contains(buf.String(), "secret") {
		t.Fatal("query string leaked into the log")
	}
}

func TestRecorderUnwrapKeepsFlush(t *testing.T) {
	t.Parallel()
	h := Log(slog.New(slog.DiscardHandler), http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if err := http.NewResponseController(w).Flush(); err != nil {
			t.Errorf("flush through the log wrapper: %v", err)
		}
	}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if !rec.Flushed {
		t.Fatal("not flushed")
	}
}

func TestClientIP(t *testing.T) {
	t.Parallel()
	cases := []struct {
		remote, xff, want string
	}{
		{"203.0.113.5:1234", "", "203.0.113.5"},
		// Подделанный заголовок напрямую, мимо Caddy, — не верим.
		{"203.0.113.5:1234", "1.2.3.4", "203.0.113.5"},
		// Через Caddy на 127.0.0.1 — берём последний адрес.
		{"127.0.0.1:5000", "10.0.0.1, 198.51.100.7", "198.51.100.7"},
		{"[::1]:5000", "198.51.100.7", "198.51.100.7"},
		{"127.0.0.1:5000", "garbage", "127.0.0.1"},
		{"no-port", "", "no-port"},
	}
	for _, c := range cases {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.RemoteAddr = c.remote
		if c.xff != "" {
			r.Header.Set("X-Forwarded-For", c.xff)
		}
		if got := ClientIP(r); got != c.want {
			t.Errorf("ClientIP(%q, %q) = %q, want %q", c.remote, c.xff, got, c.want)
		}
	}
}

func TestLimiterIsBounded(t *testing.T) {
	t.Parallel()
	l := NewLimiter(time.Second, 1)
	for i := range maxLimiterClients + 5 {
		l.Allow(string(rune(i)))
	}
	if n := len(l.clients); n > maxLimiterClients {
		t.Fatalf("limiter grew to %d entries", n)
	}
	if ok, _ := l.Allow("fresh"); !ok {
		t.Fatal("fresh client denied")
	}
	if ok, wait := l.Allow("fresh"); ok || wait <= 0 {
		t.Fatal("burst 1: first request allowed, second limited")
	}
}

func TestFromContextOutsideRequest(t *testing.T) {
	t.Parallel()
	if FromContext(t.Context()) == nil {
		t.Fatal("FromContext must not return nil")
	}
}

func TestLimitKey(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"203.0.113.7":          "203.0.113.7",
		"::ffff:203.0.113.7":   "203.0.113.7",
		"2001:db8:1:2::1":      "2001:db8:1:2::/64",
		"2001:db8:1:2:ffff::9": "2001:db8:1:2::/64",
		"2001:db8:1:3::1":      "2001:db8:1:3::/64",
		"not-an-ip":            "not-an-ip",
	}
	for in, want := range cases {
		if got := limitKey(in); got != want {
			t.Errorf("limitKey(%q) = %q, want %q", in, got, want)
		}
	}
}

// Переполнение таблицы не снимает ограничение с тех, кто его исчерпал: вытесняются клиенты с полной квотой.
func TestLimiterOverflowKeepsSpentQuota(t *testing.T) {
	t.Parallel()
	l := NewLimiter(time.Minute, 2)
	l.Allow("spender")
	l.Allow("spender")
	for i := range maxLimiterClients {
		l.clients[fmt.Sprint("idle-", i)] = rate.NewLimiter(l.rate, l.burst)
	}
	l.Allow("newcomer")
	if ok, _ := l.Allow("spender"); ok {
		t.Fatal("overflow reset the quota of a client that had spent it")
	}
	if len(l.clients) > maxLimiterClients {
		t.Fatalf("limiter keeps %d clients, want at most %d", len(l.clients), maxLimiterClients)
	}
}

// Limit делит квоту по сети IPv6 /64, а не по адресу: провайдер выдаёт клиенту целую /64, и сменой адреса квоту
// обходили бы. Другая /64 — своя квота; IPv4 — по адресу.
func TestLimitSharesQuotaWithinIPv6Prefix(t *testing.T) {
	t.Parallel()
	l := NewLimiter(time.Minute, 2)
	h := l.Limit(func(*http.Request) bool { return true }, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	from := func(addr string) int {
		r := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/auth/dev", nil)
		r.RemoteAddr = net.JoinHostPort(addr, "443")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	for i, addr := range []string{"2001:db8:1:2::1", "2001:db8:1:2::2"} {
		if code := from(addr); code != http.StatusNoContent {
			t.Fatalf("request %d within the burst: %d", i, code)
		}
	}
	if code := from("2001:db8:1:2::ffff"); code != http.StatusTooManyRequests {
		t.Fatalf("third address of one /64: %d, want 429", code)
	}
	if code := from("2001:db8:1:3::1"); code != http.StatusNoContent {
		t.Fatalf("another /64 shares the quota: %d", code)
	}
	if code := from("192.0.2.1"); code != http.StatusNoContent {
		t.Fatalf("IPv4 address: %d", code)
	}
}
