package oidcfake

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

const (
	testRedirect = "https://app.example/cb"
	testVerifier = "verifier-0123456789-0123456789-0123456789"
)

type fixture struct {
	p   *Provider
	srv *httptest.Server
	now atomic.Pointer[time.Time]
}

func newFixture(t *testing.T, newSubject func() string) *fixture {
	t.Helper()
	f := &fixture{}
	start := time.Now()
	f.now.Store(&start)
	srv := httptest.NewUnstartedServer(nil)
	p, err := New(Options{
		Issuer:    "http://" + srv.Listener.Addr().String(),
		Clients:   map[string]func(string) bool{"web": Secret("web-secret"), "other": Secret("other-secret")},
		Redirects: []string{testRedirect, "https://app.example/second"},
		Claims: func(g Grant) (map[string]any, error) {
			if g.Subject == "no-claims" {
				return nil, errors.New("no such person")
			}
			return map[string]any{"name": g.ClientID + ":" + g.Subject}, nil
		},
		NewSubject: newSubject,
		Now:        func() time.Time { return *f.now.Load() },
	})
	if err != nil {
		t.Fatal(err)
	}
	srv.Config.Handler = p.Handler()
	srv.Start()
	t.Cleanup(srv.Close)
	f.p, f.srv = p, srv
	return f
}

func goodLogin(subject string) url.Values {
	return url.Values{
		"response_type": {"code"}, "client_id": {"web"}, "redirect_uri": {testRedirect},
		"code_challenge": {Challenge(testVerifier)}, "code_challenge_method": {"S256"},
		"state": {"st-1"}, "nonce": {"n-1"}, "login_hint": {subject},
	}
}

// authorize — страница входа без перехода по редиректу: статус и адрес возврата.
func (f *fixture) authorize(t *testing.T, q url.Values) (int, url.Values) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, f.srv.URL+"/auth?"+q.Encode(), nil)
	if err != nil {
		t.Fatal(err)
	}
	client := *f.srv.Client()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusFound {
		return resp.StatusCode, nil
	}
	back, err := url.Parse(resp.Header.Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	if got := back.Scheme + "://" + back.Host + back.Path; got != q.Get("redirect_uri") {
		t.Fatalf("redirected to %q, want the registered %q", got, q.Get("redirect_uri"))
	}
	return resp.StatusCode, back.Query()
}

func (f *fixture) code(t *testing.T, subject string) string {
	t.Helper()
	status, back := f.authorize(t, goodLogin(subject))
	if status != http.StatusFound || back.Get("code") == "" {
		t.Fatalf("sign-in page: %d %v", status, back)
	}
	return back.Get("code")
}

type exchange struct {
	form          url.Values
	basicID, pass string // секрет в заголовке Basic, если basicID не пуст
}

func goodExchange(code string) exchange {
	return exchange{form: url.Values{
		"grant_type": {"authorization_code"}, "code": {code}, "code_verifier": {testVerifier},
		"redirect_uri": {testRedirect}, "client_id": {"web"}, "client_secret": {"web-secret"},
	}}
}

// token — обмен кода: статус и ответ JSON.
func (f *fixture) token(t *testing.T, x exchange) (int, map[string]any) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, f.srv.URL+"/token", strings.NewReader(x.form.Encode()))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if x.basicID != "" {
		req.SetBasicAuth(x.basicID, x.pass)
	}
	resp, err := f.srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	var body map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&body) // у 500 тело — текст, его не разбираем
	return resp.StatusCode, body
}

func TestNewRequiresIssuer(t *testing.T) {
	t.Parallel()
	if _, err := New(Options{}); err == nil {
		t.Fatal("provider without an issuer was created")
	}
}

func TestAuthorizeRefusesWhatARealProviderRefuses(t *testing.T) {
	t.Parallel()
	f := newFixture(t, nil)
	for _, c := range []struct {
		name  string
		spoil func(url.Values)
	}{
		{"unregistered redirect", func(q url.Values) { q.Set("redirect_uri", "https://evil.example/cb") }},
		{"implicit flow", func(q url.Values) { q.Set("response_type", "id_token") }},
		{"unknown client", func(q url.Values) { q.Set("client_id", "stranger") }},
		{"plain PKCE", func(q url.Values) { q.Set("code_challenge_method", "plain") }},
		{"no PKCE", func(q url.Values) { q.Del("code_challenge") }},
		{"no state", func(q url.Values) { q.Del("state") }},
	} {
		q := goodLogin("masha")
		c.spoil(q)
		if status, _ := f.authorize(t, q); status != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400", c.name, status)
		}
	}
}

func TestAuthorizeReturnsToTheRegisteredAddress(t *testing.T) {
	t.Parallel()
	f := newFixture(t, nil)
	q := goodLogin("masha")
	q.Set("redirect_uri", "https://app.example/second")
	status, back := f.authorize(t, q)
	if status != http.StatusFound || back.Get("state") != "st-1" || back.Get("code") == "" {
		t.Fatalf("status %d, back %v", status, back)
	}
	status, back = f.authorize(t, goodLogin(DenyHint))
	if status != http.StatusFound || back.Get("error") != "access_denied" || back.Get("state") != "st-1" || back.Has("code") {
		t.Fatalf("deny: status %d, back %v", status, back)
	}
}

// Вход без login_hint — новый человек: свой генератор, а без него — случайный subject на каждый вход.
func TestSubjectWithoutLoginHint(t *testing.T) {
	t.Parallel()
	subjectOf := func(f *fixture) string {
		t.Helper()
		status, body := f.token(t, goodExchange(f.code(t, "")))
		if status != http.StatusOK {
			t.Fatalf("exchange: %d %v", status, body)
		}
		tok, err := jwt.ParseSigned(body["id_token"].(string), []jose.SignatureAlgorithm{jose.RS256})
		if err != nil {
			t.Fatal(err)
		}
		var claims jwt.Claims
		if err := tok.UnsafeClaimsWithoutVerification(&claims); err != nil {
			t.Fatal(err)
		}
		return claims.Subject
	}
	if got := subjectOf(newFixture(t, func() string { return "fresh" })); got != "fresh" {
		t.Fatalf("subject %q, want the generator's", got)
	}
	f := newFixture(t, nil)
	if a, b := subjectOf(f), subjectOf(f); a == "" || a == b {
		t.Fatalf("subjects %q and %q: want a new person each time", a, b)
	}
}

func TestTokenIsStrict(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name  string
		spoil func(f *fixture, x *exchange)
		want  string
	}{
		{"wrong secret", func(_ *fixture, x *exchange) { x.form.Set("client_secret", "guess") }, "invalid_client"},
		{"unknown client", func(_ *fixture, x *exchange) { x.form.Set("client_id", "stranger") }, "invalid_client"},
		{"wrong secret in Basic", func(_ *fixture, x *exchange) { x.basicID, x.pass = "web", "guess" }, "invalid_client"},
		{"another code_verifier", func(_ *fixture, x *exchange) { x.form.Set("code_verifier", testVerifier+"x") }, "invalid_grant"},
		{"another redirect_uri", func(_ *fixture, x *exchange) { x.form.Set("redirect_uri", "https://app.example/second") }, "invalid_grant"},
		{"another grant type", func(_ *fixture, x *exchange) { x.form.Set("grant_type", "refresh_token") }, "invalid_grant"},
		{"unknown code", func(_ *fixture, x *exchange) { x.form.Set("code", "made-up") }, "invalid_grant"},
		{"code of another client", func(_ *fixture, x *exchange) {
			x.form.Set("client_id", "other")
			x.form.Set("client_secret", "other-secret")
		}, "invalid_grant"},
		{"expired code", func(f *fixture, _ *exchange) {
			later := f.now.Load().Add(codeLife + time.Second)
			f.now.Store(&later)
		}, "invalid_grant"},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t, nil)
			x := goodExchange(f.code(t, "masha"))
			c.spoil(f, &x)
			if status, body := f.token(t, x); status != http.StatusBadRequest || body["error"] != c.want {
				t.Fatalf("status %d, body %v; want 400 %s", status, body, c.want)
			}
		})
	}
}

// Код одноразовый: и удачный обмен, и неудачный его сжигают. Секрет сверяется до кода: x/oauth2 повторяет обмен с
// секретом в форме после отказа на заголовке, и код должен пережить первую попытку.
func TestCodeIsSingleUse(t *testing.T) {
	t.Parallel()
	f := newFixture(t, nil)
	code := f.code(t, "masha")
	if status, _ := f.token(t, exchange{form: goodExchange(code).form, basicID: "web", pass: "guess"}); status != http.StatusBadRequest {
		t.Fatalf("wrong Basic secret: status %d", status)
	}
	if status, body := f.token(t, goodExchange(code)); status != http.StatusOK {
		t.Fatalf("after a refused client: %d %v", status, body)
	}
	if status, body := f.token(t, goodExchange(code)); status != http.StatusBadRequest || body["error"] != "invalid_grant" {
		t.Fatalf("second exchange: %d %v", status, body)
	}
	spoiled := goodExchange(f.code(t, "masha"))
	spoiled.form.Set("code_verifier", "wrong")
	f.token(t, spoiled)
	spoiled.form.Set("code_verifier", testVerifier)
	if status, _ := f.token(t, spoiled); status != http.StatusBadRequest {
		t.Fatalf("code after a failed exchange: status %d, want it burnt", status)
	}
}

// id_token подписан ключом из jwks и несёт издателя, клиента, человека, nonce и утверждения Claims.
func TestIDTokenIsSignedAndComplete(t *testing.T) {
	t.Parallel()
	f := newFixture(t, nil)
	var doc map[string]any
	getJSON(t, f.srv, "/.well-known/openid-configuration", &doc)
	if doc["issuer"] != f.p.opts.Issuer || doc["token_endpoint"] != f.p.opts.Issuer+"/token" {
		t.Fatalf("discovery: %v", doc)
	}
	var keys jose.JSONWebKeySet
	getJSON(t, f.srv, "/jwks", &keys)

	status, body := f.token(t, exchange{form: goodExchange(f.code(t, "masha")).form, basicID: "web", pass: "web-secret"})
	if status != http.StatusOK {
		t.Fatalf("exchange with Basic: %d %v", status, body)
	}
	tok, err := jwt.ParseSigned(body["id_token"].(string), []jose.SignatureAlgorithm{jose.RS256})
	if err != nil {
		t.Fatal(err)
	}
	var std jwt.Claims
	var custom struct {
		Nonce string `json:"nonce"`
		Name  string `json:"name"`
	}
	if err := tok.Claims(keys.Keys[0].Key, &std, &custom); err != nil {
		t.Fatalf("signature: %v", err)
	}
	if err := std.Validate(jwt.Expected{Issuer: f.p.opts.Issuer, Subject: "masha", AnyAudience: jwt.Audience{"web"}, Time: *f.now.Load()}); err != nil {
		t.Fatalf("claims: %v", err)
	}
	if custom.Nonce != "n-1" || custom.Name != "web:masha" {
		t.Fatalf("custom claims: %+v", custom)
	}
}

func TestProviderFailures(t *testing.T) {
	t.Parallel()
	f := newFixture(t, nil)
	if status, body := f.token(t, goodExchange(f.code(t, "no-claims"))); status != http.StatusBadRequest || body["error"] != "invalid_grant" {
		t.Fatalf("person without claims: %d %v", status, body)
	}
	f.p.OmitIDToken.Store(true)
	if status, body := f.token(t, goodExchange(f.code(t, "masha"))); status != http.StatusOK || body["id_token"] != nil {
		t.Fatalf("OmitIDToken: %d %v", status, body)
	}
	f.p.TokenBroken.Store(true)
	if status, _ := f.token(t, goodExchange(f.code(t, "masha"))); status != http.StatusInternalServerError {
		t.Fatalf("TokenBroken: status %d", status)
	}
	f.p.Broken.Store(true)
	resp, err := f.srv.Client().Get(f.srv.URL + "/.well-known/openid-configuration")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusInternalServerError || f.p.Discoveries.Load() != 1 {
		t.Fatalf("Broken: status %d, discoveries %d", resp.StatusCode, f.p.Discoveries.Load())
	}
}

func getJSON(t *testing.T, srv *httptest.Server, path string, v any) {
	t.Helper()
	resp, err := srv.Client().Get(srv.URL + path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if err := json.NewDecoder(resp.Body).Decode(v); err != nil {
		t.Fatal(err)
	}
}

// Брошенный вход (код без обмена) не копится: следующий вход убирает просроченные коды.
func TestExpiredGrantsArePruned(t *testing.T) {
	t.Parallel()
	f := newFixture(t, nil)
	f.code(t, "masha")
	later := f.now.Load().Add(codeLife + time.Second)
	f.now.Store(&later)
	f.code(t, "masha")
	f.p.mu.Lock()
	n := len(f.p.grants)
	f.p.mu.Unlock()
	if n != 1 {
		t.Fatalf("%d grants kept, want only the fresh one", n)
	}
}
