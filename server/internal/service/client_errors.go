package service

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"golang.org/x/time/rate"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/httpx"
	"github.com/daryaleushkina/greprepapp/server/internal/truncate"
)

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
	userClientErrorsEvery    = time.Minute
	userClientErrorsBurst    = 20
	addressClientErrorsEvery = time.Hour / 10
	addressClientErrorsBurst = 5
)

// clientErrorGate — политика записи отчётов об ошибках клиентов (выше): общий потолок, меньшая доля анонимных и доли
// одного человека и одного адреса без входа — один клиент не выбирает общий потолок за всех. Отдельным типом, чтобы
// политику проверял тест без HTTP и базы.
type clientErrorGate struct {
	all, anonymous *rate.Limiter
	user, address  *httpx.Limiter
	// dropped — запись в журнал о лишних отчётах не чаще раза в минуту.
	dropped rate.Sometimes
}

func newClientErrorGate() *clientErrorGate {
	return &clientErrorGate{
		all:       rate.NewLimiter(rate.Every(time.Hour/clientErrorsPerHour), clientErrorsBurst),
		anonymous: rate.NewLimiter(rate.Every(time.Hour/anonymousClientErrorsPerHour), anonymousClientErrorsBurst),
		user:      httpx.NewLimiter(userClientErrorsEvery, userClientErrorsBurst),
		address:   httpx.NewLimiter(addressClientErrorsEvery, addressClientErrorsBurst),
		dropped:   rate.Sometimes{Interval: time.Minute},
	}
}

// allow — записать ли отчёт: вошедший — его доля и общий потолок; без входа — доля адреса, доля анонимных и общий
// потолок. Доли проверяются раньше общего потолка: отказ по своей доле общий потолок не тратит.
func (g *clientErrorGate) allow(user *uuid.UUID, address string) bool {
	if user != nil {
		ok, _ := g.user.Allow(user.String())
		return ok && g.all.Allow()
	}
	ok, _ := g.address.Allow(address)
	return ok && g.anonymous.Allow() && g.all.Allow()
}

// ReportClientError — ошибка на клиенте; можно и без входа.
func (s *Service) ReportClientError(ctx context.Context, req *api.ClientError) error {
	var userID *uuid.UUID
	if p, err := principalFrom(ctx); err == nil {
		userID = &p.user.ID
	}
	if !s.clientErrors.allow(userID, httpx.FromContext(ctx).Client) {
		s.clientErrors.dropped.Do(func() {
			s.log.LogAttrs(ctx, slog.LevelWarn, "client errors over the cap: not stored", slog.Bool("anonymous", userID == nil)) //nomutant:conditionals-negation logging: поле записи журнала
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
