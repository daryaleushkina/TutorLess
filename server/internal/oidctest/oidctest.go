// Package oidctest — строгий подменный провайдер OpenID Connect (internal/oidcfake) для Go-тестов: на httptest,
// с одним клиентом сайта и помощниками, которые подписывают id_token и проходят страницу входа за клиента.
package oidctest

import (
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4/jwt"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/oidcfake"
)

const (
	// ClientID и ClientSecret — клиент сайта (обмен кода); у приложений своя аудитория AppAudience без кода.
	ClientID     = "web.services"
	ClientSecret = "secret"
	AppAudience  = "app.bundle"
	// RedirectURI — зарегистрированный адрес возврата сайта.
	RedirectURI = "https://app.example/auth/callback"
)

// Provider — провайдер на httptest. Переключатели сбоев (Broken, TokenBroken, OmitIDToken…) — у oidcfake.Provider.
type Provider struct {
	*oidcfake.Provider
	Srv *httptest.Server

	issuer string

	mu     sync.Mutex
	claims map[string]map[string]any // код → утверждения id_token сверх стандартных
}

// Option меняет настройку провайдера до запуска.
type Option func(*oidcfake.Options)

// WithClientSecret — своя проверка секрета клиента сайта (например, JWT Apple вместо строки).
func WithClientSecret(check func(secret string) bool) Option {
	return func(o *oidcfake.Options) { o.Clients[ClientID] = check }
}

// New запускает провайдер; сервер закрывается в конце теста.
func New(t testing.TB, opts ...Option) *Provider {
	t.Helper()
	p := &Provider{claims: map[string]map[string]any{}}
	// Адрес нужен провайдеру до первого запроса (issuer в описании и id_token): слушатель есть уже у незапущенного.
	srv := httptest.NewUnstartedServer(nil)
	o := oidcfake.Options{
		Issuer:    "http://" + srv.Listener.Addr().String(),
		Clients:   map[string]func(string) bool{ClientID: oidcfake.Secret(ClientSecret)},
		Redirects: []string{RedirectURI},
		Claims: func(g oidcfake.Grant) (map[string]any, error) {
			p.mu.Lock()
			defer p.mu.Unlock()
			return p.claims[g.Code], nil
		},
	}
	for _, opt := range opts {
		opt(&o)
	}
	fake, err := oidcfake.New(o)
	if err != nil {
		t.Fatal(err)
	}
	p.Provider, p.issuer = fake, o.Issuer
	srv.Config.Handler = fake.Handler()
	srv.Start()
	t.Cleanup(srv.Close)
	p.Srv = srv
	return p
}

// Token подписывает id_token: издатель — этот провайдер, срок — час, nonce и утверждения extra поверх.
func (p *Provider) Token(t testing.TB, aud, sub, nonce string, extra map[string]any) string {
	t.Helper()
	now := time.Now()
	custom := map[string]any{"nonce": nonce}
	maps.Copy(custom, extra)
	raw, err := p.Sign(jwt.Claims{
		Issuer: p.issuer, Subject: sub, Audience: jwt.Audience{aud},
		IssuedAt: jwt.NewNumericDate(now), Expiry: jwt.NewNumericDate(now.Add(time.Hour)),
	}, custom)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// Login — вход на странице провайдера за клиента сайта.
type Login struct {
	// Subject — кто входит (login_hint); id_token этого кода получит Claims.
	Subject string
	// Verifier — code_verifier PKCE: провайдер получит его S256, а обмен кода обязан прислать сам verifier.
	Verifier string
	// Nonce — как его отправил клиент; провайдер кладёт его в id_token как есть.
	Nonce  string
	Claims map[string]any
}

// Code проходит страницу входа провайдера, как браузер, и возвращает код авторизации для адреса RedirectURI.
func (p *Provider) Code(t testing.TB, l Login) string {
	t.Helper()
	q := url.Values{
		"response_type": {"code"}, "client_id": {ClientID}, "redirect_uri": {RedirectURI},
		"code_challenge": {oidcfake.Challenge(l.Verifier)}, "code_challenge_method": {"S256"},
		"state": {"state"}, "nonce": {l.Nonce}, "login_hint": {l.Subject},
	}
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, p.Srv.URL+"/auth?"+q.Encode(), nil)
	if err != nil {
		t.Fatal(err)
	}
	client := *p.Srv.Client()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	back, err := url.Parse(resp.Header.Get("Location"))
	if resp.StatusCode != http.StatusFound || err != nil || back.Query().Get("code") == "" {
		t.Fatalf("provider sign-in page: %d, Location %q", resp.StatusCode, resp.Header.Get("Location"))
	}
	code := back.Query().Get("code")
	// Утверждения — этого кода: второй вход того же человека до обмена первого кода их не подменит.
	p.mu.Lock()
	p.claims[code] = l.Claims
	p.mu.Unlock()
	return code
}

// Config — настройка провайдера для сервера: аудитории приложения и сайта, клиент сайта с секретом.
func (p *Provider) Config() config.Provider {
	return config.Provider{
		Issuer:       p.issuer,
		Audiences:    []string{AppAudience, ClientID},
		ClientID:     ClientID,
		ClientSecret: ClientSecret,
		RedirectURIs: []string{RedirectURI},
	}
}
