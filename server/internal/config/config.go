// Package config — настройки сервера из переменных окружения. Секреты — только здесь, из окружения;
// в репозитории — server/.env.example с пустыми значениями.
package config

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/essay"
)

// Env — где работает сервер. От него зависит, что разрешено: вход подменой — только не в бою.
type Env string

const (
	EnvDevelopment Env = "development"
	EnvTest        Env = "test"
	EnvStaging     Env = "staging"
	EnvProduction  Env = "production"
)

// Provider — настройки одного провайдера входа (Telegram, Apple, Google) по OpenID Connect.
// Пустой Issuer — провайдер выключен: кнопка входа отвечает provider_unavailable.
type Provider struct {
	Issuer string
	// Audiences — допустимые получатели id_token: у Apple на iPhone это bundle ID, на сайте — Services ID;
	// у Google — client ID сервера, который указывают и Credential Manager, и веб-кнопка.
	Audiences []string
	// ClientID и ClientSecret — для обмена кода на сервере (Telegram, Apple на сайте и Android).
	ClientID     string
	ClientSecret string
	// RedirectURIs — зарегистрированные у провайдера адреса возврата; чужой адрес в запросе — отказ.
	RedirectURIs []string
	// SigningKey — только у Apple: им сервер сам подписывает client_secret, вместо ClientSecret.
	SigningKey *SigningKey
}

// SigningKey — ключ «Sign in with Apple» (.p8). Готовый client_secret Apple — JWT со сроком не больше полугода:
// строкой в окружении он однажды молча протух бы, поэтому сервер подписывает его сам (auth.OIDC).
type SigningKey struct {
	TeamID string
	KeyID  string
	Key    *ecdsa.PrivateKey
}

// Enabled — провайдер настроен.
func (p Provider) Enabled() bool { return p.Issuer != "" }

type Config struct {
	Env         Env
	HTTPAddr    string
	DatabaseURL string
	// Version — коммит сборки; /api/health отдаёт его для сверки «в бою новое».
	Version string

	// BotToken — токен бота: им проверяется подпись initData мини-аппа.
	BotToken string
	// InitDataMaxAge — сколько живёт initData для входа. Мини-апп меняет её на сессию при каждом запуске.
	InitDataMaxAge time.Duration

	// DevAuth — вход подменой (/api/auth/dev) для локального запуска, e2e и стенда. В бою запрещён.
	DevAuth bool

	Telegram Provider
	Apple    Provider
	Google   Provider

	// SessionIdle и SessionAbsolute — сроки сессии. OWASP для приложений с низким риском приводит
	// простой 15–30 минут; у нас приложение для занятий урывками с телефона, и вход заново каждый день
	// противоречит «один шаг до дела» (PRODUCT.md). Поэтому долгие сроки, а взамен: в базе только хэш
	// токена, выход и «выйти на всех устройствах» удаляют сессию сразу, чувствительное — с повторным входом.
	SessionIdle     time.Duration
	SessionAbsolute time.Duration

	Essay EssayScoring
}

// Оценщики эссе (ESSAY_SCORER).
const (
	ScorerOff       = "off"
	ScorerAnthropic = "anthropic"
	ScorerFake      = "fake"
)

// AnthropicURL — единственный адрес Claude API в бою: наружу бэкенд ходит только на известные хосты (AGENTS.md).
const AnthropicURL = "https://api.anthropic.com"

// EssayScoring — оценка эссе моделью (X8–X10). Scorer: anthropic — Claude API по ключу, fake — подмена без сети
// (только разработка и тесты), off — оценка выключена и отвечает essay_scoring_unavailable. По умолчанию —
// anthropic, если ключ задан, иначе в APP_ENV=test — fake, а в остальных — off: ключ Даша создаёт к выкладке
// (решение Даши 09.12.2026).
type EssayScoring struct {
	Scorer string
	APIKey string
	// BaseURL — адрес Claude API; другой, чем AnthropicURL, — только подменный сервер тестов (http://127.0.0.1).
	BaseURL string
	// Model — модель оценки; калибровка подогнана под конкретную, и с другой оценка не ставится (service).
	Model string
	// Общий потолок трат на оценку эссе всех людей в миллионных долях доллара, за сутки и месяц UTC
	// (ESSAY_BUDGET_DAILY_USD, ESSAY_BUDGET_MONTHLY_USD; решение Даши 10.12.2026: $5 и $50). Исчерпан — оценка
	// недоступна всем до конца суток или месяца. Лимит в консоли Anthropic — отдельная страховка.
	DailyBudgetMicros   int64
	MonthlyBudgetMicros int64
}

// Потолок трат по умолчанию (решение Даши 10.12.2026): $5 в сутки, $50 в месяц.
const (
	DefaultEssayDailyBudgetMicros   int64 = 5_000_000
	DefaultEssayMonthlyBudgetMicros int64 = 50_000_000
)

// DefaultEssayModel — модель оценки эссе по умолчанию: под неё подогнаны калибровка и цена (essay.Prices).
const DefaultEssayModel = "claude-sonnet-5-5"

// Load читает окружение. Ошибка — с перечнем всего неверного сразу, чтобы чинить за один заход.
func Load() (Config, error) {
	return Parse(os.Getenv)
}

// Parse — настройки из переменных, которые отдаёт get, с теми же умолчаниями и проверками, что у сервера в бою. Стенд
// e2e задаёт ими свои переменные, а не собирает Config руками: новое умолчание или новая проверка доходит и до него
// (ревью s1 качество п. 9).
func Parse(get func(string) string) (Config, error) {
	var errs []error
	env := Env(strings.TrimSpace(get("APP_ENV")))
	if env == "" {
		env = EnvDevelopment
	}
	str := func(key, def string) string {
		if v := strings.TrimSpace(get(key)); v != "" {
			return v
		}
		return def
	}
	boolean := func(key string, def bool) bool {
		v := strings.TrimSpace(get(key))
		if v == "" {
			return def
		}
		b, err := strconv.ParseBool(v)
		if err != nil {
			errs = append(errs, fmt.Errorf("%s: not a boolean: %q", key, v))
			return def
		}
		return b
	}
	// dollars — сумма в долларах, хранится в миллионных долях. Потолок — миллион долларов: больше — опечатка, а не
	// предел, и в int64 микродолларов не переполнится.
	dollars := func(key string, defMicros int64) int64 {
		v := strings.TrimSpace(get(key))
		if v == "" {
			return defMicros
		}
		f, err := strconv.ParseFloat(v, 64)
		if err != nil || f < 0 || f > 1e6 || math.IsNaN(f) {
			errs = append(errs, fmt.Errorf("%s: want dollars from 0 to 1000000, like 5 or 12.50: %q", key, v))
			return 0
		}
		return int64(math.Round(f * 1e6))
	}
	duration := func(key string, def time.Duration) time.Duration {
		v := strings.TrimSpace(get(key))
		if v == "" {
			return def
		}
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 {
			errs = append(errs, fmt.Errorf("%s: not a positive duration: %q", key, v))
			return def
		}
		return d
	}
	list := func(key string) []string {
		var out []string
		for part := range strings.SplitSeq(get(key), ",") {
			if p := strings.TrimSpace(part); p != "" {
				out = append(out, p)
			}
		}
		return out
	}
	provider := func(prefix string) Provider {
		p := Provider{
			Issuer:       str(prefix+"_ISSUER", ""),
			Audiences:    list(prefix + "_AUDIENCES"),
			ClientID:     str(prefix+"_CLIENT_ID", ""),
			ClientSecret: str(prefix+"_CLIENT_SECRET", ""),
			RedirectURIs: list(prefix + "_REDIRECT_URIS"),
		}
		if p.Issuer == "" {
			return p
		}
		// http — только для подменного провайдера в тестах (httptest слушает 127.0.0.1), и не в бою.
		u, err := url.Parse(p.Issuer)
		local := err == nil && u.Scheme == "http" && u.Hostname() == "127.0.0.1" && env != EnvProduction
		if err != nil || u.Scheme != "https" && !local {
			errs = append(errs, fmt.Errorf("%s_ISSUER: must be an https URL: %q", prefix, p.Issuer))
		}
		if len(p.Audiences) == 0 {
			errs = append(errs, fmt.Errorf("%s_AUDIENCES: required when %s_ISSUER is set", prefix, prefix))
		}
		return p
	}

	c := Config{
		Env:             env,
		HTTPAddr:        str("HTTP_ADDR", "127.0.0.1:8090"),
		DatabaseURL:     str("DATABASE_URL", ""),
		Version:         str("APP_VERSION", "dev"),
		BotToken:        str("BOT_TOKEN", ""),
		InitDataMaxAge:  duration("INIT_DATA_MAX_AGE", 24*time.Hour),
		DevAuth:         boolean("DEV_AUTH", false),
		Telegram:        provider("TELEGRAM_OIDC"),
		Apple:           provider("APPLE_OIDC"),
		Google:          provider("GOOGLE_OIDC"),
		SessionIdle:     duration("SESSION_IDLE", 30*24*time.Hour),
		SessionAbsolute: duration("SESSION_ABSOLUTE", 180*24*time.Hour),
		Essay: EssayScoring{
			Scorer:  str("ESSAY_SCORER", ""),
			APIKey:  str("ANTHROPIC_API_KEY", ""),
			BaseURL: str("ANTHROPIC_BASE_URL", AnthropicURL),
			Model:   str("ESSAY_MODEL", DefaultEssayModel),

			DailyBudgetMicros:   dollars("ESSAY_BUDGET_DAILY_USD", DefaultEssayDailyBudgetMicros),
			MonthlyBudgetMicros: dollars("ESSAY_BUDGET_MONTHLY_USD", DefaultEssayMonthlyBudgetMicros),
		},
	}
	errs = append(errs, essayErrors(&c.Essay, env)...)

	switch c.Env {
	case EnvDevelopment, EnvTest, EnvStaging, EnvProduction:
	default:
		errs = append(errs, fmt.Errorf("APP_ENV: unknown %q (development, test, staging, production)", c.Env))
	}
	if c.DatabaseURL == "" {
		errs = append(errs, errors.New("DATABASE_URL: required"))
	}
	if c.Apple.ClientSecret != "" {
		errs = append(errs, errors.New("APPLE_OIDC_CLIENT_SECRET: Apple accepts only a short-lived JWT signed with the .p8 key; set APPLE_OIDC_TEAM_ID, APPLE_OIDC_KEY_ID and APPLE_OIDC_PRIVATE_KEY instead"))
	}
	team, keyID, keyPEM := str("APPLE_OIDC_TEAM_ID", ""), str("APPLE_OIDC_KEY_ID", ""), str("APPLE_OIDC_PRIVATE_KEY", "")
	switch {
	case team == "" && keyID == "" && keyPEM == "":
	case team == "" || keyID == "" || keyPEM == "":
		errs = append(errs, errors.New("APPLE_OIDC_TEAM_ID, APPLE_OIDC_KEY_ID, APPLE_OIDC_PRIVATE_KEY: set all three or none"))
	default:
		if key, err := parseP8(keyPEM); err != nil {
			errs = append(errs, fmt.Errorf("APPLE_OIDC_PRIVATE_KEY: %w", err))
		} else {
			c.Apple.SigningKey = &SigningKey{TeamID: team, KeyID: keyID, Key: key}
		}
	}
	if c.SessionIdle > c.SessionAbsolute {
		errs = append(errs, errors.New("SESSION_IDLE: longer than SESSION_ABSOLUTE"))
	}
	// Вход подменой в бою — это вход в любой аккаунт без пароля. Сервер с такой настройкой не стартует.
	if c.Env == EnvProduction && c.DevAuth {
		errs = append(errs, errors.New("DEV_AUTH: forbidden with APP_ENV=production"))
	}
	if c.Env == EnvProduction && c.BotToken == "" {
		errs = append(errs, errors.New("BOT_TOKEN: required with APP_ENV=production"))
	}
	if len(errs) > 0 {
		return Config{}, fmt.Errorf("config: %w", errors.Join(errs...))
	}
	return c, nil
}

// essayErrors — проверка настроек оценки эссе; пустой Scorer получает значение по умолчанию.
func essayErrors(e *EssayScoring, env Env) []error {
	var errs []error
	if e.Scorer == "" {
		switch {
		case e.APIKey != "":
			e.Scorer = ScorerAnthropic
		case env == EnvTest:
			// Тесты (гейты приложений поднимают сервер с APP_ENV=test) оценивают подменой: в сеть не ходят.
			e.Scorer = ScorerFake
		default:
			e.Scorer = ScorerOff
		}
	}
	switch e.Scorer {
	case ScorerOff:
	case ScorerAnthropic:
		if e.APIKey == "" {
			errs = append(errs, errors.New("ANTHROPIC_API_KEY: required with ESSAY_SCORER=anthropic"))
		}
		// http — только подменный сервер тестов на 127.0.0.1 и не в бою, как у OIDC.
		u, err := url.Parse(e.BaseURL)
		local := err == nil && u.Scheme == "http" && u.Hostname() == "127.0.0.1" && env != EnvProduction && env != EnvStaging
		if e.BaseURL != AnthropicURL && !local {
			errs = append(errs, fmt.Errorf("ANTHROPIC_BASE_URL: only %s outside tests: %q", AnthropicURL, e.BaseURL))
		}
	case ScorerFake:
		// Подмена ставит баллы по длине текста: на стенде и в бою она выдала бы людям выдуманную оценку.
		if env == EnvProduction || env == EnvStaging {
			errs = append(errs, fmt.Errorf("ESSAY_SCORER: fake is forbidden with APP_ENV=%s", env))
		}
	default:
		errs = append(errs, fmt.Errorf("ESSAY_SCORER: unknown %q (anthropic, fake, off)", e.Scorer))
	}
	if strings.TrimSpace(e.Model) == "" {
		errs = append(errs, errors.New("ESSAY_MODEL: empty"))
	}
	// Без цены модели потолок трат молча не работал бы: настоящая модель — только из таблицы цен.
	if _, ok := essay.PriceOf(e.Model); e.Scorer == ScorerAnthropic && !ok {
		errs = append(errs, fmt.Errorf("ESSAY_MODEL: no price for %q (internal/essay/price.go)", e.Model))
	}
	if e.DailyBudgetMicros > e.MonthlyBudgetMicros {
		errs = append(errs, errors.New("ESSAY_BUDGET_DAILY_USD: more than ESSAY_BUDGET_MONTHLY_USD"))
	}
	return errs
}

// parseP8 — ключ .p8 Apple (PKCS #8, P-256). В файле окружения многострочное значение неудобно, поэтому
// принимаются и PEM целиком, и PEM с «\n» вместо переводов строки, и одна строка base64 без заголовков.
func parseP8(v string) (*ecdsa.PrivateKey, error) {
	v = strings.ReplaceAll(v, `\n`, "\n")
	var der []byte
	if block, _ := pem.Decode([]byte(v)); block != nil {
		der = block.Bytes
	} else {
		b, err := base64.StdEncoding.DecodeString(strings.Join(strings.Fields(v), ""))
		if err != nil {
			return nil, errors.New("neither PEM nor base64")
		}
		der = b
	}
	key, err := x509.ParsePKCS8PrivateKey(der)
	if err != nil {
		return nil, fmt.Errorf("not a PKCS #8 key: %w", err)
	}
	ec, ok := key.(*ecdsa.PrivateKey)
	if !ok || ec.Curve != elliptic.P256() {
		return nil, errors.New("not a P-256 key")
	}
	return ec, nil
}
