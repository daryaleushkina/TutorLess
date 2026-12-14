package service

import (
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
)

// Язык нового аккаунта: по языку Telegram — языки СНГ к русскому, остальное — английский; вне мини-аппа — выбор
// клиента, без него — русский.
func TestNewAccountLocale(t *testing.T) {
	t.Parallel()
	for code, want := range map[string]api.Locale{"ru": api.LocaleRu, "ru-RU": api.LocaleRu, "kk": api.LocaleRu, "uz": api.LocaleRu, "en": api.LocaleEn, "de": api.LocaleEn, "": api.LocaleEn} {
		if got := telegramLocale(code); got != want {
			t.Errorf("telegramLocale(%q) = %q, want %q", code, got, want)
		}
	}
	if clientLocale(api.OptLocale{}) != api.LocaleRu || clientLocale(api.NewOptLocale(api.LocaleEn)) != api.LocaleEn {
		t.Error("clientLocale: without a choice — ru, with one — the choice")
	}
}
