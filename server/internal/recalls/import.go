// Package recalls загружает задания экзамена со слов сдававших во внутреннюю таблицу exam_recalls.
//
// Набор собирает и склеивает приватный репозиторий контента (recalls/); файл — полный набор одного экзамена.
// Таблица — справка для авторов своих заданий: ученикам её содержимое не показывается (AGENTS.md, «Контент
// заданий»), поэтому здесь нет ни API, ни связи с тренировками.
package recalls

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/dblock"
)

// maxFileBytes ограничивает файл набора: весь TOEFL 2026 вместе с GRE занимает единицы мегабайт.
const maxFileBytes = 256 << 20

// maxBodyBytes — предел задания в компактном JSON. Таблица держит запас (262144 байта нормализованного jsonb):
// jsonb::text добавляет пробелы после «:» и «,».
const maxBodyBytes = 65536

// Ключи файла сверяются точно: encoding/json сопоставляет имена без учёта регистра, и «Id» молча заменил бы «id».
var (
	recallKeys = []string{
		"id", "exam", "section", "task_type", "origin", "completeness", "topic_ru", "body",
		"answer_source", "exam_dates", "reports", "sources", "note",
	}
	sourceKeys = []string{"url", "name", "region", "lang", "posted"}
)

var (
	idPattern       = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	sectionPattern  = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	taskTypePattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)
	shortPattern    = regexp.MustCompile(`^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})?$`)
)

// Source — откуда задание: страница и её метки. Пустые метки не сохраняются.
type Source struct {
	URL    string `json:"url"`
	Name   string `json:"name,omitempty"`
	Region string `json:"region,omitempty"`
	Lang   string `json:"lang,omitempty"`
	Posted string `json:"posted,omitempty"`
}

// Recall — одно задание набора, как его пишет сборщик в recalls/<экзамен>/out/recalls.json.
type Recall struct {
	ID           string          `json:"id"`
	Exam         string          `json:"exam"`
	Section      string          `json:"section"`
	TaskType     string          `json:"task_type"`
	Origin       string          `json:"origin"`
	Completeness string          `json:"completeness"`
	TopicRu      string          `json:"topic_ru"`
	Body         json.RawMessage `json:"body"`
	AnswerSource string          `json:"answer_source"`
	ExamDates    []string        `json:"exam_dates"`
	Reports      int             `json:"reports"`
	Sources      []Source        `json:"sources"`
	Note         string          `json:"note"`
}

// Result — что сделал импорт: новые и изменённые строки, удалённые строки, которых больше нет в наборе.
type Result struct {
	Changed int64
	Deleted int64
}

func text(name, value string, maxRunes int, multiline bool) error {
	if value == "" {
		return nil
	}
	if !utf8.ValidString(value) || utf8.RuneCountInString(value) > maxRunes || strings.TrimSpace(value) != value {
		return fmt.Errorf("%s must be UTF-8 text of at most %d characters without surrounding whitespace", name, maxRunes)
	}
	allowed := func(r rune) bool { return multiline && (r == '\n' || r == '\t') }
	if strings.ContainsFunc(value, func(r rune) bool { return unicode.IsControl(r) && !allowed(r) }) {
		return fmt.Errorf("%s contains control characters", name)
	}
	return nil
}

func date(name, value string) error {
	d, err := time.Parse(time.DateOnly, value)
	if err != nil || d.Format(time.DateOnly) != value {
		return fmt.Errorf("%s must be a date YYYY-MM-DD", name)
	}
	return nil
}

func validateSource(s Source) error {
	u, err := url.Parse(s.URL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || len(s.URL) > 2048 || strings.ContainsFunc(s.URL, unicode.IsSpace) {
		return errors.New("source url must be an absolute http(s) URL of at most 2048 bytes")
	}
	if err := text("source name", s.Name, 200, false); err != nil {
		return err
	}
	if s.Region != "" && !shortPattern.MatchString(s.Region) {
		return errors.New("source region must be a short code like CN or KR")
	}
	if s.Lang != "" && !shortPattern.MatchString(s.Lang) {
		return errors.New("source lang must be a short code like zh or ko")
	}
	if s.Posted != "" {
		if err := date("source posted", s.Posted); err != nil {
			return err
		}
	}
	return nil
}

// validate проверяет запись под ограничения таблицы, чтобы ошибка называла запись, а не строку SQL.
func validate(r Recall, exam string) error {
	if !idPattern.MatchString(r.ID) || !strings.HasPrefix(r.ID, exam+"-") {
		return fmt.Errorf("id %q must match %s and start with %q", r.ID, idPattern, exam+"-")
	}
	if r.Exam != exam {
		return fmt.Errorf("exam %q, the file is imported as %q", r.Exam, exam)
	}
	if !sectionPattern.MatchString(r.Section) {
		return errors.New("section must be a lowercase identifier")
	}
	if !taskTypePattern.MatchString(r.TaskType) {
		return errors.New("task_type must be a lowercase identifier")
	}
	if !slices.Contains([]string{"reported", "official", "prep"}, r.Origin) {
		return errors.New("origin must be reported, official or prep")
	}
	if !slices.Contains([]string{"full", "partial", "topic"}, r.Completeness) {
		return errors.New("completeness must be full, partial or topic")
	}
	if err := text("topic_ru", r.TopicRu, 300, false); err != nil {
		return err
	}
	if err := text("answer_source", r.AnswerSource, 1000, true); err != nil {
		return err
	}
	if err := text("note", r.Note, 4000, true); err != nil {
		return err
	}
	var body any
	if err := json.Unmarshal(r.Body, &body); err != nil {
		return errors.New("body must be a JSON object")
	}
	if _, ok := body.(map[string]any); !ok {
		return errors.New("body must be a JSON object")
	}
	if hasNUL(body) {
		return errors.New("body must not contain the NUL character: jsonb rejects it")
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, r.Body); err != nil || compact.Len() > maxBodyBytes {
		return fmt.Errorf("body must be at most %d bytes of compact JSON", maxBodyBytes)
	}
	if len(r.ExamDates) > 500 {
		return errors.New("at most 500 exam dates")
	}
	for i, d := range r.ExamDates {
		if err := date("exam date", d); err != nil {
			return err
		}
		if i > 0 && d <= r.ExamDates[i-1] {
			return errors.New("exam dates must be sorted and unique")
		}
	}
	if r.Reports < 1 || r.Reports > 100000 {
		return errors.New("reports must be from 1 to 100000")
	}
	if len(r.Sources) < 1 || len(r.Sources) > 500 {
		return errors.New("from 1 to 500 sources")
	}
	for _, s := range r.Sources {
		if err := validateSource(s); err != nil {
			return err
		}
	}
	return nil
}

func hasNUL(v any) bool {
	switch v := v.(type) {
	case string:
		return strings.ContainsRune(v, 0)
	case []any:
		return slices.ContainsFunc(v, hasNUL)
	case map[string]any:
		for k, x := range v {
			if strings.ContainsRune(k, 0) || hasNUL(x) {
				return true
			}
		}
	}
	return false
}

func exactKeys(raw json.RawMessage, allowed []string) error {
	var keys map[string]json.RawMessage
	if err := json.Unmarshal(raw, &keys); err != nil {
		return errors.New("must be a JSON object")
	}
	for k := range keys {
		if !slices.Contains(allowed, k) {
			return fmt.Errorf("unknown field %q", k)
		}
	}
	return nil
}

func checkKeys(raw json.RawMessage) error {
	if err := exactKeys(raw, recallKeys); err != nil {
		return err
	}
	var r struct {
		Sources []json.RawMessage `json:"sources"`
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		return errors.New("sources must be an array of objects")
	}
	for _, s := range r.Sources {
		if err := exactKeys(s, sourceKeys); err != nil {
			return fmt.Errorf("source: %w", err)
		}
	}
	return nil
}

// ReadJSON читает и проверяет весь файл; одна ошибка — и ничего не импортируется.
func ReadJSON(reader io.Reader, exam string) ([]Recall, error) {
	data, err := io.ReadAll(io.LimitReader(reader, maxFileBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read recalls: %w", err)
	}
	if len(data) > maxFileBytes {
		return nil, fmt.Errorf("recalls file is larger than %d bytes", maxFileBytes)
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	var raws []json.RawMessage
	if err := dec.Decode(&raws); err != nil {
		return nil, fmt.Errorf("decode recalls: %w", err)
	}
	// Хвост после массива — только пробелы: More() не видит лишних «]» и «}», Token() их видит.
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return nil, errors.New("decode recalls: data after the array")
	}
	if len(raws) == 0 {
		return nil, errors.New("recalls file contains no recalls")
	}
	recalls := make([]Recall, len(raws))
	seen := map[string]bool{}
	for i, raw := range raws {
		if err := checkKeys(raw); err != nil {
			return nil, fmt.Errorf("recall %d: %w", i+1, err)
		}
		strict := json.NewDecoder(bytes.NewReader(raw))
		strict.DisallowUnknownFields()
		if err := strict.Decode(&recalls[i]); err != nil {
			return nil, fmt.Errorf("recall %d: %w", i+1, err)
		}
		r := recalls[i]
		if err := validate(r, exam); err != nil {
			return nil, fmt.Errorf("recall %d (%s): %w", i+1, r.ID, err)
		}
		if seen[r.ID] {
			return nil, fmt.Errorf("recall %d: duplicate id %s", i+1, r.ID)
		}
		seen[r.ID] = true
	}
	return recalls, nil
}

// Import заменяет набор экзамена одной транзакцией: записи файла добавляются или обновляются, записи
// экзамена, которых в файле нет, удаляются (повтор склеил их с другими или источник их больше не даёт).
// Точный повтор ничего не меняет, даже метки времени.
func Import(ctx context.Context, pool *pgxpool.Pool, exam string, recalls []Recall) (Result, error) {
	if len(recalls) == 0 {
		return Result{}, errors.New("no recalls to import")
	}
	ids := make([]string, 0, len(recalls))
	rows := make([]Recall, 0, len(recalls))
	seen := map[string]bool{}
	for i, r := range recalls {
		if err := validate(r, exam); err != nil {
			return Result{}, fmt.Errorf("recall %d (%s): %w", i+1, r.ID, err)
		}
		if seen[r.ID] {
			return Result{}, fmt.Errorf("recall %d: duplicate id %s", i+1, r.ID)
		}
		seen[r.ID] = true
		ids = append(ids, r.ID)
		var body bytes.Buffer
		if err := json.Compact(&body, r.Body); err != nil {
			return Result{}, fmt.Errorf("recall %d (%s): compact body: %w", i+1, r.ID, err)
		}
		r.Body = body.Bytes()
		if r.ExamDates == nil {
			r.ExamDates = []string{} // null дал бы NULL в NOT NULL столбце
		}
		rows = append(rows, r)
	}
	payload, err := json.Marshal(rows)
	if err != nil {
		return Result{}, fmt.Errorf("encode recalls: %w", err)
	}
	var res Result
	err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		if err := dblock.Lock(ctx, q, dblock.RecallImport, exam); err != nil {
			return fmt.Errorf("wait for another import of %s: %w", exam, err)
		}
		exists, err := q.RecallExamExists(ctx, exam)
		if err != nil {
			return fmt.Errorf("find import exam: %w", err)
		}
		if !exists {
			return fmt.Errorf("unknown exam %q", exam)
		}
		if res.Changed, err = q.UpsertRecalls(ctx, db.UpsertRecallsParams{ExamID: exam, Recalls: payload}); err != nil {
			return fmt.Errorf("upsert recalls: %w", err)
		}
		if res.Deleted, err = q.DeleteRecallsMissing(ctx, db.DeleteRecallsMissingParams{ExamID: exam, Keep: ids}); err != nil {
			return fmt.Errorf("delete recalls missing from the file: %w", err)
		}
		return nil
	})
	if err != nil {
		return Result{}, fmt.Errorf("import recalls: %w", err)
	}
	return res, nil
}
