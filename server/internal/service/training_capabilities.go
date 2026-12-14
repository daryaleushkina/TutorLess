package service

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

type trainingCapabilities struct {
	Types           []api.QuestionType
	Passage, Figure bool
}

func clientCapabilities(header api.OptString) (trainingCapabilities, error) {
	c := trainingCapabilities{}
	raw, present := header.Get()
	if !present {
		for t := range training.LegacyTypes() {
			c.Types = append(c.Types, api.QuestionType(t))
		}
		return c, nil
	}
	for token := range strings.SplitSeq(raw, ",") {
		token = strings.TrimSpace(token)
		switch token {
		case "passage":
			c.Passage = true
		case "figure":
			c.Figure = true
		default:
			if !training.Supported(training.Type(token)) {
				return c, apperr.Invalid("unknown training capability", nil)
			}
			if !slices.Contains(c.Types, api.QuestionType(token)) {
				c.Types = append(c.Types, api.QuestionType(token))
			}
		}
	}
	if len(c.Types) == 0 {
		return c, apperr.Invalid("training capabilities need at least one question type", nil)
	}
	return c, nil
}

// canonical — возможности одной строкой, не зависящей от порядка и повторов в заголовке (отпечаток Idempotency-Key).
func (c trainingCapabilities) canonical() string {
	out := c.strings()
	slices.Sort(out)
	if c.Passage {
		out = append(out, "+passage")
	}
	if c.Figure {
		out = append(out, "+figure")
	}
	return strings.Join(out, ",")
}

func (c trainingCapabilities) strings() []string {
	out := make([]string, 0, len(c.Types))
	for _, t := range c.Types {
		out = append(out, string(t))
	}
	return out
}

func (c trainingCapabilities) narrowed(types []api.QuestionType) trainingCapabilities {
	if types == nil {
		return c
	}
	out := c
	out.Types = []api.QuestionType{}
	for _, t := range c.Types {
		if slices.Contains(types, t) {
			out.Types = append(out.Types, t)
		}
	}
	return out
}

// sessionForm — то, по чему checkSession решает, покажет ли клиент позицию: тип задания, есть ли общий текст и рисунок.
type sessionForm struct {
	questionType    string
	passage, figure bool
}

func formsOfItems(rows []db.ListTrainingItemsRow) []sessionForm {
	forms := make([]sessionForm, len(rows))
	for i, r := range rows {
		forms[i] = sessionForm{questionType: r.Question.QuestionType, passage: len(r.Passage) > 0, figure: len(r.Figure) > 0}
	}
	return forms
}

func formsOfMockAnswers(rows []db.ListMockAnswersRow) []sessionForm {
	forms := make([]sessionForm, len(rows))
	for i, r := range rows {
		forms[i] = sessionForm{questionType: r.Question.QuestionType, passage: len(r.Passage) > 0, figure: len(r.Figure) > 0}
	}
	return forms
}

func formsOfKeys(rows []db.ListAnswerKeysRow) []sessionForm {
	forms := make([]sessionForm, len(rows))
	for i, r := range rows {
		forms[i] = sessionForm{questionType: r.QuestionType, passage: r.HasPassage, figure: r.HasFigure}
	}
	return forms
}

func (c trainingCapabilities) checkSession(tr db.Training, forms []sessionForm) error {
	for _, t := range tr.QuestionTypes {
		if !slices.Contains(c.Types, api.QuestionType(t)) {
			return unsupportedTraining()
		}
	}
	return c.checkForms(forms)
}

// checkForms — покажет ли клиент каждую позицию: тип, общий текст, рисунок. Одно правило у тренировки и пробника.
func (c trainingCapabilities) checkForms(forms []sessionForm) error {
	for _, f := range forms {
		if !slices.Contains(c.Types, api.QuestionType(f.questionType)) || (!c.Passage && f.passage) || (!c.Figure && f.figure) {
			return unsupportedTraining()
		}
	}
	return nil
}

func unsupportedTraining() error {
	return apperr.New(apperr.UnsupportedTraining, "client cannot display this training", nil)
}

func apiNumeric(a training.NumericResponse) api.NumericAnswer {
	out := api.NumericAnswer{}
	if a.Number != "" {
		out.Number = api.NewOptString(a.Number)
	}
	if a.Numerator != "" {
		out.Numerator = api.NewOptString(a.Numerator)
	}
	if a.Denominator != "" {
		out.Denominator = api.NewOptString(a.Denominator)
	}
	return out
}

func numericResponse(a api.NumericAnswer) training.NumericResponse {
	return training.NumericResponse{Number: a.Number.Or(""), Numerator: a.Numerator.Or(""), Denominator: a.Denominator.Or("")}
}

func responseOf(a api.GivenAnswer) training.Response {
	out := training.Response{OptionIDs: a.OptionIds, DontKnow: a.DontKnow, SentenceID: a.SentenceId.Or("")}
	if v, ok := a.NumericAnswer.Get(); ok {
		r := numericResponse(v)
		out.Numeric = &r
	}
	return out
}

// Ответ-число в базе (training_items.numeric_answer, mock_answers.numeric_answer, questions.numeric_answer) —
// доменный training.NumericResponse своими тегами JSON, а не тип договора: правка схемы OpenAPI не должна делать
// сохранённые ответы нечитаемыми. В api.NumericAnswer и обратно — только на краю, в обработчике.
func encodeStoredNumeric(n training.NumericResponse) ([]byte, error) {
	raw, err := json.Marshal(n)
	if err != nil {
		return nil, fmt.Errorf("encode numeric answer: %w", err)
	}
	return raw, nil
}

// storedResponse — сохранённый ответ позиции в виде training.Response. «Ответил ли» решает Response.Answered — одно
// правило у проверки ответа, итога тренировки и итога пробника, а не копии условия по столбцам.
func storedResponse(optionIDs []string, numeric []byte, sentenceID *string) (training.Response, error) {
	r := training.Response{OptionIDs: optionIDs}
	if sentenceID != nil {
		r.SentenceID = *sentenceID
	}
	if len(numeric) > 0 {
		n, err := decodeStoredNumeric(numeric)
		if err != nil {
			return training.Response{}, err
		}
		r.Numeric = &n
	}
	return r, nil
}

func decodeStoredNumeric(raw []byte) (training.NumericResponse, error) {
	var n training.NumericResponse
	if err := json.Unmarshal(raw, &n); err != nil {
		return training.NumericResponse{}, fmt.Errorf("decode numeric answer: %w", err)
	}
	return n, nil
}
