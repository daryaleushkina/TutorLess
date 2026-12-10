package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/wordaudio"
)

// voiceWords озвучивает слова набора разработки, кроме skip: слово, определение и пример каждого значения.
// Файлы выдуманные (тег ID3 и текст): сервер их не декодирует, а отдаёт как есть.
func (e *env) voiceWords(t *testing.T, skip ...string) map[string][]byte {
	t.Helper()
	ctx := context.Background()
	rows, err := e.pool.Query(ctx, `SELECT lemma, senses FROM words WHERE exam_id = 'gre' AND jsonb_array_length(senses) > 0`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	files := map[string][]byte{}
	var clips []wordaudio.Clip
	for rows.Next() {
		var lemma string
		var raw []byte
		if err := rows.Scan(&lemma, &raw); err != nil {
			t.Fatal(err)
		}
		if slices.Contains(skip, lemma) {
			continue
		}
		var senses []struct{ Definition, Example string }
		if err := json.Unmarshal(raw, &senses); err != nil {
			t.Fatal(err)
		}
		add := func(field wordaudio.Field, sense int, text string) {
			data := []byte("ID3" + string(field) + ":" + text)
			files[text] = data
			clips = append(clips, wordaudio.Clip{Lemma: lemma, Field: field, Sense: sense, Text: text, Voice: "en-US-Test", Data: data})
		}
		add(wordaudio.FieldWord, 0, lemma)
		for i, s := range senses {
			add(wordaudio.FieldDefinition, i, s.Definition)
			if s.Example != "" {
				add(wordaudio.FieldExample, i, s.Example)
			}
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if _, err := wordaudio.Import(ctx, e.pool, "gre", clips); err != nil {
		t.Fatal(err)
	}
	return files
}

func keyOf(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// Звук карточки (решение Даши 09.12.2026): ключи — в карточке словаря и занятия, файл отдаёт сервер вошедшему,
// только у одобренного слова этого экзамена, с бессрочным кэшем браузера.
func TestWordAudio(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seedWords(t)
	files := e.voiceWords(t, "zeal")
	token, _ := e.devSignIn(t, "listener", "")

	laconic := e.do(t, call{method: "GET", path: "/api/words/" + e.wordID(t, "laconic") + "?exam=gre", bearer: token})
	sense := objects(t, laconic.body["senses"])[0]
	if laconic.body["audioKey"] != keyOf(files["laconic"]) || sense["definitionAudioKey"] != keyOf(files[sense["definition"].(string)]) ||
		sense["exampleAudioKey"] != keyOf(files[sense["example"].(string)]) {
		t.Fatalf("laconic keys: %s", laconic.raw)
	}
	// Не озвученное слово — без ключей, а не с пустыми.
	zeal := e.do(t, call{method: "GET", path: "/api/words/" + e.wordID(t, "zeal") + "?exam=gre", bearer: token})
	if strings.Contains(zeal.raw, "AudioKey") || strings.Contains(zeal.raw, "audioKey") {
		t.Fatalf("zeal has audio: %s", zeal.raw)
	}

	key := keyOf(files["laconic"])
	r := e.do(t, call{method: "GET", path: "/api/words/audio/" + key + "?exam=gre", bearer: token})
	if r.status != http.StatusOK || r.raw != string(files["laconic"]) || r.header.Get("Content-Type") != "audio/mpeg" {
		t.Fatalf("audio: %d %q %q", r.status, r.header.Get("Content-Type"), r.raw)
	}
	// Кэш браузера не различает аккаунты: файл не кэшируется (no-store), запас держит клиент за владельцем.
	if got := r.header.Values("Cache-Control"); !slices.Equal(got, []string{"no-store"}) {
		t.Fatalf("Cache-Control %q", got)
	}
	if r.header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("audio lost the API security headers")
	}

	wantError(t, e.do(t, call{method: "GET", path: "/api/words/audio/" + key + "?exam=gre"}), http.StatusUnauthorized, "unauthorized")
	wantError(t, e.do(t, call{method: "GET", path: "/api/words/audio/" + key + "?exam=toefl", bearer: token}), http.StatusNotFound, "not_found")
	wantError(t, e.do(t, call{method: "GET", path: "/api/words/audio/" + strings.Repeat("0", 64) + "?exam=gre", bearer: token}), http.StatusNotFound, "not_found")
	for _, bad := range []string{strings.ToUpper(key), key[:63], key + "0"} {
		if r := e.do(t, call{method: "GET", path: "/api/words/audio/" + bad + "?exam=gre", bearer: token}); r.status != http.StatusBadRequest {
			t.Fatalf("key %q: %d %s", bad, r.status, r.raw)
		}
	}
	// Черновик словаря наружу не уходит — и его звук тоже.
	e.exec(t, `UPDATE words SET status = 'draft' WHERE lemma = 'laconic'`)
	wantError(t, e.do(t, call{method: "GET", path: "/api/words/audio/" + key + "?exam=gre", bearer: token}), http.StatusNotFound, "not_found")
}

// Диктант и «сказать вслух» — только по флагам запроса (переключатели W9): установленные клиенты без флагов
// получают прежнее занятие. Со звуком письменный шаг чередуется по словам, диктант — только у озвученного слова;
// с микрофоном последний шаг каждого слова — speak, ответа он не принимает.
func TestLearnWordsSoundAndMicrophone(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seedWords(t)
	// Второе новое слово первого занятия (по рейтингу — ephemeral) не озвучено: на слух его писать нечего.
	files := e.voiceWords(t, "ephemeral")

	plain, _ := e.devSignIn(t, "old-client", "")
	session := e.startWords(t, plain)
	for _, s := range objects(t, session["steps"]) {
		if s["kind"] == "dictation" || s["kind"] == "speak" {
			t.Fatalf("step %v without flags", s)
		}
	}
	// Ключи озвучки — в снимке карточек занятия, без флагов тоже: определение и пример звучат по кнопке.
	for _, w := range objects(t, session["words"]) {
		if w["lemma"] != "ephemeral" && w["audioKey"] != keyOf(files[w["lemma"].(string)]) {
			t.Fatalf("session word %v: audioKey", w)
		}
	}

	token, _ := e.devSignIn(t, "listener", "")
	r := e.do(t, call{method: "POST", path: "/api/words/sessions", bearer: token, body: map[string]any{"exam": "gre", "sound": true, "microphone": true}})
	if r.status != http.StatusCreated {
		t.Fatalf("start: %d %s", r.status, r.raw)
	}
	session = r.body
	got := map[string][]string{}
	for lemma, steps := range stepsOf(t, session) {
		for _, s := range steps {
			got[lemma] = append(got[lemma], s["kind"].(string))
		}
	}
	words := lemmas(t, session)
	if !slices.Equal(words, []string{"laconic", "ephemeral", "obdurate", "prodigal", "garrulous"}) {
		t.Fatalf("words %v", words)
	}
	for i, lemma := range words {
		kinds := got[lemma]
		write := "write_meaning"
		if i%2 == 1 && lemma != "ephemeral" {
			write = "dictation"
		}
		if !slices.Contains(kinds, write) || kinds[len(kinds)-1] != "speak" {
			t.Errorf("%s (%d): kinds %v, want %s and speak last", lemma, i, kinds, write)
		}
	}
	steps := objects(t, session["steps"])
	var dictation, speak map[string]any
	for _, s := range steps {
		switch {
		case s["kind"] == "dictation" && dictation == nil:
			dictation = s
		case s["kind"] == "speak" && speak == nil:
			speak = s
		}
	}
	// Единственный диктант — у prodigal: четвёртое новое слово; у второго (ephemeral) озвучки нет.
	if dictation == nil || dictation["prompt"] != nil || fmt.Sprint(dictation["accepted"]) != "[prodigal]" {
		t.Fatalf("dictation %v: the word must sound, not show", dictation)
	}
	if speak == nil || speak["sense"] != nil || speak["prompt"] == nil {
		t.Fatalf("speak %v", speak)
	}
	id := session["id"].(string)
	at := time.Now()
	// Ответ на диктант проверяет сервер, как письмо по значению; на speak ответа нет — 400.
	if r := e.submitWords(t, token, id, wordAnswer(num(dictation["position"]), 1, dictation["accepted"].([]any)[0].(string), at)); r.status != http.StatusNoContent {
		t.Fatalf("dictation answer: %d %s", r.status, r.raw)
	}
	wantError(t, e.submitWords(t, token, id, wordAnswer(num(speak["position"]), 1, speak["prompt"].(string), at)), http.StatusBadRequest, "bad_request")
	got2 := e.do(t, call{method: "GET", path: "/api/words/sessions/" + id, bearer: token})
	answers := objects(t, got2.body["answers"])
	if len(answers) != 1 || answers[0]["verdict"] != "correct" {
		t.Fatalf("answers %v", answers)
	}
	// Неверный флаг — 400, а не тихий отказ от звука.
	wantError(t, e.do(t, call{method: "POST", path: "/api/words/sessions", bearer: token, body: map[string]any{"exam": "gre", "sound": "yes"}}), http.StatusBadRequest, "bad_request")
}
