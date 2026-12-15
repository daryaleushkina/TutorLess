package cspreport

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"golang.org/x/time/rate"

	"github.com/daryaleushkina/greprepapp/server/internal/httpx"
)

const legacyBody = `{"csp-report":{"document-uri":"https://tutorless.app/tg/training?tgWebAppData=secret#x",
"referrer":"","violated-directive":"style-src-attr","effective-directive":"style-src-attr",
"original-policy":"default-src 'self'","disposition":"report","blocked-uri":"inline","line-number":12,
"column-number":7,"source-file":"https://tutorless.app/assets/app-AbCd1234.js?v=1","status-code":200,
"script-sample":"secret text of a person"}}`

const reportingBody = `[
{"type":"deprecation","url":"https://tutorless.app/","body":{"id":"x"}},
{"type":"csp-violation","age":3,"url":"https://tutorless.app/","user_agent":"UA","body":{
"documentURL":"https://tutorless.app/training?token=abc","blockedURL":"https://evil.example/x.js?k=v",
"effectiveDirective":"script-src-elem","originalPolicy":"default-src 'self'","sourceFile":"",
"sample":"alert(document.cookie)","disposition":"enforce","statusCode":200,"lineNumber":0,"columnNumber":0}}]`

func TestParse(t *testing.T) {
	cases := []struct {
		name, contentType, body string
		want                    []Violation
	}{
		{
			name: "report-uri: адреса без query и фрагмента, образца кода нет", contentType: "application/csp-report", body: legacyBody,
			want: []Violation{{
				Directive: "style-src-attr", Blocked: "inline", Page: "/tg/training",
				Source: "https://tutorless.app/assets/app-AbCd1234.js", Line: 12, Column: 7, Disposition: "report",
			}},
		},
		{
			name: "Reporting API: только csp-violation", contentType: "application/reports+json; charset=utf-8", body: reportingBody,
			want: []Violation{{
				Directive: "script-src-elem", Blocked: "https://evil.example/x.js", Page: "/training", Disposition: "enforce",
			}},
		},
		{
			name: "старый браузер: только violated-directive", contentType: "application/csp-report",
			body: `{"csp-report":{"document-uri":"https://tutorless.app/","violated-directive":"img-src 'self'","blocked-uri":"data"}}`,
			want: []Violation{{Directive: "img-src", Blocked: "data", Page: "/"}},
		},
		{
			name: "data:, blob: и расширения — только схема; чужой текст вместо слова — other", contentType: "application/reports+json",
			body: `[{"type":"csp-violation","body":{"effectiveDirective":"img-src; drop table","blockedURL":"data:image/png;base64,AAAA",
"sourceFile":"chrome-extension://abc/inject.js","disposition":"<b>report</b>","lineNumber":-3}}]`,
			want: []Violation{{Directive: "other", Blocked: "data", Source: "chrome-extension", Disposition: "other"}},
		},
		{name: "пустой пакет", contentType: "application/reports+json", body: `[]`, want: nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := Parse(tc.contentType, []byte(tc.body))
			if err != nil {
				t.Fatalf("Parse: %v", err)
			}
			if len(got) != len(tc.want) {
				t.Fatalf("got %+v, want %+v", got, tc.want)
			}
			for i := range got {
				if got[i] != tc.want[i] {
					t.Errorf("violation %d: got %+v, want %+v", i, got[i], tc.want[i])
				}
			}
		})
	}
}

func TestParseRejects(t *testing.T) {
	cases := []struct {
		name, contentType, body string
		want                    error
	}{
		{"тип JSON — не отчёт", "application/json", legacyBody, errMediaType},
		{"тип не разобрать", "application/", legacyBody, errMediaType},
		{"не JSON", "application/csp-report", `csp`, errReport},
		{"JSON без csp-report", "application/csp-report", `{"report":{}}`, errReport},
		{"Reporting API — не массив", "application/reports+json", `{"type":"csp-violation"}`, errReport},
		{"Reporting API — null", "application/reports+json", `null`, errReport},
		{"report-uri без нарушения", "application/csp-report", `{"csp-report":{}}`, errReport},
		{"report-uri — null", "application/csp-report", `{"csp-report":null}`, errReport},
		{"csp-violation без директивы", "application/reports+json", `[{"type":"csp-violation"}]`, errReport},
		{"элемент пакета — null", "application/reports+json", `[null]`, errReport},
		{"элемент пакета без типа", "application/reports+json", `[{}]`, errReport},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := Parse(tc.contentType, []byte(tc.body)); !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
		})
	}
}

// Неполное нарушение в пакете пропускается, остальные — нет; пакет только чужих типов — пустой, но не ошибка.
func TestParseSkipsIncompleteReports(t *testing.T) {
	got, err := Parse("application/reports+json", []byte(`[{"type":"csp-violation","body":{}},
{"type":"csp-violation","body":{"effectiveDirective":"img-src","blockedURL":"data"}}]`))
	if err != nil || len(got) != 1 || got[0].Directive != "img-src" {
		t.Fatalf("got %+v, %v", got, err)
	}
	if got, err := Parse("application/reports+json", []byte(`[{"type":"deprecation","body":{"id":"x"}}]`)); err != nil || len(got) != 0 {
		t.Fatalf("other report types: %+v, %v", got, err)
	}
	if got, err := Parse("application/reports+json", []byte(`[{},{"type":"deprecation","body":{"id":"x"}}]`)); err != nil || len(got) != 0 {
		t.Fatalf("untyped among other report types: %+v, %v", got, err)
	}
	// Элемент без типа среди настоящих отчётов — пропускается, как неполный.
	if got, err := Parse("application/reports+json", []byte(`[{},{"type":"csp-violation","body":{"effectiveDirective":"img-src"}}]`)); err != nil || len(got) != 1 {
		t.Fatalf("untyped among complete: %+v, %v", got, err)
	}
}

func TestParseBatchCap(t *testing.T) {
	one := `{"type":"csp-violation","body":{"effectiveDirective":"img-src","blockedURL":"data"}}`
	batch := "[" + strings.TrimSuffix(strings.Repeat(one+",", maxReports+5), ",") + "]"
	got, err := Parse("application/reports+json", []byte(batch))
	if err != nil || len(got) != maxReports {
		t.Fatalf("got %d violations (%v), want %d", len(got), err, maxReports)
	}
}

// post — запрос к приёмнику с адреса клиента (за Caddy — X-Forwarded-For с локального адреса, httpx.ClientIP).
func post(h http.Handler, contentType, body, client string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, Path, strings.NewReader(body))
	req.Header.Set("Content-Type", contentType)
	req.RemoteAddr = "127.0.0.1:5000"
	req.Header.Set("X-Forwarded-For", client)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func logged(t *testing.T, buf *bytes.Buffer) []map[string]any {
	t.Helper()
	var out []map[string]any
	for line := range strings.Lines(buf.String()) {
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("log line %q: %v", line, err)
		}
		out = append(out, entry)
	}
	return out
}

func TestHandler(t *testing.T) {
	var buf bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buf, nil))
	h := Handler(log, httpx.NewLimiter(time.Hour, 100), rate.NewLimiter(rate.Inf, 0))

	if rec := post(h, "application/csp-report", legacyBody, "203.0.113.7"); rec.Code != http.StatusNoContent {
		t.Fatalf("report-uri: %d %s", rec.Code, rec.Body)
	}
	entries := logged(t, &buf)
	if len(entries) != 1 {
		t.Fatalf("log: %v", entries)
	}
	want := map[string]any{
		"msg": "csp violation", "level": "WARN", "directive": "style-src-attr", "blocked": "inline", "page": "/tg/training",
		"source": "https://tutorless.app/assets/app-AbCd1234.js", "line": float64(12), "column": float64(7), "disposition": "report",
	}
	for k, v := range want {
		if entries[0][k] != v {
			t.Errorf("log %s = %v, want %v", k, entries[0][k], v)
		}
	}
	if strings.Contains(buf.String(), "secret") || strings.Contains(buf.String(), "tgWebAppData") {
		t.Errorf("log carries the page query or the code sample: %s", buf.String())
	}

	for _, tc := range []struct {
		name, contentType, body string
		code                    int
	}{
		{"чужой тип", "text/plain", legacyBody, http.StatusUnsupportedMediaType},
		{"не отчёт", "application/csp-report", "{", http.StatusBadRequest},
		{"тело больше предела", "application/csp-report", `{"csp-report":{"x":"` + strings.Repeat("a", maxBody) + `"}}`, http.StatusRequestEntityTooLarge},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if rec := post(h, tc.contentType, tc.body, "203.0.113.8"); rec.Code != tc.code {
				t.Fatalf("got %d %s, want %d", rec.Code, rec.Body, tc.code)
			}
		})
	}
}

// Сверх квоты адреса и общего потолка — тот же 204, но в журнал строк не больше квоты; о лишних — одна строка.
func TestHandlerCaps(t *testing.T) {
	one := `{"type":"csp-violation","body":{"effectiveDirective":"img-src","blockedURL":"data"}}`
	batch := "[" + strings.TrimSuffix(strings.Repeat(one+",", 5), ",") + "]"

	t.Run("квота адреса", func(t *testing.T) {
		var buf bytes.Buffer
		h := Handler(slog.New(slog.NewJSONHandler(&buf, nil)), httpx.NewLimiter(time.Hour, 3), rate.NewLimiter(rate.Inf, 0))
		for range 2 {
			if rec := post(h, "application/reports+json", batch, "198.51.100.1"); rec.Code != http.StatusNoContent {
				t.Fatalf("got %d", rec.Code)
			}
		}
		if rec := post(h, "application/reports+json", batch, "198.51.100.2"); rec.Code != http.StatusNoContent {
			t.Fatalf("got %d", rec.Code)
		}
		var violations, dropped int
		for _, e := range logged(t, &buf) {
			switch e["msg"] {
			case "csp violation":
				violations++
			case "csp reports over the cap: not logged":
				dropped++
			}
		}
		// Первый адрес — 3 из 10, второй — 3 из 5: у каждого своя квота.
		if violations != 6 || dropped != 1 {
			t.Fatalf("violations %d, dropped notes %d; log:\n%s", violations, dropped, buf.String())
		}
	})

	// Как у остальных открытых путей (httpx.ClientKey): адреса одной сети IPv6 /64 — один клиент с одной квотой.
	t.Run("одна сеть IPv6 /64 — одна квота", func(t *testing.T) {
		var buf bytes.Buffer
		h := Handler(slog.New(slog.NewJSONHandler(&buf, nil)), httpx.NewLimiter(time.Hour, 3), rate.NewLimiter(rate.Inf, 0))
		post(h, "application/reports+json", batch, "2001:db8:1:2::1")
		post(h, "application/reports+json", batch, "2001:db8:1:2::ffff")
		post(h, "application/reports+json", batch, "2001:db8:1:3::1")
		var violations int
		for _, e := range logged(t, &buf) {
			if e["msg"] == "csp violation" {
				violations++
			}
		}
		if violations != 6 {
			t.Fatalf("violations %d, want 3 per /64; log:\n%s", violations, buf.String())
		}
	})

	t.Run("общий потолок", func(t *testing.T) {
		var buf bytes.Buffer
		h := Handler(slog.New(slog.NewJSONHandler(&buf, nil)), httpx.NewLimiter(time.Hour, 100), rate.NewLimiter(rate.Every(time.Hour), 2))
		post(h, "application/reports+json", batch, "198.51.100.3")
		post(h, "application/reports+json", batch, "198.51.100.4")
		var violations int
		for _, e := range logged(t, &buf) {
			if e["msg"] == "csp violation" {
				violations++
			}
		}
		if violations != 2 {
			t.Fatalf("violations %d, want 2; log:\n%s", violations, buf.String())
		}
	})
}

func TestRoute(t *testing.T) {
	reports := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTeapot) })
	h := Route(reports, next)
	for _, tc := range []struct {
		method, path string
		code         int
	}{
		{http.MethodPost, Path, http.StatusNoContent},
		{http.MethodGet, Path, http.StatusTeapot},
		{http.MethodPost, Path + "/x", http.StatusTeapot},
		{http.MethodPost, "/api/client-errors", http.StatusTeapot},
	} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, nil))
		if rec.Code != tc.code {
			t.Errorf("%s %s: got %d, want %d", tc.method, tc.path, rec.Code, tc.code)
		}
	}
}
