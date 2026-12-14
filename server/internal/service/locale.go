package service

import (
	"context"
	"fmt"
	"strings"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// SetLocale меняет язык аккаунта: следующий запрос с любого устройства прочитает его из users.
func (s *Service) SetLocale(ctx context.Context, req *api.LocaleChoice) (*api.User, error) {
	p, err := principalFrom(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	// Собираем полный ответ до записи: отказ чтения identities не меняет язык при ответе 500.
	user, err := s.apiUser(qctx, p.user)
	if err != nil {
		return nil, err
	}
	if err := s.q.SetUserLocale(qctx, db.SetUserLocaleParams{UserID: p.user.ID, Locale: string(req.Locale)}); err != nil {
		return nil, fmt.Errorf("set user locale: %w", err)
	}
	user.Locale = req.Locale
	return &user, nil
}

// Правила языка нового аккаунта (PRODUCT.md, «Языки») — рядом: продуктовое решение, а не часть проверки входа.

// telegramLocale — язык интерфейса по языку Telegram. Языков интерфейса два; языки СНГ, которых у нас нет
// (белорусский, казахский, киргизский, узбекский, таджикский), — к русскому: аудитория русскоязычная (PRODUCT.md,
// «Users»). Остальное — английский; переключатель — в настройках.
func telegramLocale(languageCode string) api.Locale {
	lang, _, _ := strings.Cut(strings.ToLower(languageCode), "-")
	switch lang {
	case "ru", "be", "kk", "ky", "uz", "tg":
		return api.LocaleRu
	default:
		return api.LocaleEn
	}
}

// clientLocale — язык нового аккаунта вне мини-аппа: тот, что клиент выбрал по языку устройства. Нет поля —
// русский: аудитория русскоязычная (PRODUCT.md, «Users»).
func clientLocale(l api.OptLocale) api.Locale {
	return l.Or(api.LocaleRu)
}
