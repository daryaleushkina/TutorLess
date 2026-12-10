package app

import (
	"context"
	"net/http"
	"testing"
)

// NUL в тексте (JSON «\u0000») Postgres не хранит: раньше это был 500 с записью Error, теперь — 400 bad_request для
// любого текстового поля. id темы проверяет договор тем же шаблоном, что CHECK в базе (ревью 10.12.2026).
func TestUnstorableTextIsBadRequest(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seed(t)
	token, _ := e.devSignIn(t, "nul-text", "")
	s := e.start(t, token, practice("verbal", 1, "sentence_equivalence"))
	qid, _ := question(t, items(t, s)[0])["id"].(string)
	wantError(t, e.do(t, call{method: "POST", path: "/api/questions/" + qid + "/reports", bearer: token,
		body: map[string]any{"kind": "other", "text": "опечатка\x00"}}), http.StatusBadRequest, "bad_request")

	for _, id := range []string{"Contrast", "bad id", "a\x00", "-lead", ""} {
		request := practice("verbal", 5, "text_completion")
		request["topicIds"] = []string{id}
		wantError(t, e.do(t, call{method: "POST", path: "/api/trainings", bearer: token, body: request}), http.StatusBadRequest, "bad_request")
	}
	wantError(t, e.do(t, call{method: "GET", path: "/api/theory/Geometry", bearer: token}), http.StatusBadRequest, "bad_request")
}

// Отчёт о сбое клиента с NUL не теряется: символ заменяется знаком замены.
func TestClientErrorWithNULIsStored(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	report := clientError("boom\x00here", "at x\x00")
	report["requestId"] = "req\x00id"
	if r := e.do(t, call{method: "POST", path: "/api/client-errors", body: report}); r.status != http.StatusNoContent {
		t.Fatalf("client error: %d %s", r.status, r.raw)
	}
	var message, stack, requestID string
	if err := e.pool.QueryRow(context.Background(), "SELECT message, stack, request_id FROM client_errors").Scan(&message, &stack, &requestID); err != nil {
		t.Fatal(err)
	}
	if message != "boom�here" || stack != "at x�" || requestID != "req�id" {
		t.Fatalf("stored: %q %q %q", message, stack, requestID)
	}
}
