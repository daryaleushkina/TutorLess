package service

import (
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/ogen-go/ogen/ogenerrors"
	"github.com/ogen-go/ogen/validate"

	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/auth"
)

func TestClassify(t *testing.T) {
	t.Parallel()
	secret := errors.New("pq: password authentication failed for user greprep")
	cases := []struct {
		name   string
		err    error
		status int
		code   apperr.Code
	}{
		{"app error", apperr.Denied("admin only"), http.StatusForbidden, apperr.Forbidden},
		{"wrapped app error", errors.Join(errors.New("ctx"), apperr.Invalid("x", nil)), http.StatusBadRequest, apperr.BadRequest},
		{"decode error", &ogenerrors.DecodeRequestError{Err: errors.New(`unexpected field "x"`)}, http.StatusBadRequest, apperr.BadRequest},
		{"body over the limit", &ogenerrors.DecodeRequestError{Err: &http.MaxBytesError{Limit: 1}}, http.StatusRequestEntityTooLarge, apperr.PayloadTooLarge},
		{"content type", &ogenerrors.DecodeRequestError{Err: &validate.InvalidContentTypeError{ContentType: "text/plain"}}, http.StatusUnsupportedMediaType, apperr.UnsupportedMediaType},
		{"security error", &ogenerrors.SecurityError{Err: errors.New("no")}, http.StatusUnauthorized, apperr.Unauthorized},
		{"security wrapping app error", &ogenerrors.SecurityError{Err: apperr.Unauthenticated(nil)}, http.StatusUnauthorized, apperr.Unauthorized},
		{"database down", apperr.New(apperr.Unavailable, "database unavailable", secret), http.StatusServiceUnavailable, apperr.Unavailable},
		{"internal", secret, http.StatusInternalServerError, apperr.Internal},
	}
	for _, c := range cases {
		e := classify(c.err)
		if e.Status() != c.status || e.Code != c.code {
			t.Errorf("%s: classify = %d %s, want %d %s", c.name, e.Status(), e.Code, c.status, c.code)
		}
		// Тексты разбора ogen и внутренних ошибок наружу не идут: в них имена операций и подробности базы.
		if strings.Contains(e.Message, "unexpected field") || strings.Contains(e.Message, "password") {
			t.Errorf("%s: detail leaked: %q", c.name, e.Message)
		}
	}
}

func TestProviderTitle(t *testing.T) {
	t.Parallel()
	// Неизвестный провайдер (dev) — своим именем, а не «Telegram».
	for p, want := range map[auth.Provider]string{auth.ProviderApple: "Apple", auth.ProviderGoogle: "Google", auth.ProviderTelegram: "Telegram", auth.ProviderDev: "dev"} {
		if got := providerTitle(p); got != want {
			t.Errorf("providerTitle(%q) = %q, want %q", p, got, want)
		}
	}
}
