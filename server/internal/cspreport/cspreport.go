// Package cspreport — приёмник отчётов браузеров о нарушениях CSP (POST /api/csp-reports; политика — apps/web/src/csp.ts,
// заголовки — deploy/server/Caddyfile). Отчёты шлёт сам браузер по протоколу W3C, а не наши клиенты, поэтому пути нет
// в договоре API (api/openapi.yaml): операция там дала бы клиентам Swift, Kotlin и веба ненужный код.
//
// Отчёт ложится строкой в журнал сервера (journalctl), а не в базу: пока политика только сообщает (Report-Only), их
// смотрят глазами перед включением. В журнал идут директива, адрес заблокированного и страницы без query и
// фрагмента, файл и строка — без образца кода (sample): в нём бывает текст человека.
package cspreport

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"time"

	"golang.org/x/time/rate"

	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/httpx"
	"github.com/daryaleushkina/greprepapp/server/internal/truncate"
)

// Path — адрес приёмника (его же называет политика: report-uri и Reporting-Endpoints).
const Path = "/api/csp-reports"

const (
	// Отчёт report-uri — около 1 КБ (в нём вся политика); пакет Reporting API — несколько таких.
	maxBody = 64 << 10
	// В одном пакете Reporting API — не больше стольких отчётов; остальные отбрасываются.
	maxReports = 20
	maxURL     = 300
	maxKeyword = 40
)

// Violation — одно нарушение, уже без того, что не нужно журналу.
type Violation struct {
	Directive   string
	Blocked     string
	Page        string
	Source      string
	Line        int
	Column      int
	Disposition string
}

// Формат report-uri (Content-Type: application/csp-report). Поля, которых здесь нет, браузеры добавляют со временем —
// лишние не ошибка: отказ терял бы отчёты новых браузеров.
type legacyReport struct {
	Report *struct {
		DocumentURI        string `json:"document-uri"`
		BlockedURI         string `json:"blocked-uri"`
		EffectiveDirective string `json:"effective-directive"`
		ViolatedDirective  string `json:"violated-directive"`
		SourceFile         string `json:"source-file"`
		LineNumber         int    `json:"line-number"`
		ColumnNumber       int    `json:"column-number"`
		Disposition        string `json:"disposition"`
	} `json:"csp-report"`
}

// Формат Reporting API (Content-Type: application/reports+json): пакет отчётов разных типов.
type reportingReport struct {
	Type string `json:"type"`
	Body struct {
		DocumentURL        string `json:"documentURL"`
		BlockedURL         string `json:"blockedURL"`
		EffectiveDirective string `json:"effectiveDirective"`
		SourceFile         string `json:"sourceFile"`
		LineNumber         int    `json:"lineNumber"`
		ColumnNumber       int    `json:"columnNumber"`
		Disposition        string `json:"disposition"`
	} `json:"body"`
}

var (
	errMediaType = errors.New("not a CSP report media type")
	errReport    = errors.New("not a CSP report")
)

// Parse — нарушения из тела отчёта по его типу. Чужие типы пакета Reporting API (deprecation и другие) пропускаются.
func Parse(contentType string, body []byte) ([]Violation, error) {
	mediaType, _, err := mime.ParseMediaType(contentType)
	if err != nil {
		return nil, errMediaType
	}
	switch mediaType {
	case "application/csp-report":
		var r legacyReport
		if err := json.Unmarshal(body, &r); err != nil || r.Report == nil {
			return nil, errReport
		}
		directive := r.Report.EffectiveDirective
		if directive == "" {
			// Старые браузеры называют только violated-directive: «script-src 'self'» — директива и её значение.
			directive, _, _ = strings.Cut(r.Report.ViolatedDirective, " ")
		}
		v := clean(Violation{
			Directive: directive, Blocked: r.Report.BlockedURI, Page: r.Report.DocumentURI, Source: r.Report.SourceFile,
			Line: r.Report.LineNumber, Column: r.Report.ColumnNumber, Disposition: r.Report.Disposition,
		})
		// Без директивы это не нарушение — строке журнала нечего сказать, а квоту она бы съела.
		if v.Directive == "" {
			return nil, errReport
		}
		return []Violation{v}, nil
	case "application/reports+json":
		var batch []reportingReport
		// null json.Unmarshal принимает за пустой срез — но это не пакет отчётов.
		if err := json.Unmarshal(body, &batch); err != nil || batch == nil {
			return nil, errReport
		}
		var out []Violation
		incomplete, others := 0, 0
		for _, r := range batch {
			// Элемент без типа (null, {}) — не отчёт: считается неполным, а не отчётом другого вида.
			if r.Type == "" {
				incomplete++
				continue
			}
			if r.Type != "csp-violation" {
				others++
				continue
			}
			if len(out) == maxReports {
				continue
			}
			v := clean(Violation{
				Directive: r.Body.EffectiveDirective, Blocked: r.Body.BlockedURL, Page: r.Body.DocumentURL,
				Source: r.Body.SourceFile, Line: r.Body.LineNumber, Column: r.Body.ColumnNumber, Disposition: r.Body.Disposition,
			})
			if v.Directive == "" {
				incomplete++
				continue
			}
			out = append(out, v)
		}
		// Только неполные элементы — не отчёт; среди полных или отчётов другого вида неполное просто пропускается.
		if len(out) == 0 && others == 0 && incomplete > 0 {
			return nil, errReport
		}
		return out, nil
	default:
		return nil, errMediaType
	}
}

func clean(v Violation) Violation {
	return Violation{
		Directive:   keyword(v.Directive),
		Blocked:     location(v.Blocked),
		Page:        pagePath(v.Page),
		Source:      location(v.Source),
		Line:        max(0, v.Line),
		Column:      max(0, v.Column),
		Disposition: keyword(v.Disposition),
	}
}

// location — адрес без query и фрагмента (в них бывают метки и токены); у data:, blob: и расширений — только схема;
// слово вместо адреса (inline, eval, wasm-eval) — как есть.
func location(raw string) string {
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" {
		return keyword(raw)
	}
	switch u.Scheme {
	case "http", "https", "ws", "wss":
		return truncate.Runes(u.Scheme+"://"+u.Host+u.EscapedPath(), maxURL)
	default:
		return keyword(u.Scheme)
	}
}

// pagePath — у страницы только путь: адрес сайта и так известен.
func pagePath(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return truncate.Runes(u.EscapedPath(), maxURL)
}

// keyword — короткое слово из латиницы, цифр и дефиса; иное — «other»: в журнал не попадает чужой текст.
func keyword(raw string) string {
	if raw == "" {
		return ""
	}
	if len(raw) > maxKeyword {
		return "other"
	}
	for _, c := range raw {
		if (c < 'a' || c > 'z') && (c < 'A' || c > 'Z') && (c < '0' || c > '9') && c != '-' {
			return "other"
		}
	}
	return strings.ToLower(raw)
}

// Handler — приёмник: 204 на отчёт, в том числе сверх квоты (браузер отчёт не повторяет, а отказ ему ни к чему); 415 —
// не тот тип тела, 400 — не отчёт, 413 — тело больше предела. perAddress — квота одного адреса, total — общий потолок
// журнала: даже с тысяч адресов строк не больше него.
func Handler(log *slog.Logger, perAddress *httpx.Limiter, total *rate.Limiter) http.Handler {
	// О лишних отчётах — не чаще раза в минуту.
	dropped := &rate.Sometimes{Interval: time.Minute}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBody))
		var tooLarge *http.MaxBytesError
		switch {
		case errors.As(err, &tooLarge):
			httpx.WriteError(w, r, apperr.PayloadTooLarge, "request body too large")
			return
		case err != nil:
			httpx.WriteError(w, r, apperr.BadRequest, "unreadable body")
			return
		}
		violations, err := Parse(r.Header.Get("Content-Type"), bytes.TrimSpace(body))
		switch {
		case errors.Is(err, errMediaType):
			httpx.WriteError(w, r, apperr.UnsupportedMediaType, "expected application/csp-report or application/reports+json")
			return
		case err != nil:
			httpx.WriteError(w, r, apperr.BadRequest, "not a CSP report")
			return
		}
		for _, v := range violations {
			if ok, _ := perAddress.Allow(httpx.ClientKey(r)); !ok || !total.Allow() {
				dropped.Do(func() { log.WarnContext(r.Context(), "csp reports over the cap: not logged") })
				break
			}
			log.LogAttrs(r.Context(), slog.LevelWarn, "csp violation",
				slog.String("directive", v.Directive), slog.String("blocked", v.Blocked), slog.String("page", v.Page),
				slog.String("source", v.Source), slog.Int("line", v.Line), slog.Int("column", v.Column),
				slog.String("disposition", v.Disposition))
		}
		w.WriteHeader(http.StatusNoContent)
	})
}

// Route — приёмник на своём пути (POST), остальное — next. Снаружи проверки межсайтовых запросов: отчёт ничего не
// меняет, а заголовки Origin и Sec-Fetch-Site у отправки отчётов разные у разных браузеров.
func Route(reports, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == Path {
			reports.ServeHTTP(w, r)
			return
		}
		next.ServeHTTP(w, r)
	})
}
