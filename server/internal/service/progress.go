package service

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// progressBeforeWindow — «+N % за 2 недели»: точность сейчас против точности 14 суток назад (решение Даши
// 04.12.2026).
const progressBeforeWindow = 14 * 24 * time.Hour

// progressWeeks — точек недельного графика: восемь календарных недель, текущая последней.
const progressWeeks = 8

// monthLayout — месяц договора, ГГГГ-ММ.
const monthLayout = "2006-01"

// questionTypeOrder — порядок перечисления QuestionType в договоре: им SQL упорядочивает типы и решает
// ничью при выборе типа слабой темы.
var questionTypeOrder = func() []string {
	values := api.QuestionType("").AllValues()
	out := make([]string, 0, len(values))
	for _, t := range values {
		out = append(out, string(t))
	}
	return out
}()

// progressWeekStarts — понедельники восьми последних недель (местные даты, полночь UTC) и первые моменты
// этих дат в зоне, от старой недели к текущей.
func progressWeekStarts(now time.Time, zone *time.Location) (mondays, starts []time.Time) {
	current := mondayDate(now, zone)
	mondays = make([]time.Time, progressWeeks)
	starts = make([]time.Time, progressWeeks)
	for i := range mondays {
		mondays[i] = current.AddDate(0, 0, -7*(progressWeeks-1-i))
		starts[i] = firstLocalDateInstant(mondays[i], zone)
	}
	return mondays, starts
}

// GetProgress — точность разделов и типов, её изменение за 2 недели, недельный график и слабая тема (G1).
func (s *Service) GetProgress(ctx context.Context, params api.GetProgressParams) (*api.Progress, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	known, err := clientCapabilities(params.XTrainingCapabilities)
	if err != nil {
		return nil, err
	}
	// «Потренировать» открывает конструктор: тема ищется только среди форм, которые клиент покажет. Строки типов —
	// все типы, которые клиент знает (заголовок), а не только те, что он предлагает начать (query types).
	caps := known.narrowed(params.Types)
	zone, err := s.clientZone(params.Tz)
	if err != nil {
		return nil, err
	}
	now := s.now()
	mondays, starts := progressWeekStarts(now, zone)
	result := api.Progress{WeakTopic: api.NilWeakTopic{Null: true}}
	err = s.readSnapshot(ctx, func(qctx context.Context, q *db.Queries) error {
		rows, err := q.GetProgressSections(qctx, db.GetProgressSectionsParams{
			UserID: p.user.ID, ExamID: string(params.Exam), WeekStarts: starts[1:],
			Before: now.Add(-progressBeforeWindow), Until: now,
		})
		if err != nil {
			return fmt.Errorf("progress sections: %w", err)
		}
		result.Sections, err = progressSections(rows, mondays)
		if err != nil {
			return err
		}
		types, err := q.GetProgressTypes(qctx, db.GetProgressTypesParams{
			UserID: p.user.ID, ExamID: string(params.Exam), KnownTypes: known.strings(), TypeOrder: questionTypeOrder,
		})
		if err != nil {
			return fmt.Errorf("progress types: %w", err)
		}
		result.Types = make([]api.ProgressType, 0, len(types))
		for _, t := range types {
			result.Types = append(result.Types, api.ProgressType{
				Section: api.Section(t.Section), QuestionType: api.QuestionType(t.QuestionType), Total: t.Total, Correct: t.Correct,
			})
		}
		weak, err := q.GetProgressWeakTopic(qctx, db.GetProgressWeakTopicParams{
			UserID: p.user.ID, ExamID: string(params.Exam), Since: now.Add(-weakSpotWindow), Until: now,
			SupportedTypes: caps.strings(), WithPassage: caps.Passage, WithFigure: caps.Figure,
			MinAnswers: weakMinAnswers, BelowPercent: weakBelowPercent, TypeOrder: questionTypeOrder,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("progress weak topic: %w", err)
		}
		result.WeakTopic.SetTo(api.WeakTopic{
			TopicId: api.TopicId(weak.TopicID), Title: api.LocalizedText{Ru: weak.TitleRu, En: weak.TitleEn},
			Section: api.Section(weak.Section), QuestionType: api.QuestionType(weak.QuestionType), Total: weak.Total,
			// Одно деление точных целых: результат — ближайшее к 100·correct/total число double.
			Accuracy: float64(100*weak.Correct) / float64(weak.Total),
		})
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("get progress: %w", err)
	}
	return &result, nil
}

// progressSections собирает строки «раздел × корзина недели» в разделы. Строки идут по порядку справочника,
// внутри раздела — по корзинам. Точка недели k < 7 — корзины 0…k; точка текущей недели — ответы до «сейчас».
func progressSections(rows []db.GetProgressSectionsRow, mondays []time.Time) ([]api.ProgressSection, error) {
	sections := make([]api.ProgressSection, 0, len(rows))
	var buckets [][progressWeeks]api.AnswerCounts
	var current []api.AnswerCounts
	for _, r := range rows {
		if r.Week < 0 || r.Week >= progressWeeks {
			return nil, fmt.Errorf("progress week bucket %d is out of range", r.Week)
		}
		if n := len(sections); n == 0 || sections[n-1].Section != api.Section(r.Section) {
			sections = append(sections, api.ProgressSection{Section: api.Section(r.Section)})
			buckets = append(buckets, [progressWeeks]api.AnswerCounts{})
			current = append(current, api.AnswerCounts{})
		}
		i := len(sections) - 1
		section := &sections[i]
		section.Total += r.Total
		section.Correct += r.Correct
		section.Before.Total += r.BeforeTotal
		section.Before.Correct += r.BeforeCorrect
		buckets[i][r.Week].Total += r.Total
		buckets[i][r.Week].Correct += r.Correct
		current[i].Total += r.UntilTotal
		current[i].Correct += r.UntilCorrect
	}
	for i := range sections {
		weeks := make([]api.ProgressWeek, progressWeeks)
		var sum api.AnswerCounts
		for k := range weeks {
			sum.Total += buckets[i][k].Total
			sum.Correct += buckets[i][k].Correct
			weeks[k] = api.ProgressWeek{Start: mondays[k], Total: sum.Total, Correct: sum.Correct}
		}
		weeks[progressWeeks-1].Total = current[i].Total
		weeks[progressWeeks-1].Correct = current[i].Correct
		sections[i].Weeks = weeks
	}
	return sections, nil
}

// monthBounds — начала местных суток календарного месяца (первое — начало месяца) и начало следующего.
// Сутки, пропущенные переводом часов целиком, начинаются вместе со следующими: их номер не получит ни
// один ответ.
func monthBounds(month api.Month, zone *time.Location) (dayStarts []time.Time, end time.Time, err error) {
	first, err := time.Parse(monthLayout, string(month))
	if err != nil {
		return nil, time.Time{}, apperr.Invalid("invalid month", err)
	}
	next := first.AddDate(0, 1, 0)
	for date := first; date.Before(next); date = date.AddDate(0, 0, 1) {
		dayStarts = append(dayStarts, firstLocalDateInstant(date, zone))
	}
	return dayStarts, firstLocalDateInstant(next, zone), nil
}

// GetProgressCalendar — дни месяца с ответами, минуты каждого дня и месяца по правилам WeekStats (G1). Пропуски не
// отмечаются (PRODUCT.md, «Статистика»).
func (s *Service) GetProgressCalendar(ctx context.Context, params api.GetProgressCalendarParams) (*api.ProgressCalendar, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	zone, err := s.clientZone(params.Tz)
	if err != nil {
		return nil, err
	}
	dayStarts, end, err := monthBounds(params.Month, zone)
	if err != nil {
		return nil, err
	}
	result := api.ProgressCalendar{Month: params.Month, Days: []api.CalendarDay{}, FirstMonth: api.NilString{Null: true}}
	err = s.readSnapshot(ctx, func(qctx context.Context, q *db.Queries) error {
		month, err := q.GetActivity(qctx, activityParams(p.user.ID, params.Exam, dayStarts[0], end, dayStarts))
		if err != nil {
			return fmt.Errorf("calendar activity: %w", err)
		}
		// Номер корзины width_bucket — номер суток месяца: первая граница — начало первого числа.
		if len(month.DayMinutes) != len(month.Days) {
			return fmt.Errorf("calendar activity: %d days, %d day minutes", len(month.Days), len(month.DayMinutes))
		}
		for i, day := range month.Days {
			result.Days = append(result.Days, api.CalendarDay{Day: day, Minutes: month.DayMinutes[i]})
		}
		result.Minutes = month.Minutes
		first, err := q.GetFirstAnswerAt(qctx, db.GetFirstAnswerAtParams{UserID: p.user.ID, ExamID: string(params.Exam)})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("calendar first answer: %w", err)
		}
		result.FirstMonth.SetTo(first.In(zone).Format(monthLayout))
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("get progress calendar: %w", err)
	}
	return &result, nil
}
