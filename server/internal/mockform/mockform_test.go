package mockform_test

import (
	"encoding/json"
	"maps"
	"os"
	"strings"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/mockform"
)

func devForm(t *testing.T) map[string]any {
	t.Helper()
	raw, err := os.ReadFile("../devseed/mock-form.json")
	if err != nil {
		t.Fatal(err)
	}
	var f map[string]any
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	return f
}

func encode(t *testing.T, f map[string]any) []byte {
	t.Helper()
	raw, err := json.Marshal(f)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func layout(f map[string]any) map[string]any { return f["mock"].(map[string]any) }

func ids(f map[string]any, measure, stage string) []any {
	return layout(f)[measure].(map[string]any)[stage].([]any)
}

func TestDevFormParses(t *testing.T) {
	f, err := mockform.Parse(encode(t, devForm(t)))
	if err != nil {
		t.Fatal(err)
	}
	if f.Layout.Form != "dev-practice-1" || len(f.Set.Questions) != 114 || len(f.Layout.Verbal.S1) != 12 || len(f.Layout.Quant.Hard) != 15 {
		t.Fatalf("unexpected form: %s, %d questions", f.Layout.Form, len(f.Set.Questions))
	}
}

func TestParseRejects(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(f map[string]any)
		want   string
	}{
		{"no mock block", func(f map[string]any) { delete(f, "mock") }, "no mock block"},
		{"unknown field in the block", func(f map[string]any) { layout(f)["extra"] = 1 }, "unknown field"},
		{"unknown exam", func(f map[string]any) { layout(f)["exam"] = "toefl" }, "only gre"},
		{"bad form id", func(f map[string]any) { layout(f)["form"] = "Form 1" }, "mock.form"},
		{"empty title", func(f map[string]any) { layout(f)["title"] = "" }, "mock.title"},
		{"empty essay claim", func(f map[string]any) { layout(f)["essay"].(map[string]any)["claim"] = " " }, "mock.essay: essay topic: claim"},
		{"essay instructions not ETS", func(f map[string]any) { layout(f)["essay"].(map[string]any)["instructions"] = "Discuss it." }, "mock.essay: essay topic: instructions"},
		{"short first section", func(f map[string]any) {
			v := layout(f)["verbal"].(map[string]any)
			v["s1"] = v["s1"].([]any)[:11]
		}, "mock.verbal.s1: 11 questions, want 12"},
		{"question twice", func(f map[string]any) {
			v := layout(f)["quant"].(map[string]any)
			hard := v["hard"].([]any)
			hard[0] = ids(f, "quant", "easy")[0]
		}, "is already in mock.quant.easy"},
		{"unknown question", func(f map[string]any) {
			ids(f, "verbal", "easy")[0] = "00000000-0000-4000-8000-000000000000"
		}, "is not in the file"},
		{"verbal question in quant", func(f map[string]any) {
			q, v := ids(f, "quant", "s1"), ids(f, "verbal", "s1")
			q[0], v[0] = v[0], q[0]
		}, "is in another section"},
		{"passage questions apart", func(f map[string]any) {
			// Вопросы текста — позиции 5–7 первой секции Verbal; один уезжает в конец, текст разорван.
			v := ids(f, "verbal", "s1")
			v[6], v[11] = v[11], v[6]
		}, "are not together"},
		{"question left out", func(f map[string]any) {
			qs := f["questions"].([]any)
			extra := maps.Clone(qs[0].(map[string]any))
			extra["id"] = "d3f10000-0000-4000-8000-999999999999"
			f["questions"] = append(qs, extra)
		}, "is not placed in the form"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := devForm(t)
			c.mutate(f)
			_, err := mockform.Parse(encode(t, f))
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("err = %v, want it to mention %q", err, c.want)
			}
		})
	}
}
