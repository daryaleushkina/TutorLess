package service

import (
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// Счёт другой версии — промах; счёт старее лежащего (промах, прочитавший базу раньше) его не заменяет.
func TestApprovedCacheKeepsNewestVersion(t *testing.T) {
	t.Parallel()
	var c approvedCache
	if _, ok := c.get(api.ExamGre, 1); ok {
		t.Fatal("an empty cache hits")
	}
	newer := []db.CountApprovedQuestionsRow{{TopicID: "newer"}}
	c.put(api.ExamGre, 2, newer)
	c.put(api.ExamGre, 1, []db.CountApprovedQuestionsRow{{TopicID: "older"}})
	if rows, ok := c.get(api.ExamGre, 2); !ok || rows[0].TopicID != "newer" {
		t.Fatalf("an older count replaced a newer one: %v %v", rows, ok)
	}
	if _, ok := c.get(api.ExamGre, 3); ok {
		t.Fatal("another content version hits")
	}
	if _, ok := c.get(api.ExamToefl, 2); ok {
		t.Fatal("another exam hits")
	}
	c.put(api.ExamGre, 3, nil)
	if _, ok := c.get(api.ExamGre, 3); !ok {
		t.Fatal("a newer count does not replace an older one")
	}
}

// Клиенту — только его типы; текст и рисунок — только если он их умеет.
func TestApprovedRowsFollowCapabilities(t *testing.T) {
	t.Parallel()
	rows := []db.CountApprovedQuestionsRow{
		{QuestionType: "text_completion", TopicID: "plain"},
		{QuestionType: "multiple_choice", TopicID: "passage", HasPassage: true},
		{QuestionType: "multiple_choice", TopicID: "figure", HasFigure: true},
		{QuestionType: "numeric_entry", TopicID: "unknown type"},
	}
	caps := trainingCapabilities{Types: []api.QuestionType{api.QuestionTypeTextCompletion, api.QuestionTypeMultipleChoice}}
	for _, c := range []struct {
		passage, figure bool
		want            string
	}{{false, false, "plain"}, {true, false, "plain passage"}, {false, true, "plain figure"}, {true, true, "plain passage figure"}} {
		caps.Passage, caps.Figure = c.passage, c.figure
		got := ""
		for _, r := range caps.approvedRows(rows) {
			if got != "" {
				got += " "
			}
			got += r.TopicID
		}
		if got != c.want {
			t.Fatalf("passage %v figure %v: %q, want %q", c.passage, c.figure, got, c.want)
		}
	}
}
