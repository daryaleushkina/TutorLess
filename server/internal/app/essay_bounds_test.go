package app

import (
	"net/http"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/daryaleushkina/greprepapp/server/internal/essay"
)

// Границы эссе (пилот мутаций tutorless-1c, 10.12.2026): ровно MinWords слов оценивается, на слово меньше — нет;
// после проверки абзаца текст ровно в MaxBody знаков записывается, на знак длиннее — отказ до модели.

// words — текст из n слов.
func words(n int) string { return strings.TrimSpace(strings.Repeat("street ", n)) }

func TestEssayMinWordsBoundary(t *testing.T) {
	t.Parallel()
	e, clock := newEssayEnv(t, fakeScorer)
	token, _ := e.devSignIn(t, "essay-min-words", "")
	id := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	e.writeEssay(t, token, id, words(essay.MinWords-1), clock.Now())
	wantError(t, e.essayCall(t, token, "POST", "/api/essays/"+id+"/evaluate", map[string]any{}), http.StatusUnprocessableEntity, "essay_too_short")
	e.writeEssay(t, token, id, words(essay.MinWords), clock.Now().Add(time.Second))
	if r := e.essayCall(t, token, "POST", "/api/essays/"+id+"/evaluate", map[string]any{}); r.status != http.StatusOK {
		t.Fatalf("exactly %d words: %d %s", essay.MinWords, r.status, r.raw)
	}
}

func TestMockEssayMinWordsBoundary(t *testing.T) {
	t.Parallel()
	e, clock := newEssayEnv(t, fakeScorer)
	token, _ := e.devSignIn(t, "mock-min-words", "")
	for _, c := range []struct {
		n      int
		status int
	}{{essay.MinWords - 1, http.StatusUnprocessableEntity}, {essay.MinWords, http.StatusOK}} {
		attempt := e.startMock(t, token, "essay")["id"].(string)
		base := "/api/mocks/attempts/" + attempt
		e.mockPart(t, token, attempt, "essay", "start", nil)
		if r := e.mockCall(t, token, "PUT", base+"/essay", map[string]any{"body": words(c.n), "savedAt": clock.Now().Format(time.RFC3339Nano)}); r.status != http.StatusNoContent {
			t.Fatalf("save mock essay: %d %s", r.status, r.raw)
		}
		clock.advance(time.Minute)
		e.mockPart(t, token, attempt, "essay", "finish", map[string]any{"finishedAt": clock.Now().Format(time.RFC3339Nano), "timedOut": false})
		if r := e.essayCall(t, token, "POST", base+"/essay/evaluate", nil); r.status != c.status {
			t.Fatalf("%d words: %d %s, want %d", c.n, r.status, r.raw, c.status)
		}
	}
}

func TestEssayRewriteMaxBodyBoundary(t *testing.T) {
	t.Parallel()
	e, clock := newEssayEnv(t, fakeScorer)
	token, _ := e.devSignIn(t, "essay-max-body", "")
	id := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": true})["id"].(string)
	filler := strings.TrimSpace(strings.Repeat("Streets without cars invite people to stay. ", 380))
	e.writeEssay(t, token, id, "Short opening.\n\n"+filler, clock.Now())
	if r := e.essayCall(t, token, "POST", "/api/essays/"+id+"/evaluate", map[string]any{}); r.status != http.StatusOK {
		t.Fatalf("evaluate: %d %s", r.status, r.raw)
	}
	// Новый первый абзац такой, что текст — ровно MaxBody знаков: проверка записана, абзац заменён.
	exact := strings.Repeat("y", essay.MaxBody-len("\n\n")-utf8.RuneCountInString(filler))
	r := e.essayCall(t, token, "POST", "/api/essays/"+id+"/rewrites", map[string]any{"paragraph": 0, "text": exact})
	if r.status != http.StatusOK || utf8.RuneCountInString(r.body["body"].(string)) != essay.MaxBody {
		t.Fatalf("exactly %d characters: %d %.200s", essay.MaxBody, r.status, r.raw)
	}
	used := quotaUsed(t, r)
	// На знак длиннее — отказ до модели, лимит цел.
	wantError(t, e.essayCall(t, token, "POST", "/api/essays/"+id+"/rewrites", map[string]any{"paragraph": 0, "text": exact + "z"}), http.StatusBadRequest, "bad_request")
	if got := e.essayCall(t, token, "GET", "/api/essays", nil); quotaUsed(t, got) != used {
		t.Fatalf("an overlong rewrite spent the limit: %s", got.raw)
	}
}

// Допустимый текст, который NFKC удлинил бы сверх предела хранения (лигатура «ﬃ» — три буквы): оценка проходит, а не
// падает 500 на CHECK текста оценки (внешнее ревью).
func TestEssayCompatibilityCharactersStayWithinTheLimit(t *testing.T) {
	t.Parallel()
	e, clock := newEssayEnv(t, fakeScorer)
	token, _ := e.devSignIn(t, "essay-ligatures", "")
	id := e.startEssay(t, token, map[string]any{"topicId": "cars", "timed": false})["id"].(string)
	e.writeEssay(t, token, id, strings.Repeat("oﬃce ", 3333), clock.Now())
	if r := e.essayCall(t, token, "POST", "/api/essays/"+id+"/evaluate", map[string]any{}); r.status != http.StatusOK {
		t.Fatalf("evaluate: %d %s", r.status, r.raw)
	}
}
