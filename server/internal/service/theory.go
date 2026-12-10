package service

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"

	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/theory"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// GetTheory — одобренная статья теории по теме (макет R18). Платный контент — через права тренировок, до чтения
// статьи. Мини-проверки — тем же преобразованием, что задания тренировки (apiQuestion), и только типов, которые
// клиент умеет показывать: тип, добавленный позже, не ломает разбор статьи в установленных версиях.
func (s *Service) GetTheory(ctx context.Context, params api.GetTheoryParams) (*api.TheoryArticle, error) {
	if _, err := s.trainee(ctx); err != nil {
		return nil, err
	}
	caps, err := clientCapabilities(params.XTrainingCapabilities)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	row, err := s.q.GetTheoryArticle(qctx, string(params.TopicId))
	if errors.Is(err, pgx.ErrNoRows) {
		// Нет темы, нет статьи, черновик и снятая неотличимы: черновик людям не виден.
		return nil, apperr.New(http.StatusNotFound, apperr.NotFound, "theory not found", nil)
	}
	if err != nil {
		return nil, fmt.Errorf("get theory %s: %w", params.TopicId, err)
	}
	a, err := theory.Decode(row.Content)
	if err != nil {
		return nil, fmt.Errorf("theory %s: %w", params.TopicId, err)
	}
	title := training.Text{Ru: row.TitleRu, En: row.TitleEn}
	// Минуты — из столбца, как у ссылок на статью в тренировках (ListTrainingItems): страница и ссылка не расходятся.
	out := &api.TheoryArticle{
		TopicId: params.TopicId, Title: api.LocalizedText{Ru: title.Ru, En: title.En}, Section: api.Section(row.Section),
		Minutes: row.Minutes, Sections: make([]api.TheorySection, 0, len(a.Sections)),
	}
	// Мини-проверка — задание темы статьи: ссылка «Тема: …» из её разбора ведёт на эту же страницу.
	meta := questionMeta{
		Section: row.Section, TopicID: string(params.TopicId), TopicTitle: title, Difficulty: theory.CheckDifficulty, TheoryMinutes: row.Minutes,
	}
	for _, sec := range a.Sections {
		blocks := make([]api.TheoryBlock, 0, len(sec.Blocks))
		for _, b := range sec.Blocks {
			if b.Kind == theory.KindCheck {
				// Форму проверил импорт; проверка без задания — испорченная строка базы, как битое задание тренировки.
				if b.Question == nil {
					return nil, fmt.Errorf("theory %s: check without a question", params.TopicId)
				}
				if !slices.Contains(caps.Types, api.QuestionType(b.Question.Type)) {
					continue
				}
			}
			blocks = append(blocks, apiTheoryBlock(b, meta))
		}
		out.Sections = append(out.Sections, api.TheorySection{ID: sec.ID, Title: apiText(sec.Title), Blocks: blocks})
	}
	return out, nil
}

func apiText(t training.Text) api.LocalizedText { return api.LocalizedText{Ru: t.Ru, En: t.En} }

func apiTexts(list []training.Text) []api.LocalizedText {
	if list == nil {
		return nil
	}
	out := make([]api.LocalizedText, 0, len(list))
	for _, t := range list {
		out = append(out, apiText(t))
	}
	return out
}

func optText(t *training.Text) api.OptLocalizedText {
	if t == nil {
		return api.OptLocalizedText{}
	}
	return api.NewOptLocalizedText(apiText(*t))
}

// apiTheoryBlock — блок в виде договора: у каждого вида только его поля (их проверил импорт).
func apiTheoryBlock(b theory.Block, meta questionMeta) api.TheoryBlock {
	out := api.TheoryBlock{
		Kind: string(b.Kind), Text: optText(b.Text), Items: apiTexts(b.Items), Head: apiTexts(b.Head),
		Prompt: optString(b.Prompt), Solution: optText(b.Solution), Svg: optString(b.SVG), Alt: optText(b.Alt),
		Caption: optText(b.Caption),
	}
	for _, row := range b.Rows {
		out.Rows = append(out.Rows, api.TheoryTableRow{Cells: apiTexts(row)})
	}
	if c := b.Question; c != nil {
		meta.ID = c.ID
		out.Question = api.NewOptQuestion(apiQuestion(meta, c.Question()))
	}
	return out
}
