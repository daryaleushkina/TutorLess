package auth

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"errors"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	jose "github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/oidctest"
)

// nonce — сырой, его присылает клиент; в id_token — его SHA-256 (hex), как в схеме Apple: перехвативший токен
// сырого nonce не знает.
const nonce = "nonce-0123456789abcdef-0123456789abcdef"

var hashedNonce = NonceHash(nonce)

func TestVerifyIDToken(t *testing.T) {
	t.Parallel()
	apple := oidctest.New(t)
	telegram := oidctest.New(t)
	o := NewOIDC(apple.Srv.Client(), Providers{Telegram: telegram.Config(), Apple: apple.Config()})
	ctx := t.Context()

	t.Run("valid apple token, second audience", func(t *testing.T) {
		t.Parallel()
		id, err := o.VerifyIDToken(ctx, "apple", apple.Token(t, "web.services", "apple-sub", hashedNonce, map[string]any{"name": "Маша"}), nonce)
		if err != nil {
			t.Fatalf("VerifyIDToken: %v", err)
		}
		if id.Provider != "apple" || id.Subject != "apple-sub" || id.Name != "Маша" {
			t.Fatalf("identity = %+v", id)
		}
	})
	t.Run("name from given and family", func(t *testing.T) {
		t.Parallel()
		id, err := o.VerifyIDToken(ctx, "apple", apple.Token(t, "app.bundle", "s", hashedNonce, map[string]any{"given_name": "Маша", "family_name": "Иванова"}), nonce)
		if err != nil || id.Name != "Маша Иванова" {
			t.Fatalf("identity = %+v, err = %v", id, err)
		}
	})
	t.Run("long name is cut to the users CHECK", func(t *testing.T) {
		t.Parallel()
		id, err := o.VerifyIDToken(ctx, "apple", apple.Token(t, "app.bundle", "s", hashedNonce, map[string]any{"name": strings.Repeat("я", maxNameRunes+1)}), nonce)
		if err != nil || id.Name != strings.Repeat("я", maxNameRunes) {
			t.Fatalf("identity = %+v, err = %v", id, err)
		}
	})
	t.Run("telegram subject is the telegram id", func(t *testing.T) {
		t.Parallel()
		id, err := o.VerifyIDToken(ctx, "telegram", telegram.Token(t, "app.bundle", "opaque-sub", hashedNonce, map[string]any{"id": 42, "preferred_username": "masha"}), nonce)
		if err != nil {
			t.Fatalf("VerifyIDToken: %v", err)
		}
		if id.Subject != "42" || id.Name != "@masha" {
			t.Fatalf("identity = %+v", id)
		}
	})

	invalid := []struct {
		name     string
		provider Provider
		token    string
		nonce    string
	}{
		{"wrong audience", "apple", apple.Token(t, "someone.else", "s", hashedNonce, nil), nonce},
		{"wrong nonce", "apple", apple.Token(t, "app.bundle", "s", "other-nonce-0123456789", nil), nonce},
		{"no nonce in request", "apple", apple.Token(t, "app.bundle", "s", hashedNonce, nil), ""},
		{"signed by another provider", "apple", telegram.Token(t, "app.bundle", "s", hashedNonce, nil), nonce},
		{"garbage", "apple", "not.a.jwt", nonce},
		{"telegram without id", "telegram", telegram.Token(t, "app.bundle", "s", hashedNonce, nil), nonce},
		{"raw nonce in the token (replayable)", "apple", apple.Token(t, "app.bundle", "s", nonce, nil), nonce},
		{"short nonce", "apple", apple.Token(t, "app.bundle", "s", NonceHash("short-nonce-0123"), nil), "short-nonce-0123"},
		{"empty subject", "apple", apple.Token(t, "app.bundle", "", hashedNonce, nil), nonce},
	}
	for _, tc := range invalid {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			_, err := o.VerifyIDToken(ctx, tc.provider, tc.token, tc.nonce)
			if !errors.Is(err, ErrInvalidIDToken) {
				t.Fatalf("err = %v, want ErrInvalidIDToken", err)
			}
		})
	}

	t.Run("provider not configured", func(t *testing.T) {
		t.Parallel()
		_, err := o.VerifyIDToken(ctx, "google", "x", nonce)
		if !errors.Is(err, ErrProviderUnavailable) {
			t.Fatalf("err = %v, want ErrProviderUnavailable", err)
		}
	})
}

func TestExpiredIDToken(t *testing.T) {
	t.Parallel()
	p := oidctest.New(t)
	o := NewOIDC(p.Srv.Client(), Providers{Apple: p.Config()})
	past := time.Now().Add(-2 * time.Hour)
	raw, err := p.Sign(jwt.Claims{
		Issuer: p.Srv.URL, Subject: "s", Audience: jwt.Audience{"app.bundle"},
		IssuedAt: jwt.NewNumericDate(past), Expiry: jwt.NewNumericDate(past.Add(time.Hour)),
	}, map[string]any{"nonce": nonce})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := o.VerifyIDToken(t.Context(), "apple", raw, nonce); !errors.Is(err, ErrInvalidIDToken) {
		t.Fatalf("err = %v, want ErrInvalidIDToken", err)
	}
}

func TestDiscoveryFailureIsRetried(t *testing.T) {
	t.Parallel()
	p := oidctest.New(t)
	o := NewOIDC(p.Srv.Client(), Providers{Apple: p.Config()})
	o.discoveryRetry = 0 // пауза после неудачи — в TestDiscoveryFailureIsShared
	p.Broken.Store(true)
	if _, err := o.VerifyIDToken(t.Context(), "apple", p.Token(t, "app.bundle", "s", hashedNonce, nil), nonce); !errors.Is(err, ErrProviderUnavailable) {
		t.Fatalf("err = %v, want ErrProviderUnavailable while provider is down", err)
	}
	p.Broken.Store(false)
	if _, err := o.VerifyIDToken(t.Context(), "apple", p.Token(t, "app.bundle", "s", hashedNonce, nil), nonce); err != nil {
		t.Fatalf("after recovery: %v", err)
	}
}

func TestExchangeCode(t *testing.T) {
	t.Parallel()
	p := oidctest.New(t)
	o := NewOIDC(p.Srv.Client(), Providers{Telegram: p.Config()})
	ctx := t.Context()
	const verifier = "pkce-verifier-0123456789-0123456789-0123456789"
	login := func(nonce string) string {
		return p.Code(t, oidctest.Login{Subject: "s", Verifier: verifier, Nonce: nonce, Claims: map[string]any{"id": 7}})
	}
	exchange := func(code, verifier, nonce string) (Identity, error) {
		return o.ExchangeCode(ctx, CodeExchange{Provider: ProviderTelegram, Code: code, CodeVerifier: verifier, RedirectURI: oidctest.RedirectURI, Nonce: nonce})
	}

	code := login("")
	id, err := exchange(code, verifier, "")
	if err != nil {
		t.Fatalf("ExchangeCode: %v", err)
	}
	if id.Subject != "7" {
		t.Fatalf("identity = %+v", id)
	}
	// Провайдер строгий, как настоящий: код одноразовый, а verifier обязан совпасть с challenge входа (PKCE S256).
	if _, err := exchange(code, verifier, ""); !errors.Is(err, ErrInvalidIDToken) {
		t.Fatalf("code exchanged twice: err = %v, want ErrInvalidIDToken", err)
	}
	if _, err := exchange(login(""), verifier+"-other", ""); !errors.Is(err, ErrInvalidIDToken) {
		t.Fatalf("another code_verifier: err = %v, want ErrInvalidIDToken", err)
	}

	if _, err := o.ExchangeCode(ctx, CodeExchange{Provider: ProviderTelegram, Code: login(""), CodeVerifier: verifier, RedirectURI: "https://evil.example/cb"}); !errors.Is(err, ErrRedirectNotAllowed) {
		t.Fatalf("foreign redirect: err = %v, want ErrRedirectNotAllowed", err)
	}
	p.OmitIDToken.Store(true)
	if _, err := exchange(login(""), verifier, ""); !errors.Is(err, ErrInvalidIDToken) {
		t.Fatalf("no id_token: err = %v, want ErrInvalidIDToken", err)
	}
	p.OmitIDToken.Store(false)
	if _, err := exchange(login("n-1"), verifier, "n-2-mismatch"); !errors.Is(err, ErrInvalidIDToken) {
		t.Fatalf("nonce mismatch: err = %v, want ErrInvalidIDToken", err)
	}
	if _, err := exchange(login("n-1"), verifier, "n-1"); err != nil {
		t.Fatalf("nonce as sent: %v", err)
	}
	if _, err := o.ExchangeCode(ctx, CodeExchange{Provider: ProviderGoogle, Code: login(""), CodeVerifier: verifier, RedirectURI: oidctest.RedirectURI}); !errors.Is(err, ErrProviderUnavailable) {
		t.Fatalf("unconfigured: err = %v, want ErrProviderUnavailable", err)
	}
}

// Провайдер лежит — входы не выстраиваются в очередь по 10 с каждый: одновременные ждут одну попытку, после
// неудачи до конца паузы «недоступен» приходит сразу, а ждущий уходит по своему сроку.
func TestDiscoveryFailureIsShared(t *testing.T) {
	t.Parallel()
	p := oidctest.New(t)
	o := NewOIDC(p.Srv.Client(), Providers{Apple: p.Config()})
	p.Broken.Store(true)
	hold := make(chan struct{})
	p.HoldDiscovery.Store(&hold)
	ctx := t.Context()

	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if _, err := o.VerifyIDToken(ctx, "apple", "x.y.z", nonce); !errors.Is(err, ErrProviderUnavailable) {
				t.Errorf("err = %v, want ErrProviderUnavailable", err)
			}
		})
	}
	for p.Discoveries.Load() == 0 {
		runtime.Gosched()
	}
	close(hold) // провайдер «ответил» 500 — пока он молчал, остальные ждали ту же попытку или пришли после неё
	wg.Wait()
	if n := p.Discoveries.Load(); n != 1 {
		t.Fatalf("discoveries = %d for 8 concurrent sign-ins, want 1", n)
	}
	if _, err := o.VerifyIDToken(ctx, "apple", "x.y.z", nonce); !errors.Is(err, ErrProviderUnavailable) || p.Discoveries.Load() != 1 {
		t.Fatalf("right after a failure: err = %v, discoveries = %d; want ErrProviderUnavailable without a new request", err, p.Discoveries.Load())
	}
}

func TestDiscoveryWaitHonoursContext(t *testing.T) {
	t.Parallel()
	p := oidctest.New(t)
	o := NewOIDC(p.Srv.Client(), Providers{Apple: p.Config()})
	hold := make(chan struct{})
	p.HoldDiscovery.Store(&hold)
	t.Cleanup(func() { close(hold) })                                            // провайдер молчит до конца теста
	go func() { _, _ = o.VerifyIDToken(t.Context(), "apple", "x.y.z", nonce) }() // разведка идёт
	for p.Discoveries.Load() == 0 {
		runtime.Gosched()
	}
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, err := o.VerifyIDToken(ctx, "apple", "x.y.z", nonce); !errors.Is(err, ErrProviderUnavailable) {
		t.Fatalf("err = %v, want ErrProviderUnavailable", err)
	}
	if waited := time.Since(start); waited > time.Second {
		t.Fatalf("waited %v for someone else's discovery, want about the request deadline", waited)
	}
}

// Отказ входа — только invalid_grant (код протух, чужой или уже обменян). Сбой провайдера (5xx) и invalid_client
// (протухший или неверный секрет) — сбой у нас или у него: 503 и Error в журнале, а не «код отклонён».
func TestExchangeCodeFailures(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name  string
		spoil func(p *oidctest.Provider, x *CodeExchange, cfg *config.Provider)
		want  error
	}{
		{"invalid_grant", func(_ *oidctest.Provider, x *CodeExchange, _ *config.Provider) { x.Code = "bad-code" }, ErrInvalidIDToken},
		{"provider down", func(p *oidctest.Provider, _ *CodeExchange, _ *config.Provider) { p.TokenBroken.Store(true) }, ErrProviderUnavailable},
		{"invalid_client", func(_ *oidctest.Provider, _ *CodeExchange, cfg *config.Provider) { cfg.ClientSecret = "expired" }, ErrProviderUnavailable},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			p := oidctest.New(t)
			const verifier = "pkce-verifier-0123456789-0123456789-0123456789"
			cfg := p.Config()
			x := CodeExchange{Provider: ProviderTelegram, Code: p.Code(t, oidctest.Login{Subject: "s", Verifier: verifier, Claims: map[string]any{"id": 7}}), CodeVerifier: verifier, RedirectURI: oidctest.RedirectURI}
			c.spoil(p, &x, &cfg)
			o := NewOIDC(p.Srv.Client(), Providers{Telegram: cfg})
			if _, err := o.ExchangeCode(t.Context(), x); !errors.Is(err, c.want) {
				t.Fatalf("err = %v, want %v", err, c.want)
			}
		})
	}
}

// Apple на сайте: client_secret — свой JWT ES256, подписанный ключом .p8, а не строка из окружения; живёт час и
// не перевыпускается на каждый вход.
func TestExchangeCodeSignsAppleClientSecret(t *testing.T) {
	t.Parallel()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	// Провайдер, как Apple, пускает только секрет с верной подписью ключа .p8; последний — для проверок ниже.
	var lastSecret atomic.Pointer[string]
	p := oidctest.New(t, oidctest.WithClientSecret(func(secret string) bool {
		lastSecret.Store(&secret)
		tok, err := jwt.ParseSigned(secret, []jose.SignatureAlgorithm{jose.ES256})
		return err == nil && tok.Claims(&key.PublicKey, &jwt.Claims{}) == nil
	}))
	cfg := p.Config()
	cfg.ClientSecret = ""
	cfg.SigningKey = &config.SigningKey{TeamID: "TEAM123456", KeyID: "KEY1234567", Key: key}
	o := NewOIDC(p.Srv.Client(), Providers{Apple: cfg})
	const verifier = "pkce-verifier-0123456789-0123456789-0123456789"
	exchange := func() string {
		code := p.Code(t, oidctest.Login{Subject: "apple-web", Verifier: verifier})
		if _, err := o.ExchangeCode(t.Context(), CodeExchange{Provider: ProviderApple, Code: code, CodeVerifier: verifier, RedirectURI: oidctest.RedirectURI}); err != nil {
			t.Fatalf("ExchangeCode: %v", err)
		}
		return *lastSecret.Load()
	}
	secret := exchange()
	tok, err := jwt.ParseSigned(secret, []jose.SignatureAlgorithm{jose.ES256})
	if err != nil {
		t.Fatalf("client secret is not a JWT: %v (%q)", err, secret)
	}
	if kid := tok.Headers[0].KeyID; kid != "KEY1234567" {
		t.Fatalf("kid = %q", kid)
	}
	var claims jwt.Claims
	if err := tok.Claims(&key.PublicKey, &claims); err != nil {
		t.Fatalf("signature: %v", err)
	}
	if err := claims.ValidateWithLeeway(jwt.Expected{Issuer: "TEAM123456", Subject: "web.services", AnyAudience: jwt.Audience{p.Srv.URL}, Time: time.Now()}, 0); err != nil {
		t.Fatalf("claims: %v", err)
	}
	if life := claims.Expiry.Time().Sub(claims.IssuedAt.Time()); life > time.Hour {
		t.Fatalf("secret lives %v, want at most an hour", life)
	}
	if again := exchange(); again != secret {
		t.Fatal("secret re-signed on every sign-in, want it reused until renewal")
	}
}
