package service

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// Права проверяются до похода в базу: у сервиса нет пула, и любой запрос к ней уронил бы тест.
func TestLearnWordsAccessBeforeStorage(t *testing.T) {
	t.Parallel()
	s := &Service{now: time.Now}
	for _, test := range []struct {
		role   string
		status int
	}{{"", 401}, {"editor", 403}} {
		ctx := context.Background()
		if test.role != "" {
			ctx = context.WithValue(ctx, principalKey{}, principal{user: db.User{Role: test.role}})
		}
		calls := map[string]func() error{
			"today": func() error { _, err := s.GetWordsToday(ctx, api.GetWordsTodayParams{Exam: api.ExamGre}); return err },
			"learn": func() error { return s.LearnWord(ctx, api.LearnWordParams{Exam: api.ExamGre}) },
			"start": func() error {
				_, err := s.StartWordSession(ctx, &api.WordSessionRequest{Exam: api.ExamGre}, api.StartWordSessionParams{})
				return err
			},
			"get": func() error { _, err := s.GetWordSession(ctx, api.GetWordSessionParams{}); return err },
			"answers": func() error {
				return s.SubmitWordAnswers(ctx, &api.WordAnswerBatch{}, api.SubmitWordAnswersParams{})
			},
			"finish": func() error {
				_, err := s.FinishWordSession(ctx, &api.WordSessionFinish{}, api.FinishWordSessionParams{})
				return err
			},
		}
		for name, call := range calls {
			if e, ok := apperr.As(call()); !ok || e.Status() != test.status {
				t.Fatalf("%s as %q: %v", name, test.role, e)
			}
		}
	}
}

func TestCryptoRandom(t *testing.T) {
	t.Parallel()
	var r cryptoRandom
	seen := map[int]bool{}
	for range 200 {
		v := r.IntN(4)
		if v < 0 || v >= 4 {
			t.Fatalf("IntN(4) = %d", v)
		}
		seen[v] = true
	}
	if len(seen) != 4 {
		t.Fatalf("IntN(4) never returned some values: %v", seen)
	}
	p := r.Perm(10)
	sorted := slices.Clone(p)
	slices.Sort(sorted)
	for i, v := range sorted {
		if v != i {
			t.Fatalf("Perm(10) = %v", p)
		}
	}
}
