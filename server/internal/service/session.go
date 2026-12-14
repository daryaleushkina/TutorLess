package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/ogen-go/ogen/ogenerrors"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/auth"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/httpx"
)

// CookieName — кука сессии сайта и админки. Приставка __Host- требует Secure, Path=/ и запрещает Domain:
// куку нельзя подложить с поддомена (OWASP Session Management Cheat Sheet).
const CookieName = "__Host-session"

// touchEvery — как часто продлевать срок простоя сессии. Не на каждый запрос: иначе каждый запрос — запись.
// Короткий срок простоя продлевается чаще — на середине (touchInterval).
const touchEvery = time.Hour

// principal — кто вошёл в этом запросе.
type principal struct {
	user      db.User
	tokenHash []byte
}

type principalKey struct{}

func principalFrom(ctx context.Context) (principal, error) {
	p, ok := ctx.Value(principalKey{}).(principal)
	if !ok {
		return principal{}, apperr.Unauthenticated(errors.New("no principal in context"))
	}
	return p, nil
}

// HandleBearerAuth — токен из заголовка Authorization (мини-апп, приложения).
func (s *Service) HandleBearerAuth(ctx context.Context, _ api.OperationName, t api.BearerAuth) (context.Context, error) {
	return s.authenticate(ctx, t.Token)
}

// HandleCookieAuth — токен из куки __Host-session (сайт, админка).
func (s *Service) HandleCookieAuth(ctx context.Context, _ api.OperationName, t api.CookieAuth) (context.Context, error) {
	return s.authenticate(ctx, t.APIKey)
}

// authenticate — общая проверка для Bearer и куки. ogen проверяет обе схемы подряд (Bearer первым) и пускает
// запрос, если подошла любая. Поэтому:
//   - Bearer главнее: кука того же запроса (общее хранилище кук WebView мини-аппа и браузера) не подменяет
//     человека, вошедшего по Bearer;
//   - нет или протух токен одной схемы — не отказ, а «эта схема не подошла» (ErrSkipServerSecurity): протухшая
//     кука не ломает живой Bearer. Не подошла ни одна — ogen отвечает 401 сам. Для ReportClientError в
//     договоре есть пустое требование, и он проходит без входа;
//   - сбой базы — не «вход закончился», а 503: иначе сайт выкидывал бы человека на вход при перезапуске базы.
func (s *Service) authenticate(ctx context.Context, token string) (context.Context, error) {
	if _, ok := ctx.Value(principalKey{}).(principal); ok {
		return ctx, ogenerrors.ErrSkipServerSecurity
	}
	hash, err := auth.ParseSessionToken(token)
	if err != nil {
		return ctx, ogenerrors.ErrSkipServerSecurity
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	// Срок сессии и продление — одними часами сервиса: тесты с подменёнными часами проверяют протухание.
	now := s.now()
	row, err := s.q.GetLiveSession(qctx, db.GetLiveSessionParams{TokenHash: hash, Now: now})
	if errors.Is(err, pgx.ErrNoRows) {
		return ctx, ogenerrors.ErrSkipServerSecurity
	}
	if err != nil {
		return ctx, apperr.New(apperr.Unavailable, "database unavailable", fmt.Errorf("load session: %w", err))
	}
	s.touch(qctx, hash, row.ClientKind, row.LastSeenAt, now)
	user := row.User
	httpx.FromContext(ctx).SetUser(user.ID.String())
	return context.WithValue(ctx, principalKey{}, principal{user: user, tokenHash: hash}), nil
}

// touch продлевает простой сессии не чаще touchInterval. Параллельные запросы одной сессии прочли один и тот же
// lastSeen: запись достаётся первому (условие SeenBefore в TouchSession), остальные ничего не пишут. Продление — по
// возможности: его сбой не валит запрос с живой сессией, до конца срока ещё далеко.
func (s *Service) touch(ctx context.Context, hash []byte, kind api.ClientKind, lastSeen, now time.Time) {
	idle := s.sessionIdle(kind)
	every := touchInterval(idle)
	if now.Sub(lastSeen) <= every {
		return
	}
	_, err := s.q.TouchSession(ctx, db.TouchSessionParams{Now: now, IdleExpiresAt: now.Add(idle), TokenHash: hash, SeenBefore: now.Add(-every)})
	if err != nil {
		s.log.LogAttrs(ctx, slog.LevelWarn, "touch session failed", slog.String("error", err.Error()))
	}
}

// telegramSessionIdle — простой сессии мини-аппа. Токен живёт только в памяти webview: после закрытия его
// никто не предъявит, а новый запуск входит заново по initData. 30 дней сайта оставляли бы «живую» строку на
// каждое открытие на месяц. Но и срок initData (сутки) мал: свёрнутый на ночь мини-апп после него не вошёл бы
// заново — initData к тому времени тоже протухла. Неделя покрывает свёрнутый мини-апп; дольше — экран
// «откройте заново» (веб, init_data_expired).
const telegramSessionIdle = 7 * 24 * time.Hour

// sessionIdle — срок простоя сессии по виду клиента.
func (s *Service) sessionIdle(clientKind api.ClientKind) time.Duration {
	if clientKind == api.ClientKindTelegram {
		return min(s.cfg.SessionIdle, telegramSessionIdle)
	}
	return s.cfg.SessionIdle
}

// touchInterval — раз в час, а при коротком простое — на его середине, чтобы работа продлевала сессию.
func touchInterval(idle time.Duration) time.Duration {
	return min(touchEvery, idle/2)
}

func sessionCookie(token string, maxAge time.Duration) *http.Cookie {
	return &http.Cookie{
		Name:     CookieName,
		Value:    token,
		Path:     "/",
		MaxAge:   int(maxAge.Seconds()),
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
	}
}

// expiredSessionCookie стирает куку сессии в браузере (Max-Age=0 в заголовке).
func expiredSessionCookie() *http.Cookie {
	return &http.Cookie{
		Name:     CookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
	}
}

// SignOut удаляет сессию сразу; на сайте ещё и стирает куку.
func (s *Service) SignOut(ctx context.Context) (*api.SignOutNoContent, error) {
	p, err := principalFrom(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	if err := s.q.DeleteSession(qctx, p.tokenHash); err != nil {
		return nil, fmt.Errorf("delete session: %w", err)
	}
	return &api.SignOutNoContent{SetCookie: api.NewOptString(expiredSessionCookie().String())}, nil
}

// SignOutOtherSessions — «Выйти на других устройствах»: украденная или забытая на чужом компьютере сессия
// гаснет сразу, текущая остаётся (решение Даши 10.12.2026).
func (s *Service) SignOutOtherSessions(ctx context.Context) error {
	p, err := principalFrom(ctx)
	if err != nil {
		return err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	if err := s.q.DeleteOtherSessions(qctx, db.DeleteOtherSessionsParams{UserID: p.user.ID, TokenHash: p.tokenHash}); err != nil {
		return fmt.Errorf("delete other sessions: %w", err)
	}
	return nil
}
