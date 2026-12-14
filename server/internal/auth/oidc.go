package auth

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	jose "github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
	"golang.org/x/oauth2"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/truncate"
)

var (
	// ErrInvalidIDToken — id_token не прошёл проверку (подпись, издатель, получатель, срок, nonce).
	ErrInvalidIDToken = errors.New("invalid id token")
	// ErrProviderUnavailable — провайдер не настроен или его ключи сейчас не получить.
	ErrProviderUnavailable = errors.New("identity provider unavailable")
	// ErrRedirectNotAllowed — адрес возврата не из зарегистрированных у провайдера.
	ErrRedirectNotAllowed = errors.New("redirect uri not allowed")
)

// maxNameRunes — предел имени аккаунта в символах: CHECK (length(name) BETWEEN 1 AND 128) у users
// (migrations/00001_accounts.sql) и maxLength displayName в договоре. Имя от провайдера длиннее обрезается, а не
// валит вход.
const maxNameRunes = 128

// Provider — провайдер входа: как в identities.provider и в договоре (IdentityProvider), плюс dev — вход подменой.
type Provider string

const (
	ProviderTelegram Provider = "telegram"
	ProviderApple    Provider = "apple"
	ProviderGoogle   Provider = "google"
	ProviderDev      Provider = "dev"
)

// Providers — настройки провайдеров OIDC по имени поля: три одинаковых позиционных параметра легко переставить.
type Providers struct {
	Telegram, Apple, Google config.Provider
}

// ProvidersFrom — провайдеры из настроек сервера.
func ProvidersFrom(cfg config.Config) Providers {
	return Providers{Telegram: cfg.Telegram, Apple: cfg.Apple, Google: cfg.Google}
}

// CodeExchange — код авторизации с его PKCE для ExchangeCode: пять строк подряд позиционно легко перепутать.
type CodeExchange struct {
	Provider                               Provider
	Code, CodeVerifier, RedirectURI, Nonce string
}

// Identity — проверенный способ входа: провайдер и неизменный id человека у него.
type Identity struct {
	Provider Provider
	Subject  string
	Name     string
	// TokenHash и Expiry — SHA-256 проверенного содержимого id_token и его срок: сервис принимает каждый токен
	// один раз, в какой бы записи его ни прислали.
	TokenHash []byte
	Expiry    time.Time
}

// compactJWT — только компактная запись: go-jose принимает и JSON-запись, и пробелы внутри, а запись не должна
// влиять ни на что (договор проверяет то же).
var compactJWT = regexp.MustCompile(`^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$`)

// minNonceLen — сырой nonce не короче 32 знаков (клиенты шлют 43: 32 случайных байта в base64url).
const minNonceLen = 32

// NonceHash — что клиент кладёт провайдеру вместо сырого nonce: SHA-256 в hex (схема Apple и Firebase).
// Сырой nonce уходит только на наш сервер, поэтому перехвативший id_token предъявить его не сможет.
func NonceHash(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// outboundTimeout — срок любого запроса наружу (ключи провайдера, обмен кода). AGENTS.md: каждый запрос
// наружу — с context и сроком.
const outboundTimeout = 10 * time.Second

// OIDC проверяет вход через Telegram, Apple и Google. Ключи провайдеров (JWKS) go-oidc держит в памяти и
// перечитывает, когда встречает незнакомый ключ.
type OIDC struct {
	client    *http.Client
	providers map[Provider]*oidcProvider
	// now — часы: срок подписанного секрета Apple и пауза после неудачной разведки (тесты подменяют).
	now func() time.Time
	// discoveryRetry — пауза после неудачной разведки провайдера: пока он лежит, входы сразу получают
	// «недоступен», а не ждут каждый по outboundTimeout.
	discoveryRetry time.Duration
}

// defaultDiscoveryRetry — пауза между попытками разведки недоступного провайдера.
const defaultDiscoveryRetry = 10 * time.Second

type oidcProvider struct {
	name Provider
	cfg  config.Provider

	mu sync.Mutex
	// ready — итог удачной разведки; пишется один раз под замком и дальше не меняется.
	ready *discovered
	// loading закрывается, когда идущая разведка закончилась; nil — разведка не идёт.
	loading chan struct{}
	// failed и failedAt — последняя неудача разведки (для паузы discoveryRetry).
	failed   error
	failedAt time.Time
	// secret и secretRenewAt — подписанный client_secret Apple и когда его перевыпустить.
	secret        string
	secretRenewAt time.Time
}

// discovered — описание провайдера и проверка его id_token. verifier создаётся один раз: у него общий кэш ключей.
// VerifierContext заводил бы новый кэш на каждый вход и каждый раз скачивал ключи заново.
type discovered struct {
	provider *oidc.Provider
	verifier *oidc.IDTokenVerifier
}

// Подписанный client_secret живёт час и перевыпускается за 10 минут до конца: Apple принимает до полугода, но
// короткий срок не даёт утёкшему секрету жить долго.
const (
	clientSecretTTL   = time.Hour
	clientSecretRenew = 10 * time.Minute
)

// clientSecret — секрет клиента для обмена кода. С ключом (Apple) — JWT ES256: iss — Team ID, sub — client ID,
// aud — издатель, kid — Key ID (документация Apple «Creating a client secret»). Без ключа — строка из окружения.
func (p *oidcProvider) clientSecret(now time.Time) (string, error) {
	k := p.cfg.SigningKey
	if k == nil {
		return p.cfg.ClientSecret, nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.secret != "" && now.Before(p.secretRenewAt) {
		return p.secret, nil
	}
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.ES256, Key: k.Key}, (&jose.SignerOptions{}).WithType("JWT").WithHeader("kid", k.KeyID))
	if err != nil {
		return "", fmt.Errorf("client secret signer: %w", err)
	}
	raw, err := jwt.Signed(signer).Claims(jwt.Claims{
		Issuer:   k.TeamID,
		Subject:  p.cfg.ClientID,
		Audience: jwt.Audience{p.cfg.Issuer},
		IssuedAt: jwt.NewNumericDate(now),
		Expiry:   jwt.NewNumericDate(now.Add(clientSecretTTL)),
	}).Serialize()
	if err != nil {
		return "", fmt.Errorf("sign client secret: %w", err)
	}
	p.secret, p.secretRenewAt = raw, now.Add(clientSecretTTL-clientSecretRenew)
	return raw, nil
}

// NewOIDC — проверка для настроенных провайдеров. Сеть при создании не трогается: адреса ключей
// получаются при первом входе, чтобы недоступный провайдер не мешал серверу стартовать.
func NewOIDC(client *http.Client, providers Providers) *OIDC {
	if client == nil {
		client = &http.Client{Timeout: outboundTimeout}
	}
	o := &OIDC{client: client, providers: map[Provider]*oidcProvider{}, now: time.Now, discoveryRetry: defaultDiscoveryRetry}
	for name, cfg := range map[Provider]config.Provider{ProviderTelegram: providers.Telegram, ProviderApple: providers.Apple, ProviderGoogle: providers.Google} {
		if cfg.Enabled() {
			o.providers[name] = &oidcProvider{name: name, cfg: cfg}
		}
	}
	return o
}

// discover — описание провайдера (/.well-known/openid-configuration). Сетевой запрос идёт без замка: одновременные
// входы ждут одну и ту же попытку (каждый — не дольше своего контекста), а после неудачи до конца паузы
// discoveryRetry сразу получают «недоступен». Удача запоминается навсегда.
func (o *OIDC) discover(ctx context.Context, name Provider) (*oidcProvider, *discovered, error) {
	p, ok := o.providers[name]
	if !ok {
		return nil, nil, fmt.Errorf("%w: %s is not configured", ErrProviderUnavailable, name)
	}
	for {
		p.mu.Lock()
		switch {
		case p.ready != nil:
			ready := p.ready
			p.mu.Unlock()
			return p, ready, nil
		case p.failed != nil && o.now().Sub(p.failedAt) < o.discoveryRetry:
			err := p.failed
			p.mu.Unlock()
			return nil, nil, err
		case p.loading != nil:
			loading := p.loading
			p.mu.Unlock()
			select {
			case <-loading:
				continue
			case <-ctx.Done():
				return nil, nil, fmt.Errorf("%w: discover %s: %w", ErrProviderUnavailable, name, ctx.Err())
			}
		}
		loading := make(chan struct{})
		p.loading = loading
		p.mu.Unlock()

		// Разведка общая для всех ждущих, поэтому отмена запроса, который её начал, её не обрывает; срок свой.
		// Ключи go-oidc потом грузит со своим фоновым контекстом и тем же HTTP-клиентом (он берётся отсюда).
		dctx, cancel := context.WithTimeout(oidc.ClientContext(context.WithoutCancel(ctx), o.client), outboundTimeout)
		prov, err := oidc.NewProvider(dctx, p.cfg.Issuer)
		cancel()

		p.mu.Lock()
		p.loading = nil
		close(loading)
		if err != nil {
			p.failed = fmt.Errorf("%w: discover %s: %w", ErrProviderUnavailable, name, err)
			p.failedAt = o.now()
			err := p.failed
			p.mu.Unlock()
			return nil, nil, err
		}
		// Получателей у провайдера несколько (у Apple — bundle ID приложения и Services ID сайта), поэтому
		// встроенная проверка одного client ID выключена и делается в verify по списку.
		ready := &discovered{provider: prov, verifier: prov.Verifier(&oidc.Config{SkipClientIDCheck: true})}
		p.ready = ready
		p.failed = nil
		p.mu.Unlock()
		return p, ready, nil
	}
}

// VerifyIDToken проверяет id_token, полученный клиентом на устройстве (родная кнопка Apple,
// Credential Manager Google). rawNonce — сырой nonce; в токене должен быть его NonceHash. Так id_token
// без сырого nonce бесполезен, а одноразовость токена сервис проверяет по Identity.TokenHash.
func (o *OIDC) VerifyIDToken(ctx context.Context, provider Provider, rawIDToken, rawNonce string) (Identity, error) {
	if len(rawNonce) < minNonceLen {
		return Identity{}, fmt.Errorf("%w: nonce must be at least %d characters", ErrInvalidIDToken, minNonceLen)
	}
	return o.verify(ctx, provider, rawIDToken, NonceHash(rawNonce))
}

// ExchangeCode меняет код авторизации на id_token (PKCE) и проверяет его. Секрет клиента живёт только
// на сервере. nonce — если клиент его посылал.
func (o *OIDC) ExchangeCode(ctx context.Context, x CodeExchange) (Identity, error) {
	provider := x.Provider
	p, ready, err := o.discover(ctx, provider)
	if err != nil {
		return Identity{}, err
	}
	if !slices.Contains(p.cfg.RedirectURIs, x.RedirectURI) {
		return Identity{}, fmt.Errorf("%w: %q", ErrRedirectNotAllowed, x.RedirectURI)
	}
	secret, err := p.clientSecret(o.now())
	if err != nil {
		return Identity{}, err
	}
	conf := oauth2.Config{
		ClientID:     p.cfg.ClientID,
		ClientSecret: secret,
		Endpoint:     ready.provider.Endpoint(),
		RedirectURL:  x.RedirectURI,
		Scopes:       []string{oidc.ScopeOpenID},
	}
	ectx, cancel := context.WithTimeout(context.WithValue(ctx, oauth2.HTTPClient, o.client), outboundTimeout)
	defer cancel()
	tok, err := conf.Exchange(ectx, x.Code, oauth2.VerifierOption(x.CodeVerifier))
	if err != nil {
		// Отказ входа — только invalid_grant: код протух, чужой или уже обменян (RFC 6749, 5.2). invalid_client,
		// unauthorized_client, 429, 5xx, сеть и срок — сбой у нас или у провайдера: 503 и запись Error в журнал,
		// а не «код отклонён» на уровне Info.
		if re, ok := errors.AsType[*oauth2.RetrieveError](err); ok && re.ErrorCode == "invalid_grant" {
			return Identity{}, fmt.Errorf("%w: exchange code with %s: %w", ErrInvalidIDToken, provider, err)
		}
		return Identity{}, fmt.Errorf("%w: exchange code with %s: %w", ErrProviderUnavailable, provider, err)
	}
	raw, ok := tok.Extra("id_token").(string)
	if !ok || raw == "" {
		return Identity{}, fmt.Errorf("%w: %s returned no id_token", ErrInvalidIDToken, provider)
	}
	return o.verify(ctx, provider, raw, x.Nonce)
}

func (o *OIDC) verify(ctx context.Context, provider Provider, rawIDToken, nonce string) (Identity, error) {
	p, ready, err := o.discover(ctx, provider)
	if err != nil {
		return Identity{}, err
	}
	if !compactJWT.MatchString(rawIDToken) {
		return Identity{}, fmt.Errorf("%w: %s: not a compact JWT", ErrInvalidIDToken, provider)
	}
	vctx, cancel := context.WithTimeout(ctx, outboundTimeout)
	defer cancel()
	tok, err := ready.verifier.Verify(vctx, rawIDToken)
	if err != nil {
		return Identity{}, fmt.Errorf("%w: %s: %w", ErrInvalidIDToken, provider, err)
	}
	if !slices.ContainsFunc(tok.Audience, func(a string) bool { return slices.Contains(p.cfg.Audiences, a) }) {
		return Identity{}, fmt.Errorf("%w: %s: unexpected audience %v", ErrInvalidIDToken, provider, tok.Audience)
	}
	// go-oidc nonce не сверяет — это делает приложение (документация oidc.Config).
	if nonce != "" && tok.Nonce != nonce {
		return Identity{}, fmt.Errorf("%w: %s: nonce mismatch", ErrInvalidIDToken, provider)
	}
	var claims struct {
		Name              string `json:"name"`
		GivenName         string `json:"given_name"`
		FamilyName        string `json:"family_name"`
		PreferredUsername string `json:"preferred_username"`
		// id — Telegram id человека. По нему вход через Telegram попадает в тот же аккаунт, что и мини-апп
		// (initData знает только этот id). Совпадение с initData проверить на настоящем боте.
		TelegramID *int64 `json:"id"`
	}
	if err := tok.Claims(&claims); err != nil {
		return Identity{}, fmt.Errorf("%w: %s: claims: %w", ErrInvalidIDToken, provider, err)
	}
	subject := tok.Subject
	if provider == ProviderTelegram {
		if claims.TelegramID == nil || *claims.TelegramID <= 0 {
			return Identity{}, fmt.Errorf("%w: telegram token without id", ErrInvalidIDToken)
		}
		subject = strconv.FormatInt(*claims.TelegramID, 10)
	}
	if subject == "" {
		return Identity{}, fmt.Errorf("%w: %s: empty subject", ErrInvalidIDToken, provider)
	}
	name := strings.TrimSpace(claims.Name)
	if name == "" {
		name = strings.TrimSpace(claims.GivenName + " " + claims.FamilyName)
	}
	if name == "" && claims.PreferredUsername != "" {
		name = "@" + claims.PreferredUsername
	}
	// Ключ одноразовости — проверенное содержимое (раскодированный подписанный payload), а не присланная строка:
	// у одного токена много записей (незначащие биты base64url, пробелы, JSON-запись JWS), а содержимое одно.
	var payload json.RawMessage
	if err := tok.Claims(&payload); err != nil {
		return Identity{}, fmt.Errorf("%w: %s: payload: %w", ErrInvalidIDToken, provider, err)
	}
	tokenHash := sha256.Sum256(payload)
	return Identity{Provider: provider, Subject: subject, Name: truncate.Runes(name, maxNameRunes), TokenHash: tokenHash[:], Expiry: tok.Expiry}, nil
}
