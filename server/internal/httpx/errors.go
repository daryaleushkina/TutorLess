package httpx

import (
	"encoding/json"
	"net/http"

	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
)

// errorBody — тело ошибки по договору (api/openapi.yaml, Error). Для ответов вне сгенерированного
// сервера: паника, неизвестный путь, отказ по частоте или чужому сайту.
type errorBody struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	RequestID string `json:"requestId"`
}

// WriteError пишет ошибку в формате договора; статус — по коду.
func WriteError(w http.ResponseWriter, r *http.Request, code apperr.Code, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code.Status())
	body := errorBody{Code: string(code), Message: message, RequestID: FromContext(r.Context()).ID}
	if err := json.NewEncoder(w).Encode(body); err != nil {
		// Клиент ушёл посреди ответа: статус уже отправлен, сделать больше нечего.
		return
	}
}
