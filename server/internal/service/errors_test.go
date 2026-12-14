package service

import (
	"bytes"
	"errors"
	"log/slog"
	"strings"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
)

// Уровень записи ошибки в журнал — по её роду: поломка кода — Error, временная недоступность — Warn, отказ клиенту —
// Info. По нему смотрят журнал и тревоги.
func TestNewErrorLogLevel(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		err  error
		want string
	}{
		{errors.New("boom"), "level=ERROR"},
		{apperr.New(apperr.Unavailable, "database unavailable", nil), "level=WARN"},
		{apperr.New(apperr.NotFound, "not found", nil), "level=INFO"},
	} {
		var out bytes.Buffer
		s := &Service{log: slog.New(slog.NewTextHandler(&out, nil))}
		s.NewError(t.Context(), c.err)
		if !strings.Contains(out.String(), c.want) {
			t.Errorf("%v: logged %q, want %s", c.err, out.String(), c.want)
		}
	}
}
