package service

import (
	"context"
	"errors"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgerrcode"
	"github.com/ogen-go/ogen/ogenerrors"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/httpx"
	"github.com/daryaleushkina/greprepapp/server/internal/pgerr"
)

// isUnstorableText — база не принимает символ текста: NUL или неверный UTF-8 (22021; NUL в JSON — «\u0000») или
// символ, которого нет в кодировке базы (22P05). Это неверный ввод любого текстового поля, а не поломка сервера:
// 400, а не 500 с записью Error.
func isUnstorableText(err error) bool {
	return pgerr.Is(err, pgerrcode.CharacterNotInRepertoire, pgerrcode.UntranslatableCharacter)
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
