// Package localdate — местные календарные даты в часовом поясе человека: начало суток, недели и месяца с переводами
// часов, пропущенными и повторными полуночами (неделя главной, недельный график и календарь «Прогресса»). Дата —
// полночь UTC с нужными годом, месяцем и днём; момент её начала в зоне даёт FirstInstant.
package localdate

import "time"

// FirstInstant — первый момент местной даты date (полночь UTC) в зоне. Ищем по интервалам постоянного смещения:
// time.Date для отсутствующей или повторной полуночи выбирает произвольную сторону перехода. Если пропущена целая
// дата, границей служит начало следующей существующей даты.
func FirstInstant(date time.Time, zone *time.Location) time.Time {
	// Смещения IANA меньше суток: предыдущая дата UTC заведомо предшествует нужной местной.
	cursor := date.AddDate(0, 0, -1).In(zone)
	for {
		_, offset := cursor.Zone()
		midnight := date.Add(-time.Duration(offset) * time.Second).In(zone)
		if midnight.Before(cursor) {
			// Переход перескочил полночь; новый интервал начинается с первого существующего момента даты.
			midnight = cursor
		}
		_, next := cursor.ZoneBounds()
		if next.IsZero() || midnight.Before(next) {
			return midnight
		}
		cursor = next
	}
}

// Monday — местная дата понедельника текущей недели. Дату вычисляем без зоны, чтобы отсутствующая полночь не сместила
// её назад.
func Monday(now time.Time, zone *time.Location) time.Time {
	local := now.In(zone)
	date := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.UTC)
	return date.AddDate(0, 0, -(int(local.Weekday())+6)%7)
}

// WeekBounds — текущая неделя: начало, конец и начала семи суток. Считаются календарные даты, а не 168 часов: неделя
// с переводом часов имеет другую длину.
func WeekBounds(now time.Time, zone *time.Location) (start, end time.Time, dayStarts []time.Time) {
	monday := Monday(now, zone)
	dayStarts = make([]time.Time, 7)
	for i := range dayStarts {
		dayStarts[i] = FirstInstant(monday.AddDate(0, 0, i), zone)
	}
	return dayStarts[0], FirstInstant(monday.AddDate(0, 0, 7), zone), dayStarts
}

// WeekStarts — понедельники weeks последних недель (местные даты) и первые моменты этих дат в зоне, от старой недели
// к текущей.
func WeekStarts(now time.Time, zone *time.Location, weeks int) (mondays, starts []time.Time) {
	current := Monday(now, zone)
	mondays = make([]time.Time, weeks)
	starts = make([]time.Time, weeks)
	for i := range mondays {
		mondays[i] = current.AddDate(0, 0, -7*(weeks-1-i))
		starts[i] = FirstInstant(mondays[i], zone)
	}
	return mondays, starts
}

// MonthDays — начала местных суток календарного месяца, первый день которого — first (местная дата), и начало
// следующего месяца. Сутки, пропущенные переводом часов целиком, начинаются вместе со следующими.
func MonthDays(first time.Time, zone *time.Location) (dayStarts []time.Time, end time.Time) {
	next := first.AddDate(0, 1, 0)
	for date := first; date.Before(next); date = date.AddDate(0, 0, 1) {
		dayStarts = append(dayStarts, FirstInstant(date, zone))
	}
	return dayStarts, FirstInstant(next, zone)
}
