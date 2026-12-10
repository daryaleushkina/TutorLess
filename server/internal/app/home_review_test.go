package app

import (
	"net/http"
	"testing"
	"time"
)

// Конец недели — первый момент следующего местного понедельника, а не начало + 7×24 ч: в Сантьяго полночь
// 6 сентября пропадает (переход на летнее время), и неделя на час короче. Ответ в 00:00 местного понедельника
// (03:00 UTC) — уже следующая неделя. Начало окна и включительность краёв в SQL держат TestWeekBounds,
// TestHomeWeekCalendarAndDuration, TestProgressCalendar и TestHomeWeekMissingMidnightDays.
func TestHomeWeekMissingMidnightBounds(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 9, 7, 2, 45, 0, 0, time.UTC)
	e := newEnvWithClock(t, nil, func() time.Time { return now })
	e.seed(t)
	token, _ := e.devSignIn(t, "home-missing-midnight-bounds", "")
	nextMonday := time.Date(2026, 9, 7, 3, 0, 0, 0, time.UTC)
	history(t, e, token, practice("quant", 1, "multiple_choice"), nextMonday.Add(-time.Minute), 0)
	r := home(t, e, token, "gre", "America/Santiago")
	if r.status != http.StatusOK {
		t.Fatalf("home: %d %s", r.status, r.raw)
	}
	if week := r.body["week"].(map[string]any); num(week["answers"]) != 0 || num(week["days"]) != 0 {
		t.Fatalf("an answer at the next local Monday counted in this week: %s", r.raw)
	}
}

func TestHomeWeekMissingMidnightDays(t *testing.T) {
	t.Parallel()
	// В субботу начало недели вычисляется верно даже старым кодом: проверяем отдельно dayStarts.
	now := time.Date(2026, 9, 6, 3, 45, 0, 0, time.UTC)
	e := newEnvWithClock(t, nil, func() time.Time { return now })
	e.seed(t)
	token, _ := e.devSignIn(t, "home-missing-midnight-days", "")
	// 5 сентября 22:30 и 23:30 в Santiago — одна местная дата по обе стороны ложной границы.
	history(t, e, token, practice("quant", 1, "multiple_choice"), time.Date(2026, 9, 6, 2, 29, 0, 0, time.UTC), 0)
	history(t, e, token, practice("quant", 1, "multiple_choice"), time.Date(2026, 9, 6, 3, 29, 0, 0, time.UTC), 0)
	r := home(t, e, token, "gre", "America/Santiago")
	if r.status != http.StatusOK {
		t.Fatalf("home: %d %s", r.status, r.raw)
	}
	week := r.body["week"].(map[string]any)
	if num(week["days"]) != 1 || num(week["answers"]) != 2 || num(week["minutes"]) != 2 {
		t.Fatalf("Saturday counted as two dates: %s", r.raw)
	}
	// Первый существующий момент воскресенья — 01:00; он должен открывать второй день.
	history(t, e, token, practice("quant", 1, "multiple_choice"), time.Date(2026, 9, 6, 3, 59, 0, 0, time.UTC), 0)
	r = home(t, e, token, "gre", "America/Santiago")
	week = r.body["week"].(map[string]any)
	if num(week["days"]) != 2 || num(week["answers"]) != 3 {
		t.Fatalf("first existing Sunday instant not counted: %s", r.raw)
	}
}

// «Проверка» из двух Quant — лимит 210 с. До понедельника потрачено 120 с: новой неделе остаются 90 с, одна полная
// минута. Ненулевой остаток ловит и недовычет расхода до начала окна, и перевычет всего интервала.
func TestHomeWeekCrossingIntervalConsumesLimitBeforeMonday(t *testing.T) {
	t.Parallel()
	monday := time.Date(2026, 11, 2, 0, 0, 0, 0, time.UTC)
	e := newEnvWithClock(t, nil, func() time.Time { return monday.Add(12 * time.Hour) })
	e.seed(t)
	token, _ := e.devSignIn(t, "home-crossing-interval-limit", "")
	req := practice("quant", 2, "multiple_choice")
	req["mode"] = "check"
	id := history(t, e, token, req, monday.Add(-2*time.Minute), 0)
	e.exec(t, `UPDATE training_items SET answered_at=CASE position WHEN 0 THEN $2::timestamptz ELSE $3::timestamptz END WHERE training_id=$1`,
		id, monday.Add(-time.Minute), monday.Add(2*time.Minute))
	r := home(t, e, token, "gre", "UTC")
	if r.status != http.StatusOK {
		t.Fatalf("home: %d %s", r.status, r.raw)
	}
	week := r.body["week"].(map[string]any)
	if num(week["minutes"]) != 1 || num(week["answers"]) != 1 || num(week["days"]) != 1 {
		t.Fatalf("want 1 minute, 1 answer and day: %s", r.raw)
	}
}
