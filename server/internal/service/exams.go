package service

import (
	"context"
	"fmt"

	"github.com/jackc/pgerrcode"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/pgerr"
)

// GetExams — справочник для выбора до входа; порядок разделов задаёт база.
func (s *Service) GetExams(ctx context.Context) (*api.ExamList, error) {
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	rows, err := s.q.ListExamSections(qctx)
	if err != nil {
		return nil, fmt.Errorf("list exam sections: %w", err)
	}
	exams := []api.ExamInfo{}
	for _, row := range rows {
		if len(exams) == 0 || string(exams[len(exams)-1].ID) != row.ExamID {
			exams = append(exams, api.ExamInfo{ID: api.Exam(row.ExamID), Sections: []api.Section{}})
		}
		last := &exams[len(exams)-1]
		last.Sections = append(last.Sections, api.Section(row.Section))
	}
	return &api.ExamList{Exams: exams}, nil
}

// SetActiveExam меняет только свой аккаунт; тренировки продолжают передавать exam явно.
func (s *Service) SetActiveExam(ctx context.Context, req *api.ExamChoice) (*api.User, error) {
	p, err := principalFrom(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	// Собираем ответ до записи: отказ чтения способов входа не должен менять аккаунт при ответе 500.
	user, err := s.apiUser(qctx, p.user)
	if err != nil {
		return nil, err
	}
	if err := s.q.SetActiveExam(qctx, db.SetActiveExamParams{UserID: p.user.ID, ExamID: string(req.Exam)}); err != nil {
		if pgerr.Is(err, pgerrcode.ForeignKeyViolation) {
			return nil, apperr.Invalid("unknown exam", err)
		}
		return nil, fmt.Errorf("set active exam: %w", err)
	}
	user.ActiveExam.SetTo(api.ActiveExam(req.Exam))
	return &user, nil
}

// requestExam — экзамен запроса: переданный или активный экзамен аккаунта. Главная и конструктор без exam грузятся
// вместе с getMe, не дожидаясь его; ответ называет взятый экзамен (Home.exam, TrainingOptions.exam). Не выбран —
// 409 no_active_exam: запрос верный, но аккаунту ещё нечего показать.
func requestExam(p principal, exam api.OptExam) (api.Exam, error) {
	if v, ok := exam.Get(); ok {
		return v, nil
	}
	if p.user.ActiveExam == nil {
		return "", apperr.New(apperr.NoActiveExam, "no exam in the request and no active exam", nil)
	}
	active := api.Exam(*p.user.ActiveExam)
	// Экзамен в базе, которого нет в договоре, клиент не разобрал бы: это поломка сервера, а не запроса.
	if err := active.Validate(); err != nil {
		return "", fmt.Errorf("active exam %q: %w", *p.user.ActiveExam, err)
	}
	return active, nil
}
