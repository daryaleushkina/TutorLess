package training

import (
	"errors"
	"math"
	"strings"
	"testing"
)

func TestNewQuestionValidationRejectsInconsistentShapes(t *testing.T) {
	t.Parallel()
	passage := func() *Passage {
		return &Passage{ID: "p", Paragraphs: []Paragraph{{Sentences: []Sentence{{ID: "s1", Text: "First."}}}}}
	}
	figure := func() *Figure {
		return &Figure{ID: "f", Kind: "bar", Title: "Data", Description: "One value.", Categories: []string{"A"}, Series: []Series{{ID: "v", Label: "Value", Values: []float64{1}}}}
	}
	multi := func() Question {
		return question(MultipleChoiceMulti, "Select two.", 2, []string{"A", "C"}, opts("A", "B", "C"))
	}
	numeric := func() Question {
		return Question{Type: NumericEntry, Body: Body{Prompt: "Enter a number.", Groups: []Group{}, NumericEntry: &NumericSpec{Format: "number", UnitBefore: "$", UnitAfter: "per hour"}}, NumericAnswer: &NumericResponse{Number: "22.5"}, Explanation: Explanation{Solution: Text{Ru: "Разбор.", En: "Solution."}}}
	}
	sentence := func() Question {
		return Question{Type: SelectInPassage, Body: Body{Prompt: "Select a sentence.", Passage: passage()}, Answer: []string{"s1"}, Explanation: Explanation{Solution: Text{Ru: "Разбор.", En: "Solution."}}}
	}
	// Отрывок и рисунок проверяются у задания с вариантами: его ключ от материала не зависит, так что отказ даёт
	// только ValidatePassage или ValidateFigure (их же набор зовёт для общих материалов).
	reading := func() Question {
		q := multi()
		q.Body.Passage = passage()
		return q
	}
	chart := func() Question {
		q := multi()
		q.Body.Figure = figure()
		return q
	}
	decimal := func() Question {
		return Question{Type: NumericEntry, Body: Body{Prompt: "Enter a number.", Groups: []Group{}, NumericEntry: &NumericSpec{Format: "number"}}, NumericAnswer: &NumericResponse{Number: "1.25"}, Explanation: Explanation{Solution: Text{Ru: "Разбор.", En: "Solution."}}}
	}
	// Десять вариантов — предел, и все десять могут быть верными.
	allTen := func() Question {
		ids := []string{"A", "B", "C", "D", "E", "F", "G", "H", "I", "J"}
		return question(MultipleChoiceMulti, "Select all.", 0, ids, opts(ids...))
	}
	cases := []struct {
		name   string
		make   func() Question
		mutate func(*Question)
	}{
		{"multi missing group", multi, func(q *Question) { q.Body.Groups = nil }},
		{"multi one option", multi, func(q *Question) { q.Body.Groups[0].Options = q.Body.Groups[0].Options[:1] }},
		{"multi negative select count", multi, func(q *Question) { q.Body.SelectCount = -1 }},
		{"multi too many required choices", multi, func(q *Question) { q.Body.SelectCount = 4 }},
		{"multi empty key", multi, func(q *Question) { q.Answer = nil }},
		{"multi key below select count", multi, func(q *Question) { q.Answer = []string{"A"} }},
		{"multi numeric key", multi, func(q *Question) { q.NumericAnswer = &NumericResponse{Number: "1"} }},
		{"reading multi needs three options", multi, func(q *Question) {
			q.Body.Passage = passage()
			q.Body.Groups[0].Options = append(q.Body.Groups[0].Options, Option{ID: "D", Text: "Fourth"})
		}},
		{"multi eleven options", allTen, func(q *Question) {
			q.Body.Groups[0].Options = append(q.Body.Groups[0].Options, Option{ID: "K", Text: "word K"})
			q.Explanation.Options = whyNot(q.Answer, q.Body.Groups...)
		}},
		{"passage without id", reading, func(q *Question) { q.Body.Passage.ID = "" }},
		{"passage without paragraphs", reading, func(q *Question) { q.Body.Passage.Paragraphs = nil }},
		{"passage paragraph without sentences", reading, func(q *Question) { q.Body.Passage.Paragraphs[0].Sentences = nil }},
		{"passage sentence id repeats", reading, func(q *Question) {
			p := &q.Body.Passage.Paragraphs[0]
			p.Sentences = append(p.Sentences, Sentence{ID: "s1", Text: "Again."})
		}},
		{"passage empty sentence", reading, func(q *Question) { q.Body.Passage.Paragraphs[0].Sentences[0].Text = "" }},
		{"figure without id", chart, func(q *Question) { q.Body.Figure.ID = "" }},
		{"figure unknown kind", chart, func(q *Question) { q.Body.Figure.Kind = "pie" }},
		{"figure without description", chart, func(q *Question) { q.Body.Figure.Description = "" }},
		{"figure series without values", chart, func(q *Question) { q.Body.Figure.Series[0].Values = nil }},
		{"figure series repeats", chart, func(q *Question) { q.Body.Figure.Series = append(q.Body.Figure.Series, q.Body.Figure.Series[0]) }},
		{"figure infinite value", chart, func(q *Question) { q.Body.Figure.Series[0].Values[0] = math.Inf(1) }},
		{"figure empty category", chart, func(q *Question) { q.Body.Figure.Categories[0] = "" }},
		{"figure long axis label", chart, func(q *Question) { q.Body.Figure.XLabel = strings.Repeat("x", 201) }},
		{"figure without categories", chart, func(q *Question) { q.Body.Figure.Categories, q.Body.Figure.Series[0].Values = nil, nil }},
		{"multi both materials", multi, func(q *Question) { q.Body.Passage = passage(); q.Body.Figure = figure() }},
		{"numeric without field", decimal, func(q *Question) { q.Body.NumericEntry = nil }},
		{"numeric unknown format", decimal, func(q *Question) { q.Body.NumericEntry.Format = "unknown" }},
		{"numeric too many places", decimal, func(q *Question) { p := 13; q.Body.NumericEntry.DecimalPlaces = &p }},
		{"numeric without key", decimal, func(q *Question) { q.NumericAnswer = nil }},
		{"numeric key not a number", decimal, func(q *Question) { q.NumericAnswer.Number = "NaN" }},
		{"numeric option key", decimal, func(q *Question) { q.Answer = []string{"A"} }},
		{"numeric passage", decimal, func(q *Question) { q.Body.Passage = passage() }},
		{"numeric option group", decimal, func(q *Question) {
			q.Body.Groups = []Group{opts("A", "B")}
			q.Explanation.Options = whyNot(nil, q.Body.Groups...)
		}},
		{"unit on fraction", numeric, func(q *Question) {
			q.Body.NumericEntry.Format = "fraction"
			q.NumericAnswer = &NumericResponse{Numerator: "1", Denominator: "2"}
		}},
		{"unit after on fraction", numeric, func(q *Question) {
			q.Body.NumericEntry = &NumericSpec{Format: "fraction", UnitAfter: "%"}
			q.NumericAnswer = &NumericResponse{Numerator: "1", Denominator: "2"}
		}},
		{"unit too long", numeric, func(q *Question) { q.Body.NumericEntry.UnitAfter = "square centimeters" }},
		{"unit padded", numeric, func(q *Question) { q.Body.NumericEntry.UnitBefore = "$ " }},
		{"unit line break", numeric, func(q *Question) { q.Body.NumericEntry.UnitAfter = "per\nhour" }},
		{"unit control character", numeric, func(q *Question) { q.Body.NumericEntry.UnitBefore = "\u200e$" }},
		{"sentence missing passage", sentence, func(q *Question) { q.Body.Passage = nil }},
		{"sentence option group", sentence, func(q *Question) { q.Body.Groups = []Group{opts("A", "B")} }},
		{"sentence select count", sentence, func(q *Question) { q.Body.SelectCount = 1 }},
		{"sentence unknown key", sentence, func(q *Question) { q.Answer = []string{"other"} }},
		{"sentence multiple keys", sentence, func(q *Question) { q.Answer = []string{"s1", "s1"} }},
		{"sentence figure", sentence, func(q *Question) { q.Body.Passage = nil; q.Body.Figure = figure() }},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			q := c.make()
			if err := Validate(q); err != nil {
				t.Fatalf("valid fixture rejected: %v", err)
			}
			c.mutate(&q)
			if err := Validate(q); !errors.Is(err, ErrInvalid) {
				t.Fatalf("inconsistent question: %v, want ErrInvalid", err)
			}
		})
	}
}

// Испорченный ключ — ошибка контента сервера (ErrInvalid), а не неверный ввод человека; в общих случаях ключи
// годные, а обратное (неверный ввод — только ErrBadAnswer) держит checkAnswerCases.
func TestNumericKeyErrorIsDistinctFromResponseError(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name        string
		format      NumericFormat
		answer, key NumericResponse
	}{
		{"number", FormatNumber, NumericResponse{Number: "3.5"}, NumericResponse{Number: "NaN"}},
		{"fraction", FormatFraction, NumericResponse{Numerator: "1", Denominator: "2"}, NumericResponse{Numerator: "1", Denominator: "0"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			q := Question{Type: NumericEntry, Body: Body{NumericEntry: &NumericSpec{Format: c.format}}, NumericAnswer: &c.key}
			correct, err := CheckResponse(q, Response{Numeric: &c.answer})
			if correct || !errors.Is(err, ErrInvalid) || errors.Is(err, ErrBadAnswer) {
				t.Fatalf("invalid server key: %v, %v", correct, err)
			}
		})
	}
}

// Предел подписи оси — как в договоре (DataFigure.xLabel, yLabel ≤ 200): ровно предел проходит, на знак больше — нет.
func TestFigureLabelLimit(t *testing.T) {
	t.Parallel()
	f := Figure{ID: "f", Kind: FigureBar, Title: "Data", Description: "One value.", Categories: []string{"A"}, Series: []Series{{ID: "v", Label: "Value", Values: []float64{1}}}}
	for _, set := range []func(*Figure, string){func(f *Figure, s string) { f.XLabel = s }, func(f *Figure, s string) { f.YLabel = s }} {
		at := f
		set(&at, strings.Repeat("я", maxFigureLabel))
		if err := ValidateFigure(at); err != nil {
			t.Fatalf("label of exactly %d characters: %v", maxFigureLabel, err)
		}
		set(&at, strings.Repeat("я", maxFigureLabel+1))
		if err := ValidateFigure(at); err == nil {
			t.Fatalf("label of %d characters accepted", maxFigureLabel+1)
		}
	}
}
