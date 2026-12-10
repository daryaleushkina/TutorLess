package service

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// historyPageSize — строк на странице без limit (договор, getTrainingHistory).
const historyPageSize = 20

// historyCursor — позиция последней строки прошлой страницы и фильтры запроса, для которого он выдан:
// курсор другого экзамена или раздела — чужой запрос, 400. Ключи короткие: курсор ограничен 200 символами.
type historyCursor struct {
	Exam      string    `json:"e"`
	Section   string    `json:"s"`
	StartedAt time.Time `json:"t"`
	ID        uuid.UUID `json:"i"`
}

func encodeHistoryCursor(c historyCursor) (string, error) {
	// UTC — одна запись на момент: иначе тот же курсор выглядел бы по-разному в разных зонах сервера.
	c.StartedAt = c.StartedAt.UTC()
	data, err := json.Marshal(c)
	if err != nil {
		return "", fmt.Errorf("encode history cursor: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(data), nil
}

func decodeHistoryCursor(raw, exam, section string) (historyCursor, error) {
	data, err := base64.RawURLEncoding.Strict().DecodeString(raw)
	if err != nil {
		return historyCursor{}, fmt.Errorf("decode history cursor: %w", err)
	}
	var c historyCursor
	d := json.NewDecoder(strings.NewReader(string(data)))
	d.DisallowUnknownFields()
	if err := d.Decode(&c); err != nil {
		return historyCursor{}, fmt.Errorf("parse history cursor: %w", err)
	}
	// Повторная сериализация отсеивает хвост, дубли полей и неканоническую запись — курсор выдаёт только сервер.
	canonical, err := json.Marshal(c)
	if err != nil {
		return historyCursor{}, fmt.Errorf("check history cursor: %w", err)
	}
	if string(canonical) != string(data) || c.StartedAt.Location() != time.UTC || c.StartedAt.IsZero() || c.ID == uuid.Nil {
		return historyCursor{}, errors.New("history cursor is not canonical")
	}
	if c.Exam != exam || c.Section != section {
		return historyCursor{}, errors.New("history cursor belongs to another request")
	}
	return c, nil
}

// GetTrainingHistory — тренировки экзамена, новые сверху, страницами по курсору (G1, G7).
func (s *Service) GetTrainingHistory(ctx context.Context, params api.GetTrainingHistoryParams) (*api.TrainingHistory, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	// Только тренировки, которые клиент откроет: в questionTypes не придёт значение вне его перечисления.
	caps, err := clientCapabilities(params.XTrainingCapabilities)
	if err != nil {
		return nil, err
	}
	limit := params.Limit.Or(historyPageSize)
	arg := db.ListTrainingHistoryParams{
		UserID: p.user.ID, ExamID: string(params.Exam), PageSize: limit + 1,
		SupportedTypes: caps.strings(), WithPassage: caps.Passage, WithFigure: caps.Figure,
	}
	section := ""
	if v, ok := params.Section.Get(); ok {
		section = string(v)
		arg.Section = &section
	}
	if raw, ok := params.Cursor.Get(); ok {
		c, err := decodeHistoryCursor(raw, string(params.Exam), section)
		if err != nil {
			return nil, apperr.Invalid("invalid history cursor", err)
		}
		arg.CursorStartedAt, arg.CursorID = &c.StartedAt, &c.ID
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	// Одна строка сверх страницы говорит, есть ли следующая, без отдельного подсчёта.
	rows, err := s.q.ListTrainingHistory(qctx, arg)
	if err != nil {
		return nil, fmt.Errorf("list training history: %w", err)
	}
	result := &api.TrainingHistory{Items: make([]api.TrainingHistoryItem, 0, min(len(rows), limit)), Next: api.NilString{Null: true}}
	if len(rows) > limit {
		rows = rows[:limit]
		last := rows[limit-1]
		next, err := encodeHistoryCursor(historyCursor{Exam: string(params.Exam), Section: section, StartedAt: last.StartedAt, ID: last.ID})
		if err != nil {
			return nil, err
		}
		result.Next.SetTo(next)
	}
	now := s.now()
	for _, r := range rows {
		result.Items = append(result.Items, historyItem(r, now))
	}
	return result, nil
}

func historyItem(r db.ListTrainingHistoryRow, now time.Time) api.TrainingHistoryItem {
	types := make([]api.QuestionType, 0, len(r.QuestionTypes))
	for _, t := range r.QuestionTypes {
		types = append(types, api.QuestionType(t))
	}
	item := api.TrainingHistoryItem{
		ID: r.ID, Section: api.Section(r.Section), QuestionTypes: types, Mode: api.TrainingMode(r.Mode),
		StartedAt: r.StartedAt, Size: r.Size, Answered: r.Answered, Correct: r.Correct,
		Resumable: training.Resumable(training.Mode(r.Mode), r.StartedAt, r.FinishedAt, r.TimeLimitSeconds, now),
	}
	if r.FinishedAt != nil {
		item.FinishedAt = api.NewOptDateTime(*r.FinishedAt)
		// Как TrainingSummary.durationSeconds: от начала до конца, не больше лимита «Проверки».
		item.DurationSeconds = api.NewOptInt(training.DurationSeconds(r.StartedAt, *r.FinishedAt, r.TimeLimitSeconds))
	}
	return item
}
