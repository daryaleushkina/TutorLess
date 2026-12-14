package app

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/auth"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// Сбой базы при проверке сессии — не конец сессии: 503, а не 401, иначе сайт выкидывает человека на вход.
func TestSessionLookupWhenDatabaseIsDown(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	token, _ := e.devSignIn(t, "masha", "")
	e.pool.Close()
	wantError(t, e.do(t, call{method: "GET", path: "/api/me", bearer: token}), http.StatusServiceUnavailable, "unavailable")
}

// Продление срока — работа «по возможности»: его сбой не валит запрос с живой сессией.
func TestSessionTouchFailureKeepsRequest(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	token, _ := e.devSignIn(t, "masha", "")
	ctx := t.Context()
	for _, q := range []string{
		"UPDATE sessions SET last_seen_at = now() - interval '2 hours'",
		`CREATE FUNCTION fail_touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'touch failed'; END $$`,
		"CREATE TRIGGER fail_touch BEFORE UPDATE ON sessions FOR EACH ROW EXECUTE FUNCTION fail_touch()",
	} {
		if _, err := e.pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	if r := e.do(t, call{method: "GET", path: "/api/me", bearer: token}); r.status != http.StatusOK {
		t.Fatalf("me with failing touch: %d %s", r.status, r.raw)
	}
}

// Bearer (мини-апп, приложения) главнее куки сайта: кука другого аккаунта не подменяет человека, а
// протухшая или чужая кука не ломает действующий Bearer. Без Bearer протухшая кука — по-прежнему 401.
func TestBearerWinsOverCookie(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	tokenA, idA := e.devSignIn(t, "masha", "")
	tokenB, _ := e.devSignIn(t, "petya", "")
	stale := strings.Repeat("C", 43)

	for name, cookie := range map[string]string{"cookie of another account": tokenB, "stale cookie": stale, "malformed cookie": "abc"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			r := e.do(t, call{method: "GET", path: "/api/me", bearer: tokenA, header: map[string]string{"Cookie": "__Host-session=" + cookie}})
			if r.status != http.StatusOK || r.body["id"] != idA {
				t.Fatalf("me = %d %s, want account A %s", r.status, r.raw, idA)
			}
		})
	}
	t.Run("stale cookie alone", func(t *testing.T) {
		t.Parallel()
		wantError(t, e.do(t, call{method: "GET", path: "/api/me", header: map[string]string{"Cookie": "__Host-session=" + stale}}), http.StatusUnauthorized, "unauthorized")
	})
	t.Run("stale bearer and live cookie", func(t *testing.T) {
		t.Parallel()
		r := e.do(t, call{method: "GET", path: "/api/me", bearer: stale, header: map[string]string{"Cookie": "__Host-session=" + tokenA}})
		if r.status != http.StatusOK || r.body["id"] != idA {
			t.Fatalf("me = %d %s, want account A from the cookie", r.status, r.raw)
		}
	})
}

// Тело не JSON — ошибка ввода (415 unsupported_media_type, RFC 9110 §15.5.16), а не поломка сервера.
func TestUnsupportedContentType(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	r := e.do(t, call{method: "POST", path: "/api/auth/dev", rawBody: `{"name":"x","transport":"bearer"}`, header: map[string]string{"Content-Type": "text/plain"}})
	wantError(t, r, http.StatusUnsupportedMediaType, "unsupported_media_type")
}

func idleLeft(t *testing.T, e *env, token string) time.Duration {
	t.Helper()
	var left time.Duration
	err := e.pool.QueryRow(t.Context(),
		"SELECT extract(epoch FROM idle_expires_at - now())::bigint * interval '1 second' FROM sessions WHERE token_hash = sha256(convert_to($1, 'UTF8'))", token).Scan(&left)
	if err != nil {
		t.Fatal(err)
	}
	return left
}

// Сессия мини-аппа живёт только в памяти webview: после закрытия её никто не предъявит. Поэтому простой у неё —
// неделя (свёрнутый мини-апп), а не 30 дней сайта, и продление его не растягивает.
func TestTelegramSessionIdle(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	const week = 7 * 24 * time.Hour
	data := signedInitData(t, `{"id":42,"first_name":"Маша"}`, time.Now().Add(-time.Minute))
	r := e.do(t, call{method: "POST", path: "/api/auth/telegram-mini-app", body: map[string]any{"initData": data}})
	token, _ := r.body["token"].(string)
	if r.status != http.StatusOK || token == "" {
		t.Fatalf("mini-app sign-in: %d %s", r.status, r.raw)
	}
	if left := idleLeft(t, e, token); left < week-time.Minute || left > week+time.Minute {
		t.Fatalf("telegram session idle = %v, want a week", left)
	}
	if _, err := e.pool.Exec(t.Context(), "UPDATE sessions SET last_seen_at = now() - interval '2 hours', idle_expires_at = now() + interval '1 day'"); err != nil {
		t.Fatal(err)
	}
	if r := e.do(t, call{method: "GET", path: "/api/me", bearer: token}); r.status != http.StatusOK {
		t.Fatalf("me: %d", r.status)
	}
	if left := idleLeft(t, e, token); left < week-time.Minute || left > week+time.Minute {
		t.Fatalf("touched telegram session idle = %v, want a week", left)
	}
	// Сайт и приложения — прежние 30 дней.
	dev, _ := e.devSignIn(t, "masha", "")
	if left := idleLeft(t, e, dev); left < 29*24*time.Hour {
		t.Fatalf("app session idle = %v, want 30 days", left)
	}
}

// Срок сессии, продление и создание — одними часами сервиса, а не now() базы: тест с подменёнными часами видит,
// как сессия живёт простоем, продлевается работой и протухает (ревью s1 качество п. 3).
func TestSessionLivesByServiceClock(t *testing.T) {
	t.Parallel()
	clock := &mockClock{now: time.Now().UTC().Add(-90 * 24 * time.Hour).Truncate(time.Second)}
	e := newEnvWithClock(t, nil, clock.Now)
	token, _ := e.devSignIn(t, "clock-session", "")
	me := func() int { return e.do(t, call{method: "GET", path: "/api/me", bearer: token}).status }
	// Девяносто дней назад по настоящим часам, но для сервиса — сейчас: сессия жива.
	if got := me(); got != http.StatusOK {
		t.Fatalf("fresh session: %d", got)
	}
	// Простой 29 дней из 30 — жива, и работа продлевает её на новые 30 дней от часов сервиса.
	clock.advance(29 * 24 * time.Hour)
	if got := me(); got != http.StatusOK {
		t.Fatalf("after 29 idle days: %d", got)
	}
	var idle time.Time
	if err := e.pool.QueryRow(t.Context(), "SELECT idle_expires_at FROM sessions WHERE token_hash = $1", auth.HashSessionToken(token)).Scan(&idle); err != nil {
		t.Fatal(err)
	}
	if want := clock.Now().Add(30 * 24 * time.Hour); !idle.Equal(want) {
		t.Fatalf("touched idle expiry = %v, want %v", idle, want)
	}
	// Ещё 31 день простоя — протухла.
	clock.advance(31 * 24 * time.Hour)
	if got := me(); got != http.StatusUnauthorized {
		t.Fatalf("after 31 idle days: %d, want 401", got)
	}
}

// Короткий срок простоя (меньше часа) продлевается работой, а не истекает посреди неё.
func TestShortSessionIdleIsExtended(t *testing.T) {
	t.Parallel()
	e := newEnv(t, func(c *config.Config) { c.SessionIdle = 30 * time.Minute })
	token, _ := e.devSignIn(t, "masha", "")
	if _, err := e.pool.Exec(t.Context(), "UPDATE sessions SET last_seen_at = now() - interval '20 minutes', idle_expires_at = now() + interval '10 minutes'"); err != nil {
		t.Fatal(err)
	}
	if r := e.do(t, call{method: "GET", path: "/api/me", bearer: token}); r.status != http.StatusOK {
		t.Fatalf("me: %d", r.status)
	}
	if left := idleLeft(t, e, token); left < 25*time.Minute {
		t.Fatalf("idle = %v after activity, want about 30m", left)
	}
}

// «Выйти на других устройствах» гасит остальные сессии аккаунта; текущая и чужие аккаунты живут.
func TestSignOutOtherSessions(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	current, _ := e.devSignIn(t, "masha", "")
	other, _ := e.devSignIn(t, "masha", "")
	stranger, _ := e.devSignIn(t, "petya", "")

	wantError(t, e.do(t, call{method: "POST", path: "/api/auth/logout-others"}), http.StatusUnauthorized, "unauthorized")
	if r := e.do(t, call{method: "POST", path: "/api/auth/logout-others", bearer: current}); r.status != http.StatusNoContent {
		t.Fatalf("logout-others: %d %s", r.status, r.raw)
	}
	wantError(t, e.do(t, call{method: "GET", path: "/api/me", bearer: other}), http.StatusUnauthorized, "unauthorized")
	for name, token := range map[string]string{"current": current, "another account": stranger} {
		if r := e.do(t, call{method: "GET", path: "/api/me", bearer: token}); r.status != http.StatusOK {
			t.Fatalf("%s session after logout-others: %d", name, r.status)
		}
	}
}

// Отчёты об ошибках клиента не тратят квоту входа: падающий экран не запирает вход соседям по адресу.
func TestClientErrorsDoNotSpendSignInBudget(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	limited := false
	for range 60 {
		if r := e.do(t, call{method: "POST", path: "/api/client-errors", body: clientError("boom", "")}); r.status == http.StatusTooManyRequests {
			limited = true
			break
		}
	}
	if !limited {
		t.Fatal("client errors are not rate limited")
	}
	if r := e.do(t, call{method: "POST", path: "/api/auth/dev", body: map[string]any{"name": "masha", "transport": "bearer"}}); r.status != http.StatusOK {
		t.Fatalf("sign-in after a burst of client errors: %d %s", r.status, r.raw)
	}
}

// IPv6: у одного клиента обычно целая /64, поэтому квота — на /64, а не на каждый адрес.
func TestRateLimitIPv6Prefix(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	for i := range 30 {
		xff := fmt.Sprintf("2001:db8:1:2::%x", i+1)
		r := e.do(t, call{method: "POST", path: "/api/auth/dev", body: map[string]any{"name": fmt.Sprint("u", i), "transport": "bearer"}, header: map[string]string{"X-Forwarded-For": xff}})
		if r.status == http.StatusTooManyRequests {
			return
		}
	}
	t.Fatal("30 sign-ins from one IPv6 /64 were not rate limited")
}

func clientError(message, stack string) map[string]any {
	report := map[string]any{
		"message": message, "route": "/today", "clientKind": "web", "appVersion": "1.0.0",
		"occurredAt": time.Now().UTC().Format(time.RFC3339),
	}
	if stack != "" {
		report["stack"] = stack
	}
	return report
}

// Без входа отчёт об ошибке может прислать кто угодно: общий потолок и короткий стек не дают заполнить диск,
// даже если адресов много (ботнет, IPv6). Лишние отчёты принимаются (204), но не записываются.
func TestAnonymousClientErrorsAreCapped(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	long := strings.Repeat("я", 16000)
	for i := range 80 {
		xff := fmt.Sprintf("198.51.100.%d", i+1)
		r := e.do(t, call{method: "POST", path: "/api/client-errors", body: clientError(fmt.Sprint("boom ", i), long), header: map[string]string{"X-Forwarded-For": xff}})
		if r.status != http.StatusNoContent {
			t.Fatalf("report %d: %d %s", i, r.status, r.raw)
		}
	}
	var rows, longest int
	if err := e.pool.QueryRow(t.Context(), "SELECT count(*), coalesce(max(char_length(stack)), 0) FROM client_errors").Scan(&rows, &longest); err != nil {
		t.Fatal(err)
	}
	if rows >= 80 {
		t.Fatalf("stored %d anonymous reports out of 80, want a cap", rows)
	}
	if longest > 4000 {
		t.Fatalf("stored stack of %d chars, want at most 4000", longest)
	}
}

// Параллельные запросы одной сессии после часа тишины продлевают её одной записью, а не каждый своей.
func TestTouchSessionWritesOnce(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	token, _ := e.devSignIn(t, "masha", "")
	ctx := t.Context()
	if _, err := e.pool.Exec(ctx, "UPDATE sessions SET last_seen_at = now() - interval '2 hours'"); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	params := db.TouchSessionParams{Now: now, IdleExpiresAt: now.Add(24 * time.Hour), TokenHash: auth.HashSessionToken(token), SeenBefore: now.Add(-time.Hour)}
	q := db.New(e.pool)
	first, err := q.TouchSession(ctx, params)
	if err != nil {
		t.Fatal(err)
	}
	second, err := q.TouchSession(ctx, params)
	if err != nil {
		t.Fatal(err)
	}
	if first != 1 || second != 0 {
		t.Fatalf("touch rows = %d then %d, want 1 then 0", first, second)
	}
}

// Один человек не выбирает общий потолок отчётов за всех: у него своя доля (20 сразу, дальше 60 в час), даже
// с многих адресов. Без входа — доля адреса (5 сразу).
func TestClientErrorsPerUserAndAddressQuota(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	token, userID := e.devSignIn(t, "masha", "")
	for i := range 40 {
		xff := fmt.Sprintf("203.0.113.%d", i+1)
		if r := e.do(t, call{method: "POST", path: "/api/client-errors", body: clientError(fmt.Sprint("mine ", i), ""), bearer: token, header: map[string]string{"X-Forwarded-For": xff}}); r.status != http.StatusNoContent {
			t.Fatalf("report %d: %d %s", i, r.status, r.raw)
		}
	}
	for i := range 15 {
		if r := e.do(t, call{method: "POST", path: "/api/client-errors", body: clientError(fmt.Sprint("anon ", i), ""), header: map[string]string{"X-Forwarded-For": "2001:db8:9:9::1"}}); r.status != http.StatusNoContent {
			t.Fatalf("anonymous report %d: %d %s", i, r.status, r.raw)
		}
	}
	var mine, anonymous int
	if err := e.pool.QueryRow(t.Context(), "SELECT count(*) FILTER (WHERE user_id = $1), count(*) FILTER (WHERE user_id IS NULL) FROM client_errors", userID).Scan(&mine, &anonymous); err != nil {
		t.Fatal(err)
	}
	if mine > 21 {
		t.Fatalf("one person stored %d reports out of 40, want their share (20)", mine)
	}
	if anonymous > 6 {
		t.Fatalf("one address without sign-in stored %d reports out of 15, want its share (5)", anonymous)
	}
}
