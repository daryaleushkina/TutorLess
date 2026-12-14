package service

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgerrcode"
	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/auth"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/httpx"
	"github.com/daryaleushkina/greprepapp/server/internal/pgerr"
)

// SignInWithTelegramMiniApp — вход из мини-аппа по initData; токен — в теле, мини-апп держит его в памяти.
func (s *Service) SignInWithTelegramMiniApp(ctx context.Context, req *api.TelegramMiniAppSignIn) (*api.Session, error) {
	data, err := auth.VerifyInitData(req.InitData, s.cfg.BotToken, s.cfg.InitDataMaxAge, s.now())
	if errors.Is(err, auth.ErrInitDataExpired) {
		return nil, apperr.New(apperr.InitDataExpired, "init data expired", err)
	}
	if err != nil {
		return nil, apperr.New(apperr.InvalidInitData, "init data rejected", err)
	}
	id := auth.Identity{Provider: auth.ProviderTelegram, Subject: fmt.Sprint(data.User.ID), Name: data.User.DisplayName()}
	res, err := s.signIn(ctx, signInRequest{
		identity:   id,
		locale:     telegramLocale(data.User.LanguageCode),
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
	id, err := s.oidc.VerifyIDToken(ctx, auth.Provider(req.Provider), req.IdToken, req.Nonce)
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
	id, err := s.oidc.ExchangeCode(ctx, auth.CodeExchange{
		Provider: auth.Provider(req.Provider), Code: req.Code, CodeVerifier: req.CodeVerifier, RedirectURI: req.RedirectUri, Nonce: req.Nonce.Or(""),
	})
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
	r := signInRequest{
		identity:   auth.Identity{Provider: auth.ProviderDev, Subject: req.Name, Name: req.Name},
		locale:     clientLocale(req.Locale),
		transport:  req.Transport,
		clientKind: req.ClientKind.Or(defaultClientKind(req.Transport)),
	}
	tctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	user, err := s.findOrCreateUser(tctx, r)
	if err != nil {
		return nil, err
	}
	// Роль подмены — только здесь, между аккаунтом и сессией: боевой вход о ролях ничего не знает.
	if role := req.Role.Or(api.RoleUser); role != user.Role {
		if err := s.q.SetUserRole(tctx, db.SetUserRoleParams{ID: user.ID, Role: role}); err != nil {
			return nil, fmt.Errorf("set dev role: %w", err)
		}
		user.Role = role
	}
	return s.openSession(tctx, user, r)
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
	locale     api.Locale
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
	return s.openSession(tctx, user, r)
}

// openSession — новая сессия аккаунта: срок по виду клиента, токен — кукой сайта или в теле. ctx — с общим сроком
// входа (dbTimeout); inTx его не продлевает — срок транзакции не позже общего.
func (s *Service) openSession(ctx context.Context, user db.User, r signInRequest) (*api.SessionHeaders, error) {
	now := s.now()
	token, hash := auth.NewSessionToken()
	idle := now.Add(s.sessionIdle(r.clientKind))
	absolute := now.Add(s.cfg.SessionAbsolute)
	err := s.inTx(ctx, func(ctx context.Context, q *db.Queries) error {
		if r.oneTimeIDToken {
			if err := useIDToken(ctx, q, r.identity); err != nil {
				return err
			}
		}
		if err := q.CreateSession(ctx, db.CreateSessionParams{
			TokenHash:         hash,
			UserID:            user.ID,
			ClientKind:        r.clientKind,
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

	apiUser, err := s.apiUser(ctx, user)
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
		user, err := s.q.GetUserByIdentity(ctx, db.GetUserByIdentityParams{Provider: string(r.identity.Provider), Subject: r.identity.Subject})
		if err == nil {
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
	err := s.inTx(ctx, func(ctx context.Context, q *db.Queries) error {
		name := r.identity.Name
		if name == "" {
			name = providerTitle(r.identity.Provider)
		}
		var err error
		user, err = q.CreateUser(ctx, db.CreateUserParams{Name: name, Role: api.RoleUser, Locale: r.locale})
		if err != nil {
			return fmt.Errorf("create user: %w", err)
		}
		err = q.CreateIdentity(ctx, db.CreateIdentityParams{Provider: string(r.identity.Provider), Subject: r.identity.Subject, UserID: user.ID})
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

// providerTitle — имя аккаунта, когда провайдер имени не дал. Неизвестный провайдер — своим именем, а не «Telegram».
func providerTitle(provider auth.Provider) string {
	switch provider {
	case auth.ProviderTelegram:
		return "Telegram"
	case auth.ProviderApple:
		return "Apple"
	case auth.ProviderGoogle:
		return "Google"
	default:
		return string(provider)
	}
}

// isUniqueViolation — запись нарушила уникальный индекс: строку с тем же ключом успели вставить раньше.
func isUniqueViolation(err error) bool {
	return pgerr.Is(err, pgerrcode.UniqueViolation)
}
