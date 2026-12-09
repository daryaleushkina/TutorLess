package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/wordaudio"
	"github.com/daryaleushkina/greprepapp/server/internal/words"
)

type wordCursor struct {
	Exam string    `json:"exam"`
	Q    string    `json:"q"`
	Rank int       `json:"rank"`
	ID   uuid.UUID `json:"id"`
}

func decodeWordCursor(raw, exam, prefix string) (wordCursor, error) {
	data, err := base64.RawURLEncoding.Strict().DecodeString(raw)
	if err != nil {
		return wordCursor{}, fmt.Errorf("decode word cursor: %w", err)
	}
	var c wordCursor
	d := json.NewDecoder(strings.NewReader(string(data)))
	d.DisallowUnknownFields()
	if err := d.Decode(&c); err != nil {
		return c, fmt.Errorf("parse word cursor: %w", err)
	}
	// Повторная сериализация также отсеивает хвост, дубли полей и неканоническую форму.
	canonical, err := json.Marshal(c)
	if err != nil {
		return c, fmt.Errorf("check word cursor: %w", err)
	}
	if string(canonical) != string(data) || c.Exam != exam || c.Q != prefix || c.Rank < 1 || c.Rank > 2147483647 || c.ID == uuid.Nil {
		return c, errors.New("word cursor does not match this search")
	}
	return c, nil
}

// GetWords — только одобренные, с устойчивым порядком при совпадении рейтинга.
func (s *Service) GetWords(ctx context.Context, p api.GetWordsParams) (*api.WordList, error) {
	if _, err := s.trainee(ctx); err != nil {
		return nil, err
	}
	limit := p.Limit.Or(50)
	rawPrefix := p.Q.Or("")
	// Проверяем до TrimSpace: управляющий символ на краю тоже является неверным вводом.
	if strings.ContainsFunc(rawPrefix, unicode.IsControl) {
		return nil, apperr.Invalid("word prefix contains control characters", nil)
	}
	prefix := strings.ToLower(strings.TrimSpace(rawPrefix))
	c := wordCursor{Exam: string(p.Exam), Q: prefix}
	if after, ok := p.After.Get(); ok {
		var err error
		c, err = decodeWordCursor(after, string(p.Exam), prefix)
		if err != nil {
			return nil, apperr.Invalid("invalid word cursor", err)
		}
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	if err := s.wordExam(qctx, p.Exam); err != nil {
		return nil, err
	}
	rows, err := s.q.ListWords(qctx, db.ListWordsParams{ExamID: string(p.Exam), Prefix: prefix, AfterRank: c.Rank, AfterID: c.ID, PageSize: limit + 1})
	if err != nil {
		return nil, fmt.Errorf("list words: %w", err)
	}
	res := &api.WordList{Words: []api.WordListItem{}}
	if len(rows) > limit {
		last := rows[limit-1]
		data, err := json.Marshal(wordCursor{Exam: string(p.Exam), Q: prefix, Rank: last.Rank, ID: last.ID})
		if err != nil {
			return nil, fmt.Errorf("encode word cursor: %w", err)
		}
		res.NextCursor.SetTo(base64.RawURLEncoding.EncodeToString(data))
		rows = rows[:limit]
	}
	for _, row := range rows {
		res.Words = append(res.Words, api.WordListItem{ID: row.ID, Lemma: row.Lemma, PartOfSpeech: wordOptional(row.PartOfSpeech)})
	}
	if err := res.Validate(); err != nil {
		return nil, fmt.Errorf("invalid word list in storage: %w", err)
	}
	return res, nil
}

func (s *Service) wordExam(ctx context.Context, exam api.Exam) error {
	exists, err := s.q.WordExamExists(ctx, string(exam))
	if err != nil {
		return fmt.Errorf("find word exam: %w", err)
	}
	if !exists {
		return apperr.Invalid("unknown exam", nil)
	}
	return nil
}

// GetWord проверяет права до чтения содержимого; id никогда не обходит экзамен и статус.
func (s *Service) GetWord(ctx context.Context, p api.GetWordParams) (*api.Word, error) {
	who, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	if err := s.wordExam(qctx, p.Exam); err != nil {
		return nil, err
	}
	row, err := s.q.GetWord(qctx, db.GetWordParams{ID: p.WordId, ExamID: string(p.Exam)})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apperr.New(404, apperr.NotFound, "word not found", err)
	}
	if err != nil {
		return nil, fmt.Errorf("get word: %w", err)
	}
	senses, err := words.ParseSenses(row.Senses)
	if err != nil {
		return nil, err
	}
	study, err := s.q.WordStudy(qctx, db.WordStudyParams{UserID: who.user.ID, WordID: row.ID})
	if err != nil {
		return nil, fmt.Errorf("word study: %w", err)
	}
	keys, err := wordaudio.Load(qctx, s.q, []uuid.UUID{row.ID})
	if err != nil {
		return nil, err
	}
	for i := range senses {
		senses[i].DefinitionAudioKey = optAudioKey(keys.For(row.ID, senses[i].Definition))
		senses[i].ExampleAudioKey = optAudioKey(keys.For(row.ID, senses[i].Example.Or("")))
	}
	res := &api.Word{ID: row.ID, Lemma: row.Lemma, PartOfSpeech: wordOptional(row.PartOfSpeech), Ipa: wordOptional(row.Ipa), AudioKey: optAudioKey(keys.For(row.ID, row.Lemma)), Senses: senses, Synonyms: row.Synonyms, Antonyms: row.Antonyms, InStudy: study.InStudy, Known: study.Known}
	if err := res.Validate(); err != nil {
		return nil, fmt.Errorf("invalid word in storage: %w", err)
	}
	return res, nil
}

// audioCacheControl — файл по ключу не меняется никогда (ключ — sha256 файла), поэтому браузер хранит его
// бессрочно; private — только у себя: звук платный, общий кэш по дороге его хранить не должен.
const audioCacheControl = "private, max-age=31536000, immutable"

// GetWordAudio — файл озвучки по ключу: звук — платное содержимое, его отдаёт сервер вошедшему с правами
// тренировок (решение Даши 09.12.2026), и только у одобренного слова этого экзамена.
func (s *Service) GetWordAudio(ctx context.Context, p api.GetWordAudioParams) (*api.GetWordAudioOKHeaders, error) {
	if _, err := s.trainee(ctx); err != nil {
		return nil, err
	}
	sha, ok := wordaudio.ParseAudioKey(string(p.AudioKey))
	if !ok {
		return nil, apperr.Invalid("audio key must be 64 lowercase hex digits", nil)
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	if err := s.wordExam(qctx, p.Exam); err != nil {
		return nil, err
	}
	data, err := s.q.GetWordAudio(qctx, db.GetWordAudioParams{AudioSha: sha, ExamID: string(p.Exam)})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apperr.New(http.StatusNotFound, apperr.NotFound, "word audio not found", err)
	}
	if err != nil {
		return nil, fmt.Errorf("get word audio: %w", err)
	}
	return &api.GetWordAudioOKHeaders{CacheControl: audioCacheControl, Response: api.GetWordAudioOK{Data: bytes.NewReader(data)}}, nil
}

func wordOptional(value *string) api.OptString {
	if value == nil || *value == "" {
		return api.OptString{}
	}
	return api.NewOptString(*value)
}
