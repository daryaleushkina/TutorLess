package pgerr

import (
	"errors"
	"fmt"
	"testing"

	"github.com/jackc/pgerrcode"
	"github.com/jackc/pgx/v5/pgconn"
)

func TestCode(t *testing.T) {
	t.Parallel()
	wrapped := fmt.Errorf("insert: %w", &pgconn.PgError{Code: pgerrcode.UniqueViolation})
	cases := []struct {
		name string
		err  error
		want string
	}{
		{"postgres", &pgconn.PgError{Code: pgerrcode.CheckViolation}, pgerrcode.CheckViolation},
		{"wrapped", wrapped, pgerrcode.UniqueViolation},
		{"joined", errors.Join(errors.New("other"), wrapped), pgerrcode.UniqueViolation},
		{"not postgres", errors.New("connection refused"), ""},
		{"nil", nil, ""},
	}
	for _, c := range cases {
		if got := Code(c.err); got != c.want {
			t.Errorf("%s: Code = %q, want %q", c.name, got, c.want)
		}
	}
}

func TestIs(t *testing.T) {
	t.Parallel()
	err := fmt.Errorf("insert: %w", &pgconn.PgError{Code: pgerrcode.UntranslatableCharacter})
	if !Is(err, pgerrcode.CharacterNotInRepertoire, pgerrcode.UntranslatableCharacter) {
		t.Error("one of the codes does not match")
	}
	if Is(err, pgerrcode.UniqueViolation) {
		t.Error("another code matches")
	}
	if Is(err) {
		t.Error("no codes match")
	}
	// Ошибка не из Postgres не совпадает ни с чем, даже с пустым кодом.
	if Is(errors.New("timeout"), "") {
		t.Error("a non-Postgres error matches the empty code")
	}
}
