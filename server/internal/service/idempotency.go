package service

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"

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

// newIdempotency — ключ из заголовка и SHA-256 тела. body — разобранный ogen запрос (для тренировки — уже
// нормализованный): его MarshalJSON пишет поля в порядке договора и без лишних, так что отпечаток не зависит от
// порядка полей и пробелов в присланном JSON.
func newIdempotency(op idempotentOp, header api.OptUUID, body json.Marshaler) (idempotency, error) {
	key, ok := header.Get()
	if !ok {
		return idempotency{}, nil
	}
	raw, err := body.MarshalJSON()
	if err != nil {
		return idempotency{}, fmt.Errorf("encode %s request: %w", op, err)
	}
	sum := sha256.Sum256(raw)
	return idempotency{op: op, key: key, hash: sum[:]}, nil
}

// claim занимает ключ — внутри транзакции обработчика, до создания ресурса. replay — ресурс с этим ключом уже
// создан (existing): обработчик отдаёт его так же, как чтение, и ничего не создаёт. Одновременный запрос с тем же
// ключом ждёт на вставке, пока первый не зафиксируется, и получает его ресурс; откатился первый — создаёт сам.
func (k idempotency) claim(ctx context.Context, q *db.Queries, userID uuid.UUID) (existing uuid.UUID, replay bool, err error) {
	if k.hash == nil {
		return uuid.Nil, false, nil
	}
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
