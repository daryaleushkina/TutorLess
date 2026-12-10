package service

import (
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

func TestProgressWeekStarts(t *testing.T) {
	t.Parallel()
	zone, err := time.LoadLocation("Europe/Berlin")
	if err != nil {
		t.Fatal(err)
	}
	mondays, starts := progressWeekStarts(time.Date(2026, 4, 8, 10, 0, 0, 0, time.UTC), zone)
	wantStarts := []string{
		"2026-02-15T23:00:00Z", "2026-02-22T23:00:00Z", "2026-03-01T23:00:00Z", "2026-03-08T23:00:00Z",
		// После перехода на летнее время 29 марта понедельник начинается на час раньше по UTC.
		"2026-03-15T23:00:00Z", "2026-03-22T23:00:00Z", "2026-03-29T22:00:00Z", "2026-04-05T22:00:00Z",
	}
	for i := range wantStarts {
		if got := starts[i].UTC().Format(time.RFC3339); got != wantStarts[i] || mondays[i].Weekday() != time.Monday || mondays[i].Location() != time.UTC {
			t.Fatalf("week %d: %s (%v), want %s", i, got, mondays[i], wantStarts[i])
		}
	}
}

func TestMonthBounds(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		zone, month      string
		days             int
		first, last, end string
	}{
		{"UTC", "2028-02", 29, "2028-02-01T00:00:00Z", "2028-02-29T00:00:00Z", "2028-03-01T00:00:00Z"},
		{"Europe/Berlin", "2026-03", 31, "2026-02-28T23:00:00Z", "2026-03-30T22:00:00Z", "2026-03-31T22:00:00Z"},
		// 30 декабря 2011 года в Apia не было: его начало совпадает с началом 31-го.
		{"Pacific/Apia", "2011-12", 31, "2011-12-01T10:00:00Z", "2011-12-30T10:00:00Z", "2011-12-31T10:00:00Z"},
		{"Asia/Tokyo", "9999-12", 31, "9999-11-30T15:00:00Z", "9999-12-30T15:00:00Z", "9999-12-31T15:00:00Z"},
	} {
		zone, err := time.LoadLocation(tc.zone)
		if err != nil {
			t.Fatal(err)
		}
		starts, end, err := monthBounds(api.Month(tc.month), zone)
		if err != nil {
			t.Fatal(err)
		}
		if len(starts) != tc.days || starts[0].UTC().Format(time.RFC3339) != tc.first ||
			starts[len(starts)-1].UTC().Format(time.RFC3339) != tc.last || end.UTC().Format(time.RFC3339) != tc.end {
			t.Fatalf("%s %s: %d days %v..%v, end %v", tc.zone, tc.month, len(starts), starts[0].UTC(), starts[len(starts)-1].UTC(), end.UTC())
		}
	}
	// Договор отсекает неверный месяц шаблоном; обработчик всё равно не доверяет вводу.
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
