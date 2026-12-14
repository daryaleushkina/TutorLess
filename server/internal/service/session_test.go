package service

import (
	"log/slog"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/auth"
	"github.com/daryaleushkina/greprepapp/server/internal/config"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// Продление сессии раз в интервал, и пишет его только первый из параллельных запросов: второй прочёл тот же старый
// last_seen_at до записи первого и не должен писать снова (условие SeenBefore).
func TestTouchWritesOnceForConcurrentReads(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	s := New(config.Config{SessionIdle: 30 * 24 * time.Hour, SessionAbsolute: 180 * 24 * time.Hour}, pool, nil, slog.New(slog.DiscardHandler), time.Now)
	ctx := t.Context()
	u, err := s.q.CreateUser(ctx, db.CreateUserParams{Name: "Toucher", Role: api.RoleUser, Locale: api.LocaleRu})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	stale := now.Add(-2 * time.Hour)
	_, hash := auth.NewSessionToken()
	if err := s.q.CreateSession(ctx, db.CreateSessionParams{
		TokenHash: hash, UserID: u.ID, ClientKind: api.ClientKindWeb, Now: stale,
		IdleExpiresAt: stale.Add(24 * time.Hour), AbsoluteExpiresAt: stale.Add(180 * 24 * time.Hour),
	}); err != nil {
		t.Fatal(err)
	}
	lastSeen := func() time.Time {
		var at time.Time
		if err := pool.QueryRow(ctx, "SELECT last_seen_at FROM sessions WHERE token_hash = $1", hash).Scan(&at); err != nil {
			t.Fatal(err)
		}
		return at
	}
	s.touch(ctx, hash, api.ClientKindWeb, stale, now)
	if got := lastSeen(); !got.Equal(now) {
		t.Fatalf("first touch: last seen %v, want %v", got, now)
	}
	// Параллельный запрос прочёл строку до первой записи: тот же stale, чуть позже по часам.
	s.touch(ctx, hash, api.ClientKindWeb, stale, now.Add(time.Second))
	if got := lastSeen(); !got.Equal(now) {
		t.Fatalf("second touch with a stale read wrote again: last seen %v, want %v", got, now)
	}
	// Внутри интервала — без записи вовсе.
	s.touch(ctx, hash, api.ClientKindWeb, now, now.Add(time.Minute))
	if got := lastSeen(); !got.Equal(now) {
		t.Fatalf("touch within the interval: last seen %v", got)
	}
}

// Ровно на границе интервала запрос в базу не идёт: продление — со следующей секунды. Строка в базе старше
// прочитанного значения, чтобы UPDATE записал, если бы его позвали: так видно решение самой touch, а не условия SQL.
func TestTouchSkipsAtIntervalBoundary(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	s := New(config.Config{SessionIdle: 30 * 24 * time.Hour, SessionAbsolute: 180 * 24 * time.Hour}, pool, nil, slog.New(slog.DiscardHandler), time.Now)
	ctx := t.Context()
	u, err := s.q.CreateUser(ctx, db.CreateUserParams{Name: "Boundary", Role: api.RoleUser, Locale: api.LocaleRu})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	every := touchInterval(s.sessionIdle(api.ClientKindWeb))
	stored := now.Add(-2 * every)
	_, hash := auth.NewSessionToken()
	if err := s.q.CreateSession(ctx, db.CreateSessionParams{
		TokenHash: hash, UserID: u.ID, ClientKind: api.ClientKindWeb, Now: stored,
		IdleExpiresAt: stored.Add(24 * time.Hour), AbsoluteExpiresAt: stored.Add(180 * 24 * time.Hour),
	}); err != nil {
		t.Fatal(err)
	}
	lastSeen := func() time.Time {
		var at time.Time
		if err := pool.QueryRow(ctx, "SELECT last_seen_at FROM sessions WHERE token_hash = $1", hash).Scan(&at); err != nil {
			t.Fatal(err)
		}
		return at
	}
	s.touch(ctx, hash, api.ClientKindWeb, now.Add(-every), now)
	if got := lastSeen(); !got.Equal(stored) {
		t.Fatalf("touch exactly at the interval wrote: last seen %v, want %v", got, stored)
	}
	s.touch(ctx, hash, api.ClientKindWeb, now.Add(-every-time.Second), now)
	if got := lastSeen(); !got.Equal(now) {
		t.Fatalf("touch a second past the interval: last seen %v, want %v", got, now)
	}
}
