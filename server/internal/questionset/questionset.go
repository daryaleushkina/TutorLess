// Package questionset — набор заданий одним файлом JSON (темы, тексты, рисунки, задания): разбор с теми же
// проверками, что у контента из админки, и запись в базу одной транзакцией. Им пользуются набор для разработки
// (internal/devseed, greprep seed-dev) и пакет из приватного репозитория контента (greprep import-questions):
// формат один, поэтому пакет проверяется ровно теми правилами, которые уже держит набор разработки.
package questionset

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// Topic — тема заданий.
type Topic struct {
	ID       string        `json:"id"`
	Exam     string        `json:"exam"`
	Section  string        `json:"section"`
	Title    training.Text `json:"title"`
	Position int           `json:"position"`
}

// Question — задание набора. Общий текст и рисунок — ссылкой на passages и figures, а не внутри body.
type Question struct {
	ID            uuid.UUID                 `json:"id"`
	Type          training.Type             `json:"type"`
	Topic         string                    `json:"topic"`
	Difficulty    string                    `json:"difficulty"`
	Body          training.Body             `json:"body"`
	Answer        []string                  `json:"answer"`
	Explanation   training.Explanation      `json:"explanation"`
	NumericAnswer *training.NumericResponse `json:"numericAnswer,omitempty"`
	PassageID     string                    `json:"passageId,omitempty"`
	FigureID      string                    `json:"figureId,omitempty"`
}

// Set — весь набор.
type Set struct {
	Topics    []Topic            `json:"topics"`
	Passages  []training.Passage `json:"passages"`
	Figures   []training.Figure  `json:"figures"`
	Questions []Question         `json:"questions"`
}

// Parse разбирает файл набора: лишнее поле или данные после объекта — ошибка, а не молча выброшенный контент.
func Parse(data []byte) (Set, error) {
	var s Set
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&s); err != nil {
		return Set{}, fmt.Errorf("decode question set: %w", err)
	}
	if err := dec.Decode(new(any)); !errors.Is(err, io.EOF) {
		return Set{}, errors.New("question set contains trailing data")
	}
	if err := Validate(s); err != nil {
		return Set{}, err
	}
	return s, nil
}

// Validate проверяет набор целиком: темы и материалы без повторов, каждое задание — в разделе своей темы и
// собрано по правилам своего типа (training.Validate, включая формулы).
func Validate(s Set) error {
	if len(s.Questions) == 0 {
		return errors.New("question set has no questions")
	}
	sections := map[string]string{}
	exams := map[string]string{}
	for _, t := range s.Topics {
		if _, ok := exams[t.ID]; ok {
			return fmt.Errorf("duplicate topic %s", t.ID)
		}
		sections[t.ID] = t.Section
		exams[t.ID] = t.Exam
	}

	passages := map[string]training.Passage{}
	for _, p := range s.Passages {
		if err := training.ValidatePassage(p); err != nil {
			return err
		}
		if _, ok := passages[p.ID]; ok {
			return fmt.Errorf("duplicate passage %s", p.ID)
		}
		passages[p.ID] = p
	}
	figures := map[string]training.Figure{}
	for _, f := range s.Figures {
		if err := training.ValidateFigure(f); err != nil {
			return err
		}
		if _, ok := figures[f.ID]; ok {
			return fmt.Errorf("duplicate figure %s", f.ID)
		}
		figures[f.ID] = f
	}
	// Повтор id в одном файле при записи молча оставил бы последнее задание, а нулевой id — задание без
	// «id» в файле: оба — ошибка составителя.
	ids := map[uuid.UUID]bool{}
	for _, q := range s.Questions {
		if q.ID == uuid.Nil {
			return errors.New("question without id")
		}
		if ids[q.ID] {
			return fmt.Errorf("duplicate question %s", q.ID)
		}
		ids[q.ID] = true
		if exams[q.Topic] != training.ExamOf(q.Type) || !training.FitsSection(q.Type, training.Section(sections[q.Topic])) {
			return fmt.Errorf("question %s: topic %q is not in the section of %s", q.ID, q.Topic, q.Type)
		}
		switch q.Difficulty {
		case "easy", "medium", "hard":
		default:
			return fmt.Errorf("question %s: difficulty %q", q.ID, q.Difficulty)
		}
		body := q.Body
		if body.Passage != nil || body.Figure != nil {
			return fmt.Errorf("question %s: materials must use shared ids", q.ID)
		}
		if q.PassageID != "" {
			p, ok := passages[q.PassageID]
			if !ok {
				return fmt.Errorf("question %s: unknown passage %s", q.ID, q.PassageID)
			}
			body.Passage = &p
		}
		if q.FigureID != "" {
			f, ok := figures[q.FigureID]
			if !ok {
				return fmt.Errorf("question %s: unknown figure %s", q.ID, q.FigureID)
			}
			body.Figure = &f
		}
		if (body.Passage != nil && sections[q.Topic] != "verbal") || (body.Figure != nil && sections[q.Topic] != "quant") || (sections[q.Topic] == "verbal" && (q.Type == training.MultipleChoice || q.Type == training.MultipleChoiceMulti) && body.Passage == nil) {
			return fmt.Errorf("question %s: materials do not fit question section", q.ID)
		}
		err := training.Validate(training.Question{Type: q.Type, Body: body, Answer: q.Answer, NumericAnswer: q.NumericAnswer, Explanation: q.Explanation})
		if err != nil {
			return fmt.Errorf("question %s: %w", q.ID, err)
		}
	}
	return nil
}

// Apply записывает набор одной транзакцией и возвращает, сколько заданий добавлено или изменено (точный
// повтор — 0). Новое задание получает status; у существующего обновляется содержимое. Снятое (retired) не
// возвращается, черновик получает status, одобренное остаётся одобренным, пока его содержимое не изменилось:
// изменённое получает status, и черновиком уходит на повторную проверку Даши (AGENTS.md, «Контент заданий»).
// То же при импорте черновиком с изменённым общим текстом или рисунком: одобренные задания на нём — в draft.
func Apply(ctx context.Context, pool *pgxpool.Pool, s Set, status string) (int64, error) {
	return write(ctx, pool, s, status, false)
}

// Overwrite — то же, но каждое задание набора получает ровно status, в том числе снятое. Только для набора
// разработки: так seed-dev возвращает задания, снятые командой retire-dev-seed.
func Overwrite(ctx context.Context, pool *pgxpool.Pool, s Set, status string) error {
	_, err := write(ctx, pool, s, status, true)
	return err
}

// Retire снимает задания набора с показа (статус retired) и возвращает, сколько заданий снято сейчас. Темы,
// тексты и рисунки остаются: конструктор показывает только темы с одобренными заданиями, а прошлые тренировки
// и жалобы ссылаются на задания.
func Retire(ctx context.Context, pool *pgxpool.Pool, s Set) (int64, error) {
	ids := make([]uuid.UUID, 0, len(s.Questions))
	for _, q := range s.Questions {
		ids = append(ids, q.ID)
	}
	n, err := db.New(pool).RetireQuestions(ctx, ids)
	if err != nil {
		return 0, fmt.Errorf("retire questions: %w", err)
	}
	return n, nil
}

func write(ctx context.Context, pool *pgxpool.Pool, s Set, status string, overwrite bool) (int64, error) {
	if status != "draft" && status != "approved" {
		return 0, errors.New("status must be draft or approved")
	}
	// Проверка и здесь, а не только в Parse: набор, собранный в коде, тоже не пройдёт в базу непроверенным.
	if err := Validate(s); err != nil {
		return 0, err
	}
	var changed int64
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		for _, t := range s.Topics {
			err := q.UpsertTopic(ctx, db.UpsertTopicParams{
				ID: t.ID, ExamID: t.Exam, Section: t.Section, TitleRu: t.Title.Ru, TitleEn: t.Title.En, Position: t.Position,
			})
			if err != nil {
				return fmt.Errorf("upsert topic %s: %w", t.ID, err)
			}
		}
		// Изменённые общие тексты и рисунки: при импорте черновиком одобренные задания на них снова ждут
		// проверки Даши, как и задания с изменённым содержимым.
		editedPassages, editedFigures := []string{}, []string{}
		for _, p := range s.Passages {
			body, err := json.Marshal(p)
			if err != nil {
				return fmt.Errorf("encode passage %s: %w", p.ID, err)
			}
			if overwrite {
				if err := q.UpsertPassage(ctx, db.UpsertPassageParams{ID: p.ID, Body: body}); err != nil {
					return fmt.Errorf("upsert passage %s: %w", p.ID, err)
				}
				continue
			}
			n, err := q.UpdatePassageIfChanged(ctx, db.UpdatePassageIfChangedParams{ID: p.ID, Body: body})
			if err != nil {
				return fmt.Errorf("update passage %s: %w", p.ID, err)
			}
			if n > 0 {
				editedPassages = append(editedPassages, p.ID)
			}
			if err := q.InsertPassageIfMissing(ctx, db.InsertPassageIfMissingParams{ID: p.ID, Body: body}); err != nil {
				return fmt.Errorf("insert passage %s: %w", p.ID, err)
			}
		}
		for _, f := range s.Figures {
			body, err := json.Marshal(f)
			if err != nil {
				return fmt.Errorf("encode figure %s: %w", f.ID, err)
			}
			if overwrite {
				if err := q.UpsertFigure(ctx, db.UpsertFigureParams{ID: f.ID, Body: body}); err != nil {
					return fmt.Errorf("upsert figure %s: %w", f.ID, err)
				}
				continue
			}
			n, err := q.UpdateFigureIfChanged(ctx, db.UpdateFigureIfChangedParams{ID: f.ID, Body: body})
			if err != nil {
				return fmt.Errorf("update figure %s: %w", f.ID, err)
			}
			if n > 0 {
				editedFigures = append(editedFigures, f.ID)
			}
			if err := q.InsertFigureIfMissing(ctx, db.InsertFigureIfMissingParams{ID: f.ID, Body: body}); err != nil {
				return fmt.Errorf("insert figure %s: %w", f.ID, err)
			}
		}
		for _, item := range s.Questions {
			row, err := questionRow(item, status)
			if err != nil {
				return err
			}
			if overwrite {
				if err := q.UpsertQuestion(ctx, row); err != nil {
					return fmt.Errorf("upsert question %s: %w", item.ID, err)
				}
				changed++
				continue
			}
			n, err := q.ImportQuestion(ctx, db.ImportQuestionParams(row))
			if err != nil {
				return fmt.Errorf("import question %s: %w", item.ID, err)
			}
			changed += n
		}
		if status == "draft" && len(editedPassages)+len(editedFigures) > 0 {
			n, err := q.DemoteApprovedByMaterials(ctx, db.DemoteApprovedByMaterialsParams{
				PassageIds: editedPassages, FigureIds: editedFigures,
			})
			if err != nil {
				return fmt.Errorf("return questions on edited materials to draft: %w", err)
			}
			changed += n
		}
		return nil
	})
	if err != nil {
		return 0, fmt.Errorf("write question set: %w", err)
	}
	return changed, nil
}

func questionRow(item Question, status string) (db.UpsertQuestionParams, error) {
	body, err := json.Marshal(item.Body)
	if err != nil {
		return db.UpsertQuestionParams{}, fmt.Errorf("encode body %s: %w", item.ID, err)
	}
	expl, err := json.Marshal(item.Explanation)
	if err != nil {
		return db.UpsertQuestionParams{}, fmt.Errorf("encode explanation %s: %w", item.ID, err)
	}
	var numeric []byte
	if item.NumericAnswer != nil {
		numeric, err = json.Marshal(item.NumericAnswer)
		if err != nil {
			return db.UpsertQuestionParams{}, fmt.Errorf("encode numeric key %s: %w", item.ID, err)
		}
	}
	var passageID, figureID *string
	if item.PassageID != "" {
		passageID = &item.PassageID
	}
	if item.FigureID != "" {
		figureID = &item.FigureID
	}
	return db.UpsertQuestionParams{
		ID: item.ID, QuestionType: string(item.Type), TopicID: item.Topic, Difficulty: item.Difficulty,
		Status: status, Body: body, Answer: item.Answer, Explanation: expl,
		NumericAnswer: numeric, PassageID: passageID, FigureID: figureID,
	}, nil
}
