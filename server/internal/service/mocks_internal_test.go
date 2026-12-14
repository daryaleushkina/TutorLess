package service

import (
	"reflect"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/mock"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// Ключ ответа из строки вида заполняет каждое поле ListMockAnswerKeys: новое поле лёгкого запроса, забытое здесь,
// оставило бы правила попытки, отданной клиенту, без него.
func TestAnswerKeyOfItemFillsEveryField(t *testing.T) {
	t.Parallel()
	now := time.Now()
	passage, figure, sentence, elapsed, correct := "p1", "f1", "s1", 1200, true
	item := db.ListMockAnswersRow{
		Part: mock.Verbal1, Position: 3, QuestionID: uuid.New(), OptionIds: []string{"A"}, NumericAnswer: []byte(`{"number":"1"}`),
		SentenceID: &sentence, Flagged: true, AnsweredAt: &now, ElapsedMs: &elapsed, Correct: &correct,
		Question: db.Question{
			QuestionType: string(training.SelectInPassage), Body: []byte(`{}`), Answer: []string{"s1"},
			NumericAnswer: []byte(`{"number":"2"}`), PassageID: &passage, FigureID: &figure,
		},
		Passage: []byte(`{"id":"p1"}`),
	}
	key := reflect.ValueOf(answerKeyOfItem(item))
	for i := range key.NumField() {
		if key.Field(i).IsZero() {
			t.Errorf("answerKeyOfItem leaves %s empty", key.Type().Field(i).Name)
		}
	}
	// Текст отрывка в ключе — только у «выделить предложение», как в ListMockAnswerKeys.
	item.Question.QuestionType = string(training.MultipleChoice)
	if k := answerKeyOfItem(item); k.Passage != nil || !k.HasPassage {
		t.Fatalf("multiple choice key: passage %q, has passage %v", k.Passage, k.HasPassage)
	}
}
