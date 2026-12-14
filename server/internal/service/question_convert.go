package service

import (
	"encoding/json"
	"fmt"

	"github.com/google/uuid"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// questionKey — то, чем проверяется ответ: тип, условие, ключ и (у «выделить предложение») текст отрывка.
func questionKey(id uuid.UUID, questionType string, body []byte, answer []string, numeric, passage []byte) (training.Question, error) {
	q := training.Question{Type: training.Type(questionType), Answer: answer}
	if err := json.Unmarshal(body, &q.Body); err != nil {
		return training.Question{}, fmt.Errorf("decode question %s body: %w", id, err)
	}
	if len(numeric) > 0 {
		n, err := decodeStoredNumeric(numeric)
		if err != nil {
			return training.Question{}, err
		}
		q.NumericAnswer = &n
	}
	if len(passage) > 0 {
		if err := json.Unmarshal(passage, &q.Body.Passage); err != nil {
			return training.Question{}, fmt.Errorf("decode passage: %w", err)
		}
	}
	if err := training.ValidateNumericKey(q); err != nil {
		return training.Question{}, fmt.Errorf("question %s: %w", id, err)
	}
	return q, nil
}

// answerKeyOf — задание для проверки ответа: без рисунка и разбора, которые проверка не читает.
func answerKeyOf(r db.ListAnswerKeysRow) (training.Question, error) {
	return questionKey(r.QuestionID, r.QuestionType, r.Body, r.Answer, r.QuestionNumericAnswer, r.Passage)
}

// questionOf — задание в виде правил training, целиком (показ сессии и итога): хранимая строка questions, текст и
// рисунок. Тренировка и пробник читают строку sqlc.embed(q) — переходника между строками запросов нет, и новый
// столбец задания доходит до обоих сам.
func questionOf(sq db.Question, passage, figure []byte) (training.Question, error) {
	q, err := questionKey(sq.ID, sq.QuestionType, sq.Body, sq.Answer, sq.NumericAnswer, passage)
	if err != nil {
		return training.Question{}, err
	}
	if len(figure) > 0 {
		if err := json.Unmarshal(figure, &q.Body.Figure); err != nil {
			return training.Question{}, fmt.Errorf("decode figure: %w", err)
		}
	}
	if err := json.Unmarshal(sq.Explanation, &q.Explanation); err != nil {
		return training.Question{}, fmt.Errorf("decode question %s explanation: %w", sq.ID, err)
	}
	return q, nil
}

// metaOf — подпись задания: тема, раздел, сложность; theoryMinutes — статья теории темы (0 — нет или не нужна).
func metaOf(q db.Question, t db.Topic, theoryMinutes int) questionMeta {
	return questionMeta{
		ID: q.ID, Section: t.Section, TopicID: t.ID, TopicTitle: training.Text{Ru: t.TitleRu, En: t.TitleEn},
		Difficulty: q.Difficulty, TheoryMinutes: theoryMinutes,
	}
}

// questionMeta — то, что задание берёт не из своего содержимого: id, тему, сложность и минуты чтения одобренной
// статьи теории темы (0 — статьи нет). У задания тренировки это строка базы, у мини-проверки теории — статья
// (service/theory.go).
type questionMeta struct {
	ID            uuid.UUID
	Section       training.Section
	TopicID       string
	TopicTitle    training.Text
	Difficulty    training.Difficulty
	TheoryMinutes int
}

// optMinutes — theoryMinutes в договоре: только у темы со статьёй.
func optMinutes(minutes int) api.OptInt {
	if minutes <= 0 {
		return api.OptInt{}
	}
	return api.NewOptInt(minutes)
}

// apiQuestion — задание в виде договора. Одно преобразование на задания тренировки и мини-проверки теории: клиент
// показывает и проверяет их одним экраном.
func apiQuestion(m questionMeta, q training.Question) api.Question {
	groups := make([]api.OptionGroup, 0, len(q.Body.Groups))
	for _, g := range q.Body.Groups {
		opts := make([]api.QuestionOption, 0, len(g.Options))
		for _, o := range g.Options {
			opts = append(opts, api.QuestionOption{ID: o.ID, Text: o.Text})
		}
		groups = append(groups, api.OptionGroup{Options: opts})
	}
	why := make([]api.OptionExplanation, 0, len(q.Explanation.Options))
	for _, o := range q.Explanation.Options {
		why = append(why, api.OptionExplanation{OptionId: o.OptionID, Text: api.LocalizedText{Ru: o.Text.Ru, En: o.Text.En}})
	}
	out := api.Question{
		ID: m.ID, QuestionType: api.QuestionType(q.Type), Section: api.Section(m.Section), TopicId: api.TopicId(m.TopicID),
		TopicTitle: api.LocalizedText{Ru: m.TopicTitle.Ru, En: m.TopicTitle.En}, Difficulty: api.Difficulty(m.Difficulty),
		Prompt: q.Body.Prompt, Groups: groups, SelectCount: q.Body.SelectCount, Answer: q.Answer,
		Explanation: api.Explanation{Solution: api.LocalizedText{Ru: q.Explanation.Solution.Ru, En: q.Explanation.Solution.En}, Options: why},
		HasTheory:   api.NewOptBool(m.TheoryMinutes > 0), TheoryMinutes: optMinutes(m.TheoryMinutes),
	}
	if q.NumericAnswer != nil {
		out.NumericAnswer = api.NewOptNumericAnswer(apiNumeric(*q.NumericAnswer))
	}
	if q.Body.NumericEntry != nil {
		n := api.NumericEntry{Format: api.NumericEntryFormat(q.Body.NumericEntry.Format)}
		if p := q.Body.NumericEntry.DecimalPlaces; p != nil {
			n.DecimalPlaces = api.NewOptInt(*p)
		}
		if u := q.Body.NumericEntry.UnitBefore; u != "" {
			n.UnitBefore = api.NewOptString(u)
		}
		if u := q.Body.NumericEntry.UnitAfter; u != "" {
			n.UnitAfter = api.NewOptString(u)
		}
		out.NumericEntry = api.NewOptNumericEntry(n)
	}
	if q.Body.Passage != nil {
		p := api.Passage{ID: q.Body.Passage.ID, Paragraphs: []api.PassageParagraph{}}
		for _, paragraph := range q.Body.Passage.Paragraphs {
			par := api.PassageParagraph{Sentences: []api.PassageSentence{}}
			for _, sentence := range paragraph.Sentences {
				par.Sentences = append(par.Sentences, api.PassageSentence{ID: sentence.ID, Text: sentence.Text})
			}
			p.Paragraphs = append(p.Paragraphs, par)
		}
		out.Passage = api.NewOptPassage(p)
	}
	if q.Body.Figure != nil {
		f := q.Body.Figure
		fig := api.DataFigure{ID: f.ID, Kind: api.DataFigureKind(f.Kind), Title: f.Title, XLabel: f.XLabel, YLabel: f.YLabel, Unit: f.Unit, Categories: f.Categories, Description: f.Description, Series: []api.DataSeries{}}
		for _, series := range f.Series {
			fig.Series = append(fig.Series, api.DataSeries{ID: series.ID, Label: series.Label, Values: series.Values})
		}
		out.Figure = api.NewOptDataFigure(fig)
	}

	if q.Body.Condition != "" {
		out.Condition = api.NewOptString(q.Body.Condition)
	}
	if q.Body.QuantityA != "" {
		out.QuantityA = api.NewOptString(q.Body.QuantityA)
	}
	if q.Body.QuantityB != "" {
		out.QuantityB = api.NewOptString(q.Body.QuantityB)
	}
	return out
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
