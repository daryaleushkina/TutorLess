package app

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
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
	wantError(t, e.do(t, call{
		method: "POST", path: "/api/questions/" + qid + "/reports", bearer: token,
		body: map[string]any{"kind": "other", "text": "опечатка\x00"},
	}), http.StatusBadRequest, "bad_request")

	for _, id := range []string{"Contrast", "bad id", "a\x00", "-lead", ""} {
		request := practice("verbal", 5, "text_completion")
		request["topicIds"] = []string{id}
		wantError(t, e.do(t, call{method: "POST", path: "/api/trainings", bearer: token, body: request}), http.StatusBadRequest, "bad_request")
	}
	wantError(t, e.do(t, call{method: "GET", path: "/api/theory/Geometry", bearer: token}), http.StatusBadRequest, "bad_request")
}

// NUL в тексте эссе — тренировки и пробника — 400, а не 500 (ревью s2b, «NUL в эссе пробника»): текст пишет база, и
// её отказ — неверный ввод.
func TestEssayTextWithNULIsBadRequest(t *testing.T) {
	t.Parallel()
	e, clock := newEssayEnv(t, fakeScorer)
	token, _ := e.devSignIn(t, "nul-essay", "")
	id := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": false})["id"].(string)
	wantError(t, e.essayCall(t, token, "PUT", "/api/essays/"+id+"/body", map[string]any{"body": "text\x00more", "savedAt": clock.Now().Format(time.RFC3339Nano)}),
		http.StatusBadRequest, "bad_request")
	attempt := e.startMock(t, token, "essay")["id"].(string)
	e.mockPart(t, token, attempt, "essay", "start", nil)
	wantError(t, e.mockCall(t, token, "PUT", "/api/mocks/attempts/"+attempt+"/essay", map[string]any{"body": "text\x00more", "savedAt": clock.Now().Format(time.RFC3339Nano)}),
		http.StatusBadRequest, "bad_request")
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
	if err := e.pool.QueryRow(t.Context(), "SELECT message, stack, request_id FROM client_errors").Scan(&message, &stack, &requestID); err != nil {
		t.Fatal(err)
	}
	if message != "boom�here" || stack != "at x�" || requestID != "req�id" {
		t.Fatalf("stored: %q %q %q", message, stack, requestID)
	}
}

// Тело больше предела — 413 payload_too_large, а не 400 с текстом ogen: и с известной длиной (отказ до чтения), и
// потоком без длины (предел ловит MaxBytesReader посреди разбора). Самое длинное верное тело — эссе в 20 000
// четырёхбайтовых символов — в предел входит.
func TestBodyOverTheLimitIs413(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	huge := strings.Repeat("😀", maxBody/4+1)
	report := clientError(huge, "")
	wantError(t, e.do(t, call{method: "POST", path: "/api/client-errors", body: report}), http.StatusRequestEntityTooLarge, "payload_too_large")

	b, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	// Читатель без Len: клиент шлёт тело потоком (chunked), длины заранее нет.
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, e.srv.URL+"/api/client-errors", io.MultiReader(bytes.NewReader(b)))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := e.srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var body struct{ Code string }
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusRequestEntityTooLarge || body.Code != "payload_too_large" {
		t.Fatalf("chunked: %d %s", res.StatusCode, body.Code)
	}

	if essay, _ := json.Marshal(map[string]string{"body": strings.Repeat("😀", 20000)}); len(essay) > maxBody {
		t.Fatalf("a 20 000-character essay (%d bytes) does not fit maxBody %d", len(essay), maxBody)
	}
}
