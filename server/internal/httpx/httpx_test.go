package httpx

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRecoverWritesContractError(t *testing.T) {
	t.Parallel()
	log := slog.New(slog.DiscardHandler)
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
	if body["code"] != "internal" || body["requestId"] == "" || body["requestId"] != rec.Header().Get(RequestIDHeader) {
		t.Fatalf("body = %v, header id = %q", body, rec.Header().Get(RequestIDHeader))
	}
	if strings.Contains(rec.Body.String(), "boom") {
		t.Fatal("panic value leaked to the client")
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
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/api/me?token=secret", nil))
	var line map[string]any
	if err := json.Unmarshal([]byte(buf.String()), &line); err != nil {
		t.Fatalf("log line is not JSON: %v\n%s", err, buf.String())
	}
	if line["status"] != float64(418) || line["bytes"] != float64(2) || line["user_id"] != "user-1" || line["path"] != "/api/me" || line["request_id"] == "" {
		t.Fatalf("log line = %v", line)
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
	l := NewLimiter(60, 1)
	for i := range maxLimiterClients + 5 {
		l.allow(string(rune(i)))
	}
	if n := len(l.clients); n > maxLimiterClients {
		t.Fatalf("limiter grew to %d entries", n)
	}
	if !l.allow("fresh") || l.allow("fresh") {
		t.Fatal("burst 1: first request allowed, second limited")
	}
}

func TestFromContextOutsideRequest(t *testing.T) {
	t.Parallel()
	if FromContext(t.Context()) == nil {
		t.Fatal("FromContext must not return nil")
	}
}

func TestSignedInHintFollowsSessionCookie(t *testing.T) {
	cases := map[string]struct {
		set  []string
		body bool
		want string
	}{
		"sign-in":           {set: []string{"__Host-session=tok; Path=/; Max-Age=60; HttpOnly; Secure; SameSite=Strict"}, want: "__Host-signed-in=1; Path=/; Max-Age=60; HttpOnly; Secure; SameSite=Lax"},
		"sign-out":          {set: []string{"__Host-session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict"}, want: "__Host-signed-in=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax"},
		"body without code": {set: []string{"__Host-session=tok; Path=/; Max-Age=60"}, body: true, want: "__Host-signed-in=1; Path=/; Max-Age=60; HttpOnly; Secure; SameSite=Lax"},
		"other cookie":      {set: []string{"other=1; Path=/"}},
		"broken line":       {set: []string{"=; nonsense"}},
		"no cookies":        {},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			h := SignedInHint("__Host-session", "__Host-signed-in", http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				for _, line := range tc.set {
					w.Header().Add("Set-Cookie", line)
				}
				if tc.body {
					_, _ = w.Write([]byte("{}"))
					_, _ = w.Write([]byte("{}"))
					return
				}
				w.WriteHeader(http.StatusNoContent)
			}))
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/auth/dev", nil))
			got := rec.Header().Values("Set-Cookie")
			if tc.want == "" {
				if len(got) != len(tc.set) {
					t.Fatalf("no hint expected: %q", got)
				}
				return
			}
			if len(got) != len(tc.set)+1 || got[len(got)-1] != tc.want {
				t.Fatalf("Set-Cookie %q, want hint %q", got, tc.want)
			}
		})
	}
}

func TestSignedInHintKeepsFlushAndWriteErrors(t *testing.T) {
	h := SignedInHint("s", "h", http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if err := http.NewResponseController(w).Flush(); err != nil {
			t.Errorf("flush through the hint writer: %v", err)
		}
		if _, err := w.Write([]byte("x")); err == nil || !strings.Contains(err.Error(), "write response") {
			t.Errorf("write error must be wrapped: %v", err)
		}
	}))
	h.ServeHTTP(failingWriter{httptest.NewRecorder()}, httptest.NewRequest(http.MethodGet, "/", nil))
}

type failingWriter struct{ *httptest.ResponseRecorder }

func (failingWriter) Write([]byte) (int, error) { return 0, errors.New("broken pipe") }
