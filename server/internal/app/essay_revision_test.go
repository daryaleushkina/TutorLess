package app

import (
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/essay"
)

// Условная запись текста эссе (ревью s2b п. 4, RFC 9110 §13.1.1): два устройства правят одно эссе — запись поверх
// чужой версии отвечает 412, и человек выбирает версию; без If-Match — прежний порядок по часам устройства.

// saveIf — сохранение текста с If-Match; ifMatch пусто — без заголовка.
func (e *env) saveIf(t *testing.T, token, path, ifMatch, text string, at time.Time) resp {
	t.Helper()
	c := call{method: "PUT", path: path, bearer: token, body: map[string]any{"body": text, "savedAt": at.Format(time.RFC3339Nano)}}
	if ifMatch != "" {
		c.header = map[string]string{"If-Match": ifMatch}
	}
	return e.do(t, c)
}

// savedRevision — версия из ответа сохранения; не 200 — тест падает.
func savedRevision(t *testing.T, r resp) int {
	t.Helper()
	if r.status != http.StatusOK {
		t.Fatalf("save: %d %s", r.status, r.raw)
	}
	return num(r.body["revision"])
}

func TestEssayConditionalSave(t *testing.T) {
	t.Parallel()
	e, clock := newEssayEnv(t, fakeScorer)
	token, _ := e.devSignIn(t, "essay-two-devices", "")
	started := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})
	id := started["id"].(string)
	path := "/api/essays/" + id + "/body"
	if num(started["revision"]) != 1 {
		t.Fatalf("a new essay: revision %v, want 1", started["revision"])
	}
	get := func() map[string]any {
		t.Helper()
		r := e.essayCall(t, token, "GET", "/api/essays/"+id, nil)
		if r.status != http.StatusOK {
			t.Fatalf("get: %d %s", r.status, r.raw)
		}
		return r.body
	}
	words := func() *int {
		t.Helper()
		var n *int
		if err := e.pool.QueryRow(t.Context(), "SELECT words FROM essays WHERE id = $1", id).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	// Устройство A пишет поверх версии 1.
	if rev := savedRevision(t, e.saveIf(t, token, path, `"1"`, "Cars leave the center.", clock.Now())); rev != 2 {
		t.Fatalf("first save: revision %d, want 2", rev)
	}
	// Устройство B не видело версию 2: 412, его текст не записан — даже с более поздними часами.
	wantError(t, e.saveIf(t, token, path, `"1"`, "Text from the second device.", clock.Now().Add(time.Hour)), http.StatusPreconditionFailed, "essay_revision_conflict")
	if got := get(); got["body"] != "Cars leave the center." || num(got["revision"]) != 2 {
		t.Fatalf("after the conflict: %v %v", got["body"], got["revision"])
	}
	// «Оставить мою»: B берёт версию 2 и пишет поверх неё — с отстающими часами тоже: порядок по версии.
	if rev := savedRevision(t, e.saveIf(t, token, path, `"2"`, "Text from the second device.", clock.Now().Add(-time.Hour))); rev != 3 {
		t.Fatalf("keep mine: revision %d, want 3", rev)
	}
	got := get()
	if mark, err := time.Parse(time.RFC3339, got["savedAt"].(string)); err != nil || got["body"] != "Text from the second device." ||
		!mark.Equal(clock.Now().Truncate(time.Second)) {
		t.Fatalf("kept text %v saved at %v: the mark must not go back", got["body"], got["savedAt"])
	}
	// Тот же текст — не новая версия.
	if rev := savedRevision(t, e.saveIf(t, token, path, `"3"`, "Text from the second device.", clock.Now())); rev != 3 {
		t.Fatalf("same text: revision %d, want 3", rev)
	}
	// Новый текст с тем же числом слов: число слов хранится, а не сбрасывается (временный триггер 00018 — только для
	// записей старого кода).
	if rev := savedRevision(t, e.saveIf(t, token, path, `"3"`, "Text from the third device.", clock.Now())); rev != 4 {
		t.Fatalf("same word count: revision %d, want 4", rev)
	}
	if n := words(); n == nil || *n != essay.CountWords("Text from the third device.") {
		t.Fatalf("stored words %v after a text with the same count", n)
	}
	// Синтаксис RFC 9110: список с чужими и пустыми элементами, «*»; слабый тег при строгом сравнении не совпадает.
	if rev := savedRevision(t, e.saveIf(t, token, path, `, "99" ,"4"`, "Listed.", clock.Now())); rev != 5 {
		t.Fatalf("listed tags: revision %d, want 5", rev)
	}
	if rev := savedRevision(t, e.saveIf(t, token, path, `*`, "Any version.", clock.Now())); rev != 6 {
		t.Fatalf("*: revision %d, want 6", rev)
	}
	wantError(t, e.saveIf(t, token, path, `W/"6"`, "Weak.", clock.Now()), http.StatusPreconditionFailed, "essay_revision_conflict")
	for _, bad := range []string{`6`, `"6`, `"6" "7"`, `*, "6"`, `,`} {
		wantError(t, e.saveIf(t, token, path, bad, "Bad tag.", clock.Now()), http.StatusBadRequest, "bad_request")
	}
	// Без If-Match — прежний порядок и прежний ответ 204 (установленные приложения): запоздавшее по часам сохранение
	// не записано.
	if r := e.saveIf(t, token, path, "", "Stale save.", clock.Now().Add(-time.Hour)); r.status != http.StatusNoContent || r.raw != "" {
		t.Fatalf("stale unconditional save: %d %s", r.status, r.raw)
	}
	if got := get(); got["body"] != "Any version." || num(got["revision"]) != 6 {
		t.Fatalf("a stale unconditional save overwrote the text: %v", got)
	}
	if r := e.saveIf(t, token, path, "", "Fresh save.", clock.Now().Add(time.Minute)); r.status != http.StatusNoContent {
		t.Fatalf("fresh unconditional save: %d %s", r.status, r.raw)
	}
	if got := get(); got["body"] != "Fresh save." || num(got["revision"]) != 7 {
		t.Fatalf("after a fresh unconditional save: %v", got)
	}
}

// Проверка абзаца меняет текст — новая версия в ответе и в эссе; сохранение со старой версией после неё — 412.
func TestEssayRewriteBumpsTheRevision(t *testing.T) {
	t.Parallel()
	e, clock := newEssayEnv(t, fakeScorer)
	token, _ := e.devSignIn(t, "essay-rewrite-revision", "")
	id := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	path := "/api/essays/" + id + "/body"
	text := essayText(300)
	rev := savedRevision(t, e.saveIf(t, token, path, `"1"`, text, clock.Now()))
	if r := e.essayCall(t, token, "POST", "/api/essays/"+id+"/evaluate", map[string]any{}); r.status != http.StatusOK {
		t.Fatalf("evaluate: %d %s", r.status, r.raw)
	}
	rw := e.essayCall(t, token, "POST", "/api/essays/"+id+"/rewrites", map[string]any{"paragraph": 0, "text": "A rewritten opening paragraph."})
	if rw.status != http.StatusOK || num(rw.body["revision"]) != rev+1 {
		t.Fatalf("rewrite: %d %s", rw.status, rw.raw)
	}
	if got := e.essayCall(t, token, "GET", "/api/essays/"+id, nil); num(got.body["revision"]) != rev+1 {
		t.Fatalf("essay revision %v after the rewrite", got.body["revision"])
	}
	// Автосохранение, отправленное до ответа проверки, — со старой версией: не затирает проверенный абзац.
	wantError(t, e.saveIf(t, token, path, `"`+strconv.Itoa(rev)+`"`, text, clock.Now().Add(time.Minute)), http.StatusPreconditionFailed, "essay_revision_conflict")
}

// Эссе пробника: версия 0 — текста на сервере ещё нет; первое сохранение двух устройств — одно, второе получает 412.
func TestMockEssayConditionalSave(t *testing.T) {
	t.Parallel()
	e, clock := newEssayEnv(t, fakeScorer)
	token, _ := e.devSignIn(t, "mock-two-devices", "")
	id := e.startMock(t, token, "full")["id"].(string)
	a := e.mockPart(t, token, id, "essay", "start", nil)
	if rev := num(partOf(t, a, "essay")["essay"].(map[string]any)["revision"]); rev != 0 {
		t.Fatalf("no text yet: revision %d, want 0", rev)
	}
	path := "/api/mocks/attempts/" + id + "/essay"
	clock.advance(5 * time.Minute) // отметки сохранений прижимаются к началу части: запоздавшему нужно место
	// «*» — любая записанная версия; текста нет — условие не выполнено.
	wantError(t, e.saveIf(t, token, path, `*`, "Any.", clock.Now()), http.StatusPreconditionFailed, "essay_revision_conflict")
	if rev := savedRevision(t, e.saveIf(t, token, path, `"0"`, "First device.", clock.Now())); rev != 1 {
		t.Fatalf("first save: revision %d, want 1", rev)
	}
	wantError(t, e.saveIf(t, token, path, `"0"`, "Second device.", clock.Now()), http.StatusPreconditionFailed, "essay_revision_conflict")
	if rev := savedRevision(t, e.saveIf(t, token, path, `"1"`, "Second device, kept.", clock.Now())); rev != 2 {
		t.Fatalf("keep mine: revision %d, want 2", rev)
	}
	got := e.mockCall(t, token, "GET", "/api/mocks/attempts/"+id, nil)
	part := partOf(t, got.body, "essay")["essay"].(map[string]any)
	if part["body"] != "Second device, kept." || num(part["revision"]) != 2 {
		t.Fatalf("mock essay: %v", part)
	}
	// Без If-Match — по часам и с ответом 204: запоздавшее не записано.
	if r := e.saveIf(t, token, path, "", "Stale.", clock.Now().Add(-time.Minute)); r.status != http.StatusNoContent {
		t.Fatalf("stale save: %d %s", r.status, r.raw)
	}
	got = e.mockCall(t, token, "GET", "/api/mocks/attempts/"+id, nil)
	if part := partOf(t, got.body, "essay")["essay"].(map[string]any); part["body"] != "Second device, kept." || num(part["revision"]) != 2 {
		t.Fatalf("mock essay after a stale save: %v", part)
	}
	if !strings.Contains(e.mockCall(t, token, "GET", "/api/mocks/attempts/"+id, nil).raw, "Second device, kept.") {
		t.Fatal("a stale save overwrote the mock essay")
	}
}

// Эссе пробника после оценки лежит в «Моих эссе», но правится только в пробнике: сохранение и правка абзаца через
// эндпоинты тренировки — 409 essay_read_only, текст не меняется.
func TestMockEssayIsReadOnlyInTraining(t *testing.T) {
	t.Parallel()
	e, clock := newEssayEnv(t, fakeScorer)
	token, userID := e.devSignIn(t, "essay-mock-read-only", "")
	attempt := e.startMock(t, token, "essay")["id"].(string)
	base := "/api/mocks/attempts/" + attempt
	e.mockPart(t, token, attempt, "essay", "start", nil)
	text := essayText(300)
	if r := e.mockCall(t, token, "PUT", base+"/essay", map[string]any{"body": text, "savedAt": clock.Now().Format(time.RFC3339Nano)}); r.status != http.StatusNoContent {
		t.Fatalf("save mock essay: %d %s", r.status, r.raw)
	}
	clock.advance(time.Minute)
	e.mockPart(t, token, attempt, "essay", "finish", map[string]any{"finishedAt": clock.Now().Format(time.RFC3339Nano), "timedOut": false})
	if r := e.essayCall(t, token, "POST", base+"/essay/evaluate", nil); r.status != http.StatusOK {
		t.Fatalf("evaluate mock essay: %d %s", r.status, r.raw)
	}
	var id string
	if err := e.pool.QueryRow(t.Context(), `SELECT id FROM essays WHERE user_id = $1 AND kind = 'mock'`, userID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	clock.advance(time.Minute)
	save := e.essayCall(t, token, "PUT", "/api/essays/"+id+"/body", map[string]any{"body": "Changed.", "savedAt": clock.Now().Format(time.RFC3339Nano)})
	wantError(t, save, http.StatusConflict, "essay_read_only")
	wantError(t, e.essayCall(t, token, "POST", "/api/essays/"+id+"/rewrites", map[string]any{"paragraph": 0, "text": "Changed."}), http.StatusConflict, "essay_read_only")
	if got := e.essayCall(t, token, "GET", "/api/essays/"+id, nil); got.body["body"] != text {
		t.Fatalf("mock essay after training writes: %s", got.raw)
	}
}

// Эссе, текст которого записал старый код (числа слов нет, уборщик ещё не дошёл): «Мои эссе» считают слова по тексту.
func TestEssayListCountsLegacyWords(t *testing.T) {
	t.Parallel()
	e, clock := newEssayEnv(t, fakeScorer)
	token, _ := e.devSignIn(t, "essay-legacy-words", "")
	id := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	e.writeEssay(t, token, id, essayText(300), clock.Now())
	e.exec(t, `UPDATE essays SET words = NULL WHERE id = $1`, id)
	items := list(e.essayCall(t, token, "GET", "/api/essays", nil).body["items"])
	if len(items) != 1 || num(items[0]["words"]) != essay.CountWords(essayText(300)) {
		t.Fatalf("legacy essay in the list: %v", items)
	}
}
