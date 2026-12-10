package wordaudio

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// mp3 — выдуманный «файл»: тег ID3 и метка, чтобы у разных клипов были разные байты.
func mp3(mark string) []byte { return append([]byte("ID3\x04\x00\x00\x00\x00\x00\x00"), mark...) }

// audioDir — папка озвучки во временном каталоге: manifest и файлы по именам.
func audioDir(t *testing.T, manifest string, files map[string][]byte) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, ManifestName), []byte(manifest), 0o600); err != nil {
		t.Fatal(err)
	}
	for name, data := range files {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

const (
	wordLine    = `{"lemma":"Zorble","field":"word","text":"zorble","file":"z/word.mp3","voice":"en-US-Test"}`
	defLine     = `{"lemma":"zorble","field":"definition","sense":0,"text":"An imaginary fixture.","file":"z/def.mp3","voice":"en-US-Test"}`
	exampleLine = `{"lemma":"zorble","field":"example","sense":0,"text":"A zorble glows.","file":"z/ex.mp3","voice":"en-US-Test"}`
)

func goodFiles() map[string][]byte {
	return map[string][]byte{"z/word.mp3": mp3("w"), "z/def.mp3": mp3("d"), "z/ex.mp3": mp3("e")}
}

func TestReadDir(t *testing.T) {
	t.Parallel()
	clips, err := ReadDir(audioDir(t, "\n"+wordLine+"\n\n"+defLine+"\n"+exampleLine+"\n", goodFiles()))
	if err != nil {
		t.Fatal(err)
	}
	if len(clips) != 3 || clips[0].Field != FieldWord || clips[1].Sense != 0 || clips[2].Text != "A zorble glows." || string(clips[2].Data[len(clips[2].Data)-1:]) != "e" {
		t.Fatalf("clips: %+v", clips)
	}
	frame := goodFiles()
	frame["z/word.mp3"] = []byte{0xFF, 0xFB, 0x90, 0x64} // кадр MPEG без тега ID3 — тоже MP3
	if _, err := ReadDir(audioDir(t, wordLine, frame)); err != nil {
		t.Fatalf("MPEG frame: %v", err)
	}

	big := goodFiles()
	big["z/word.mp3"] = append(mp3("w"), make([]byte, MaxFile)...)
	notMP3 := goodFiles()
	notMP3["z/word.mp3"] = []byte("RIFF....WAVE")
	empty := goodFiles()
	empty["z/word.mp3"] = nil
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "secret.mp3"), mp3("s"), 0o600); err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct {
		manifest string
		files    map[string][]byte
	}{
		"empty manifest":      {"\n", goodFiles()},
		"unknown field":       {strings.Replace(wordLine, `"voice"`, `"rate":"slow","voice"`, 1), goodFiles()},
		"bad field":           {strings.Replace(wordLine, `"word"`, `"translation"`, 1), goodFiles()},
		"word with sense":     {strings.Replace(wordLine, `"field":"word"`, `"field":"word","sense":0`, 1), goodFiles()},
		"definition no sense": {strings.Replace(defLine, `"sense":0,`, ``, 1), goodFiles()},
		"negative sense":      {strings.Replace(defLine, `"sense":0`, `"sense":-1`, 1), goodFiles()},
		"empty text":          {strings.Replace(defLine, `"An imaginary fixture."`, `""`, 1), goodFiles()},
		"padded text":         {strings.Replace(defLine, `"An imaginary fixture."`, `" An imaginary fixture."`, 1), goodFiles()},
		"no voice":            {strings.Replace(wordLine, `"en-US-Test"`, `""`, 1), goodFiles()},
		"duplicate":           {wordLine + "\n" + strings.Replace(wordLine, `"Zorble"`, `"zorble"`, 1), goodFiles()},
		"parent path":         {strings.Replace(wordLine, `"z/word.mp3"`, `"../secret.mp3"`, 1), goodFiles()},
		"absolute path":       {strings.Replace(wordLine, `"z/word.mp3"`, `"`+filepath.ToSlash(filepath.Join(outside, "secret.mp3"))+`"`, 1), goodFiles()},
		"not .mp3":            {strings.Replace(wordLine, `"z/word.mp3"`, `"z/word.wav"`, 1), goodFiles()},
		"missing file":        {strings.Replace(wordLine, `"z/word.mp3"`, `"z/none.mp3"`, 1), goodFiles()},
		"too big":             {wordLine, big},
		"not MP3":             {wordLine, notMP3},
		"empty file":          {wordLine, empty},
		"two objects a line":  {wordLine + " " + defLine, goodFiles()},
		"manifest too long":   {wordLine + "\n" + strings.Repeat("\n", maxManifest), goodFiles()},
	} {
		if _, err := ReadDir(audioDir(t, c.manifest, c.files)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	// Ссылка наружу из папки озвучки не читается: os.Root не выходит за папку.
	dir := audioDir(t, strings.Replace(wordLine, `"z/word.mp3"`, `"link.mp3"`, 1), goodFiles())
	if err := os.Symlink(filepath.Join(outside, "secret.mp3"), filepath.Join(dir, "link.mp3")); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadDir(dir); err == nil {
		t.Error("symlink outside the dir: accepted")
	}
	if _, err := ReadDir(filepath.Join(t.TempDir(), "none")); err == nil {
		t.Error("missing dir: accepted")
	}
}

func TestKeys(t *testing.T) {
	t.Parallel()
	a, b := uuid.New(), uuid.New()
	sum := sha256.Sum256([]byte("file"))
	k := KeysOf([]db.ListWordAudioKeysRow{{WordID: a, TextSha: TextKey("zorble"), AudioSha: sum[:]}})
	if got := k.For(a, "zorble"); got != hex.EncodeToString(sum[:]) {
		t.Fatalf("key %q", got)
	}
	// Другой текст (карточку поправили), другое слово, пустой текст (примера нет) — озвучки нет.
	for _, c := range []struct {
		id   uuid.UUID
		text string
	}{{a, "Zorble"}, {b, "zorble"}, {a, ""}} {
		if got := k.For(c.id, c.text); got != "" {
			t.Errorf("%v %q: %q", c.id, c.text, got)
		}
	}
	if key, ok := ParseAudioKey(hex.EncodeToString(sum[:])); !ok || string(key) != string(sum[:]) {
		t.Fatal("round trip")
	}
	for _, bad := range []string{"", "abc", strings.ToUpper(hex.EncodeToString(sum[:])), strings.Repeat("g", 64)} {
		if _, ok := ParseAudioKey(bad); ok {
			t.Errorf("%q parsed", bad)
		}
	}
}

func TestImport(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := context.Background()
	_, err := pool.Exec(ctx, `INSERT INTO words (exam_id, lemma, rank, status, senses) VALUES
		('gre', 'zorble', 1, 'approved', '[{"definition":"An imaginary fixture.","translation":"выдуманный предмет","example":"A zorble glows."},{"definition":"A second sense.","translation":"второе"}]'),
		('toefl', 'plindle', 1, 'approved', '[{"definition":"Other exam.","translation":"другое"}]')`)
	if err != nil {
		t.Fatal(err)
	}
	read := func() string {
		t.Helper()
		var v string
		err := pool.QueryRow(ctx, `SELECT coalesce(jsonb_agg(jsonb_build_object('text', encode(text_sha, 'hex'), 'audio', encode(audio_sha, 'hex'),
			'voice', voice, 'created', created_at) ORDER BY text_sha, audio_sha), '[]')::text FROM word_audio`).Scan(&v)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	clips, err := ReadDir(audioDir(t, wordLine+"\n"+defLine+"\n"+exampleLine, goodFiles()))
	if err != nil {
		t.Fatal(err)
	}
	before := read()
	stale := slices.Concat(clips[:2], []Clip{{Lemma: "zorble", Field: FieldExample, Text: "A zorble glowed.", Voice: "v", Data: mp3("x")}})
	for name, c := range map[string]struct {
		exam  string
		clips []Clip
	}{
		"unknown exam":      {"sat", clips},
		"other exam word":   {"gre", []Clip{{Lemma: "plindle", Field: FieldWord, Text: "plindle", Voice: "v", Data: mp3("p")}}},
		"card text changed": {"gre", stale},
		"no such sense":     {"gre", []Clip{{Lemma: "zorble", Field: FieldDefinition, Sense: 2, Text: "x", Voice: "v", Data: mp3("x")}}},
		"sense no example":  {"gre", []Clip{{Lemma: "zorble", Field: FieldExample, Sense: 1, Text: "x", Voice: "v", Data: mp3("x")}}},
		"empty":             {"gre", nil},
	} {
		if _, err := Import(ctx, pool, c.exam, c.clips); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if read() != before {
		t.Fatal("failed import wrote audio")
	}
	changed, err := Import(ctx, pool, "gre", clips)
	if err != nil || changed != 3 {
		t.Fatalf("import: %d %v", changed, err)
	}
	after := read()
	if changed, err := Import(ctx, pool, "gre", clips); err != nil || changed != 0 || read() != after {
		t.Fatalf("repeat: %d %v", changed, err)
	}
	// Переозвучка тем же текстом: новый файл — действующий, прежний остаётся (его ключ в снимках начатых занятий).
	clips[0].Data = mp3("w2")
	if changed, err := Import(ctx, pool, "gre", clips); err != nil || changed != 1 {
		t.Fatalf("re-voice: %d %v", changed, err)
	}
	first := sha256.Sum256(mp3("w"))
	if _, err := db.New(pool).GetWordAudio(ctx, db.GetWordAudioParams{AudioSha: first[:], ExamID: "gre"}); err != nil {
		t.Fatalf("old file after re-voice: %v", err)
	}
	var id uuid.UUID
	if err := pool.QueryRow(ctx, `SELECT id FROM words WHERE lemma = 'zorble'`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	keys, err := Load(ctx, db.New(pool), []uuid.UUID{id})
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(mp3("w2"))
	if keys.For(id, "zorble") != hex.EncodeToString(sum[:]) || keys.For(id, "An imaginary fixture.") == "" || keys.For(id, "A second sense.") != "" {
		t.Fatalf("keys: %v", keys)
	}
	// Вернулись к прежнему голосу — прежний файл снова действующий; повтор — ноль изменений.
	clips[0].Data = mp3("w")
	if changed, err := Import(ctx, pool, "gre", clips); err != nil || changed != 1 {
		t.Fatalf("back to the old voice: %d %v", changed, err)
	}
	if changed, err := Import(ctx, pool, "gre", clips); err != nil || changed != 0 {
		t.Fatalf("repeat after going back: %d %v", changed, err)
	}
	if keys, err = Load(ctx, db.New(pool), []uuid.UUID{id}); err != nil || keys.For(id, "zorble") != hex.EncodeToString(first[:]) {
		t.Fatalf("current after going back: %v %v", keys, err)
	}
	if empty, err := Load(ctx, db.New(pool), nil); err != nil || len(empty) != 0 {
		t.Fatalf("no words: %v %v", empty, err)
	}
}
