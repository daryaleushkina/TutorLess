package service

import (
	"context"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// Права проверяются до похода в базу: у сервиса нет пула, и любой запрос к ней уронил бы тест. Без входа — 401,
// роли без тренировок (editor) — 403, в том числе с заголовком новых типов заданий: тренировки, главная, слова,
// их звук и занятия «Учить слова».
func TestTraineeAccessBeforeStorage(t *testing.T) {
	t.Parallel()
	s := &Service{}
	caps := api.NewOptString("multiple_choice_multi,numeric_entry,select_in_passage,passage,figure")
	calls := map[string]func(context.Context) error{
		"training options": func(ctx context.Context) error {
			_, err := s.GetTrainingOptions(ctx, api.GetTrainingOptionsParams{Exam: api.NewOptExam(api.ExamGre), XTrainingCapabilities: caps})
			return err
		},
		"start training": func(ctx context.Context) error {
			_, err := s.StartTraining(ctx, &api.TrainingRequest{}, api.StartTrainingParams{XTrainingCapabilities: caps})
			return err
		},
		"get training": func(ctx context.Context) error {
			_, err := s.GetTraining(ctx, api.GetTrainingParams{XTrainingCapabilities: caps})
			return err
		},
		"training answers": func(ctx context.Context) error {
			return s.SubmitTrainingAnswers(ctx, &api.AnswerBatch{}, api.SubmitTrainingAnswersParams{XTrainingCapabilities: caps})
		},
		"finish training": func(ctx context.Context) error {
			_, err := s.FinishTraining(ctx, &api.TrainingFinish{}, api.FinishTrainingParams{XTrainingCapabilities: caps})
			return err
		},
		"home": func(ctx context.Context) error {
			_, err := s.GetHome(ctx, api.GetHomeParams{XTrainingCapabilities: caps})
			return err
		},
		"words": func(ctx context.Context) error {
			_, err := s.GetWords(ctx, api.GetWordsParams{Exam: api.ExamGre})
			return err
		},
		"word": func(ctx context.Context) error {
			_, err := s.GetWord(ctx, api.GetWordParams{Exam: api.ExamGre})
			return err
		},
		"word audio": func(ctx context.Context) error {
			_, err := s.GetWordAudio(ctx, api.GetWordAudioParams{Exam: api.ExamGre})
			return err
		},
		"words today": func(ctx context.Context) error {
			_, err := s.GetWordsToday(ctx, api.GetWordsTodayParams{Exam: api.ExamGre})
			return err
		},
		"learn word": func(ctx context.Context) error { return s.LearnWord(ctx, api.LearnWordParams{Exam: api.ExamGre}) },
		"start word session": func(ctx context.Context) error {
			_, err := s.StartWordSession(ctx, &api.WordSessionRequest{Exam: api.ExamGre}, api.StartWordSessionParams{})
			return err
		},
		"get word session": func(ctx context.Context) error {
			_, err := s.GetWordSession(ctx, api.GetWordSessionParams{})
			return err
		},
		"word answers": func(ctx context.Context) error {
			return s.SubmitWordAnswers(ctx, &api.WordAnswerBatch{}, api.SubmitWordAnswersParams{})
		},
		"finish word session": func(ctx context.Context) error {
			_, err := s.FinishWordSession(ctx, &api.WordSessionFinish{}, api.FinishWordSessionParams{})
			return err
		},
	}
	for _, who := range []struct {
		name, role string
		code       apperr.Code
		status     int
	}{{"signed out", "", apperr.Unauthorized, 401}, {"editor", "editor", apperr.Forbidden, 403}} {
		ctx := t.Context()
		if who.role != "" {
			ctx = context.WithValue(ctx, principalKey{}, principal{user: db.User{Role: who.role}})
		}
		for name, call := range calls {
			t.Run(who.name+"/"+name, func(t *testing.T) {
				t.Parallel()
				err := call(ctx)
				if e, ok := apperr.As(err); !ok || e.Code != who.code || e.Status() != who.status {
					t.Fatalf("err = %v, want %s (%d)", err, who.code, who.status)
				}
			})
		}
	}
}
