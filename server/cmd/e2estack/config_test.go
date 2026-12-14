package main

import (
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
)

// Стенд берёт умолчания боя из config.Parse, а не повторяет их: сроки сессий, модель и потолки оценки эссе — те же.
func TestStackConfig(t *testing.T) {
	t.Parallel()
	cfg, err := stackConfig("127.0.0.1:3601", "postgres://x/e2e", "123:bot", "http://127.0.0.1:3701", []string{"http://127.0.0.1:3501/auth/callback"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Env != config.EnvTest || !cfg.DevAuth || cfg.InitDataMaxAge != time.Hour || cfg.Version != "e2e" {
		t.Fatalf("stack settings: %+v", cfg)
	}
	if cfg.SessionIdle != 30*24*time.Hour || cfg.SessionAbsolute != 180*24*time.Hour {
		t.Fatalf("session defaults: %v, %v", cfg.SessionIdle, cfg.SessionAbsolute)
	}
	if cfg.Essay.Scorer != config.ScorerFake || cfg.Essay.Model != config.DefaultEssayModel ||
		cfg.Essay.DailyBudgetMicros != config.DefaultEssayDailyBudgetMicros || cfg.Essay.MonthlyBudgetMicros != config.DefaultEssayMonthlyBudgetMicros {
		t.Fatalf("essay defaults: %+v", cfg.Essay)
	}
	for name, p := range map[string]config.Provider{"telegram": cfg.Telegram, "apple": cfg.Apple, "google": cfg.Google} {
		if p.Issuer != "http://127.0.0.1:3701" || len(p.Audiences) != 1 || p.ClientID != p.Audiences[0] || p.ClientSecret != fakeClientSecret || len(p.RedirectURIs) != 1 {
			t.Errorf("%s provider: %+v", name, p)
		}
	}
	// Проверки конфига — те же, что у сервера: без базы стенд не поднимается.
	if _, err := stackConfig("127.0.0.1:3601", "", "123:bot", "http://127.0.0.1:3701", nil); err == nil {
		t.Fatal("stack without DATABASE_URL accepted")
	}
}
