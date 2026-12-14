// Package service — обработчики API: реализация интерфейсов, сгенерированных ogen по договору
// (api.Handler и api.SecurityHandler).
package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgerrcode"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/ogen-go/ogen/ogenerrors"
	"golang.org/x/time/rate"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/auth"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
	"github.com/daryaleushkina/greprepapp/server/internal/httpx"
	"github.com/daryaleushkina/greprepapp/server/internal/pgerr"
	"github.com/daryaleushkina/greprepapp/server/internal/today"
	"github.com/daryaleushkina/greprepapp/server/internal/truncate"
)

// CookieName — кука сессии сайта и админки. Приставка __Host- требует Secure, Path=/ и запрещает Domain:
// куку нельзя подложить с поддомена (OWASP Session Management Cheat Sheet).
const CookieName = "__Host-session"

// touchEvery — как часто продлевать срок простоя сессии. Не на каждый запрос: иначе каждый запрос — запись.
// Короткий срок простоя продлевается чаще — на середине (touchInterval).
const touchEvery = time.Hour

// Ошибки клиента можно прислать и без входа, поэтому кроме лимита на адрес (app.go) у записи есть общий
// потолок: даже с тысяч адресов таблица растёт не быстрее него. Анонимным — своя, меньшая доля, чтобы поток
// без входа не вытеснял отчёты учеников. Лишние отчёты принимаются (204) и не записываются: клиент их не
// повторяет. Стек длиннее maxStoredStack обрезается — настоящий стек JS умещается в 1–3 тыс. знаков.
const (
	clientErrorsPerHour          = 1200
	clientErrorsBurst            = 200
	anonymousClientErrorsPerHour = 120
	anonymousClientErrorsBurst   = 30
	maxStoredStack               = 4000
	// Человек — 60 в час (вебу хватает: он шлёт не больше 20 со страницы), адрес без входа — 10 в час.
	userClientErrorsPerMinute    = 1
	userClientErrorsBurst        = 20
	addressClientErrorsPerMinute = 10.0 / 60
	addressClientErrorsBurst     = 5
)

// dbTimeout — срок любого запроса к базе из обработчика.
const dbTimeout = 5 * time.Second

// Service — все обработчики API.
type Service struct {
	cfg   config.Config
	pool  *pgxpool.Pool
	q     *db.Queries
	oidc  *auth.OIDC
	log   *slog.Logger
	now   func() time.Time
	zones locationCache
	// essays — оценка эссе: оценщик, пределы, потолок трат, предохранитель, идущие оценки (essay_eval.go).
	essays *essayRuntime
	// approved — счёт заданий конструктора по экзамену до смены версии контента (approved_cache.go).
	approved approvedCache

	clientErrors, anonymousClientErrors *rate.Limiter
	// Доли одного человека и одного адреса без входа: один клиент не выбирает общий потолок за всех.
	userClientErrors, addressClientErrors *httpx.Limiter
	droppedClientErrors                   rate.Sometimes
	// limits — квоты на аккаунт по группам операций (ratelimit.go).
	limits *userLimits
}

var (
	_ api.Handler         = (*Service)(nil)
	_ api.SecurityHandler = (*Service)(nil)
)

// Options — подмены зависимостей сервиса в тестах: оценщика и пределов оценки эссе. Бой собирает сервис без них, а
// тесты пишут свои Option рядом с собой: функция, нужная только тестам, в коде сервиса была бы мёртвой (deadcode в
// гейте).
type Options struct {
	// EssayScorer — свой оценщик эссе вместо выбранного настройками; nil — по настройкам (выключенная оценка — пустой
	// cfg.Essay.Scorer).
	EssayScorer essay.Scorer
	// EssayLimits — сроки и пределы оценки; до подмен — DefaultEssayLimits.
	EssayLimits EssayLimits
}

// Option — подмена в Options.
type Option func(*Options)

// New — обработчики поверх пула соединений. now — часы (в тестах подменяются).
func New(cfg config.Config, pool *pgxpool.Pool, oidc *auth.OIDC, log *slog.Logger, now func() time.Time, opts ...Option) *Service {
	if now == nil {
		now = time.Now
	}
	o := Options{EssayLimits: DefaultEssayLimits()}
	for _, opt := range opts {
		opt(&o)
	}
	if o.EssayScorer == nil {
		o.EssayScorer = newEssayScorer(cfg.Essay)
	}
	return &Service{
		cfg: cfg, pool: pool, q: db.New(pool), oidc: oidc, now: now,
		// Обёртка идемпотентна: request_id из контекста в каждой записи сервиса, кто бы ни собрал журнал.
		log:                   httpx.Logger(log),
		essays:                newEssayRuntime(cfg.Essay, o.EssayScorer, o.EssayLimits),
		clientErrors:          rate.NewLimiter(rate.Every(time.Hour/clientErrorsPerHour), clientErrorsBurst),
		anonymousClientErrors: rate.NewLimiter(rate.Every(time.Hour/anonymousClientErrorsPerHour), anonymousClientErrorsBurst),
		droppedClientErrors:   rate.Sometimes{Interval: time.Minute},
		userClientErrors:      httpx.NewLimiter(userClientErrorsPerMinute, userClientErrorsBurst),
		addressClientErrors:   httpx.NewLimiter(addressClientErrorsPerMinute, addressClientErrorsBurst),
		limits:                newUserLimits(),
	}
}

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
	idle := s.sessionIdle(row.ClientKind)
	if every := touchInterval(idle); now.Sub(row.LastSeenAt) > every {
		// Продление — по возможности: его сбой не валит запрос с живой сессией, до конца срока ещё далеко.
		_, err := s.q.TouchSession(qctx, db.TouchSessionParams{Now: now, IdleExpiresAt: now.Add(idle), TokenHash: hash, SeenBefore: now.Add(-every)})
		if err != nil {
			s.log.LogAttrs(ctx, slog.LevelWarn, "touch session failed", slog.String("error", err.Error()))
		}
	}
	user := db.User{ID: row.ID, Name: row.Name, Role: row.Role, Locale: row.Locale, CreatedAt: row.CreatedAt, ActiveExam: row.ActiveExam}
	httpx.FromContext(ctx).SetUser(user.ID.String())
	return context.WithValue(ctx, principalKey{}, principal{user: user, tokenHash: hash}), nil
}

// telegramSessionIdle — простой сессии мини-аппа. Токен живёт только в памяти webview: после закрытия его
// никто не предъявит, а новый запуск входит заново по initData. 30 дней сайта оставляли бы «живую» строку на
// каждое открытие на месяц. Но и срок initData (сутки) мал: свёрнутый на ночь мини-апп после него не вошёл бы
// заново — initData к тому времени тоже протухла. Неделя покрывает свёрнутый мини-апп; дольше — экран
// «откройте заново» (веб, init_data_expired).
const telegramSessionIdle = 7 * 24 * time.Hour

// sessionIdle — срок простоя сессии по виду клиента.
func (s *Service) sessionIdle(clientKind string) time.Duration {
	if clientKind == string(api.ClientKindTelegram) {
		return min(s.cfg.SessionIdle, telegramSessionIdle)
	}
	return s.cfg.SessionIdle
}

// touchInterval — раз в час, а при коротком простое — на его середине, чтобы работа продлевала сессию.
func touchInterval(idle time.Duration) time.Duration {
	return min(touchEvery, idle/2)
}

// GetHealth — сервер жив и база отвечает.
func (s *Service) GetHealth(ctx context.Context) (*api.Health, error) {
	pctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := s.pool.Ping(pctx); err != nil {
		return nil, apperr.New(apperr.Unavailable, "database unavailable", err)
	}
	return &api.Health{Status: api.HealthStatusOk, Version: s.cfg.Version}, nil
}

// SignInWithTelegramMiniApp — вход из мини-аппа по initData; токен — в теле, мини-апп держит его в памяти.
func (s *Service) SignInWithTelegramMiniApp(ctx context.Context, req *api.TelegramMiniAppSignIn) (*api.Session, error) {
	data, err := auth.VerifyInitData(req.InitData, s.cfg.BotToken, s.cfg.InitDataMaxAge, s.now())
	if errors.Is(err, auth.ErrInitDataExpired) {
		return nil, apperr.New(apperr.InitDataExpired, "init data expired", err)
	}
	if err != nil {
		return nil, apperr.New(apperr.InvalidInitData, "init data rejected", err)
	}
	id := auth.Identity{Provider: "telegram", Subject: fmt.Sprint(data.User.ID), Name: data.User.DisplayName()}
	res, err := s.signIn(ctx, signInRequest{
		identity:   id,
		locale:     auth.Locale(data.User.LanguageCode),
		transport:  api.SessionTransportBearer,
		clientKind: api.ClientKindTelegram,
	})
	if err != nil {
		return nil, err
	}
	return &res.Response, nil
}

// SignInWithIdToken — вход по id_token, полученному на устройстве.
func (s *Service) SignInWithIdToken(ctx context.Context, req *api.IdTokenSignIn) (*api.SessionHeaders, error) {
	id, err := s.oidc.VerifyIDToken(ctx, string(req.Provider), req.IdToken, req.Nonce)
	if err != nil {
		return nil, oidcError(err)
	}
	if id.Name == "" {
		id.Name = req.DisplayName.Or("")
	}
	return s.signIn(ctx, signInRequest{
		identity:       id,
		locale:         clientLocale(req.Locale),
		transport:      req.Transport,
		clientKind:     req.ClientKind.Or(defaultClientKind(req.Transport)),
		oneTimeIDToken: true,
	})
}

// useIDToken — каждый id_token принимается один раз: повтор (перехват, двойная отправка) — отказ. Идёт в одной
// транзакции с созданием сессии: сбой входа после отметки откатывает и её, и повтор тем же токеном впускает.
func useIDToken(ctx context.Context, q *db.Queries, id auth.Identity) error {
	n, err := q.UseIDToken(ctx, db.UseIDTokenParams{TokenHash: id.TokenHash, ExpiresAt: id.Expiry})
	if err != nil {
		return fmt.Errorf("use id token: %w", err)
	}
	if n == 0 {
		return apperr.New(apperr.InvalidIDToken, "id token rejected", errors.New("id token already used"))
	}
	return nil
}

// SignInWithAuthorizationCode — вход по коду авторизации: обмен на сервере, секрет на устройство не уходит.
func (s *Service) SignInWithAuthorizationCode(ctx context.Context, req *api.AuthorizationCodeSignIn) (*api.SessionHeaders, error) {
	id, err := s.oidc.ExchangeCode(ctx, string(req.Provider), req.Code, req.CodeVerifier, req.RedirectUri, req.Nonce.Or(""))
	if err != nil {
		return nil, oidcError(err)
	}
	return s.signIn(ctx, signInRequest{
		identity:   id,
		locale:     clientLocale(req.Locale),
		transport:  req.Transport,
		clientKind: req.ClientKind.Or(defaultClientKind(req.Transport)),
	})
}

// SignInForDevelopment — вход подменой. В бою выключен (config запрещает DEV_AUTH с production), и
// путь отвечает 404, как будто его нет.
func (s *Service) SignInForDevelopment(ctx context.Context, req *api.DevSignIn) (*api.SessionHeaders, error) {
	if !s.cfg.DevAuth || s.cfg.Env == config.EnvProduction {
		return nil, apperr.New(apperr.NotFound, "not found", nil)
	}
	return s.signIn(ctx, signInRequest{
		identity:   auth.Identity{Provider: "dev", Subject: req.Name, Name: req.Name},
		locale:     clientLocale(req.Locale),
		role:       string(req.Role.Or(api.RoleUser)),
		transport:  req.Transport,
		clientKind: req.ClientKind.Or(defaultClientKind(req.Transport)),
	})
}

// clientLocale — язык нового аккаунта вне мини-аппа: тот, что клиент выбрал по языку устройства. Нет
// поля — русский: аудитория русскоязычная (PRODUCT.md, «Users»).
func clientLocale(l api.OptLocale) string {
	return string(l.Or(api.LocaleRu))
}

func defaultClientKind(t api.SessionTransport) api.ClientKind {
	if t == api.SessionTransportCookie {
		return api.ClientKindWeb
	}
	return api.ClientKindIos
}

func oidcError(err error) error {
	switch {
	case errors.Is(err, auth.ErrProviderUnavailable):
		return apperr.New(apperr.ProviderUnavailable, "identity provider unavailable", err)
	case errors.Is(err, auth.ErrRedirectNotAllowed):
		return apperr.Invalid("redirect uri not allowed", err)
	default:
		return apperr.New(apperr.InvalidIDToken, "id token rejected", err)
	}
}

type signInRequest struct {
	identity   auth.Identity
	locale     string
	role       string // только для входа подменой; пусто — не трогать
	transport  api.SessionTransport
	clientKind api.ClientKind
	// oneTimeIDToken — id_token, предъявленный устройством: принимается один раз (useIDToken в транзакции сессии).
	oneTimeIDToken bool
}

// signIn находит или заводит аккаунт по способу входа и открывает сессию. Новый способ входа сам к
// существующему аккаунту не прирастает: привязка — только из настроек, когда человек уже вошёл
// (PRODUCT.md, «Stack», решение Даши 06.10.2026).
func (s *Service) signIn(ctx context.Context, r signInRequest) (*api.SessionHeaders, error) {
	tctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()

	user, err := s.findOrCreateUser(tctx, r)
	if err != nil {
		return nil, err
	}
	now := s.now()
	token, hash := auth.NewSessionToken()
	idle := now.Add(s.sessionIdle(string(r.clientKind)))
	absolute := now.Add(s.cfg.SessionAbsolute)
	err = pgx.BeginFunc(tctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		if r.oneTimeIDToken {
			if err := useIDToken(tctx, q, r.identity); err != nil {
				return err
			}
		}
		if err := q.CreateSession(tctx, db.CreateSessionParams{
			TokenHash:         hash,
			UserID:            user.ID,
			ClientKind:        string(r.clientKind),
			Now:               now,
			IdleExpiresAt:     idle,
			AbsoluteExpiresAt: absolute,
		}); err != nil {
			return fmt.Errorf("create session: %w", err)
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("open session: %w", err)
	}
	httpx.FromContext(ctx).SetUser(user.ID.String())

	apiUser, err := s.apiUser(tctx, user)
	if err != nil {
		return nil, err
	}
	res := &api.SessionHeaders{Response: api.Session{ExpiresAt: idle, User: apiUser}}
	if r.transport == api.SessionTransportCookie {
		res.SetCookie = api.NewOptString(sessionCookie(token, absolute.Sub(now)).String())
	} else {
		res.Response.Token = api.NewOptString(token)
	}
	return res, nil
}

func (s *Service) findOrCreateUser(ctx context.Context, r signInRequest) (db.User, error) {
	// Две попытки: если два первых входа одного человека пришли одновременно, второй упрётся в
	// уникальность способа входа — тогда аккаунт уже есть, и его надо просто прочитать.
	for range 2 {
		user, err := s.q.GetUserByIdentity(ctx, db.GetUserByIdentityParams{Provider: r.identity.Provider, Subject: r.identity.Subject})
		if err == nil {
			if r.role != "" && r.role != user.Role {
				if err := s.q.SetUserRole(ctx, db.SetUserRoleParams{ID: user.ID, Role: r.role}); err != nil {
					return db.User{}, fmt.Errorf("set dev role: %w", err)
				}
				user.Role = r.role
			}
			return user, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return db.User{}, fmt.Errorf("find user by identity: %w", err)
		}
		user, err = s.createUser(ctx, r)
		if isUniqueViolation(err) {
			continue
		}
		return user, err
	}
	return db.User{}, errors.New("find or create user: identity raced twice")
}

func (s *Service) createUser(ctx context.Context, r signInRequest) (db.User, error) {
	var user db.User
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		name := r.identity.Name
		if name == "" {
			name = providerTitle(r.identity.Provider)
		}
		role := r.role
		if role == "" {
			role = string(api.RoleUser)
		}
		var err error
		user, err = q.CreateUser(ctx, db.CreateUserParams{Name: name, Role: role, Locale: r.locale})
		if err != nil {
			return fmt.Errorf("create user: %w", err)
		}
		err = q.CreateIdentity(ctx, db.CreateIdentityParams{Provider: r.identity.Provider, Subject: r.identity.Subject, UserID: user.ID})
		if err != nil {
			return fmt.Errorf("create identity: %w", err)
		}
		return nil
	})
	if err != nil {
		return db.User{}, fmt.Errorf("create user with identity: %w", err)
	}
	return user, nil
}

func providerTitle(provider string) string {
	switch provider {
	case "apple":
		return "Apple"
	case "google":
		return "Google"
	default:
		return "Telegram"
	}
}

// isUniqueViolation — запись нарушила уникальный индекс: строку с тем же ключом успели вставить раньше.
func isUniqueViolation(err error) bool {
	return pgerr.Is(err, pgerrcode.UniqueViolation)
}

// isUnstorableText — база не принимает символ текста: NUL или неверный UTF-8 (22021; NUL в JSON — «\u0000») или
// символ, которого нет в кодировке базы (22P05). Это неверный ввод любого текстового поля, а не поломка сервера:
// 400, а не 500 с записью Error.
func isUnstorableText(err error) bool {
	return pgerr.Is(err, pgerrcode.CharacterNotInRepertoire, pgerrcode.UntranslatableCharacter)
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

func (s *Service) apiUser(ctx context.Context, u db.User) (api.User, error) {
	activeExam := api.NilActiveExam{Null: true}
	if u.ActiveExam != nil {
		activeExam.SetTo(api.ActiveExam(*u.ActiveExam))
	}
	ids, err := s.q.ListIdentities(ctx, u.ID)
	if err != nil {
		return api.User{}, fmt.Errorf("list identities: %w", err)
	}
	linked := make([]api.LinkedIdentity, 0, len(ids))
	for _, id := range ids {
		linked = append(linked, api.LinkedIdentity{Provider: api.IdentityProvider(id.Provider), LinkedAt: id.CreatedAt})
	}
	return api.User{
		ID:         u.ID,
		Name:       u.Name,
		Role:       api.Role(u.Role),
		Locale:     api.Locale(u.Locale),
		Identities: linked,
		ActiveExam: activeExam,
	}, nil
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

// GetMe — кто вошёл.
func (s *Service) GetMe(ctx context.Context) (*api.User, error) {
	p, err := principalFrom(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	u, err := s.apiUser(qctx, p.user)
	if err != nil {
		return nil, err
	}
	return &u, nil
}

// GetToday — лента шагов на сегодня.
func (s *Service) GetToday(ctx context.Context) (*api.Today, error) {
	p, err := principalFrom(ctx)
	if err != nil {
		return nil, err
	}
	plan := today.ForNewUser(s.now(), p.user.Locale)
	steps := make([]api.TodayStep, 0, len(plan.Steps))
	for _, st := range plan.Steps {
		steps = append(steps, api.TodayStep{
			ID:      st.ID,
			Section: api.Section(st.Section),
			Title:   st.Title,
			Minutes: st.Minutes,
			State:   api.StepState(st.State),
		})
	}
	return &api.Today{Date: plan.Date, Steps: steps}, nil
}

// ReportClientError — ошибка на клиенте; можно и без входа.
func (s *Service) ReportClientError(ctx context.Context, req *api.ClientError) error {
	var userID *uuid.UUID
	if p, err := principalFrom(ctx); err == nil {
		userID = &p.user.ID
	}
	var allowed bool
	if userID != nil {
		ok, _ := s.userClientErrors.Allow(userID.String())
		allowed = ok && s.clientErrors.Allow()
	} else {
		ok, _ := s.addressClientErrors.Allow(httpx.FromContext(ctx).Client)
		allowed = ok && s.anonymousClientErrors.Allow() && s.clientErrors.Allow()
	}
	if !allowed {
		s.droppedClientErrors.Do(func() {
			s.log.LogAttrs(ctx, slog.LevelWarn, "client errors over the cap: not stored", slog.Bool("anonymous", userID == nil))
		})
		return nil
	}
	if stack, ok := req.Stack.Get(); ok {
		req.Stack.SetTo(truncate.Runes(stack, maxStoredStack))
	}
	// Отчёт о сбое не теряется из-за NUL в тексте (база его не хранит): символ заменяется знаком замены.
	req.Message = storableText(req.Message)
	for _, field := range []*api.OptString{&req.Stack, &req.Route, &req.RequestId} {
		if v, ok := field.Get(); ok {
			field.SetTo(storableText(v))
		}
	}
	req.AppVersion = storableText(req.AppVersion)
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	err := s.q.InsertClientError(qctx, db.InsertClientErrorParams{
		UserID:     userID,
		RequestID:  optPtr(req.RequestId),
		Message:    req.Message,
		Stack:      optPtr(req.Stack),
		Route:      optPtr(req.Route),
		ClientKind: string(req.ClientKind),
		AppVersion: req.AppVersion,
		OccurredAt: req.OccurredAt,
	})
	if err != nil {
		return fmt.Errorf("insert client error: %w", err)
	}
	return nil
}

func optPtr(o api.OptString) *string {
	if v, ok := o.Get(); ok {
		return &v
	}
	return nil
}

// GetReviewQueue — очередь контента на проверку; только для роли admin.
func (s *Service) GetReviewQueue(ctx context.Context) (*api.ReviewQueue, error) {
	p, err := principalFrom(ctx)
	if err != nil {
		return nil, err
	}
	if p.user.Role != string(api.RoleAdmin) {
		return nil, apperr.Denied("admin only")
	}
	return &api.ReviewQueue{Items: []api.ReviewItem{}}, nil
}

// NewError — тело, статус и Retry-After для любой ошибки обработчика или проверки входа.
func (s *Service) NewError(ctx context.Context, err error) *api.ErrorStatusCodeWithHeaders {
	e := classify(err)
	status := e.Status()
	if status >= http.StatusInternalServerError && e.Code != apperr.Unavailable && e.Code != apperr.ProviderUnavailable {
		s.log.LogAttrs(ctx, slog.LevelError, "handler error", slog.String("error", err.Error()))
	} else {
		level := slog.LevelInfo
		if status >= http.StatusInternalServerError {
			// Временная недоступность (база, провайдер входа) — не поломка кода, но её видно в журнале.
			level = slog.LevelWarn
		}
		s.log.LogAttrs(ctx, level, "client error", slog.String("code", string(e.Code)), slog.String("error", err.Error()))
	}
	out := &api.ErrorStatusCodeWithHeaders{
		StatusCode: status,
		Response:   api.Error{Code: string(e.Code), Message: e.Message, RequestId: httpx.FromContext(ctx).ID},
	}
	if e.RetryAfter > 0 {
		out.RetryAfter = api.NewOptInt(max(1, int(math.Ceil(e.RetryAfter.Seconds()))))
	}
	if e.Fragment != "" {
		out.Response.Fragment = api.NewOptString(e.Fragment)
	}
	return out
}

// classify — код, безопасный текст и срок повтора. Внутренние ошибки и тексты разбора ogen наружу не идут —
// подробности только в журнале (NewError пишет err целиком).
func classify(err error) *apperr.Error {
	if e, ok := apperr.As(err); ok {
		return e
	}
	// Тело больше предела (MaxBody без Content-Length) — 413, а не «неверный JSON» (RFC 9110 §15.5.14).
	if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
		return apperr.New(apperr.PayloadTooLarge, "request body too large", nil)
	}
	if _, ok := errors.AsType[*ogenerrors.SecurityError](err); ok {
		return apperr.New(apperr.Unauthorized, "sign in required", nil)
	}
	if isUnstorableText(err) {
		return apperr.New(apperr.BadRequest, "text contains a character that cannot be stored", nil)
	}
	switch ogenerrors.ErrorCode(err) {
	case http.StatusBadRequest:
		return apperr.New(apperr.BadRequest, "invalid request", nil)
	case http.StatusUnsupportedMediaType:
		return apperr.New(apperr.UnsupportedMediaType, "unsupported content type", nil)
	case http.StatusUnauthorized, http.StatusForbidden:
		return apperr.New(apperr.Unauthorized, "sign in required", nil)
	case http.StatusNotFound:
		return apperr.New(apperr.NotFound, "not found", nil)
	}
	return apperr.New(apperr.Internal, "internal error", nil)
}

// ErrorHandler — ошибки, которые ogen ловит до обработчика (тело не разобралось, лишнее поле, неверное
// значение, тело больше предела): код в формате договора, а не 500.
func (s *Service) ErrorHandler(ctx context.Context, w http.ResponseWriter, r *http.Request, err error) {
	e := s.NewError(ctx, err)
	if v, ok := e.RetryAfter.Get(); ok {
		w.Header().Set("Retry-After", strconv.Itoa(v))
	}
	httpx.WriteError(w, r, apperr.Code(e.Response.Code), e.Response.Message)
}

// storableText — текст без NUL, которого не хранит Postgres: NUL заменяется на U+FFFD.
func storableText(v string) string {
	return strings.ReplaceAll(v, "\x00", "\uFFFD")
}
