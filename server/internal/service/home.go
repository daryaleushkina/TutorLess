package service

import (
	"context"
	"errors"
	"fmt"
	"time"
	_ "time/tzdata" // База IANA доступна и в образе без системного пакета tzdata.

	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/localdate"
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

func (s *Service) GetHome(ctx context.Context, params api.GetHomeParams) (*api.Home, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	// Сначала ввод (заголовок, зона) — 400; потом экзамен аккаунта — 409 no_active_exam: неверный запрос остаётся
	// неверным и у аккаунта без выбранного экзамена.
	caps, err := clientCapabilities(params.XTrainingCapabilities)
	if err != nil {
		return nil, err
	}
	zone, err := s.clientZone(params.Tz)
	if err != nil {
		return nil, err
	}
	exam, err := requestExam(p, params.Exam)
	if err != nil {
		return nil, err
	}
	now := s.now()
	start, end, dayStarts := localdate.WeekBounds(now, zone)
	result := api.Home{Exam: api.NewOptExam(exam)}
	err = s.readSnapshot(ctx, func(qctx context.Context, q *db.Queries) error {
		result.LastTraining = api.NilLastTraining{Null: true}
		result.WeakSpot = api.NilWeakSpot{Null: true}
		last, ok, err := s.lastTraining(qctx, q, p.user.ID, exam, caps.narrowed(params.Types))
		if err != nil {
			return err
		}
		if ok {
			result.LastTraining.SetTo(last)
		}
		sections, err := q.GetHomeSections(qctx, db.GetHomeSectionsParams{UserID: p.user.ID, ExamID: string(exam)})
		if err != nil {
			return fmt.Errorf("home sections: %w", err)
		}
		result.Sections = make([]api.SectionStats, 0, len(sections))
		for _, section := range sections {
			result.Sections = append(result.Sections, api.SectionStats{Section: api.Section(section.Section), Total: section.Total, Correct: section.Correct})
		}
		result.Mistakes, err = q.CountHomeMistakes(qctx, db.CountHomeMistakesParams{UserID: p.user.ID, ExamID: string(exam), SupportedTypes: caps.strings(), WithPassage: caps.Passage, WithFigure: caps.Figure})
		if err != nil {
			return fmt.Errorf("home mistakes: %w", err)
		}
		weak, err := q.GetHomeWeakSpot(qctx, db.GetHomeWeakSpotParams{
			UserID: p.user.ID, ExamID: string(exam), Since: now.Add(-weakSpotWindow), Until: now,
			SupportedTypes: caps.strings(), WithPassage: caps.Passage, WithFigure: caps.Figure,
			MinAnswers: weakMinAnswers, BelowPercent: weakBelowPercent, TypeOrder: questionTypeOrder,
		})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("home weak spot: %w", err)
		}
		if err == nil {
			result.WeakSpot.SetTo(api.WeakSpot{QuestionType: api.QuestionType(weak.QuestionType), Section: api.Section(weak.Section), Accuracy: weak.Accuracy})
		}
		week, err := q.GetActivity(qctx, activityParams(p.user.ID, exam, start, end, dayStarts))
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
