package training

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
)

// Ожидания общие с клиентами; здесь только перевод моделей договора в аргументы правил Go.
type conformanceCases struct {
	Answers []struct {
		Name      string          `json:"name"`
		Question  api.Question    `json:"question"`
		Answer    api.GivenAnswer `json:"answer"`
		Correct   bool            `json:"correct"`
		BadAnswer bool            `json:"badAnswer"`
		// RuleOnly — пример только для правил: задания нет в сиде, через HTTP и e2e не идёт (devseed пропускает).
		RuleOnly bool `json:"ruleOnly"`
	} `json:"answers"`
	Summaries []struct {
		Name            string              `json:"name"`
		StartedAtMillis int64               `json:"startedAtMillis"`
		Session         api.TrainingSession `json:"session"`
		Finish          api.TrainingFinish  `json:"finish"`
		Expected        api.TrainingSummary `json:"expected"`
	} `json:"summaries"`
	Pace []struct {
		Name             string      `json:"name"`
		Section          api.Section `json:"section"`
		Count            int         `json:"count"`
		PaceSeconds      int         `json:"paceSeconds"`
		TimeLimitSeconds int         `json:"timeLimitSeconds"`
	} `json:"pace"`
	// Эти правила есть только на клиентах; Go сохраняет строгий разбор оболочки файла, не проверяя их.
	Toggles       json.RawMessage `json:"toggles"`
	MissingGroups json.RawMessage `json:"missingGroups"`
	Clocks        json.RawMessage `json:"clocks"`
	Minutes       json.RawMessage `json:"minutes"`
	Repeats       json.RawMessage `json:"repeats"`
}

// loadConformance читает файл общих случаев; поле, которого Go не знает, — ошибка, а не молча пропущенный случай.
func loadConformance(t *testing.T, name string) conformanceCases {
	t.Helper()
	raw, err := os.ReadFile("../../../api/conformance/" + name)
	if err != nil {
		t.Fatal(err)
	}
	var cases conformanceCases
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&cases); err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	if len(cases.Answers) == 0 {
		t.Fatalf("%s: no answer cases", name)
	}
	return cases
}

// checkAnswerCases — один цикл для файлов training-rules.json и question-types.json: ответ проходит договор
// (GivenAnswer), задание — правила, и CheckResponse говорит «верно», «неверно» или ErrBadAnswer — ошибку ввода
// человека, а не повреждённого задания (ErrInvalid).
func checkAnswerCases(t *testing.T, cases conformanceCases) {
	t.Helper()
	for _, c := range cases.Answers {
		t.Run(c.Name, func(t *testing.T) {
			q := conformanceQuestion(t, c.Question)
			if err := c.Answer.Validate(); err != nil {
				t.Fatalf("GivenAnswer: %v", err)
			}
			got, err := CheckResponse(q, conformanceResponse(c.Answer))
			if c.BadAnswer && (!errors.Is(err, ErrBadAnswer) || errors.Is(err, ErrInvalid)) {
				t.Errorf("CheckResponse error = %v, want ErrBadAnswer and not ErrInvalid", err)
			}
			if !c.BadAnswer && err != nil {
				t.Fatalf("CheckResponse: %v", err)
			}
			if got != c.Correct {
				t.Errorf("CheckResponse correct = %v, want %v", got, c.Correct)
			}
		})
	}
}

func TestTrainingRulesConformance(t *testing.T) {
	cases := loadConformance(t, "training-rules.json")
	if len(cases.Summaries) == 0 || len(cases.Pace) == 0 {
		t.Fatal("conformance file must contain answers, summaries and pace")
	}
	t.Run("answers", func(t *testing.T) { checkAnswerCases(t, cases) })
	t.Run("summaries", func(t *testing.T) {
		for _, c := range cases.Summaries {
			t.Run(c.Name, func(t *testing.T) {
				// ogen проверяет всю цепочку TrainingSession → TrainingItem → GivenAnswer.
				if err := c.Session.Validate(); err != nil {
					t.Fatalf("TrainingSession: %v", err)
				}
				if err := c.Expected.Validate(); err != nil {
					t.Fatalf("TrainingSummary: %v", err)
				}
				results := make([]Result, 0, len(c.Session.Items))
				for _, item := range c.Session.Items {
					q := conformanceQuestion(t, item.Question)
					answer, _ := item.Answer.Get()
					correct, err := CheckResponse(q, conformanceResponse(answer))
					if err != nil {
						t.Fatalf("position %d: %v", item.Position, err)
					}
					results = append(results, Result{
						Position: item.Position, TopicID: string(item.Question.TopicId),
						Title:    Text{Ru: item.Question.TopicTitle.Ru, En: item.Question.TopicTitle.En},
						Answered: conformanceResponse(answer).Answered(), DontKnow: answer.DontKnow, Correct: correct,
					})
				}
				got := Summarize(results, TimedOut(Mode(c.Session.Mode), c.Finish.TimedOut))
				want := Summary{Correct: c.Expected.Correct, Total: c.Expected.Total, Unanswered: c.Expected.Unanswered}
				for _, topic := range c.Expected.Review {
					want.Review = append(want.Review, TopicToReview{
						TopicID: string(topic.TopicId), Title: Text{Ru: topic.Title.Ru, En: topic.Title.En},
						Mistakes: topic.Mistakes, Positions: topic.Positions,
					})
				}
				if !reflect.DeepEqual(got, want) {
					t.Errorf("Summarize = %+v\nwant %+v", got, want)
				}
				var limit *int
				if value, ok := c.Session.TimeLimitSeconds.Get(); ok {
					limit = &value
				}
				if got := DurationSeconds(c.Session.StartedAt, c.Finish.FinishedAt, limit); got != c.Expected.DurationSeconds {
					t.Errorf("DurationSeconds = %d, want %d", got, c.Expected.DurationSeconds)
				}
			})
		}
	})
	t.Run("pace", func(t *testing.T) {
		for _, c := range cases.Pace {
			t.Run(c.Name, func(t *testing.T) {
				if err := c.Section.Validate(); err != nil {
					t.Fatal(err)
				}
				if got := PaceSeconds(Section(c.Section)); got != c.PaceSeconds {
					t.Errorf("PaceSeconds = %d, want %d", got, c.PaceSeconds)
				}
				if got := TimeLimitSeconds(Section(c.Section), c.Count); got != c.TimeLimitSeconds {
					t.Errorf("TimeLimitSeconds = %d, want %d", got, c.TimeLimitSeconds)
				}
			})
		}
	})
}

func conformanceQuestion(t *testing.T, q api.Question) Question {
	t.Helper()
	if err := q.Validate(); err != nil {
		t.Fatalf("Question contract: %v", err)
	}

	out := Question{Type: Type(q.QuestionType), Answer: q.Answer}
	raw, err := q.MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &out.Body); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}

	if err := Validate(out); err != nil {
		t.Fatalf("Question rules: %v", err)
	}
	return out
}

func conformanceResponse(a api.GivenAnswer) Response {
	out := Response{OptionIDs: a.OptionIds, DontKnow: a.DontKnow, SentenceID: a.SentenceId.Or("")}
	if n, ok := a.NumericAnswer.Get(); ok {
		out.Numeric = &NumericResponse{Number: n.Number.Or(""), Numerator: n.Numerator.Or(""), Denominator: n.Denominator.Or("")}
	}
	return out
}

func TestNewQuestionTypesConformance(t *testing.T) {
	checkAnswerCases(t, loadConformance(t, "question-types.json"))
}
