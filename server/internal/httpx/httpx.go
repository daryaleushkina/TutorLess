// Package httpx — обвязка HTTP вокруг сгенерированного сервера: id запроса, журнал (одна строка на
// запрос), перехват паники, заголовки безопасности, предел размера тела, защита от подделки запросов
// с чужих сайтов и ограничение частоты.
package httpx

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net"
	"net/http"
	"net/netip"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"

	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
)

// RequestIDHeader — заголовок с id запроса в каждом ответе; тот же id — в журнале и в теле ошибки.
const RequestIDHeader = "X-Request-Id"

// Info — что известно о запросе по ходу обработки; журнал пишет это одной строкой в конце.
type Info struct {
	ID string
	// Client — ключ адреса клиента для квот (IPv4 или сеть IPv6 /64, limitKey).
	Client string

	mu     sync.Mutex
	userID string
}

// SetUser — кто вошёл (ставит проверка сессии); id пользователя попадает в строку журнала.
func (i *Info) SetUser(id string) {
	i.mu.Lock()
	i.userID = id
	i.mu.Unlock()
}

func (i *Info) user() string {
	i.mu.Lock()
	defer i.mu.Unlock()
	return i.userID
}

type infoKey struct{}

// FromContext — сведения о текущем запросе. Вне запроса — пустые, не nil.
func FromContext(ctx context.Context) *Info {
	if i, ok := ctx.Value(infoKey{}).(*Info); ok {
		return i
	}
	return &Info{}
}

// WithInfo кладёт сведения о запросе в контекст (для тестов обработчиков без HTTP).
func WithInfo(ctx context.Context, i *Info) context.Context {
	return context.WithValue(ctx, infoKey{}, i)
}

func newRequestID() string {
	b := make([]byte, 12)
	_, _ = rand.Read(b) // crypto/rand.Read не возвращает ошибку с Go 1.24
	return hex.EncodeToString(b)
}

// recorder запоминает статус и размер ответа для журнала. Unwrap нужен http.ResponseController
// (сброс буфера, сроки записи) — без него обёртка их прячет.
type recorder struct {
	http.ResponseWriter
	status int
	bytes  int
}

func (r *recorder) WriteHeader(code int) {
	if r.status == 0 {
		r.status = code
	}
	r.ResponseWriter.WriteHeader(code)
}

func (r *recorder) Write(b []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	n, err := r.ResponseWriter.Write(b)
	r.bytes += n
	if err != nil {
		return n, fmt.Errorf("write response: %w", err)
	}
	return n, nil
}

func (r *recorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

// Log — id запроса и одна строка журнала на запрос: метод, путь без строки запроса (в ней могут быть
// личные данные), статус, размер, длительность, пользователь. Токены, куки и initData не пишутся никогда.
// id в строку дописывает журнал (Logger) — тот же, что в остальных записях запроса.
func Log(logger *slog.Logger, next http.Handler) http.Handler {
	logger = Logger(logger)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		info := &Info{ID: newRequestID(), Client: ClientKey(r)}
		w.Header().Set(RequestIDHeader, info.ID)
		rec := &recorder{ResponseWriter: w}
		ctx := WithInfo(r.Context(), info)
		next.ServeHTTP(rec, r.WithContext(ctx))
		status := rec.status
		if status == 0 {
			status = http.StatusOK
		}
		level := slog.LevelInfo
		if status >= http.StatusInternalServerError {
			level = slog.LevelError
		}
		logger.LogAttrs(ctx, level, "request",
			slog.String("method", r.Method),
			slog.String("path", r.URL.Path),
			slog.Int("status", status),
			slog.Int("bytes", rec.bytes),
			slog.Duration("duration", time.Since(start)),
		)
	})
}

// Recover превращает панику в ответ 500 и строку журнала со стеком, а не в оборванное соединение.
func Recover(logger *slog.Logger, next http.Handler) http.Handler {
	logger = Logger(logger)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func(ctx context.Context) {
			if v := recover(); v != nil {
				// ErrAbortHandler — штатный обрыв ответа: net/http ждёт эту панику и сам её гасит.
				if err, ok := v.(error); ok && errors.Is(err, http.ErrAbortHandler) {
					panic(v)
				}
				logger.LogAttrs(ctx, slog.LevelError, "panic",
					slog.Any("panic", v),
					slog.String("stack", string(debug.Stack())),
				)
				WriteError(w, r, apperr.Internal, "internal error")
			}
		}(r.Context())
		next.ServeHTTP(w, r)
	})
}

// SecureHeaders — заголовки, которые нужны любому ответу API: не угадывать тип, не кэшировать
// личное, не встраивать в чужие страницы.
func SecureHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Cache-Control", "no-store")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		next.ServeHTTP(w, r)
	})
}

// MaxBody — предел тела запроса: больше в наш API ничего не шлёт, а без предела одно тело занимает
// память сервера.
func MaxBody(limit int64, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Длина известна заранее — отказ сразу, тело не читается; без длины (chunked) предел ловит MaxBytesReader,
		// а его ошибку разбора сервис отдаёт тем же 413.
		if r.ContentLength > limit {
			WriteError(w, r, apperr.PayloadTooLarge, "request body too large")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, limit)
		next.ServeHTTP(w, r)
	})
}

// CrossOrigin отклоняет изменяющие запросы с чужих сайтов (Sec-Fetch-Site, иначе Origin) — защита
// от подделки запросов для куки сайта (OWASP CSRF Cheat Sheet называет этот способ допустимым).
// Приложения и мини-апп ходят с заголовком Authorization, без Origin, — их это не задевает.
func CrossOrigin(next http.Handler) http.Handler {
	p := http.NewCrossOriginProtection()
	p.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		WriteError(w, r, apperr.Forbidden, "cross-origin request")
	}))
	return p.Handler(next)
}

// Limiter — ограничение частоты по адресу клиента для дорогих и открытых путей (вход, ошибки клиентов).
// Ключ — адрес IPv4 или сеть IPv6 /64: провайдер выдаёт клиенту целую /64, и по адресу /128 квоту обходили
// бы сменой адреса. Память ограничена: при переполнении вытесняются клиенты с полной квотой (они ничем не
// отличаются от новых), а если таких нет — случайная десятая часть. Обнулять всю таблицу нельзя: тогда
// любой, кто наберёт много адресов, снимал бы ограничение со всех.
type Limiter struct {
	rate  rate.Limit
	burst int

	mu      sync.Mutex
	clients map[string]*rate.Limiter
}

const maxLimiterClients = 10_000

// NewLimiter — один запрос раз в every на ключ, подряд — до burst. Интервалом, а не «в минуту»: «10 в час» пишется
// time.Hour/10, а не 10.0/60, как у rate.Every (ревью s1 качество п. 13).
func NewLimiter(every time.Duration, burst int) *Limiter {
	return &Limiter{rate: rate.Every(every), burst: burst, clients: map[string]*rate.Limiter{}}
}

// Allow — есть ли у ключа (человек, адрес) запрос в квоте; нет — через сколько появится (для Retry-After).
func (l *Limiter) Allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	lim, ok := l.clients[key]
	if !ok {
		if len(l.clients) >= maxLimiterClients {
			l.evict()
		}
		lim = rate.NewLimiter(l.rate, l.burst)
		l.clients[key] = lim
	}
	now := time.Now()
	res := lim.ReserveN(now, 1)
	if delay := res.DelayFrom(now); delay > 0 {
		// Запрос отклонён — жетон не тратится, иначе отказы отодвигали бы квоту всё дальше.
		res.CancelAt(now)
		return false, delay
	}
	return true, 0
}

// evict — место под новых клиентов (под замком).
func (l *Limiter) evict() {
	for k, lim := range l.clients {
		if lim.Tokens() >= float64(l.burst) {
			delete(l.clients, k)
		}
	}
	for k := range l.clients {
		if len(l.clients) < maxLimiterClients*9/10 {
			break
		}
		delete(l.clients, k) // порядок обхода map случаен
	}
}

// RetryAfter — заголовок Retry-After в целых секундах, не меньше одной (RFC 9110 §10.2.3).
func RetryAfter(w http.ResponseWriter, wait time.Duration) {
	w.Header().Set("Retry-After", strconv.Itoa(max(1, int(math.Ceil(wait.Seconds())))))
}

// Limit применяет ограничение к запросам, которые выбирает applies (у API — по имени операции договора, app.go).
func (l *Limiter) Limit(applies func(*http.Request) bool, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if applies(r) {
			if ok, wait := l.Allow(ClientKey(r)); !ok {
				RetryAfter(w, wait)
				WriteError(w, r, apperr.TooManyRequests, "rate limit")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// ClientKey — ключ клиента для квот: адрес IPv4 как есть, IPv6 — его сеть /64 (общий для открытых путей и отчётов CSP).
func ClientKey(r *http.Request) string {
	return limitKey(ClientIP(r))
}

// limitKey — адрес IPv4 как есть, IPv6 — его сеть /64.
func limitKey(ip string) string {
	addr, err := netip.ParseAddr(ip)
	if err != nil {
		return ip
	}
	addr = addr.Unmap()
	if addr.Is4() {
		return addr.String()
	}
	prefix, err := addr.Prefix(64)
	if err != nil {
		return ip
	}
	return prefix.String()
}

// ClientIP — адрес клиента. Сервер слушает только 127.0.0.1 за Caddy, и Caddy (без trusted_proxies)
// заменяет X-Forwarded-For адресом клиента, поэтому верим заголовку, только когда запрос пришёл с
// локального адреса.
func ClientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	// Тот же разбор адреса (netip), что у limitKey.
	if addr, err := netip.ParseAddr(host); err == nil && addr.IsLoopback() {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			parts := strings.Split(xff, ",")
			if last := strings.TrimSpace(parts[len(parts)-1]); validAddr(last) {
				return last
			}
		}
	}
	return host
}

// validAddr — строка — адрес IPv4 или IPv6.
func validAddr(s string) bool {
	_, err := netip.ParseAddr(s)
	return err == nil
}
