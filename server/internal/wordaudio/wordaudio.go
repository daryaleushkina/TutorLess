// Package wordaudio — озвучка карточек «Учить слова»: ключи текстов и файлов и импорт заранее озвученных MP3
// (решение Даши 09.12.2026: Google Chirp 3 HD, файлы готовятся в приватном TutorLess-content).
//
// Озвучка привязана к тексту, а не к месту в карточке: ключ текста — sha256 его UTF-8. Исправили определение —
// у него новый ключ, и старая озвучка сама перестаёт к нему подходить, без отдельной сверки. Наружу уходит ключ
// файла (sha256 MP3): один ключ — всегда тот же файл, браузер хранит его бессрочно.
package wordaudio

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/words"
)

// TextKey — ключ озвучиваемого текста.
func TextKey(text string) []byte {
	sum := sha256.Sum256([]byte(text))
	return sum[:]
}

// AudioKey — ключ файла наружу: sha256 строчными шестнадцатеричными цифрами (AudioKey договора).
func AudioKey(sha []byte) string { return hex.EncodeToString(sha) }

// ParseAudioKey — ключ из адреса; не тот вид — ok = false.
func ParseAudioKey(key string) ([]byte, bool) {
	if len(key) != sha256.Size*2 || strings.ToLower(key) != key {
		return nil, false
	}
	b, err := hex.DecodeString(key)
	return b, err == nil
}

// Keys — озвучка слов: слово → ключ текста → ключ файла.
type Keys map[uuid.UUID]map[string]string

// KeysOf собирает Keys из строк ListWordAudioKeys.
func KeysOf(rows []db.ListWordAudioKeysRow) Keys {
	k := Keys{}
	for _, r := range rows {
		if k[r.WordID] == nil {
			k[r.WordID] = map[string]string{}
		}
		k[r.WordID][string(r.TextSha)] = AudioKey(r.AudioSha)
	}
	return k
}

// For — ключ файла озвучки текста слова; нет — "".
func (k Keys) For(word uuid.UUID, text string) string {
	if text == "" {
		return ""
	}
	return k[word][string(TextKey(text))]
}

// Load — ключи озвучки слов одним запросом.
func Load(ctx context.Context, q *db.Queries, ids []uuid.UUID) (Keys, error) {
	if len(ids) == 0 {
		return Keys{}, nil
	}
	rows, err := q.ListWordAudioKeys(ctx, ids)
	if err != nil {
		return nil, fmt.Errorf("list word audio keys: %w", err)
	}
	return KeysOf(rows), nil
}

// Field — что озвучено в карточке.
type Field string

const (
	FieldWord       Field = "word"
	FieldDefinition Field = "definition"
	FieldExample    Field = "example"
)

// Пределы импорта: файл — как CHECK таблицы word_audio; манифест — 4 тысячи строк хватает на 1000 слов с
// несколькими значениями; голос — имя голоса Google (en-US-Chirp3-HD-…).
const (
	MaxFile     = 1 << 20
	maxManifest = 16 << 20
	// maxTotal — все файлы папки разом: импорт держит их в памяти до сверки, а настоящая озвучка 1000 слов — около
	// 70 МБ. Больше — не та папка.
	maxTotal     = 512 << 20
	maxVoiceRune = 128
	// ManifestName — файл описания в папке озвучки.
	ManifestName = "manifest.jsonl"
)

// manifestLine — строка manifest.jsonl папки озвучки (TutorLess-content/vocab/audio). sense — индекс значения
// с нуля, как WordStep.sense договора; у field = word его нет.
type manifestLine struct {
	Lemma string `json:"lemma"`
	Field Field  `json:"field"`
	Sense *int   `json:"sense"`
	Text  string `json:"text"`
	File  string `json:"file"`
	Voice string `json:"voice"`
}

// Clip — проверенный файл озвучки, готовый к записи.
type Clip struct {
	Lemma string
	Field Field
	Sense int
	Text  string
	Voice string
	Data  []byte
}

// ReadDir читает папку озвучки: manifest.jsonl и файлы, на которые он ссылается. Файлы открываются через
// os.Root: путь из манифеста не выйдет за папку ни через «..», ни через ссылку. Одна ошибка — ни одного файла.
func ReadDir(dir string) ([]Clip, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, fmt.Errorf("open audio dir: %w", err)
	}
	defer func() { _ = root.Close() }() // только чтение: ошибка закрытия ничего не теряет
	mf, err := root.Open(ManifestName)
	if err != nil {
		return nil, fmt.Errorf("open audio manifest: %w", err)
	}
	defer func() { _ = mf.Close() }() // только чтение
	// +1: манифест длиннее предела — ошибка, а не молча обрезанный хвост.
	limited := &io.LimitedReader{R: mf, N: maxManifest + 1}
	scanner := bufio.NewScanner(limited)
	scanner.Buffer(make([]byte, 0, 64<<10), 1<<20)
	var clips []Clip
	var total int
	seen := map[string]int{}
	for line := 1; scanner.Scan(); line++ {
		raw := bytes.TrimSpace(scanner.Bytes())
		if len(raw) == 0 {
			continue
		}
		c, file, err := parseLine(raw)
		if err != nil {
			return nil, fmt.Errorf("audio manifest line %d: %w", line, err)
		}
		key := fmt.Sprintf("%s\x00%s\x00%d", strings.ToLower(c.Lemma), c.Field, c.Sense)
		if first, ok := seen[key]; ok {
			return nil, fmt.Errorf("audio manifest line %d: duplicate %s of %q, first at line %d", line, c.Field, c.Lemma, first)
		}
		seen[key] = line
		c.Data, err = readClip(root, file)
		if err != nil {
			return nil, fmt.Errorf("audio manifest line %d: %w", line, err)
		}
		if total += len(c.Data); total > maxTotal {
			return nil, fmt.Errorf("audio files exceed %d bytes in total", maxTotal)
		}
		clips = append(clips, c)
	}
	if err := scanner.Err(); err != nil {
		return nil, fmt.Errorf("read audio manifest: %w", err)
	}
	if limited.N == 0 {
		return nil, fmt.Errorf("audio manifest exceeds %d bytes", maxManifest)
	}
	if len(clips) == 0 {
		return nil, errors.New("audio manifest lists no files")
	}
	return clips, nil
}

func parseLine(raw []byte) (Clip, string, error) {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	var l manifestLine
	if err := d.Decode(&l); err != nil {
		return Clip{}, "", fmt.Errorf("decode: %w", err)
	}
	if err := d.Decode(new(any)); !errors.Is(err, io.EOF) {
		return Clip{}, "", errors.New("trailing data")
	}
	if !validText(l.Lemma, 128) {
		return Clip{}, "", errors.New("lemma must be text of 1 to 128 characters")
	}
	if !validText(l.Text, 4096) {
		return Clip{}, "", errors.New("text must be text of 1 to 4096 characters")
	}
	if !validText(l.Voice, maxVoiceRune) {
		return Clip{}, "", fmt.Errorf("voice must be text of 1 to %d characters", maxVoiceRune)
	}
	c := Clip{Lemma: l.Lemma, Field: l.Field, Text: l.Text, Voice: l.Voice}
	switch l.Field {
	case FieldWord:
		if l.Sense != nil {
			return Clip{}, "", errors.New("word audio has no sense")
		}
	case FieldDefinition, FieldExample:
		if l.Sense == nil || *l.Sense < 0 || *l.Sense > 99 {
			return Clip{}, "", errors.New("sense must be 0 to 99")
		}
		c.Sense = *l.Sense
	default:
		return Clip{}, "", fmt.Errorf("field %q: want word, definition or example", l.Field)
	}
	if !fs.ValidPath(l.File) || path.Ext(l.File) != ".mp3" {
		return Clip{}, "", fmt.Errorf("file %q: want a relative .mp3 path inside the audio dir", l.File)
	}
	return c, l.File, nil
}

// readClip — файл MP3 до MaxFile: заголовок ID3 или кадр MPEG в начале, иначе это не озвучка.
func readClip(root *os.Root, name string) ([]byte, error) {
	f, err := root.Open(name)
	if err != nil {
		return nil, fmt.Errorf("open audio file: %w", err)
	}
	defer func() { _ = f.Close() }() // только чтение
	data, err := io.ReadAll(io.LimitReader(f, MaxFile+1))
	if err != nil {
		return nil, fmt.Errorf("read audio file %s: %w", name, err)
	}
	if len(data) == 0 || len(data) > MaxFile {
		return nil, fmt.Errorf("audio file %s: size must be 1 byte to %d bytes", name, MaxFile)
	}
	if !IsMP3(data) {
		return nil, fmt.Errorf("audio file %s is not MP3", name)
	}
	return data, nil
}

// IsMP3 — начало файла MP3: тег ID3v2 или синхрослово кадра MPEG (11 единичных бит).
func IsMP3(data []byte) bool {
	return bytes.HasPrefix(data, []byte("ID3")) || (len(data) >= 2 && data[0] == 0xFF && data[1]&0xE0 == 0xE0)
}

func validText(s string, maxRunes int) bool {
	return utf8.ValidString(s) && s != "" && strings.TrimSpace(s) == s && utf8.RuneCountInString(s) <= maxRunes &&
		!strings.ContainsFunc(s, unicode.IsControl)
}

// Import записывает озвучку одной транзакцией. Текст каждого файла сверяется с карточкой в базе: слова нет в
// словаре экзамена или текст карточки уже другой (карточку поправили после озвучки) — ошибка и ни одной записи.
// Новый файл того же текста добавляется рядом с прежним (тот остаётся начатым занятиям). Нулевой changed — точный
// повтор.
func Import(ctx context.Context, pool *pgxpool.Pool, exam string, clips []Clip) (int64, error) {
	if len(clips) == 0 {
		return 0, errors.New("no audio to import")
	}
	lemmas := make([]string, 0, len(clips))
	for _, c := range clips {
		if l := strings.ToLower(c.Lemma); !slices.Contains(lemmas, l) {
			lemmas = append(lemmas, l)
		}
	}
	var changed int64
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		exists, err := q.WordExamExists(ctx, exam)
		if err != nil {
			return fmt.Errorf("find audio exam: %w", err)
		}
		if !exists {
			return fmt.Errorf("unknown exam %q", exam)
		}
		rows, err := q.ListWordsForAudio(ctx, db.ListWordsForAudioParams{ExamID: exam, Lemmas: lemmas})
		if err != nil {
			return fmt.Errorf("find audio words: %w", err)
		}
		byLemma := make(map[string]db.ListWordsForAudioRow, len(rows))
		for _, r := range rows {
			byLemma[strings.ToLower(r.Lemma)] = r
		}
		for i, c := range clips {
			w, ok := byLemma[strings.ToLower(c.Lemma)]
			if !ok {
				return fmt.Errorf("audio %d: no word %q in the %s list", i+1, c.Lemma, exam)
			}
			want, err := cardText(w, c)
			if err != nil {
				return fmt.Errorf("audio %d (%s): %w", i+1, c.Lemma, err)
			}
			if want != c.Text {
				return fmt.Errorf("audio %d (%s %s %d): the card text changed since the audio was made", i+1, c.Lemma, c.Field, c.Sense)
			}
			sum := sha256.Sum256(c.Data)
			n, err := q.InsertWordAudio(ctx, db.InsertWordAudioParams{
				WordID: w.ID, TextSha: TextKey(c.Text), AudioSha: sum[:], Voice: c.Voice, Data: c.Data,
			})
			if err != nil {
				return fmt.Errorf("import audio %d: %w", i+1, err)
			}
			changed += n
		}
		return nil
	})
	if err != nil {
		return 0, fmt.Errorf("import word audio: %w", err)
	}
	return changed, nil
}

// cardText — текст карточки, который озвучен в c.
func cardText(w db.ListWordsForAudioRow, c Clip) (string, error) {
	if c.Field == FieldWord {
		return w.Lemma, nil
	}
	senses, err := words.ParseSenses(w.Senses)
	if err != nil {
		return "", err
	}
	if c.Sense >= len(senses) {
		return "", fmt.Errorf("the card has no sense %d", c.Sense)
	}
	s := senses[c.Sense]
	if c.Field == FieldDefinition {
		return s.Definition, nil
	}
	example, ok := s.Example.Get()
	if !ok {
		return "", fmt.Errorf("sense %d has no example", c.Sense)
	}
	return example, nil
}
