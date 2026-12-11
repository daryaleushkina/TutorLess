// Package pgerr — ошибки Postgres по коду SQLSTATE. Коды — константы github.com/jackc/pgerrcode (того же автора,
// что pgx), а не строки «23505»: имя говорит, что случилось, и опечатку в нём ловит компилятор.
package pgerr

import (
	"errors"
	"slices"

	"github.com/jackc/pgx/v5/pgconn"
)

// Code — SQLSTATE ошибки Postgres в цепочке err; нет в ней ошибки Postgres — "".
func Code(err error) string {
	if pg, ok := errors.AsType[*pgconn.PgError](err); ok {
		return pg.Code
	}
	return ""
}

// Is — в цепочке err ошибка Postgres с одним из кодов (pgerrcode).
func Is(err error, codes ...string) bool {
	code := Code(err)
	return code != "" && slices.Contains(codes, code)
}
