package service

import (
	"crypto/sha256"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/ogen-go/ogen/middleware"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
)

// Отпечаток кладётся только для старта с телом: пустое тело (ogen его у этих операций не пропустит) отпечатка не
// получает, и ключ без отпечатка newIdempotency отвергает — иначе любой повтор с тем же ключом сошёл бы за тот же
// запрос (хэш пустого тела у всех одинаковый).
func TestFingerprintNeedsABody(t *testing.T) {
	t.Parallel()
	s := &Service{}
	key := api.NewOptUUID(uuid.New())
	run := func(op string, body []byte) error {
		_, err := s.Fingerprint(middleware.Request{Context: t.Context(), OperationID: op, RawBody: body},
			func(req middleware.Request) (middleware.Response, error) {
				_, err := newIdempotency(req.Context, opStartTraining, key)
				return middleware.Response{}, err
			})
		return err
	}
	if err := run("startTraining", nil); err == nil {
		t.Fatal("empty body: idempotency key accepted without a fingerprint")
	}
	if err := run("startTraining", []byte(`{}`)); err != nil {
		t.Fatalf("body: %v", err)
	}
	// Операция без Idempotency-Key отпечатка не получает вовсе.
	if err := run("getHome", []byte(`{}`)); err == nil {
		t.Fatal("fingerprint put for an operation without Idempotency-Key")
	}
	want := sha256.Sum256([]byte(`{"a":1}`))
	_, _ = s.Fingerprint(middleware.Request{Context: t.Context(), OperationID: "startEssay", RawBody: []byte(`{"a":1}`)},
		func(req middleware.Request) (middleware.Response, error) {
			got, _ := req.Context.Value(bodyDigestKey{}).([]byte)
			if string(got) != string(want[:]) {
				t.Errorf("digest = %x, want SHA-256 of the body as sent", got)
			}
			return middleware.Response{}, errors.New("stop")
		})
}
