package service

import (
	"context"
	"log/slog"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// essayFixture — сервис над своей базой, человек и его эссе тренировки.
func essayFixture(t *testing.T) (*Service, db.User, db.Essay) {
	t.Helper()
	pool := testdb.New(t)
	s := New(config.Config{}, pool, nil, slog.New(slog.DiscardHandler), time.Now)
	ctx := t.Context()
	u, err := s.q.CreateUser(ctx, db.CreateUserParams{Name: "Writer", Role: "user", Locale: "ru"})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	e, err := s.q.CreateEssay(ctx, db.CreateEssayParams{
		UserID: u.ID, Kind: "training", Claim: "Claim.", Instructions: "Write.", Body: "Some text.", Timed: false,
		StartedAt: now, SavedAt: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	return s, u, e
}

func as(ctx context.Context, u db.User) context.Context {
	return context.WithValue(ctx, principalKey{}, principal{user: u})
}

// Удаление встало между чтением эссе и резервом оценки (#78): EvaluateEssay и RewriteEssayParagraph читают эссе до
// блокировки человека. Резерв под блокировкой видит, что эссе уже нет, — 404, как у удалённого, а не 500 на внешнем
// ключе оценки (23503).
func TestReserveEssayAfterDelete(t *testing.T) {
	t.Parallel()
	s, u, e := essayFixture(t)
	ctx := t.Context()
	if err := s.DeleteEssay(as(ctx, u), api.DeleteEssayParams{EssayId: e.ID}); err != nil {
		t.Fatal(err)
	}
	paragraph, before, after := 0, "Some text.", "Other text."
	for _, r := range []essayReservation{
		{user: u, kind: "score", params: db.CreateEssayEvaluationParams{
			EssayID: e.ID, UserID: u.ID, Kind: "score", Model: "m", PromptVersion: "p", Locale: "ru", EssayBody: e.Body,
			IgnoredFragments: []string{},
		}},
		{user: u, kind: "rewrite", params: db.CreateEssayEvaluationParams{
			EssayID: e.ID, UserID: u.ID, Kind: "rewrite", Model: "m", PromptVersion: "p", Locale: "ru",
			Paragraph: &paragraph, BeforeText: &before, AfterText: &after, IgnoredFragments: []string{},
		}},
	} {
		_, existing, err := s.reserveEssay(ctx, r)
		if got, ok := apperr.As(err); !ok || got.Code != apperr.NotFound || existing != nil {
			t.Fatalf("%s reserve after delete: %v (existing %v), want not_found", r.kind, err, existing)
		}
	}
	var n int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM essay_evaluations WHERE user_id = $1`, u.ID).Scan(&n); err != nil || n != 0 {
		t.Fatalf("evaluations written for a deleted essay: %d, %v", n, err)
	}
	// Чужое эссе — тоже нет: резерв сверяет и владельца.
	other, err := s.q.CreateUser(ctx, db.CreateUserParams{Name: "Other", Role: "user", Locale: "ru"})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	theirs, err := s.q.CreateEssay(ctx, db.CreateEssayParams{UserID: other.ID, Kind: "training", Claim: "C.", Instructions: "W.", StartedAt: now, SavedAt: now})
	if err != nil {
		t.Fatal(err)
	}
	_, _, err = s.reserveEssay(ctx, essayReservation{user: u, kind: "score", params: db.CreateEssayEvaluationParams{
		EssayID: theirs.ID, UserID: u.ID, Kind: "score", Model: "m", PromptVersion: "p", Locale: "ru", IgnoredFragments: []string{},
	}})
	if got, ok := apperr.As(err); !ok || got.Code != apperr.NotFound {
		t.Fatalf("reserve on someone else's essay: %v, want not_found", err)
	}
}

// Удалить своё эссе тренировки может любой вошедший — и без прав тренировок (решение Даши 14.12.2026: текст эссе —
// его личные данные). Смотреть и писать — по-прежнему только с правами. Без входа — 401 до базы.
func TestDeleteEssayWithoutTrainingRights(t *testing.T) {
	t.Parallel()
	bare := &Service{now: time.Now}
	if e, ok := apperr.As(bare.DeleteEssay(t.Context(), api.DeleteEssayParams{})); !ok || e.Code != apperr.Unauthorized {
		t.Fatalf("delete without sign-in: %v, want unauthorized", e)
	}
	s, u, e := essayFixture(t)
	// Права тренировок кончились: в базе роль та же (других ролей пока нет), у запроса — роль без прав.
	lapsed := u
	lapsed.Role = "editor"
	ctx := as(t.Context(), lapsed)
	if _, err := s.GetEssay(ctx, api.GetEssayParams{EssayId: e.ID}); !isCode(err, apperr.Forbidden) {
		t.Fatalf("get without rights: %v, want forbidden", err)
	}
	if err := s.DeleteEssay(ctx, api.DeleteEssayParams{EssayId: uuid.New()}); !isCode(err, apperr.NotFound) {
		t.Fatalf("delete a missing essay without rights: %v, want not_found", err)
	}
	if err := s.DeleteEssay(ctx, api.DeleteEssayParams{EssayId: e.ID}); err != nil {
		t.Fatalf("delete own essay without rights: %v", err)
	}
	if _, err := s.q.GetEssay(t.Context(), db.GetEssayParams{ID: e.ID, UserID: u.ID}); err == nil {
		t.Fatal("the essay is still there")
	}
}

func isCode(err error, code apperr.Code) bool {
	e, ok := apperr.As(err)
	return ok && e.Code == code
}
