package wordlearn

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"slices"
	"testing"
)

// Набор общий с клиентами: клиент без сети показывает вердикт сам и должен прийти к тому же, что сервер.
type answerConformance struct {
	Normalize []struct {
		Name   string `json:"name"`
		Input  string `json:"input"`
		Output string `json:"output"`
	} `json:"normalize"`
	Checks []struct {
		Name      string  `json:"name"`
		Step      Step    `json:"step"`
		Value     string  `json:"value"`
		Verdict   Verdict `json:"verdict"`
		BadAnswer bool    `json:"badAnswer"`
	} `json:"checks"`
}

func readConformance(t *testing.T) answerConformance {
	t.Helper()
	raw, err := os.ReadFile("../../../api/conformance/word-answers.json")
	if err != nil {
		t.Fatal(err)
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	var c answerConformance
	if err := d.Decode(&c); err != nil {
		t.Fatal(err)
	}
	if len(c.Normalize) == 0 || len(c.Checks) == 0 {
		t.Fatal("empty conformance file")
	}
	return c
}

func TestAnswerConformance(t *testing.T) {
	t.Parallel()
	c := readConformance(t)
	for _, n := range c.Normalize {
		if got := Normalize(n.Input); got != n.Output {
			t.Errorf("normalize %s: %q, want %q", n.Name, got, n.Output)
		}
	}
	for _, ch := range c.Checks {
		got, err := Check(ch.Step, ch.Value)
		switch {
		case ch.BadAnswer && !errors.Is(err, ErrBadAnswer):
			t.Errorf("%s: %v %v, want ErrBadAnswer", ch.Name, got, err)
		case !ch.BadAnswer && (err != nil || got != ch.Verdict):
			t.Errorf("%s: %v %v, want %v", ch.Name, got, err, ch.Verdict)
		}
	}
}

func TestDistance(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		a, b string
		want int
	}{
		{"", "", 0},
		{"", "abc", 3},
		{"abc", "", 3},
		{"laconic", "laconic", 0},
		{"laconic", "lacnoic", 1},
		{"laconic", "laconc", 1},
		{"laconic", "laconicc", 1},
		{"laconic", "laxonic", 1},
		{"ca", "abc", 3},
		{"ubiquitous", "ubiquittus", 1},
		{"ubiquitous", "ubikuitus", 2},
		{"ёж", "еж", 1},
	} {
		if got := distance([]rune(c.a), []rune(c.b)); got != c.want {
			t.Errorf("distance(%q, %q) = %d, want %d", c.a, c.b, got, c.want)
		}
	}
}

func TestCheckRejectsMalformedSteps(t *testing.T) {
	t.Parallel()
	long := make([]byte, MaxAnswerRunes+1)
	for i := range long {
		long[i] = 'a'
	}
	for name, c := range map[string]struct {
		step  Step
		value string
	}{
		"choice without key":     {Step{Kind: ChooseDefinition, Options: []string{"a", "b", "c", "d"}}, "a"},
		"phrase key out of tile": {Step{Kind: AssemblePhrase, Tiles: []string{"a", "b"}, TileOrder: []int{0, 2}}, "a b"},
		"unknown kind":           {Step{Kind: "hum", Accepted: []string{"a"}}, "a"},
		"speak takes no answer":  {Step{Kind: Speak, Prompt: "a", Accepted: []string{"a"}}, "a"},
		"too long":               {Step{Kind: WriteMeaning, Accepted: []string{"a"}}, string(long)},
		"invalid UTF-8":          {Step{Kind: WriteMeaning, Accepted: []string{"a"}}, "\xff"},
	} {
		if _, err := Check(c.step, c.value); !errors.Is(err, ErrBadAnswer) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestVariants(t *testing.T) {
	t.Parallel()
	for in, want := range map[string][]string{
		" смягчать (боль),  ослаблять; Смягчать ,, (пояснение)": {"смягчать", "ослаблять", "(пояснение)"},
		// Внешнее ревью 07.12.2026, круг 4: запятая внутри пояснения не рвёт вариант.
		"смягчать (боль, страдание), облегчать": {"смягчать", "облегчать"},
	} {
		if got := Variants(in); !slices.Equal(got, want) {
			t.Errorf("Variants(%q) = %q, want %q", in, got, want)
		}
	}
}
