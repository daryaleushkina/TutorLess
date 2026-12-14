package localdate

import (
	"testing"
	"time"
)

func TestWeekBounds(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ zone, now, start, end string }{
		{"UTC", "2026-10-11T23:59:59Z", "2026-10-05T00:00:00Z", "2026-10-12T00:00:00Z"},
		{"Asia/Ho_Chi_Minh", "2026-10-11T17:00:00Z", "2026-10-11T17:00:00Z", "2026-10-18T17:00:00Z"},
		{"America/New_York", "2026-11-01T12:00:00Z", "2026-10-26T04:00:00Z", "2026-11-02T05:00:00Z"},
		{"America/New_York", "2026-03-08T12:00:00Z", "2026-03-02T05:00:00Z", "2026-03-09T04:00:00Z"},
		{"America/Santiago", "2026-09-06T12:00:00Z", "2026-08-31T04:00:00Z", "2026-09-07T03:00:00Z"},
		// В Тегеране переход в понедельник: сам первый день недели начинается с 01:00.
		{"Asia/Tehran", "2021-03-22T12:00:00Z", "2021-03-21T20:30:00Z", "2021-03-28T19:30:00Z"},
	} {
		zone, err := time.LoadLocation(tc.zone)
		if err != nil {
			t.Fatal(err)
		}
		now, err := time.Parse(time.RFC3339, tc.now)
		if err != nil {
			t.Fatal(err)
		}
		start, end, _ := WeekBounds(now, zone)
		if start.UTC().Format(time.RFC3339) != tc.start || end.UTC().Format(time.RFC3339) != tc.end {
			t.Errorf("%s: %v..%v", tc.zone, start, end)
		}
	}
}

func TestFirstLocalDateInstant(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ zone, date, want string }{
		{"UTC", "2026-09-06", "2026-09-06T00:00:00Z"},
		{"America/Santiago", "2026-09-06", "2026-09-06T04:00:00Z"},
		{"Asia/Tehran", "2021-03-22", "2021-03-21T20:30:00Z"},
		// Сдвиг на 15 минут: первый момент даты не обязательно совпадает с началом часа.
		{"Asia/Kathmandu", "1986-01-01", "1985-12-31T18:30:00Z"},
		// Повторная полночь: нужна первая, ещё до перевода часов назад.
		{"America/Havana", "2026-11-01", "2026-11-01T04:00:00Z"},
		// При смене стороны линии дат 30 декабря исчезло целиком.
		{"Pacific/Apia", "2011-12-30", "2011-12-30T10:00:00Z"},
	} {
		t.Run(tc.zone, func(t *testing.T) {
			t.Parallel()
			zone, err := time.LoadLocation(tc.zone)
			if err != nil {
				t.Fatal(err)
			}
			date, err := time.Parse(time.DateOnly, tc.date)
			if err != nil {
				t.Fatal(err)
			}
			start := FirstInstant(date, zone)
			if got := start.UTC().Format(time.RFC3339); got != tc.want {
				t.Fatalf("first instant of %s: got %s (%v), want %s", tc.date, got, start, tc.want)
			}
		})
	}
}

func TestWeekStarts(t *testing.T) {
	t.Parallel()
	zone, err := time.LoadLocation("Europe/Berlin")
	if err != nil {
		t.Fatal(err)
	}
	mondays, starts := WeekStarts(time.Date(2026, 4, 8, 10, 0, 0, 0, time.UTC), zone, 8)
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

func TestMonthDays(t *testing.T) {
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
		first, err := time.Parse("2006-01", tc.month)
		if err != nil {
			t.Fatal(err)
		}
		starts, end := MonthDays(first, zone)
		if len(starts) != tc.days || starts[0].UTC().Format(time.RFC3339) != tc.first ||
			starts[len(starts)-1].UTC().Format(time.RFC3339) != tc.last || end.UTC().Format(time.RFC3339) != tc.end {
			t.Fatalf("%s %s: %d days %v..%v, end %v", tc.zone, tc.month, len(starts), starts[0].UTC(), starts[len(starts)-1].UTC(), end.UTC())
		}
	}
}
