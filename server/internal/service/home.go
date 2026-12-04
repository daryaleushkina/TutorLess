package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"
	_ "time/tzdata" // База IANA доступна и в образе без системного пакета tzdata.

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/httpx"
)

const weakSpotWindow = 30 * 24 * time.Hour

// Пороги слабого места — общие для типа на главной и темы на «Прогрессе»: не меньше 10 ответов за окно и
// верных строго меньше 70 %.
const (
	weakMinAnswers   = 10
	weakBelowPercent = 70
)

// пауза дольше — человек отошёл
const maxAnswerGap = 5 * time.Minute

// firstLocalDateInstant принимает календарную дату в UTC. Ищем по интервалам постоянного
// смещения: time.Date для отсутствующей или повторной полуночи выбирает произвольную сторону перехода.
// Если пропущена целая дата, границей служит начало следующей существующей даты.
func firstLocalDateInstant(date time.Time, zone *time.Location) time.Time {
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

// mondayDate — местная дата понедельника текущей недели как полночь UTC. Дату вычисляем без зоны, чтобы
// отсутствующая полночь не сместила её назад; момент начала даёт firstLocalDateInstant.
func mondayDate(now time.Time, zone *time.Location) time.Time {
	local := now.In(zone)
	date := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.UTC)
	return date.AddDate(0, 0, -(int(local.Weekday())+6)%7)
}

// weekBounds считает календарные даты, а не 168 часов: неделя с переводом часов имеет другую длину.
func weekBounds(now time.Time, zone *time.Location) (start, end time.Time, dayStarts []time.Time) {
	monday := mondayDate(now, zone)
	dayStarts = make([]time.Time, 7)
	for i := range dayStarts {
		dayStarts[i] = firstLocalDateInstant(monday.AddDate(0, 0, i), zone)
	}
	return dayStarts[0], firstLocalDateInstant(monday.AddDate(0, 0, 7), zone), dayStarts
}

func (s *Service) GetHome(ctx context.Context, params api.GetHomeParams) (*api.Home, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	caps, err := clientCapabilities(params.XTrainingCapabilities)
	if err != nil {
		return nil, err
	}
	zone, err := s.clientZone(params.Tz)
	if err != nil {
		return nil, err
	}
	now := s.now()
	start, end, dayStarts := weekBounds(now, zone)
	var result api.Home
	err = s.readSnapshot(ctx, func(qctx context.Context, q *db.Queries) error {
		result.LastTraining = api.NilLastTraining{Null: true}
		result.WeakSpot = api.NilWeakSpot{Null: true}
		last, err := q.GetHomeLastTraining(qctx, db.GetHomeLastTrainingParams{UserID: p.user.ID, ExamID: string(params.Exam), SupportedTypes: caps.strings(), WithPassage: caps.Passage, WithFigure: caps.Figure})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("home last training: %w", err)
		}
		if err == nil {
			var request api.TrainingRequest
			if err := request.UnmarshalJSON(last.Request); err != nil {
				s.log.LogAttrs(ctx, slog.LevelError, "home last training request", slog.String("request_id", httpx.FromContext(ctx).ID), slog.String("error", err.Error()))
			} else if last.Compatible && supportsAll(caps.narrowed(params.Types).Types, request.QuestionTypes) {
				result.LastTraining.SetTo(api.LastTraining{Request: request, Size: last.Size})
			}
		}
		sections, err := q.GetHomeSections(qctx, db.GetHomeSectionsParams{UserID: p.user.ID, ExamID: string(params.Exam)})
		if err != nil {
			return fmt.Errorf("home sections: %w", err)
		}
		result.Sections = make([]api.SectionStats, 0, len(sections))
		for _, section := range sections {
			result.Sections = append(result.Sections, api.SectionStats{Section: api.Section(section.Section), Total: section.Total, Correct: section.Correct})
		}
		result.Mistakes, err = q.CountHomeMistakes(qctx, db.CountHomeMistakesParams{UserID: p.user.ID, ExamID: string(params.Exam), SupportedTypes: caps.strings(), WithPassage: caps.Passage, WithFigure: caps.Figure})
		if err != nil {
			return fmt.Errorf("home mistakes: %w", err)
		}
		weak, err := q.GetHomeWeakSpot(qctx, db.GetHomeWeakSpotParams{
			UserID: p.user.ID, ExamID: string(params.Exam), Since: now.Add(-weakSpotWindow), Until: now,
			SupportedTypes: caps.strings(), WithPassage: caps.Passage, WithFigure: caps.Figure,
			MinAnswers: weakMinAnswers, BelowPercent: weakBelowPercent,
		})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("home weak spot: %w", err)
		}
		if err == nil {
			result.WeakSpot.SetTo(api.WeakSpot{QuestionType: api.QuestionType(weak.QuestionType), Section: api.Section(weak.Section), Accuracy: weak.Accuracy})
		}
		week, err := q.GetActivity(qctx, activityParams(p.user.ID, params.Exam, start, end, dayStarts))
		if err != nil {
			return fmt.Errorf("home week: %w", err)
		}
		result.Week = api.WeekStats{Days: len(week.Days), Answers: week.Answers, Minutes: week.Minutes}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("get home: %w", err)
	}
	return &result, nil
}

// clientZone — зона клиента из встроенной базы IANA Go. SQL получает готовые границы суток: пакет зон
// Postgres может не знать старые имена (например, Asia/Saigon) или содержать другие правила перевода часов.
func (s *Service) clientZone(name string) (*time.Location, error) {
	// Local — настройка процесса, а не зона клиента; пустое имя LoadLocation трактует как UTC.
	if name == "" || name == "Local" {
		return nil, apperr.Invalid("unknown time zone", nil)
	}
	zone, err := s.zones.get(name)
	if err != nil {
		return nil, apperr.Invalid("unknown time zone", err)
	}
	return zone, nil
}

// readSnapshot — чтение статистики одним снимком базы: все части экрана сходятся между собой, даже если
// одновременно пришла очередь ответов.
func (s *Service) readSnapshot(ctx context.Context, read func(ctx context.Context, q *db.Queries) error) error {
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	err := pgx.BeginTxFunc(qctx, s.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		return read(qctx, s.q.WithTx(tx))
	})
	if err != nil {
		return fmt.Errorf("read snapshot: %w", err)
	}
	return nil
}

// activityParams — дни и время занятий в окне [start, end) по правилам WeekStats: неделя главной и месяц
// календаря.
func activityParams(userID uuid.UUID, exam api.Exam, start, end time.Time, dayStarts []time.Time) db.GetActivityParams {
	return db.GetActivityParams{
		UserID: userID, ExamID: string(exam), DayStarts: dayStarts, WindowStart: start, WindowEnd: end,
		MaxGapSeconds: int(maxAnswerGap / time.Second),
	}
}
