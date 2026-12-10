package config

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"maps"
	"strings"
	"testing"
	"time"
)

func env(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestDefaults(t *testing.T) {
	t.Parallel()
	c, err := parse(env(map[string]string{"DATABASE_URL": "postgres://x"}))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if c.Env != EnvDevelopment || c.HTTPAddr != "127.0.0.1:8090" || c.DevAuth {
		t.Fatalf("defaults = %+v", c)
	}
	if c.SessionIdle != 30*24*time.Hour || c.SessionAbsolute != 180*24*time.Hour || c.InitDataMaxAge != 24*time.Hour {
		t.Fatalf("durations = %v %v %v", c.SessionIdle, c.SessionAbsolute, c.InitDataMaxAge)
	}
	if c.Telegram.Enabled() || c.Apple.Enabled() || c.Google.Enabled() {
		t.Fatal("providers must be off without an issuer")
	}
}

func TestProviders(t *testing.T) {
	t.Parallel()
	c, err := parse(env(map[string]string{
		"DATABASE_URL":          "postgres://x",
		"APPLE_OIDC_ISSUER":     "https://appleid.apple.com",
		"APPLE_OIDC_AUDIENCES":  "app.bundle, web.services ,",
		"APPLE_OIDC_CLIENT_ID":  "web.services",
		"GOOGLE_OIDC_ISSUER":    "http://127.0.0.1:9999",
		"GOOGLE_OIDC_AUDIENCES": "g",
	}))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if got := strings.Join(c.Apple.Audiences, "|"); got != "app.bundle|web.services" {
		t.Fatalf("audiences = %q", got)
	}
	if !c.Google.Enabled() {
		t.Fatal("local http issuer must be allowed outside production")
	}
}

// Правила окружения: ошибки называют переменную и приходят все сразу; вход подменой (DEV_AUTH) в бою — вход в
// любой аккаунт, сервер с ним не стартует, а на стенде он разрешён.
func TestParseRules(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name string
		vars map[string]string
		errs []string          // подстроки ошибки; пусто — разбор проходит, и ok верно
		ok   func(Config) bool // только без ошибок
	}{
		{"production refuses dev auth", map[string]string{"APP_ENV": "production", "DATABASE_URL": "postgres://x", "BOT_TOKEN": "t", "DEV_AUTH": "1"}, []string{"DEV_AUTH: forbidden"}, nil},
		{"staging allows dev auth", map[string]string{"APP_ENV": "staging", "DATABASE_URL": "postgres://x", "DEV_AUTH": "true"}, nil, func(c Config) bool { return c.DevAuth }},
		{"unknown env and idle longer than absolute", map[string]string{"APP_ENV": "prod", "DATABASE_URL": "x", "SESSION_IDLE": "48h", "SESSION_ABSOLUTE": "24h"}, []string{"APP_ENV: unknown", "longer than SESSION_ABSOLUTE"}, nil},
		{"errors are collected", map[string]string{
			"APP_ENV":              "production",
			"DEV_AUTH":             "maybe",
			"SESSION_IDLE":         "-1h",
			"INIT_DATA_MAX_AGE":    "soon",
			"TELEGRAM_OIDC_ISSUER": "http://127.0.0.1:1",
			"APPLE_OIDC_ISSUER":    "https://appleid.apple.com",
		}, []string{"DATABASE_URL", "BOT_TOKEN", "DEV_AUTH: not a boolean", "SESSION_IDLE", "INIT_DATA_MAX_AGE", "TELEGRAM_OIDC_ISSUER: must be an https URL", "APPLE_OIDC_AUDIENCES: required"}, nil},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			got, err := parse(env(c.vars))
			if len(c.errs) == 0 {
				if err != nil || !c.ok(got) {
					t.Fatalf("%+v, %v", got, err)
				}
				return
			}
			if err == nil {
				t.Fatal("want error")
			}
			for _, want := range c.errs {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("error does not mention %q:\n%v", want, err)
				}
			}
		})
	}
}

func TestEssayScoring(t *testing.T) {
	t.Parallel()
	base := func(extra map[string]string) map[string]string {
		m := map[string]string{"DATABASE_URL": "postgres://x", "BOT_TOKEN": "t"}
		maps.Copy(m, extra)
		return m
	}
	ok := []struct {
		vars   map[string]string
		scorer string
	}{
		{base(nil), ScorerOff},
		{base(map[string]string{"ANTHROPIC_API_KEY": "k"}), ScorerAnthropic},
		{base(map[string]string{"APP_ENV": "production", "ANTHROPIC_API_KEY": "k"}), ScorerAnthropic},
		{base(map[string]string{"ESSAY_SCORER": "fake"}), ScorerFake},
		{base(map[string]string{"APP_ENV": "test", "ESSAY_SCORER": "anthropic", "ANTHROPIC_API_KEY": "k", "ANTHROPIC_BASE_URL": "http://127.0.0.1:5555"}), ScorerAnthropic},
		{base(map[string]string{"ESSAY_SCORER": "off", "ANTHROPIC_API_KEY": "k"}), ScorerOff},
		{base(map[string]string{"APP_ENV": "test"}), ScorerFake},
		{base(map[string]string{"APP_ENV": "staging"}), ScorerOff},
	}
	for _, c := range ok {
		got, err := parse(env(c.vars))
		if err != nil || got.Essay.Scorer != c.scorer || got.Essay.Model != "claude-sonnet-5-5" {
			t.Errorf("%v: %+v, %v; want scorer %s", c.vars, got.Essay, err, c.scorer)
		}
	}
	bad := []struct {
		vars map[string]string
		want string
	}{
		{base(map[string]string{"ESSAY_SCORER": "anthropic"}), "ANTHROPIC_API_KEY"},
		{base(map[string]string{"APP_ENV": "production", "ESSAY_SCORER": "fake"}), "ESSAY_SCORER"},
		{base(map[string]string{"APP_ENV": "staging", "ESSAY_SCORER": "fake"}), "ESSAY_SCORER"},
		{base(map[string]string{"ESSAY_SCORER": "openai"}), "ESSAY_SCORER"},
		{base(map[string]string{"ANTHROPIC_API_KEY": "k", "ANTHROPIC_BASE_URL": "https://proxy.example.com"}), "ANTHROPIC_BASE_URL"},
		{base(map[string]string{"APP_ENV": "production", "ANTHROPIC_API_KEY": "k", "ANTHROPIC_BASE_URL": "http://127.0.0.1:1"}), "ANTHROPIC_BASE_URL"},
		{base(map[string]string{"ANTHROPIC_API_KEY": "k", "ANTHROPIC_BASE_URL": "http://localhost:1"}), "ANTHROPIC_BASE_URL"},
		// Без цены модели потолок трат не работал бы.
		{base(map[string]string{"ANTHROPIC_API_KEY": "k", "ESSAY_MODEL": "claude-unknown-9"}), "ESSAY_MODEL: no price"},
	}
	for _, c := range bad {
		if _, err := parse(env(c.vars)); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v: err %v, want %s", c.vars, err, c.want)
		}
	}
}

// Потолок трат на оценку эссе: по умолчанию $5 в день и $50 в месяц (решение Даши 10.12.2026), сумма — в
// миллионных долях доллара; не число, меньше нуля, больше миллиона и дневной больше месячного — сервер не стартует.
func TestEssayBudget(t *testing.T) {
	t.Parallel()
	c, err := parse(env(map[string]string{"DATABASE_URL": "postgres://x"}))
	if err != nil || c.Essay.DailyBudgetMicros != 5_000_000 || c.Essay.MonthlyBudgetMicros != 50_000_000 {
		t.Fatalf("defaults: %+v, %v", c.Essay, err)
	}
	c, err = parse(env(map[string]string{"DATABASE_URL": "postgres://x", "ESSAY_BUDGET_DAILY_USD": " 12.50 ", "ESSAY_BUDGET_MONTHLY_USD": "1e2"}))
	if err != nil || c.Essay.DailyBudgetMicros != 12_500_000 || c.Essay.MonthlyBudgetMicros != 100_000_000 {
		t.Fatalf("dollars: %+v, %v", c.Essay, err)
	}
	for _, v := range []string{"five", "-1", "NaN", "1000000.01", "Inf"} {
		_, err := parse(env(map[string]string{"DATABASE_URL": "postgres://x", "ESSAY_BUDGET_MONTHLY_USD": v}))
		if err == nil || !strings.Contains(err.Error(), "ESSAY_BUDGET_MONTHLY_USD: want dollars") {
			t.Errorf("%q: err %v", v, err)
		}
	}
	_, err = parse(env(map[string]string{"DATABASE_URL": "postgres://x", "ESSAY_BUDGET_DAILY_USD": "60"}))
	if err == nil || !strings.Contains(err.Error(), "ESSAY_BUDGET_DAILY_USD: more than ESSAY_BUDGET_MONTHLY_USD") {
		t.Fatalf("daily over monthly: %v", err)
	}
}

func appleKeyPEM(t *testing.T) string {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
}

// Секрет клиента Apple — JWT, подписанный ключом .p8, со сроком не больше полугода: строкой в окружении он
// однажды молча протухнет. Поэтому ключ — да, готовая строка — нет.
func TestAppleClientSecretKey(t *testing.T) {
	t.Parallel()
	base := map[string]string{
		"DATABASE_URL": "postgres://x", "APPLE_OIDC_ISSUER": "https://appleid.apple.com",
		"APPLE_OIDC_AUDIENCES": "web.services", "APPLE_OIDC_CLIENT_ID": "web.services",
	}
	with := func(extra map[string]string) map[string]string {
		m := maps.Clone(base)
		maps.Copy(m, extra)
		return m
	}
	c, err := parse(env(with(map[string]string{"APPLE_OIDC_TEAM_ID": "TEAM123456", "APPLE_OIDC_KEY_ID": "KEY1234567", "APPLE_OIDC_PRIVATE_KEY": appleKeyPEM(t)})))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if k := c.Apple.SigningKey; k == nil || k.TeamID != "TEAM123456" || k.KeyID != "KEY1234567" || k.Key == nil {
		t.Fatalf("signing key = %+v", k)
	}
	for name, extra := range map[string]map[string]string{
		"static secret": {"APPLE_OIDC_CLIENT_SECRET": "eyJ..."},
		"partial key":   {"APPLE_OIDC_TEAM_ID": "TEAM123456"},
		"not a key":     {"APPLE_OIDC_TEAM_ID": "T", "APPLE_OIDC_KEY_ID": "K", "APPLE_OIDC_PRIVATE_KEY": "garbage"},
	} {
		if _, err := parse(env(with(extra))); err == nil {
			t.Errorf("%s: parse accepted it", name)
		}
	}
}
