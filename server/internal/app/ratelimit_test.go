package app

import (
	"net/http"
	"strconv"
	"testing"
)

// Квота на аккаунт доходит до клиента как 429 too_many_requests с Retry-After — из middleware ogen через тот же
// путь ошибок, что у обработчиков. Квота жалоб — 20 подряд.
func TestAccountRateLimitIs429WithRetryAfter(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seed(t)
	token, _ := e.devSignIn(t, "fast-reporter", "")
	s := e.start(t, token, practice("verbal", 1, "sentence_equivalence"))
	qid, _ := question(t, items(t, s)[0])["id"].(string)
	report := func() resp {
		return e.do(t, call{
			method: "POST", path: "/api/questions/" + qid + "/reports", bearer: token,
			body: map[string]any{"kind": "other", "text": "опечатка"},
		})
	}
	for i := range 20 {
		if r := report(); r.status >= 400 {
			t.Fatalf("report %d within the quota: %d %s", i, r.status, r.raw)
		}
	}
	r := report()
	wantError(t, r, http.StatusTooManyRequests, "too_many_requests")
	if wait, err := strconv.Atoi(r.header.Get("Retry-After")); err != nil || wait < 1 {
		t.Fatalf("Retry-After = %q", r.header.Get("Retry-After"))
	}
	// Другой человек со своей квотой.
	other, _ := e.devSignIn(t, "calm-reporter", "")
	if r := e.do(t, call{
		method: "POST", path: "/api/questions/" + qid + "/reports", bearer: other,
		body: map[string]any{"kind": "other", "text": "опечатка"},
	}); r.status >= 400 {
		t.Fatalf("another account limited: %d %s", r.status, r.raw)
	}
}
