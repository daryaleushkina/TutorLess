package training

import (
	"slices"
	"testing"
)

func TestConstructorSections(t *testing.T) {
	t.Parallel()
	has := func(with ...Section) func(Section) bool {
		return func(s Section) bool { return slices.Contains(with, s) }
	}
	for _, c := range []struct {
		typ  Type
		has  func(Section) bool
		want []Section
	}{
		{MultipleChoice, has(), []Section{Quant}},
		{MultipleChoice, has(Quant), []Section{Quant}},
		{MultipleChoice, has(Verbal), []Section{Quant, Verbal}},
		{MultipleChoiceMulti, has(Verbal, Quant), []Section{Quant, Verbal}},
		{NumericEntry, has(Verbal), []Section{Quant}},
		{TextCompletion, has(Quant), []Section{Verbal}},
		{SelectInPassage, has(), []Section{Verbal}},
		{"unknown", has(Verbal, Quant), nil},
	} {
		if got := ConstructorSections(c.typ, c.has); !slices.Equal(got, c.want) {
			t.Errorf("ConstructorSections(%s) = %v, want %v", c.typ, got, c.want)
		}
	}
}

func TestCheckSelection(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		exam    string
		section Section
		types   []Type
		ok      bool
	}{
		{"gre", Verbal, []Type{TextCompletion, SentenceEquivalence, MultipleChoice}, true},
		{"gre", Quant, []Type{QuantitativeComparison, NumericEntry, MultipleChoiceMulti}, true},
		{"gre", Quant, []Type{TextCompletion}, false},
		{"gre", Verbal, []Type{NumericEntry}, false},
		{"toefl", Verbal, []Type{TextCompletion}, false},
		{"gre", Verbal, []Type{"unknown"}, false},
		{"gre", Verbal, nil, true},
	} {
		if err := CheckSelection(c.exam, c.section, c.types); (err == nil) != c.ok {
			t.Errorf("CheckSelection(%s, %s, %v) = %v, want ok %v", c.exam, c.section, c.types, err, c.ok)
		}
	}
}

func TestNormalizeTopics(t *testing.T) {
	t.Parallel()
	type topicID string
	if got := NormalizeTopics[topicID](nil); got != nil {
		t.Fatalf("nil → %v, want nil (all topics)", got)
	}
	if got := NormalizeTopics([]topicID{}); got == nil || len(got) != 0 {
		t.Fatalf("empty → %#v, want an empty list", got)
	}
	in := []topicID{"b", "a", "b", "c", "a"}
	if got := NormalizeTopics(in); !slices.Equal(got, []topicID{"b", "a", "c"}) {
		t.Fatalf("got %v", got)
	}
	if !slices.Equal(in, []topicID{"b", "a", "b", "c", "a"}) {
		t.Fatalf("the caller's list changed: %v", in)
	}
}
