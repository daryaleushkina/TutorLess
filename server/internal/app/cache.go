package app

import (
	"fmt"
	"net/http"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
)

// Кэш браузера для ответов, которые это позволяют (ревью s3 п. 18). Всё остальное API — no-store
// (httpx.SecureHeaders): кэш браузера не различает аккаунты, и личное или платное он отдал бы и после выхода. Поэтому
// статья теории и звук слов остаются no-store, хотя статья и не меняется: копию для работы без сети клиент держит в
// своём хранилище за владельцем, а не в кэше браузера.
//
// По имени операции договора, а не по строке пути — как essayOperations: новый путь той же операции политику не потеряет.
var cacheOperations = map[string]string{
	// Каталог экзаменов — без входа и одинаков для всех: выбор экзамена при запуске открывается из кэша, свежий список —
	// через пять минут, а сутки после этого кэш ещё отвечает сразу и обновляется фоном.
	api.GetExamsOperation: "public, max-age=300, stale-while-revalidate=86400",
}

// browserCache ставит Cache-Control операции из cacheOperations — только успешному ответу: отказ и ошибка остаются
// no-store, иначе кэш держал бы сбой.
func browserCache(srv *api.Server, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		route, ok := srv.FindRoute(r.Method, r.URL.Path)
		policy := cacheOperations[route.Name()]
		if !ok || policy == "" {
			next.ServeHTTP(w, r)
			return
		}
		next.ServeHTTP(&cachedOnOK{ResponseWriter: w, policy: policy}, r)
	})
}

type cachedOnOK struct {
	http.ResponseWriter
	policy  string
	written bool
}

func (c *cachedOnOK) WriteHeader(status int) {
	if !c.written && status == http.StatusOK {
		c.Header().Set("Cache-Control", c.policy)
	}
	c.written = true
	c.ResponseWriter.WriteHeader(status)
}

func (c *cachedOnOK) Write(b []byte) (int, error) {
	if !c.written {
		c.WriteHeader(http.StatusOK)
	}
	n, err := c.ResponseWriter.Write(b)
	if err != nil {
		return n, fmt.Errorf("write response: %w", err)
	}
	return n, nil
}

// Unwrap — для http.ResponseController (сроки записи, Flush) сквозь обёртку.
func (c *cachedOnOK) Unwrap() http.ResponseWriter { return c.ResponseWriter }
