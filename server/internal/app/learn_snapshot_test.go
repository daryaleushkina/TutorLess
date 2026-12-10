package app

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/service"
)

// Итог занятия запоминается первым концом; через 90 дней снимок стирается, а повтор конца отдаёт тот же итог
// (ревью s2b п. 27). Чтение такого занятия — 404, ответы и отметки — 409.
func TestWordSnapshotTrimKeepsSummary(t *testing.T) {
	t.Parallel()
	start := time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)
	clock := &testClock{t: start}
	e := newEnvWithClock(t, nil, clock.now)
	e.seedWords(t)
	token, user := e.devSignIn(t, "snapshot-trim", "")
	session := e.startWords(t, token)
	id := session["id"].(string)
	var newWord string
	for _, w := range objects(t, session["words"]) {
		if w["isNew"] == true {
			newWord = w["id"].(string)
			break
		}
	}
	end := start.Add(time.Minute)
	clock.set(end.Add(time.Second))
	first := e.finishWords(t, token, id, end)
	if first.status != http.StatusOK {
		t.Fatalf("finish: %d %s", first.status, first.raw)
	}
	var stored bool
	if err := e.pool.QueryRow(context.Background(), `SELECT summary IS NOT NULL FROM word_sessions WHERE id = $1`, id).Scan(&stored); err != nil || !stored {
		t.Fatalf("summary stored %v: %v", stored, err)
	}

	// Прошло 90 дней: уборщик стирает снимок, итог остаётся.
	e.exec(t, `UPDATE word_sessions SET started_at = started_at - interval '91 days', finished_at = finished_at - interval '91 days' WHERE id = $1`, id)
	n, err := db.New(e.pool).TrimOldWordSessions(context.Background(), clock.now().Add(-service.WordSnapshotRetention))
	if err != nil || n != 1 {
		t.Fatalf("trimmed %d: %v", n, err)
	}
	var words *[]byte
	if err := e.pool.QueryRow(context.Background(), `SELECT words FROM word_sessions WHERE id = $1 AND user_id = $2`, id, user).Scan(&words); err != nil || words != nil {
		t.Fatalf("snapshot still there: %v", err)
	}
	if again := e.finishWords(t, token, id, end); again.status != http.StatusOK || again.raw != first.raw {
		t.Fatalf("repeated finish after trim: %d %s vs %s", again.status, again.raw, first.raw)
	}
	wantError(t, e.do(t, call{method: "GET", path: "/api/words/sessions/" + id, bearer: token}), http.StatusNotFound, "not_found")
	known := map[string]any{"answers": []any{}, "known": []any{map[string]any{"wordId": newWord, "markedAt": end.Format(time.RFC3339)}}}
	wantError(t, e.do(t, call{method: "POST", path: "/api/words/sessions/" + id + "/answers", bearer: token, body: known}), http.StatusConflict, "word_session_finished")
	// Повторный проход уборщика ничего не трогает.
	if n, err := db.New(e.pool).TrimOldWordSessions(context.Background(), clock.now().Add(-service.WordSnapshotRetention)); err != nil || n != 0 {
		t.Fatalf("second trim %d: %v", n, err)
	}
}

// Занятие, законченное старым кодом (до 00017 итог не хранился): повтор конца считает итог заново по ответам и
// отдаёт тот же, что первый конец.
func TestWordFinishOfOldCodeSession(t *testing.T) {
	t.Parallel()
	start := time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)
	clock := &testClock{t: start}
	e := newEnvWithClock(t, nil, clock.now)
	e.seedWords(t)
	token, _ := e.devSignIn(t, "old-code-finish", "")
	id := e.startWords(t, token)["id"].(string)
	end := start.Add(time.Minute)
	clock.set(end.Add(time.Second))
	first := e.finishWords(t, token, id, end)
	if first.status != http.StatusOK {
		t.Fatalf("finish: %d %s", first.status, first.raw)
	}
	e.exec(t, `UPDATE word_sessions SET summary = NULL WHERE id = $1`, id)
	if again := e.finishWords(t, token, id, end); again.status != http.StatusOK || again.raw != first.raw {
		t.Fatalf("finish of an old-code session: %d %s vs %s", again.status, again.raw, first.raw)
	}
}

// Зону занятия больше не знает база зон (имя убрали из tzdata): конец занятия не падает, а считает дни в UTC.
func TestWordFinishWithAnUnknownZone(t *testing.T) {
	t.Parallel()
	start := time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)
	clock := &testClock{t: start}
	e := newEnvWithClock(t, nil, clock.now)
	e.seedWords(t)
	token, _ := e.devSignIn(t, "unknown-zone", "")
	id := e.startWords(t, token)["id"].(string)
	e.exec(t, `UPDATE word_sessions SET time_zone = 'Mars/Olympus_Mons' WHERE id = $1`, id)
	end := start.Add(time.Minute)
	clock.set(end.Add(time.Second))
	if r := e.finishWords(t, token, id, end); r.status != http.StatusOK {
		t.Fatalf("finish: %d %s", r.status, r.raw)
	}
	var stored bool
	if err := e.pool.QueryRow(context.Background(), `SELECT summary IS NOT NULL FROM word_sessions WHERE id = $1`, id).Scan(&stored); err != nil || !stored {
		t.Fatalf("summary stored %v: %v", stored, err)
	}
}
