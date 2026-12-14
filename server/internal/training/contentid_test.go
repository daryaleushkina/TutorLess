package training

import (
	"strings"
	"testing"

	"github.com/google/uuid"
)

// Границы RFC 9562: версии 1 и 8 — крайние допустимые, 0 и 9 — уже нет; вариант — только 10xx (8, 9, a, b в 17-й
// цифре). Импорт задания и проверки теории зовёт ContentID, его частные случаи — в questionset и theory.
func TestContentIDBoundaries(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		id   string
		want string // пусто — принят
	}{
		{"00000000-0000-0000-0000-000000000000", "without id"},
		{"6ba7b810-9dad-01d1-80b4-00c04fd430c8", "not an RFC 9562 UUID"}, // версия 0
		{"6ba7b810-9dad-11d1-80b4-00c04fd430c8", ""},                     // версия 1 — нижняя граница
		{"0b5d8f3a-5c1e-4d2a-9f3b-7c6e2a1d4b8e", ""},                     // версия 4
		{"01890a5d-ac96-774b-bcce-b302099a8057", ""},                     // версия 7
		{"0b5d8f3a-5c1e-8d2a-bf3b-7c6e2a1d4b8e", ""},                     // версия 8 — верхняя граница
		{"0b5d8f3a-5c1e-9d2a-9f3b-7c6e2a1d4b8e", "not an RFC 9562 UUID"}, // версия 9
		{"0b5d8f3a-5c1e-4d2a-7f3b-7c6e2a1d4b8e", "not an RFC 9562 UUID"}, // вариант NCS (0xxx)
		{"0b5d8f3a-5c1e-4d2a-cf3b-7c6e2a1d4b8e", "not an RFC 9562 UUID"}, // вариант Microsoft (110x)
		{"0b5d8f3a-5c1e-4d2a-ef3b-7c6e2a1d4b8e", "not an RFC 9562 UUID"}, // вариант «на будущее» (111x)
		{"00000000-0000-0000-0000-000000000042", "not an RFC 9562 UUID"}, // ловушка составителя из ревью s3 п. 3
	} {
		err := ContentID("question", uuid.MustParse(c.id))
		switch {
		case c.want == "" && err != nil:
			t.Errorf("%s: %v, want accepted", c.id, err)
		case c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)):
			t.Errorf("%s: %v, want %q", c.id, err, c.want)
		}
	}
}
