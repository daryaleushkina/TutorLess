package app

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

// failingWriter — соединение, которое оборвалось на записи тела.
type failingWriter struct{ *httptest.ResponseRecorder }

func (failingWriter) Write([]byte) (int, error) { return 0, errors.New("connection reset") }

// Политика кэша — только у успешного ответа, в том числе когда обработчик пишет тело без WriteHeader (неявный 200);
// отказ сохраняет no-store, ошибка записи доходит до вызывающего.
func TestCachedOnOK(t *testing.T) {
	t.Parallel()
	const policy = "public, max-age=1"
	implicit := httptest.NewRecorder()
	implicit.Header().Set("Cache-Control", "no-store")
	w := &cachedOnOK{ResponseWriter: implicit, policy: policy}
	if _, err := w.Write([]byte("{}")); err != nil {
		t.Fatal(err)
	}
	if implicit.Code != http.StatusOK || implicit.Header().Get("Cache-Control") != policy {
		t.Fatalf("implicit 200: %d %q", implicit.Code, implicit.Header().Get("Cache-Control"))
	}

	refused := httptest.NewRecorder()
	refused.Header().Set("Cache-Control", "no-store")
	w = &cachedOnOK{ResponseWriter: refused, policy: policy}
	w.WriteHeader(http.StatusServiceUnavailable)
	w.WriteHeader(http.StatusOK) // второй WriteHeader не превращает отказ в кэшируемый ответ
	if refused.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("refusal: %q", refused.Header().Get("Cache-Control"))
	}

	broken := &cachedOnOK{ResponseWriter: failingWriter{httptest.NewRecorder()}, policy: policy}
	if _, err := broken.Write([]byte("{}")); err == nil || err.Error() != "write response: connection reset" {
		t.Fatalf("write error: %v", err)
	}
	if broken.Unwrap() == nil {
		t.Fatal("Unwrap lost the writer")
	}
}
