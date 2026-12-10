package service

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/ogen-go/ogen/middleware"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// idempotentOp — операция с ключом Idempotency-Key: её operationId договора, он же значение CHECK в idempotency_keys.
type idempotentOp string

const (
	opStartTraining    idempotentOp = "startTraining"
	opStartEssay       idempotentOp = "startEssay"
	opStartWordSession idempotentOp = "startWordSession"
)

// idempotency — ключ запроса старта (Idempotency-Key, IETF draft-ietf-httpapi-idempotency-key-header) и отпечаток
// тела. Клиент, не получивший ответа, повторяет POST; без ключа каждый повтор оставлял бы в базе ещё одну тренировку,
// эссе или занятие. Нулевое значение — заголовка нет: claim и complete ничего не делают, старт идёт как раньше.
type idempotency struct {
	op   idempotentOp
	key  uuid.UUID
	hash []byte
}

// bodyDigestKey — SHA-256 присланного тела запроса в контексте (Fingerprint).
type bodyDigestKey struct{}

// Fingerprint — middleware ogen: для операций с Idempotency-Key кладёт в контекст SHA-256 тела как оно пришло.
// Отпечаток — от байтов, а не от перекодировки разобранного запроса: перекодировка зависит от схемы сервера, и
// выкладка между запросом и повтором (новое поле, умолчание, нормализация) превратила бы честный повтор в 422.
// Клиент повторяет сохранённый запрос теми же байтами (черновик IETF сравнивает именно присланное).
func (s *Service) Fingerprint(req middleware.Request, next middleware.Next) (middleware.Response, error) {
	switch idempotentOp(req.OperationID) {
	case opStartTraining, opStartEssay, opStartWordSession:
		// Пустое тело у этих операций ogen не пропустит; без отпечатка newIdempotency откажет, а не примет любой
		// повтор за тот же запрос.
		if len(req.RawBody) > 0 {
			sum := sha256.Sum256(req.RawBody)
			req.Context = context.WithValue(req.Context, bodyDigestKey{}, sum[:])
		}
	}
	return next(req)
}

// newIdempotency — ключ из заголовка и отпечаток запроса: SHA-256 тела (Fingerprint) и того, что вне тела меняет
// результат (extra: возможности клиента у тренировки). Тот же ключ с другими возможностями — другой запрос: 422, а
// не тихо отданная тренировка, подобранная под чужие возможности.
func newIdempotency(ctx context.Context, op idempotentOp, header api.OptUUID, extra ...string) (idempotency, error) {
	key, ok := header.Get()
	if !ok {
		return idempotency{}, nil
	}
	if key == uuid.Nil {
		// Нулевой UUID — ошибка клиента «один ключ на всё»: сутки отдавал бы ему первый ресурс.
		return idempotency{}, apperr.Invalid("Idempotency-Key must not be the nil UUID", nil)
	}
	body, ok := ctx.Value(bodyDigestKey{}).([]byte)
	if !ok {
		return idempotency{}, fmt.Errorf("%s: request body digest missing (Fingerprint middleware)", op)
	}
	h := sha256.New()
	h.Write(body)
	for _, e := range extra {
		h.Write([]byte{0})
		h.Write([]byte(e))
	}
	return idempotency{op: op, key: key, hash: h.Sum(nil)}, nil
}

// claim занимает ключ — внутри транзакции обработчика, до создания ресурса. replay — ресурс с этим ключом уже
// создан (existing): обработчик отдаёт его так же, как чтение, и ничего не создаёт. Одновременный запрос с тем же
// ключом ждёт на вставке, пока первый не зафиксируется, и получает его ресурс; откатился первый — создаёт сам.
func (k idempotency) claim(ctx context.Context, q *db.Queries, userID uuid.UUID) (existing uuid.UUID, replay bool, err error) {
	if k.hash == nil {
		return uuid.Nil, false, nil
	}
	// Второй круг — если занятая строка исчезла между вставкой и чтением (уборка суточных ключей): тогда ключ
	// свободен, и вставка во втором круге его займёт.
	for range 2 {
		inserted, err := q.ClaimIdempotencyKey(ctx, db.ClaimIdempotencyKeyParams{
			UserID: userID, Operation: string(k.op), Key: k.key, RequestHash: k.hash,
		})
		if err != nil {
			return uuid.Nil, false, fmt.Errorf("claim idempotency key: %w", err)
		}
		if inserted == 1 {
			return uuid.Nil, false, nil
		}
		row, err := q.GetIdempotencyKey(ctx, db.GetIdempotencyKeyParams{UserID: userID, Operation: string(k.op), Key: k.key})
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return uuid.Nil, false, fmt.Errorf("get idempotency key: %w", err)
		}
		if !bytes.Equal(row.RequestHash, k.hash) {
			return uuid.Nil, false, apperr.New(apperr.IdempotencyKeyReused, "idempotency key was used with another request", nil)
		}
		if row.ResourceID == nil {
			// Строка без ресурса видна только транзакции, которая её вставила (complete — до commit).
			return uuid.Nil, false, errors.New("idempotency key without a resource")
		}
		return *row.ResourceID, true, nil
	}
	return uuid.Nil, false, errors.New("idempotency key vanished twice")
}

// complete записывает созданный ресурс в строку ключа — в той же транзакции, до commit: снаружи строка без ресурса
// не видна.
func (k idempotency) complete(ctx context.Context, q *db.Queries, userID, resourceID uuid.UUID) error {
	if k.hash == nil {
		return nil
	}
	n, err := q.SetIdempotencyResource(ctx, db.SetIdempotencyResourceParams{
		UserID: userID, Operation: string(k.op), Key: k.key, ResourceID: &resourceID,
	})
	if err != nil {
		return fmt.Errorf("set idempotency resource: %w", err)
	}
	if n != 1 {
		return fmt.Errorf("idempotency key %s: %d rows updated, want 1", k.key, n)
	}
	return nil
}
