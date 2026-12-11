package training

import (
	"fmt"

	"github.com/google/uuid"
)

// ContentID проверяет id из файла контента (задание, проверка теории). Клиенты сверяют format: uuid по RFC 9562 —
// вариант RFC 4122 и версия 1–8 (веб — zod uuid()), и задание с другим id сломало бы весь ответ, где оно есть:
// тренировку, пробник, статью (s3 п. 3). Ослаблять клиента нельзя: договор врал бы и генераторам Apple и Android.
// Нулевой id — отдельная ошибка составителя: в файле нет «id».
func ContentID(what string, id uuid.UUID) error {
	if id == uuid.Nil {
		return fmt.Errorf("%s without id", what)
	}
	if id.Variant() != uuid.RFC4122 || id.Version() < 1 || id.Version() > 8 {
		return fmt.Errorf("%s %s: id is not an RFC 9562 UUID (variant 10xx, version 1–8)", what, id)
	}
	return nil
}
