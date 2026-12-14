package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// Виды готовых наборов. В договоре это открытая строка: клиент пропускает незнакомые виды.
const (
	presetLast  = "last"
	presetTimed = "timed"
)

// GetTrainingOptions — темы с числом заданий и готовые наборы для конструктора. Только типы, которые клиент
// умеет показывать: тип, добавленный на сервере позже, не ломает уже установленные версии.
func (s *Service) GetTrainingOptions(ctx context.Context, params api.GetTrainingOptionsParams) (*api.TrainingOptions, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	// Сначала заголовок — 400; потом экзамен аккаунта — 409 no_active_exam (как на главной).
	caps, err := clientCapabilities(params.XTrainingCapabilities)
	if err != nil {
		return nil, err
	}
	exam, err := requestExam(p, params.Exam)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	caps = caps.narrowed(params.Types)
	all, err := s.approvedCounts(qctx, exam)
	if err != nil {
		return nil, err
	}
	types := trainingTypes(caps.approvedRows(all), exam, caps.Types)
	availableTypes := make([]api.QuestionType, 0, len(types))
	for _, t := range types {
		availableTypes = append(availableTypes, t.QuestionType)
	}

	presets := []api.TrainingPreset{}
	last, hasLast, err := s.lastTraining(ctx, s.q, p.user.ID, exam, caps)
	if err != nil {
		return nil, err
	}
	timedSection := api.SectionVerbal
	// Набор конструктора — ещё и только из типов, по которым сейчас есть задания.
	if hasLast && supportsAll(availableTypes, last.Request.QuestionTypes) {
		presets = append(presets, api.TrainingPreset{Kind: presetLast, Request: last.Request})
		timedSection = last.Request.Section
	}
	if timed, ok := timedPreset(types, exam, timedSection); ok {
		presets = append(presets, timed)
	}
	return &api.TrainingOptions{Exam: api.NewOptExam(exam), Types: types, Presets: presets, MaxQuestions: training.MaxQuestions}, nil
}

func supportsAll(supported, types []api.QuestionType) bool {
	for _, t := range types {
		if !slices.Contains(supported, t) {
			return false
		}
	}
	return true
}

// trainingTypes — все поддержанные клиентом типы, даже пустые: конструктор показывает их с пометкой «скоро».
func trainingTypes(rows []db.CountApprovedQuestionsRow, exam api.Exam, supported []api.QuestionType) []api.TrainingType {
	types := []api.TrainingType{}
	type typeSection struct {
		typ     training.Type
		section api.Section
	}
	index := map[typeSection]int{}
	for t := range training.Types() {
		if training.ExamOf(t) != string(exam) || !slices.Contains(supported, api.QuestionType(t)) {
			continue
		}
		sections := training.ConstructorSections(t, func(sec training.Section) bool {
			return slices.ContainsFunc(rows, func(r db.CountApprovedQuestionsRow) bool {
				return r.QuestionType == string(t) && r.Section == sec
			})
		})
		for _, sec := range sections {
			index[typeSection{t, api.Section(sec)}] = len(types)
			types = append(types, api.TrainingType{Section: api.Section(sec), QuestionType: api.QuestionType(t), PaceSeconds: training.PaceSeconds(sec), Topics: []api.TrainingTopic{}})
		}
	}
	for _, r := range rows {
		i, ok := index[typeSection{training.Type(r.QuestionType), api.Section(r.Section)}]
		if !ok {
			continue
		}
		topics := types[i].Topics
		if n := len(topics); n == 0 || topics[n-1].ID != r.TopicID {
			topics = append(topics, api.TrainingTopic{ID: r.TopicID, Title: api.LocalizedText{Ru: r.TitleRu, En: r.TitleEn}})
		}
		// Сложность темы приходит несколькими строками (с текстом и рисунком и без) — числа складываются.
		counts := &topics[len(topics)-1].Available
		switch r.Difficulty {
		case training.DifficultyEasy:
			counts.Easy += r.Available
		case training.DifficultyMedium:
			counts.Medium += r.Available
		case training.DifficultyHard:
			counts.Hard += r.Available
		}
		types[i].Topics = topics
	}
	return types
}

// timedPreset — «Проверка на время»: все типы раздела, где есть задания, как первая секция экзамена.
func timedPreset(types []api.TrainingType, exam api.Exam, section api.Section) (api.TrainingPreset, bool) {
	var qt []api.QuestionType
	for _, t := range types {
		if t.Section == section && len(t.Topics) > 0 {
			qt = append(qt, t.QuestionType)
		}
	}
	if qt == nil {
		return api.TrainingPreset{}, false
	}
	return api.TrainingPreset{Kind: presetTimed, Request: api.TrainingRequest{
		Exam: exam, Section: section, QuestionTypes: qt, TopicIds: []api.TopicId{}, Count: training.TimedCount, Mode: api.TrainingModeCheck,
	}}, true
}

// lastTraining — прошлая тренировка для «Как в прошлый раз» на главной и в конструкторе, одним правилом:
// ok=false — тренировок не было, в прошлой есть форма, которую клиент не покажет (caps уже сужены типами запроса
// клиента), или её запрос не разбирается по нынешнему договору. Последнее — не отказ экрана: набор пропадает,
// сбой — в журнал.
func (s *Service) lastTraining(ctx context.Context, q *db.Queries, userID uuid.UUID, exam api.Exam, caps trainingCapabilities) (api.LastTraining, bool, error) {
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	row, err := q.GetLastTraining(qctx, db.GetLastTrainingParams{
		UserID: userID, ExamID: string(exam), SupportedTypes: caps.strings(), WithPassage: caps.Passage, WithFigure: caps.Figure,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return api.LastTraining{}, false, nil
	}
	if err != nil {
		return api.LastTraining{}, false, fmt.Errorf("last training: %w", err)
	}
	if !row.Compatible {
		return api.LastTraining{}, false, nil
	}
	var request api.TrainingRequest
	if err := request.UnmarshalJSON(row.Request); err != nil {
		s.log.LogAttrs(ctx, slog.LevelError, "last training request", slog.String("error", err.Error()))
		return api.LastTraining{}, false, nil
	}
	if !supportsAll(caps.Types, request.QuestionTypes) {
		return api.LastTraining{}, false, nil
	}
	return api.LastTraining{Request: request, Size: row.Size}, true, nil
}
