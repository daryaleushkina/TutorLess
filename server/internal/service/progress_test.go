package service

import (
	"encoding/base64"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// Месяц разбирается в обработчике: договор отсекает неверный шаблоном, но обработчик всё равно не доверяет вводу.
// Сами сутки месяца — localdate.MonthDays.
func TestMonthBounds(t *testing.T) {
	t.Parallel()
	starts, end, err := monthBounds("2028-02", time.UTC)
	if err != nil || len(starts) != 29 || !end.Equal(time.Date(2028, 3, 1, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("2028-02: %d days, end %v, %v", len(starts), end, err)
	}
	if _, _, err := monthBounds("2026-13", time.UTC); err == nil {
		t.Fatal("month 13 accepted")
	} else if e, ok := apperr.As(err); !ok || e.Status() != http.StatusBadRequest {
		t.Fatalf("want 400, got %v", err)
	}
}

func TestProgressSectionsRejectsUnknownBucket(t *testing.T) {
	t.Parallel()
	mondays := make([]time.Time, progressWeeks)
	if _, err := progressSections([]db.GetProgressSectionsRow{{Section: "verbal", Week: progressWeeks}}, mondays); err == nil {
		t.Fatal("bucket outside eight weeks accepted")
	}
}

func TestHistoryCursorRoundTrip(t *testing.T) {
	t.Parallel()
	id := uuid.MustParse("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
	started := time.Date(2026, 11, 18, 19, 0, 0, 123456000, time.FixedZone("ICT", 7*60*60))
	raw, err := encodeHistoryCursor(historyCursor{Exam: "gre", Section: "verbal", StartedAt: started, ID: id})
	if err != nil {
		t.Fatal(err)
	}
	c, err := decodeHistoryCursor(raw, "gre", "verbal")
	if err != nil || !c.StartedAt.Equal(started) || c.ID != id {
		t.Fatalf("round trip: %+v, %v", c, err)
	}
	if _, err := decodeHistoryCursor(raw, "gre", ""); err == nil {
		t.Fatal("cursor of a section accepted without it")
	}
}

// Курсор выдаёт только сервер: всё, что не его каноническая запись для этого запроса, — отказ. Каждое правило
// разбора проверяется здесь, без базы; HTTP-тест истории проверяет только, что отказ становится 400.
func TestHistoryCursorRejectsAnythingButItsOwn(t *testing.T) {
	t.Parallel()
	id := uuid.MustParse("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
	plain, err := encodeHistoryCursor(historyCursor{Exam: "gre", StartedAt: time.Date(2026, 11, 18, 11, 0, 0, 0, time.UTC), ID: id})
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := base64.RawURLEncoding.DecodeString(plain)
	if err != nil {
		t.Fatal(err)
	}
	encode := func(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }
	for name, c := range map[string]struct{ raw, exam, section string }{
		"not base64":      {"!!!", "gre", ""},
		"padded base64":   {plain + "=", "gre", ""},
		"not json":        {encode("cursor"), "gre", ""},
		"empty object":    {encode("{}"), "gre", ""},
		"unknown field":   {encode(string(decoded[:len(decoded)-1]) + `,"x":1}`), "gre", ""},
		"trailing data":   {encode(string(decoded) + "{}"), "gre", ""},
		"duplicate field": {encode(string(decoded[:len(decoded)-1]) + `,"e":"gre"}`), "gre", ""},
		"spaces":          {encode(" " + string(decoded)), "gre", ""},
		"offset time":     {encode(`{"e":"gre","s":"","t":"2026-11-18T18:00:00+07:00","i":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}`), "gre", ""},
		"nil id":          {encode(`{"e":"gre","s":"","t":"2026-11-18T11:00:00Z","i":"00000000-0000-0000-0000-000000000000"}`), "gre", ""},
		"zero time":       {encode(`{"e":"gre","s":"","t":"0001-01-01T00:00:00Z","i":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}`), "gre", ""},
		"other exam":      {plain, "toefl", ""},
		"other section":   {plain, "gre", "verbal"},
		"empty":           {"", "gre", ""},
	} {
		if _, err := decodeHistoryCursor(c.raw, c.exam, c.section); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := decodeHistoryCursor(plain, "gre", ""); err != nil {
		t.Fatalf("own cursor rejected: %v", err)
	}
}
