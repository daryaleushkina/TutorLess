package training

import (
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"testing"
)

// Общие примеры формул (#23): сервер строит то же дерево, что клиенты, и отклоняет те же записи.
type mathFixture struct {
	Formulas []struct {
		Name   string          `json:"name"`
		Source string          `json:"source"`
		Tree   json.RawMessage `json:"tree"`
	} `json:"formulas"`
	InvalidFormulas []struct {
		Name   string `json:"name"`
		Source string `json:"source"`
	} `json:"invalidFormulas"`
	Texts []struct {
		Name     string        `json:"name"`
		Text     string        `json:"text"`
		Segments []MathSegment `json:"segments"`
	} `json:"texts"`
	InvalidTexts []struct {
		Name string `json:"name"`
		Text string `json:"text"`
	} `json:"invalidTexts"`
}

func loadMathFixture(t *testing.T) mathFixture {
	t.Helper()
	raw, err := os.ReadFile("../../../api/conformance/math.json")
	if err != nil {
		t.Fatal(err)
	}
	var f mathFixture
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Formulas) == 0 || len(f.InvalidFormulas) == 0 || len(f.Texts) == 0 || len(f.InvalidTexts) == 0 {
		t.Fatal("empty math fixture")
	}
	return f
}

func TestMathConformance(t *testing.T) {
	t.Parallel()
	f := loadMathFixture(t)
	for _, c := range f.Formulas {
		got, err := ParseMath(c.Source)
		if err != nil {
			t.Errorf("%s: %v", c.Name, err)
			continue
		}
		var want, have any
		raw, _ := json.Marshal(got)
		if err := json.Unmarshal(c.Tree, &want); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(raw, &have); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(want, have) {
			t.Errorf("%s: tree %s, want %s", c.Name, raw, c.Tree)
		}
	}
	for _, c := range f.InvalidFormulas {
		if _, err := ParseMath(c.Source); !errors.Is(err, ErrMath) {
			t.Errorf("%s: accepted %q", c.Name, c.Source)
		}
	}
	for _, c := range f.Texts {
		got, err := MathSegments(c.Text)
		if err != nil || !reflect.DeepEqual(got, c.Segments) {
			t.Errorf("%s: segments %+v, %v; want %+v", c.Name, got, err, c.Segments)
		}
	}
	for _, c := range f.InvalidTexts {
		if _, err := MathSegments(c.Text); !errors.Is(err, ErrMath) {
			t.Errorf("%s: accepted %q", c.Name, c.Text)
		}
	}
}

func TestMathRejectsInvalidUTF8(t *testing.T) {
	t.Parallel()
	if _, err := ParseMath("x\xff"); !errors.Is(err, ErrMath) {
		t.Fatalf("invalid UTF-8 accepted: %v", err)
	}
}

// Ошибка внутри аргумента команды доходит наверх, а не теряется: битая формула в числителе, показателе корня,
// под корнем или чертой — отказ, как и пустой аргумент и пустой модуль. Буквы π, θ, α, β пишутся и сами, без
// команды. В общей фикстуре формул таких записей нет, и эти ветки разбора были без теста.
func TestMathNestedArguments(t *testing.T) {
	t.Parallel()
	for _, source := range []string{
		`||`, `\frac{}{2}`, `\frac{\foo}{2}`, `\sqrt[\foo]{2}`, `\sqrt[3]{\foo}`, `\sqrt{\foo}`, `\overline{\foo}`,
	} {
		if _, err := ParseMath(source); !errors.Is(err, ErrMath) {
			t.Errorf("%s accepted: %v", source, err)
		}
	}
	got, err := ParseMath(`πr^2`)
	if err != nil || len(got.C) == 0 || got.C[0].K != "id" || got.C[0].T != "π" {
		t.Fatalf("Unicode letter: %+v, %v", got, err)
	}
}

// Задание с битой формулой в любом поле не проходит проверку: в базу оно не попадёт (#23).
func TestValidateRejectsBrokenFormulasInEveryField(t *testing.T) {
	t.Parallel()
	const broken = `Find \(\frac{x}\).`
	valid := func() Question {
		q := question(QuantitativeComparison, `Compare \(x^2\) with \(\frac{1}{2}\).`, 1, []string{"A"}, opts("A", "B", "C", "D"))
		q.Body.Condition = `\(0 < x < 1\)`
		q.Body.QuantityA = `\(x^2\)`
		q.Body.QuantityB = `\(\sqrt{x}\)`
		q.Body.Groups[0].Options[1].Text = `\(\frac{x}{2}\)`
		q.Explanation.Solution = Text{Ru: `При \(0 < x < 1\) верно \(x^2 < x\).`, En: `For \(0 < x < 1\), \(x^2 < x\).`}
		q.Explanation.Options[0].Text = Text{Ru: `Не \(x\).`, En: `Not \(x\).`}
		return q
	}
	if err := Validate(valid()); err != nil {
		t.Fatalf("valid formulas rejected: %v", err)
	}
	for name, mutate := range map[string]func(*Question){
		"prompt":             func(q *Question) { q.Body.Prompt = broken },
		"condition":          func(q *Question) { q.Body.Condition = broken },
		"quantity A":         func(q *Question) { q.Body.QuantityA = broken },
		"quantity B":         func(q *Question) { q.Body.QuantityB = broken },
		"option":             func(q *Question) { q.Body.Groups[0].Options[2].Text = broken },
		"solution ru":        func(q *Question) { q.Explanation.Solution.Ru = broken },
		"solution en":        func(q *Question) { q.Explanation.Solution.En = broken },
		"why not ru":         func(q *Question) { q.Explanation.Options[0].Text.Ru = broken },
		"why not en":         func(q *Question) { q.Explanation.Options[0].Text.En = broken },
		"unclosed in prompt": func(q *Question) { q.Body.Prompt = `If \(x > 1, then` },
	} {
		q := valid()
		mutate(&q)
		if err := Validate(q); !errors.Is(err, ErrInvalid) || !errors.Is(err, ErrMath) {
			t.Errorf("%s: %v, want ErrInvalid wrapping ErrMath", name, err)
		}
	}
}

// Где клиенты формулы не рисуют (подписи графика, единицы у поля, текст RC), запись \( … \) отклоняется: иначе
// человек увидел бы её сырой.
func TestValidateRejectsFormulasWhereTheyAreNotDrawn(t *testing.T) {
	t.Parallel()
	figure := func() *Figure {
		return &Figure{
			ID: "f", Kind: "bar", Title: "Sales", XLabel: "Day", YLabel: "Orders", Unit: "items", Description: "Orders per day.",
			Categories: []string{"Mon"}, Series: []Series{{ID: "s", Label: "Orders", Values: []float64{1}}},
		}
	}
	chart := func() Question {
		q := question(MultipleChoice, "Which day had the most orders?", 1, []string{"A"}, opts("A", "B", "C", "D", "E"))
		q.Body.Figure = figure()
		return q
	}
	number := func() Question {
		return Question{
			Type: NumericEntry, Body: Body{Prompt: "How long is it?", Groups: []Group{}, NumericEntry: &NumericSpec{Format: "number", UnitAfter: "cm"}},
			NumericAnswer: &NumericResponse{Number: "2"}, Explanation: Explanation{Solution: Text{Ru: "Разбор.", En: "Solution."}},
		}
	}
	reading := func() Question {
		return Question{
			Type: SelectInPassage, Body: Body{Prompt: "Select a sentence.", Passage: &Passage{ID: "p", Paragraphs: []Paragraph{{Sentences: []Sentence{{ID: "s1", Text: "First."}}}}}},
			Answer: []string{"s1"}, Explanation: Explanation{Solution: Text{Ru: "Разбор.", En: "Solution."}},
		}
	}
	const formula = `\(x^2\)`
	for name, c := range map[string]struct {
		make   func() Question
		mutate func(*Question)
	}{
		"figure title":       {chart, func(q *Question) { q.Body.Figure.Title = formula }},
		"figure x label":     {chart, func(q *Question) { q.Body.Figure.XLabel = formula }},
		"figure y label":     {chart, func(q *Question) { q.Body.Figure.YLabel = formula }},
		"figure unit":        {chart, func(q *Question) { q.Body.Figure.Unit = formula }},
		"figure description": {chart, func(q *Question) { q.Body.Figure.Description = formula }},
		"figure category":    {chart, func(q *Question) { q.Body.Figure.Categories[0] = formula }},
		"figure series":      {chart, func(q *Question) { q.Body.Figure.Series[0].Label = formula }},
		"unit after":         {number, func(q *Question) { q.Body.NumericEntry.UnitAfter = formula }},
		"unit before":        {number, func(q *Question) { q.Body.NumericEntry.UnitBefore = formula }},
		"passage sentence":   {reading, func(q *Question) { q.Body.Passage.Paragraphs[0].Sentences[0].Text = "It is " + formula + "." }},
	} {
		q := c.make()
		if err := Validate(q); err != nil {
			t.Fatalf("%s: valid fixture rejected: %v", name, err)
		}
		c.mutate(&q)
		if err := Validate(q); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v, want ErrInvalid", name, err)
		}
	}
}
