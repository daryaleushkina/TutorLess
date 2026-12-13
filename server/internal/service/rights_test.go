package service

import (
	"context"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// Платное (задания, слова, звук, занятия, главная, эссе) отдаётся только с правами тренировок, и права проверяются до
// похода в базу: у сервиса нет пула, любой запрос к ней уронил бы тест. Без входа — 401, незнакомая роль — 403
// (canTrain). Клиент с новыми типами заданий (заголовок возможностей) прав не получает. Новый обработчик с
// s.trainee — строка здесь.
func TestTrainingRightsBeforeStorage(t *testing.T) {
	t.Parallel()
	s := &Service{now: time.Now}
	caps := api.NewOptString("multiple_choice_multi,numeric_entry,select_in_passage,passage,figure")
	calls := map[string]func(ctx context.Context) error{
		"GetWords": func(ctx context.Context) error {
			_, err := s.GetWords(ctx, api.GetWordsParams{Exam: api.ExamGre})
			return err
		},
		"GetWord": func(ctx context.Context) error {
			_, err := s.GetWord(ctx, api.GetWordParams{Exam: api.ExamGre})
			return err
		},
		"GetWordAudio": func(ctx context.Context) error {
			_, err := s.GetWordAudio(ctx, api.GetWordAudioParams{Exam: api.ExamGre})
			return err
		},
		"GetWordsToday": func(ctx context.Context) error {
			_, err := s.GetWordsToday(ctx, api.GetWordsTodayParams{Exam: api.ExamGre})
			return err
		},
		"LearnWord": func(ctx context.Context) error { return s.LearnWord(ctx, api.LearnWordParams{Exam: api.ExamGre}) },
		"StartWordSession": func(ctx context.Context) error {
			_, err := s.StartWordSession(ctx, &api.WordSessionRequest{Exam: api.ExamGre}, api.StartWordSessionParams{})
			return err
		},
		"GetWordSession": func(ctx context.Context) error {
			_, err := s.GetWordSession(ctx, api.GetWordSessionParams{})
			return err
		},
		"SubmitWordAnswers": func(ctx context.Context) error {
			return s.SubmitWordAnswers(ctx, &api.WordAnswerBatch{}, api.SubmitWordAnswersParams{})
		},
		"FinishWordSession": func(ctx context.Context) error {
			_, err := s.FinishWordSession(ctx, &api.WordSessionFinish{}, api.FinishWordSessionParams{})
			return err
		},
		"GetTrainingOptions": func(ctx context.Context) error {
			_, err := s.GetTrainingOptions(ctx, api.GetTrainingOptionsParams{Exam: api.NewOptExam(api.ExamGre), XTrainingCapabilities: caps})
			return err
		},
		"StartTraining": func(ctx context.Context) error {
			_, err := s.StartTraining(ctx, &api.TrainingRequest{}, api.StartTrainingParams{XTrainingCapabilities: caps})
			return err
		},
		"GetTraining": func(ctx context.Context) error {
			_, err := s.GetTraining(ctx, api.GetTrainingParams{XTrainingCapabilities: caps})
			return err
		},
		"SubmitTrainingAnswers": func(ctx context.Context) error {
			return s.SubmitTrainingAnswers(ctx, &api.AnswerBatch{}, api.SubmitTrainingAnswersParams{XTrainingCapabilities: caps})
		},
		"FinishTraining": func(ctx context.Context) error {
			_, err := s.FinishTraining(ctx, &api.TrainingFinish{}, api.FinishTrainingParams{XTrainingCapabilities: caps})
			return err
		},
		"GetHome": func(ctx context.Context) error {
			_, err := s.GetHome(ctx, api.GetHomeParams{XTrainingCapabilities: caps})
			return err
		},
		"ListEssayTopics": func(ctx context.Context) error { _, err := s.ListEssayTopics(ctx); return err },
		"StartEssay": func(ctx context.Context) error {
			_, err := s.StartEssay(ctx, &api.EssayStart{Random: api.NewOptBool(true)}, api.StartEssayParams{})
			return err
		},
		"SaveEssay": func(ctx context.Context) error {
			_, err := s.SaveEssay(ctx, &api.EssayBody{}, api.SaveEssayParams{})
			return err
		},
		"ListEssays":  func(ctx context.Context) error { _, err := s.ListEssays(ctx); return err },
		"GetEssay":    func(ctx context.Context) error { _, err := s.GetEssay(ctx, api.GetEssayParams{}); return err },
		"DeleteEssay": func(ctx context.Context) error { return s.DeleteEssay(ctx, api.DeleteEssayParams{}) },
		"EvaluateEssay": func(ctx context.Context) error {
			_, err := s.EvaluateEssay(ctx, &api.EssayEvaluate{}, api.EvaluateEssayParams{})
			return err
		},
		"EvaluateMockEssay": func(ctx context.Context) error {
			_, err := s.EvaluateMockEssay(ctx, api.EvaluateMockEssayParams{})
			return err
		},
		"RewriteEssayParagraph": func(ctx context.Context) error {
			_, err := s.RewriteEssayParagraph(ctx, &api.EssayRewriteRequest{}, api.RewriteEssayParagraphParams{})
			return err
		},
	}
	for _, who := range []struct {
		role string
		code apperr.Code
	}{{"", apperr.Unauthorized}, {"editor", apperr.Forbidden}} {
		ctx := t.Context()
		if who.role != "" {
			ctx = context.WithValue(ctx, principalKey{}, principal{user: db.User{Role: who.role}})
		}
		for name, call := range calls {
			if e, ok := apperr.As(call(ctx)); !ok || e.Code != who.code {
				t.Errorf("%s as %q: %v, want %s", name, who.role, e, who.code)
			}
		}
	}
}
