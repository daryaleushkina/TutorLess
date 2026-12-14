package service

import (
	"context"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// traineeCalls — обработчики, которым нужны права тренировок (s.trainee): задания, слова и их звук, занятия «Учить
// слова», главная, история, прогресс, эссе, пробник, теория. Клиент с новыми типами заданий (заголовок возможностей)
// прав не получает.
func traineeCalls(s *Service) map[string]func(context.Context) error {
	caps := api.NewOptString("multiple_choice_multi,numeric_entry,select_in_passage,passage,figure")
	return map[string]func(context.Context) error{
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
		"ReportQuestion": func(ctx context.Context) error {
			return s.ReportQuestion(ctx, &api.QuestionReport{}, api.ReportQuestionParams{})
		},
		"GetHome": func(ctx context.Context) error {
			_, err := s.GetHome(ctx, api.GetHomeParams{XTrainingCapabilities: caps})
			return err
		},
		"GetTrainingHistory": func(ctx context.Context) error {
			_, err := s.GetTrainingHistory(ctx, api.GetTrainingHistoryParams{XTrainingCapabilities: caps})
			return err
		},
		"GetProgress": func(ctx context.Context) error {
			_, err := s.GetProgress(ctx, api.GetProgressParams{XTrainingCapabilities: caps})
			return err
		},
		"GetProgressCalendar": func(ctx context.Context) error {
			_, err := s.GetProgressCalendar(ctx, api.GetProgressCalendarParams{})
			return err
		},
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
		"ListEssayTopics": func(ctx context.Context) error { _, err := s.ListEssayTopics(ctx); return err },
		"StartEssay": func(ctx context.Context) error {
			_, err := s.StartEssay(ctx, &api.EssayStart{Random: api.NewOptBool(true)}, api.StartEssayParams{})
			return err
		},
		"SaveEssay": func(ctx context.Context) error {
			_, err := s.SaveEssay(ctx, &api.EssayBody{}, api.SaveEssayParams{})
			return err
		},
		"ListEssays": func(ctx context.Context) error { _, err := s.ListEssays(ctx); return err },
		"GetEssay":   func(ctx context.Context) error { _, err := s.GetEssay(ctx, api.GetEssayParams{}); return err },
		"EvaluateEssay": func(ctx context.Context) error {
			_, err := s.EvaluateEssay(ctx, &api.EssayEvaluate{}, api.EvaluateEssayParams{})
			return err
		},
		"RewriteEssayParagraph": func(ctx context.Context) error {
			_, err := s.RewriteEssayParagraph(ctx, &api.EssayRewriteRequest{}, api.RewriteEssayParagraphParams{})
			return err
		},
		"ListMocks": func(ctx context.Context) error {
			_, err := s.ListMocks(ctx, api.ListMocksParams{})
			return err
		},
		"StartMockAttempt": func(ctx context.Context) error {
			_, err := s.StartMockAttempt(ctx, &api.MockStart{}, api.StartMockAttemptParams{XTrainingCapabilities: caps})
			return err
		},
		"GetMockAttempt": func(ctx context.Context) error {
			_, err := s.GetMockAttempt(ctx, api.GetMockAttemptParams{XTrainingCapabilities: caps})
			return err
		},
		"StartMockPart": func(ctx context.Context) error {
			_, err := s.StartMockPart(ctx, api.StartMockPartParams{XTrainingCapabilities: caps})
			return err
		},
		"SubmitMockAnswers": func(ctx context.Context) error {
			return s.SubmitMockAnswers(ctx, &api.MockAnswerBatch{}, api.SubmitMockAnswersParams{XTrainingCapabilities: caps})
		},
		"SaveMockEssay": func(ctx context.Context) error {
			_, err := s.SaveMockEssay(ctx, &api.MockEssay{}, api.SaveMockEssayParams{})
			return err
		},
		"EvaluateMockEssay": func(ctx context.Context) error {
			_, err := s.EvaluateMockEssay(ctx, api.EvaluateMockEssayParams{})
			return err
		},
		"FinishMockPart": func(ctx context.Context) error {
			_, err := s.FinishMockPart(ctx, &api.MockPartFinish{}, api.FinishMockPartParams{XTrainingCapabilities: caps})
			return err
		},
		"AbandonMockAttempt": func(ctx context.Context) error {
			_, err := s.AbandonMockAttempt(ctx, api.AbandonMockAttemptParams{XTrainingCapabilities: caps})
			return err
		},
		"GetMockResult": func(ctx context.Context) error {
			_, err := s.GetMockResult(ctx, api.GetMockResultParams{})
			return err
		},
		"GetTheory": func(ctx context.Context) error {
			_, err := s.GetTheory(ctx, api.GetTheoryParams{})
			return err
		},
	}
}

// withoutTrainingRights — обработчики договора, которым права тренировок не нужны, и почему.
var withoutTrainingRights = map[string]string{
	"GetHealth":                   "проверка живости для выкладки и мониторинга",
	"GetExams":                    "каталог экзаменов — до входа и выбора экзамена",
	"GetMe":                       "свой аккаунт и права — по ним клиент решает, что показать",
	"SetLocale":                   "язык интерфейса",
	"SetActiveExam":               "выбор экзамена",
	"GetToday":                    "план первого дня, без платного содержимого",
	"GetReviewQueue":              "своя проверка: только admin (app TestAdminOnly)",
	"SignInForDevelopment":        "вход",
	"SignInWithAuthorizationCode": "вход",
	"SignInWithIdToken":           "вход",
	"SignInWithTelegramMiniApp":   "вход",
	"SignOut":                     "выход",
	"SignOutOtherSessions":        "выход на других устройствах",
	"ReportClientError":           "журнал ошибок клиента — и без входа",
	"DeleteEssay":                 "свои личные данные удаляются и без прав (решение Даши 14.12.2026, TestDeleteEssayWithoutTrainingRights)",
	"NewError":                    "не операция: ответ ogen на ошибку",
}

// Права проверяются до похода в базу: у сервиса нет пула, и любой запрос к ней уронил бы тест. Без входа — 401,
// роли без тренировок (editor) — 403.
func TestTraineeAccessBeforeStorage(t *testing.T) {
	t.Parallel()
	s := &Service{now: time.Now}
	for _, who := range []struct {
		name   string
		role   api.Role
		code   apperr.Code
		status int
	}{{"signed out", "", apperr.Unauthorized, 401}, {"editor", "editor", apperr.Forbidden, 403}} {
		ctx := t.Context()
		if who.role != "" {
			ctx = context.WithValue(ctx, principalKey{}, principal{user: db.User{Role: who.role}})
		}
		for name, call := range traineeCalls(s) {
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

// Каждый обработчик договора — ровно в одном списке: новый не проскочит без решения о правах.
func TestEveryHandlerHasAnAccessDecision(t *testing.T) {
	t.Parallel()
	trainee := traineeCalls(&Service{})
	var names []string
	for m := range reflect.TypeFor[api.Handler]().Methods() {
		name := m.Name
		names = append(names, name)
		_, paid := trainee[name]
		_, free := withoutTrainingRights[name]
		switch {
		case paid && free:
			t.Errorf("%s: в обоих списках", name)
		case !paid && !free:
			t.Errorf("%s: нет решения о правах — строка в traineeCalls (s.trainee) или в withoutTrainingRights с причиной", name)
		}
	}
	for name := range trainee {
		if !slices.Contains(names, name) {
			t.Errorf("traineeCalls: %s нет в api.Handler", name)
		}
	}
	for name := range withoutTrainingRights {
		if !slices.Contains(names, name) {
			t.Errorf("withoutTrainingRights: %s нет в api.Handler", name)
		}
	}
}
