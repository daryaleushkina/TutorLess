// Package oidcfake — подменный провайдер OpenID Connect в памяти, один для стенда e2e и Go-тестов. Пускает любого,
// но протокол соблюдает всерьёз: только код с PKCE S256, код одноразовый и живёт минуту, адрес возврата и секрет
// клиента сверяются, id_token подписан и несёт nonce. Иначе тесты не поймали бы ошибку в настоящем коде входа.
//
// Кто входит: login_hint в адресе входа (тест так задаёт одного и того же человека), иначе — новый человек на каждый
// вход. login_hint=deny — отказ (error=access_denied), как «Отмена» у настоящего провайдера.
//
// Пакет не зависит от testing: стенд e2e — обычная программа. Обёртка для Go-тестов — internal/oidctest.
package oidcfake

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"os"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

// DenyHint — login_hint, на который провайдер отвечает отказом входа.
const DenyHint = "deny"

// codeLife — сколько живёт код авторизации: у настоящих провайдеров — минуты, RFC 6749 советует не больше десяти.
const codeLife = time.Minute

// Options — настройка провайдера.
type Options struct {
	// Issuer — адрес провайдера, он же iss в id_token и основа адресов в описании.
	Issuer string
	// Clients — client_id и проверка его client_secret (Secret — точное совпадение).
	Clients map[string]func(secret string) bool
	// Redirects — зарегистрированные адреса возврата, как в панели настоящего провайдера; чужой — отказ.
	Redirects []string
	// KeyID — kid ключа подписи; пусто — «k1».
	KeyID string
	// Claims — утверждения id_token сверх стандартных (имя, id Telegram) для обмениваемого кода; ошибка —
	// invalid_grant. nil — без них.
	Claims func(g Grant) (map[string]any, error)
	// NewSubject — subject входа без login_hint; nil — случайная строка.
	NewSubject func() string
	// Now — часы провайдера (срок кода, iat и exp id_token); nil — time.Now.
	Now func() time.Time
}

// Secret — проверка client_secret точным совпадением, за постоянное время.
func Secret(want string) func(string) bool {
	return func(got string) bool { return subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1 }
}

// Provider — провайдер OpenID Connect: описание, ключи, страница входа и обмен кода. Поля-переключатели — сбои
// провайдера для тестов; на стенде e2e они не трогаются.
type Provider struct {
	opts   Options
	key    *rsa.PrivateKey
	signer jose.Signer

	mu     sync.Mutex
	grants map[string]grant

	// Broken — описание отдаёт 500 (провайдер недоступен).
	Broken atomic.Bool
	// Discoveries — сколько раз запросили описание; HoldDiscovery — пока канал не закрыт, ответ на описание ждёт
	// (медленный провайдер без пауз в тестах).
	Discoveries   atomic.Int32
	HoldDiscovery atomic.Pointer[chan struct{}]
	// TokenBroken — обмен кода отдаёт 500 (сбой провайдера, а не отказ в коде).
	TokenBroken atomic.Bool
	// OmitIDToken — обмен кода проходит, но в ответе нет id_token.
	OmitIDToken atomic.Bool
}

// Grant — выданный код: кому и для кого. Claims получает его при обмене.
type Grant struct {
	Code, ClientID, Subject string
}

type grant struct {
	Grant
	redirectURI, challenge, nonce string
	expires                       time.Time
}

// New — провайдер с новым ключом RSA.
func New(o Options) (*Provider, error) {
	if o.Issuer == "" {
		return nil, errors.New("oidcfake: issuer is required")
	}
	if o.KeyID == "" {
		o.KeyID = "k1"
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.NewSubject == nil {
		o.NewSubject = randomString
	}
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return nil, fmt.Errorf("oidcfake: generate key: %w", err)
	}
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: jose.JSONWebKey{Key: key, KeyID: o.KeyID}}, nil)
	if err != nil {
		return nil, fmt.Errorf("oidcfake: signer: %w", err)
	}
	return &Provider{opts: o, key: key, signer: signer, grants: map[string]grant{}}, nil
}

// Sign подписывает id_token ключом провайдера: стандартные утверждения и свои поверх. Тесты так делают и годный
// токен, и намеренно испорченный (чужая аудитория, истёкший срок).
func (p *Provider) Sign(std jwt.Claims, extra map[string]any) (string, error) {
	raw, err := jwt.Signed(p.signer).Claims(std).Claims(extra).Serialize()
	if err != nil {
		return "", fmt.Errorf("oidcfake: sign: %w", err)
	}
	return raw, nil
}

// Handler — HTTP провайдера: описание, ключи, страница входа и обмен кода.
func (p *Provider) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /.well-known/openid-configuration", p.discovery)
	mux.HandleFunc("GET /jwks", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, jose.JSONWebKeySet{Keys: []jose.JSONWebKey{
			{Key: &p.key.PublicKey, KeyID: p.opts.KeyID, Algorithm: string(jose.RS256), Use: "sig"},
		}})
	})
	mux.HandleFunc("GET /auth", p.authorize)
	mux.HandleFunc("POST /token", p.token)
	return mux
}

func (p *Provider) discovery(w http.ResponseWriter, _ *http.Request) {
	p.Discoveries.Add(1)
	if hold := p.HoldDiscovery.Load(); hold != nil {
		<-*hold
	}
	if p.Broken.Load() {
		http.Error(w, "down", http.StatusInternalServerError)
		return
	}
	iss := p.opts.Issuer
	writeJSON(w, http.StatusOK, map[string]any{
		"issuer":                                iss,
		"authorization_endpoint":                iss + "/auth",
		"token_endpoint":                        iss + "/token",
		"jwks_uri":                              iss + "/jwks",
		"response_types_supported":              []string{"code"},
		"subject_types_supported":               []string{"public"},
		"id_token_signing_alg_values_supported": []string{string(jose.RS256)},
		"code_challenge_methods_supported":      []string{"S256"},
	})
}

// authorize — «страница входа» провайдера: сразу возвращает человека на сайт с кодом.
func (p *Provider) authorize(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	// Возврат — только на зарегистрированный адрес, и берётся он из своего списка, а не из запроса.
	i := slices.Index(p.opts.Redirects, q.Get("redirect_uri"))
	if i < 0 {
		http.Error(w, "redirect_uri is not registered", http.StatusBadRequest)
		return
	}
	redirect, err := url.Parse(p.opts.Redirects[i])
	if err != nil {
		http.Error(w, "registered redirect_uri is not a URL", http.StatusInternalServerError)
		return
	}
	switch {
	case q.Get("response_type") != "code":
		http.Error(w, "only response_type=code", http.StatusBadRequest)
		return
	case p.opts.Clients[q.Get("client_id")] == nil:
		http.Error(w, "unknown client_id", http.StatusBadRequest)
		return
	case q.Get("code_challenge_method") != "S256" || q.Get("code_challenge") == "":
		http.Error(w, "PKCE S256 is required", http.StatusBadRequest)
		return
	case q.Get("state") == "":
		http.Error(w, "state is required", http.StatusBadRequest)
		return
	}
	back := redirect.Query()
	back.Set("state", q.Get("state"))
	subject := q.Get("login_hint")
	switch subject {
	case DenyHint:
		back.Set("error", "access_denied")
	case "":
		subject = p.opts.NewSubject()
	}
	if !back.Has("error") {
		code := randomString()
		now := p.opts.Now()
		p.mu.Lock()
		// Брошенные входы не копятся: стенд e2e живёт весь прогон, а код без обмена иначе лежал бы до конца.
		maps.DeleteFunc(p.grants, func(_ string, g grant) bool { return now.After(g.expires) })
		p.grants[code] = grant{
			Code: code, ClientID: q.Get("client_id"), Subject: subject,
			redirectURI: q.Get("redirect_uri"), challenge: q.Get("code_challenge"), nonce: q.Get("nonce"),
			expires: now.Add(codeLife),
		}
		p.mu.Unlock()
		back.Set("code", code)
	}
	redirect.RawQuery = back.Encode()
	http.Redirect(w, r, redirect.String(), http.StatusFound)
}

// token — обмен кода на id_token (его делает сервер API через golang.org/x/oauth2). Секрет клиента сверяется до
// кода: x/oauth2 при отказе пробует секрет вторым способом (в заголовке, затем в форме), и код не должен сгореть
// на первой попытке.
func (p *Provider) token(w http.ResponseWriter, r *http.Request) {
	if p.TokenBroken.Load() {
		http.Error(w, "down", http.StatusInternalServerError)
		return
	}
	if err := r.ParseForm(); err != nil {
		oauthError(w, "invalid_request")
		return
	}
	clientID, secret, ok := r.BasicAuth()
	if !ok {
		clientID, secret = r.PostForm.Get("client_id"), r.PostForm.Get("client_secret")
	}
	if check := p.opts.Clients[clientID]; check == nil || !check(secret) {
		oauthError(w, "invalid_client")
		return
	}
	code := r.PostForm.Get("code")
	p.mu.Lock()
	g, found := p.grants[code]
	delete(p.grants, code) // код одноразовый, и неудачная попытка его тоже сжигает
	p.mu.Unlock()
	now := p.opts.Now()
	if r.PostForm.Get("grant_type") != "authorization_code" || !found || now.After(g.expires) ||
		g.ClientID != clientID || g.redirectURI != r.PostForm.Get("redirect_uri") ||
		subtle.ConstantTimeCompare([]byte(Challenge(r.PostForm.Get("code_verifier"))), []byte(g.challenge)) != 1 {
		oauthError(w, "invalid_grant")
		return
	}
	resp := map[string]any{"access_token": randomString(), "token_type": "Bearer", "expires_in": 3600}
	if !p.OmitIDToken.Load() {
		raw, err := p.idToken(g, now)
		if errors.Is(err, errBadGrant) {
			oauthError(w, "invalid_grant")
			return
		}
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		resp["id_token"] = raw
	}
	writeJSON(w, http.StatusOK, resp)
}

var errBadGrant = errors.New("oidcfake: grant has no valid claims")

func (p *Provider) idToken(g grant, now time.Time) (string, error) {
	claims := map[string]any{}
	if p.opts.Claims != nil {
		extra, err := p.opts.Claims(g.Grant)
		if err != nil {
			return "", fmt.Errorf("%w: %w", errBadGrant, err)
		}
		maps.Copy(claims, extra)
	}
	if g.nonce != "" {
		claims["nonce"] = g.nonce
	}
	return p.Sign(jwt.Claims{
		Issuer: p.opts.Issuer, Subject: g.Subject, Audience: jwt.Audience{g.ClientID},
		IssuedAt: jwt.NewNumericDate(now), Expiry: jwt.NewNumericDate(now.Add(time.Hour)),
	}, claims)
}

// Challenge — code_challenge S256 для code_verifier (RFC 7636, 4.2).
func Challenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func oauthError(w http.ResponseWriter, code string) {
	writeJSON(w, http.StatusBadRequest, map[string]string{"error": code})
}

// writeJSON — заголовок до статуса: после WriteHeader он уже не уходит, и клиент OAuth не разобрал бы код ошибки.
func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil { //nomutant:conditionals-negation logging: только журнал, ответ уже ушёл
		// Статус уже отправлен; оборванный ответ сервер API увидит как ошибку обмена кода.
		fmt.Fprintln(os.Stderr, "oidcfake: write response:", err)
	}
}

func randomString() string {
	return rand.Text() // 26 знаков base32, 128 бит из crypto/rand
}
