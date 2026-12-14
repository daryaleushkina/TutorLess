package devseed

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"

	"github.com/google/uuid"

	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// checkedBy — всё, от чего зависит проверка ответа (training.CheckResponse) и выдача задания по разделу и типу: тип,
// раздел, ключ, формат и округление числа, id вариантов по группам и id предложений текста. Тексты условия и разбора
// и единицы у поля числа в фикстуре проще (без формул), на проверку они не влияют.
type checkedBy struct {
	Type          training.Type
	Section       string
	Answer        []string
	NumericAnswer *training.NumericResponse
	NumericFormat training.NumericFormat
	DecimalPlaces *int
	SelectCount   int
	Options       [][]string
	Sentences     []string
}

func checkedPart(typ training.Type, section string, answer []string, numeric *training.NumericResponse, b training.Body) checkedBy {
	out := checkedBy{Type: typ, Section: section, Answer: answer, NumericAnswer: numeric, SelectCount: b.SelectCount}
	if b.NumericEntry != nil {
		out.NumericFormat, out.DecimalPlaces = b.NumericEntry.Format, b.NumericEntry.DecimalPlaces
	}
	for _, g := range b.Groups {
		ids := []string{}
		for _, o := range g.Options {
			ids = append(ids, o.ID)
		}
		out.Options = append(out.Options, ids)
	}
	if b.Passage != nil {
		for _, p := range b.Passage.Paragraphs {
			for _, s := range p.Sentences {
				out.Sentences = append(out.Sentences, s.ID)
			}
		}
	}
	return out
}

// Задания api/conformance/question-types.json — задания набора разработки с теми же id: HTTP-тест новых типов
// (app.TestNewQuestionAnswersHTTP) и сквозные тесты отвечают по фикстуре на задания сида. Разойдись ключ или вариант —
// правила клиентов проверялись бы на одном задании, а сервер проверял бы другое. Сверка всех заданий фикстуры — здесь,
// без базы: HTTP-тест гоняет только случаи проводки, а не каждое задание. Исключение — случаи ruleOnly: примеры
// только для правил клиентов (округление half-up против half-even, записи числа), их задания в сид не входят — лишнее
// задание поменяло бы счётчики конструктора и снимки e2e; через HTTP и e2e они не идут.
func TestQuestionTypesFixtureMatchesSeed(t *testing.T) {
	raw, err := os.ReadFile("../../../api/conformance/question-types.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Answers []struct {
			Question json.RawMessage `json:"question"`
			RuleOnly bool            `json:"ruleOnly"`
		} `json:"answers"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	s, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	sections := map[string]training.Section{}
	for _, tp := range s.Topics {
		sections[tp.ID] = tp.Section
	}
	passages := map[string]training.Passage{}
	for _, p := range s.Passages {
		passages[p.ID] = p
	}
	seed := map[uuid.UUID]checkedBy{}
	for _, q := range s.Questions {
		b := q.Body
		if q.PassageID != "" {
			p := passages[q.PassageID]
			b.Passage = &p
		}
		seed[q.ID] = checkedPart(q.Type, string(sections[q.Topic]), q.Answer, q.NumericAnswer, b)
	}

	seen := map[uuid.UUID]bool{}
	for _, a := range fixture.Answers {
		var q struct {
			ID            uuid.UUID                 `json:"id"`
			Type          training.Type             `json:"questionType"`
			Section       string                    `json:"section"`
			Answer        []string                  `json:"answer"`
			NumericAnswer *training.NumericResponse `json:"numericAnswer"`
		}
		var body training.Body
		if err := json.Unmarshal(a.Question, &q); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(a.Question, &body); err != nil {
			t.Fatal(err)
		}
		if a.RuleOnly {
			// Задание примера только для правил не должно совпасть по id с заданием сида — иначе ruleOnly прятал бы
			// расхождение с сидом.
			if _, inSeed := seed[q.ID]; inSeed {
				t.Errorf("%s: a ruleOnly example uses a dev seed question id", q.ID)
			}
			continue
		}
		if seen[q.ID] {
			continue
		}
		seen[q.ID] = true
		want, ok := seed[q.ID]
		if !ok {
			t.Errorf("%s: the fixture question is not in the dev seed", q.ID)
			continue
		}
		if got := checkedPart(q.Type, q.Section, q.Answer, q.NumericAnswer, body); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: the fixture is checked differently from the dev seed\nfixture %+v\nseed    %+v", q.ID, got, want)
		}
	}
	if len(seen) == 0 {
		t.Fatal("no questions in the fixture")
	}
}
