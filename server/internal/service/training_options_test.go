package service

import (
	"slices"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// Конструктор без базы: поддержанные клиентом типы — даже пустые; несколько вариантов — ещё и в Verbal, если там есть
// задания (вопросы к тексту); сложность темы из нескольких строк (с текстом и без) складывается.
func TestTrainingTypes(t *testing.T) {
	t.Parallel()
	row := func(sec training.Section, typ training.Type, topic string, difficulty training.Difficulty, n int, passage bool) db.CountApprovedQuestionsRow {
		return db.CountApprovedQuestionsRow{
			Section: sec, QuestionType: string(typ), TopicID: topic, TitleRu: topic + "-ru", TitleEn: topic + "-en",
			Difficulty: difficulty, HasPassage: passage, Available: n,
		}
	}
	rows := []db.CountApprovedQuestionsRow{
		row(training.Verbal, training.MultipleChoice, "rc", training.DifficultyMedium, 2, true),
		row(training.Verbal, training.TextCompletion, "vocab", training.DifficultyHard, 1, false),
		row(training.Quant, training.MultipleChoice, "algebra", training.DifficultyEasy, 3, false),
		row(training.Quant, training.MultipleChoice, "algebra", training.DifficultyEasy, 2, true),
		row(training.Quant, training.MultipleChoice, "algebra", training.DifficultyHard, 4, false),
	}
	supported := []api.QuestionType{
		api.QuestionType(training.MultipleChoice), api.QuestionType(training.TextCompletion), api.QuestionType(training.QuantitativeComparison),
	}
	types := trainingTypes(rows, "gre", supported)
	find := func(sec training.Section, typ training.Type) *api.TrainingType {
		for i := range types {
			if types[i].Section == api.Section(sec) && types[i].QuestionType == api.QuestionType(typ) {
				return &types[i]
			}
		}
		return nil
	}
	if len(types) != 4 {
		t.Fatalf("types = %+v, want MC in both sections, TC and empty QC", types)
	}
	if qc := find(training.Quant, training.QuantitativeComparison); qc == nil || len(qc.Topics) != 0 || qc.PaceSeconds != training.PaceSeconds(training.Quant) {
		t.Fatalf("an empty supported type is shown as «soon»: %+v", qc)
	}
	mcQuant := find(training.Quant, training.MultipleChoice)
	if mcQuant == nil || len(mcQuant.Topics) != 1 || mcQuant.Topics[0].Available != (api.DifficultyCounts{Easy: 5, Hard: 4}) {
		t.Fatalf("MC in Quant: %+v", mcQuant)
	}
	mcVerbal := find(training.Verbal, training.MultipleChoice)
	if mcVerbal == nil || len(mcVerbal.Topics) != 1 || mcVerbal.Topics[0].ID != "rc" || mcVerbal.Topics[0].Available.Medium != 2 {
		t.Fatalf("MC in Verbal: %+v", mcVerbal)
	}
	if first := slices.IndexFunc(types, func(x api.TrainingType) bool { return x.QuestionType == api.QuestionType(training.MultipleChoice) }); types[first].Section != api.Section(training.Quant) {
		t.Fatal("a type's own section must come first")
	}
	if find(training.Verbal, training.TextCompletion) == nil || find(training.Quant, training.NumericEntry) != nil {
		t.Fatalf("TC shown, unsupported NE hidden: %+v", types)
	}
	if got := trainingTypes(rows, "toefl", supported); len(got) != 0 {
		t.Fatalf("GRE types for TOEFL: %+v", got)
	}
}

func TestTimedPreset(t *testing.T) {
	t.Parallel()
	topic := []api.TrainingTopic{{ID: "t"}}
	types := []api.TrainingType{
		{Section: api.Section(training.Verbal), QuestionType: api.QuestionType(training.TextCompletion), Topics: topic},
		{Section: api.Section(training.Verbal), QuestionType: api.QuestionType(training.SentenceEquivalence), Topics: []api.TrainingTopic{}},
		{Section: api.Section(training.Verbal), QuestionType: api.QuestionType(training.MultipleChoice), Topics: topic},
		{Section: api.Section(training.Quant), QuestionType: api.QuestionType(training.NumericEntry), Topics: []api.TrainingTopic{}},
	}
	p, ok := timedPreset(types, "gre", api.Section(training.Verbal))
	want := []api.QuestionType{api.QuestionType(training.TextCompletion), api.QuestionType(training.MultipleChoice)}
	if !ok || p.Kind != presetTimed || !slices.Equal(p.Request.QuestionTypes, want) || p.Request.Count != training.TimedCount ||
		p.Request.Mode != api.TrainingModeCheck || p.Request.TopicIds == nil {
		t.Fatalf("verbal preset = %+v, %v", p, ok)
	}
	if _, ok := timedPreset(types, "gre", api.Section(training.Quant)); ok {
		t.Fatal("a preset for a section without questions")
	}
}
