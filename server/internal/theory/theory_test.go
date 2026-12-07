package theory

import (
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"testing"
)

// Sample (testdata/theory.json) — две свои маленькие статьи (не из контента) для тем набора разработки: Verbal с
// таблицей и Quant со схемой, формулами и двумя мини-проверками. Их же берут интеграционные тесты и стенд e2e.
func fixture(t *testing.T) []byte {
	t.Helper()
	return slices.Clone(Sample)
}

func TestParse(t *testing.T) {
	t.Parallel()
	f, err := Parse(fixture(t))
	if err != nil {
		t.Fatal(err)
	}
	if len(f.Articles) != 2 || f.Articles[0].Topic != "contrast-signals" || f.Articles[1].Topic != "geometry" {
		t.Fatalf("fixture: %+v", f.Articles)
	}
	blocks := f.Articles[1].Sections[0].Blocks
	if len(blocks) != 8 || blocks[3].Kind != KindDiagram || blocks[7].Question == nil || blocks[7].Question.NumericAnswer.Number != "45" {
		t.Fatalf("geometry blocks: %+v", blocks)
	}
}

// edit — фикстура с правкой: m(путь) — объект по пути из ключей и номеров, как в JSON.
func edit(t *testing.T, change func(m func(path ...any) map[string]any)) []byte {
	t.Helper()
	var root map[string]any
	if err := json.Unmarshal(fixture(t), &root); err != nil {
		t.Fatal(err)
	}
	m := func(path ...any) map[string]any {
		var cur any = root
		for _, p := range path {
			switch k := p.(type) {
			case string:
				cur = cur.(map[string]any)[k]
			case int:
				cur = cur.([]any)[k]
			}
		}
		obj, ok := cur.(map[string]any)
		if !ok {
			t.Fatalf("path %v is not an object", path)
		}
		return obj
	}
	change(m)
	data, err := json.Marshal(root)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// Пути к частям фикстуры: статья контраста — 0, геометрии — 1; у каждой один раздел.
func section(a int) []any { return []any{"articles", a, "sections", 0} }

func block(a, b int) []any { return append(section(a), "blocks", b) }

func blocks(m func(path ...any) map[string]any, a int) []any {
	return m(section(a)...)["blocks"].([]any)
}

func setBlocks(m func(path ...any) map[string]any, a int, list []any) {
	m(section(a)...)["blocks"] = list
}

func without(list []any, kind string) []any {
	var out []any
	for _, b := range list {
		if b.(map[string]any)["kind"] != kind {
			out = append(out, b)
		}
	}
	return out
}

func check(a, b int) []any { return append(block(a, b), "question") }

// Каждая поломка — отказ всего файла с понятной причиной: правила те же, что у check_theory.py в репозитории
// контента, плюс пределы договора.
func TestParseRejects(t *testing.T) {
	t.Parallel()
	type mutation = func(m func(path ...any) map[string]any)
	cases := []struct {
		name   string
		change mutation
		want   string
	}{
		{"unknown field", func(m func(...any) map[string]any) { m("articles", 0)["title"] = "x" }, `unknown field "title"`},
		{"check with a topic", func(m func(...any) map[string]any) { m(check(0, 6)...)["topic"] = "geometry" }, `unknown field "topic"`},
		{"no articles", func(m func(...any) map[string]any) { m()["articles"] = []any{} }, "no articles"},
		{"duplicate topic", func(m func(...any) map[string]any) { m("articles", 1)["topic"] = "contrast-signals" }, "duplicate article for topic contrast-signals"},
		{"empty topic", func(m func(...any) map[string]any) { m("articles", 0)["topic"] = "" }, "topic must be"},
		{"zero minutes", func(m func(...any) map[string]any) { m("articles", 0)["minutes"] = 0 }, "minutes must be 1..8"},
		{"nine minutes", func(m func(...any) map[string]any) { m("articles", 0)["minutes"] = 9 }, "minutes must be 1..8"},
		{"no sections", func(m func(...any) map[string]any) { m("articles", 0)["sections"] = []any{} }, "1..3 sections"},
		{"four sections", func(m func(...any) map[string]any) {
			s := m(section(0)...)
			list := []any{}
			for _, id := range []string{"one", "two", "three", "four"} {
				c := maps.Clone(s)
				c["id"] = id
				list = append(list, c)
			}
			m("articles", 0)["sections"] = list
		}, "1..3 sections"},
		{"duplicate section", func(m func(...any) map[string]any) {
			a := m("articles", 0)
			a["sections"] = append(a["sections"].([]any), a["sections"].([]any)[0])
		}, "duplicate section flip-the-clue"},
		{"section id with capitals", func(m func(...any) map[string]any) { m(section(0)...)["id"] = "Flip" }, "slug"},
		{"one-letter section id", func(m func(...any) map[string]any) { m(section(0)...)["id"] = "f" }, "slug"},
		{"empty russian title", func(m func(...any) map[string]any) { m(append(section(0), "title")...)["ru"] = "  " }, "title ru must be"},
		{"no text block", func(m func(...any) map[string]any) { setBlocks(m, 0, without(blocks(m, 0), "text")) }, "needs a text block"},
		{"no steps", func(m func(...any) map[string]any) { setBlocks(m, 0, without(blocks(m, 0), "steps")) }, "needs a steps block"},
		{"no traps", func(m func(...any) map[string]any) { setBlocks(m, 0, without(blocks(m, 0), "traps")) }, "needs a traps block"},
		{"one example", func(m func(...any) map[string]any) {
			list := blocks(m, 0)
			setBlocks(m, 0, append(list[:4:4], list[5:]...))
		}, "needs 2 examples"},
		{"no check", func(m func(...any) map[string]any) { setBlocks(m, 0, without(blocks(m, 0), "check")) }, "1..2 checks"},
		// Мини-проверки закрывают раздел (FORMAT.md, «Раздел»; TheorySection.blocks в договоре): клиент рисует блоки
		// по порядку, и проверка посреди раздела спрашивала бы о том, что ещё не объяснено.
		{"example after a check", func(m func(...any) map[string]any) {
			list := blocks(m, 0)
			list[5], list[6] = list[6], list[5]
		}, "block 7 (example): checks go at the end of a section"},
		{"example between checks", func(m func(...any) map[string]any) {
			list := blocks(m, 1)
			list[5], list[6] = list[6], list[5]
		}, "block 7 (example): checks go at the end of a section"},
		{"text after the checks", func(m func(...any) map[string]any) {
			list := blocks(m, 0)
			setBlocks(m, 0, append(list, list[0]))
		}, "block 8 (text): checks go at the end of a section"},
		{"three checks", func(m func(...any) map[string]any) {
			list := blocks(m, 1)
			extra := map[string]any{"kind": "check", "question": map[string]any{}}
			raw, _ := json.Marshal(list[7])
			_ = json.Unmarshal(raw, &extra)
			extra["question"].(map[string]any)["id"] = "7e000000-0000-4000-8000-000000000009"
			setBlocks(m, 1, append(list, extra))
		}, "1..2 checks"},
		{"one step", func(m func(...any) map[string]any) {
			b := m(block(0, 1)...)
			b["items"] = b["items"].([]any)[:1]
		}, "needs 2..6 items"},
		{"seven steps", func(m func(...any) map[string]any) {
			b := m(block(0, 1)...)
			item := b["items"].([]any)[0]
			b["items"] = []any{item, item, item, item, item, item, item}
		}, "needs 2..6 items"},
		{"six traps", func(m func(...any) map[string]any) {
			b := m(block(0, 2)...)
			item := b["items"].([]any)[0]
			b["items"] = []any{item, item, item, item, item, item}
		}, "needs 2..5 items"},
		{"unknown kind", func(m func(...any) map[string]any) { m(block(0, 0)...)["kind"] = "quote" }, `unknown block kind "quote"`},
		{"field of another kind", func(m func(...any) map[string]any) {
			m(block(0, 0)...)["items"] = []any{map[string]any{"ru": "а", "en": "a"}}
		}, "field items does not belong to a text block"},
		{"short table row", func(m func(...any) map[string]any) {
			b := m(block(0, 3)...)
			rows := b["rows"].([]any)
			rows[1] = rows[1].([]any)[:1]
		}, "row 2 has 1 cells, the head has 2"},
		{"table without head", func(m func(...any) map[string]any) { delete(m(block(0, 3)...), "head") }, "1..6 columns"},
		{"text block without text", func(m func(...any) map[string]any) { delete(m(block(0, 0)...), "text") }, "text is required"},
		{"example without solution", func(m func(...any) map[string]any) { delete(m(block(0, 4)...), "solution") }, "solution is required"},
		{"check without question", func(m func(...any) map[string]any) { delete(m(block(0, 6)...), "question") }, "question is required"},
		{"seven columns", func(m func(...any) map[string]any) {
			b := m(block(0, 3)...)
			h := b["head"].([]any)[0]
			b["head"] = []any{h, h, h, h, h, h, h}
		}, "1..6 columns"},
		{"table without rows", func(m func(...any) map[string]any) { delete(m(block(0, 3)...), "rows") }, "1..20 rows"},
		{"empty head cell", func(m func(...any) map[string]any) { m(append(block(0, 3), "head", 0)...)["en"] = "" }, "head 1 en must be"},
		{"empty table cell", func(m func(...any) map[string]any) {
			m(block(0, 3)...)["rows"].([]any)[0].([]any)[1].(map[string]any)["ru"] = ""
		}, "row 1 cell 2 ru must be"},
		{"41 blocks", func(m func(...any) map[string]any) {
			list := blocks(m, 0)
			for len(list) < 41 {
				list = append(list, list[0])
			}
			setBlocks(m, 0, list)
		}, "at most 40 blocks"},
		{"21 table rows", func(m func(...any) map[string]any) {
			b := m(block(0, 3)...)
			row := b["rows"].([]any)[0]
			list := []any{}
			for range 21 {
				list = append(list, row)
			}
			b["rows"] = list
		}, "1..20 rows"},
		{"text over 4000", func(m func(...any) map[string]any) {
			m(append(block(0, 0), "text")...)["ru"] = strings.Repeat("а", 4001)
		}, "text ru must be 1..4000 characters"},
		{"example prompt over 4000", func(m func(...any) map[string]any) {
			m(block(0, 4)...)["prompt"] = strings.Repeat("a", 4001)
		}, "prompt must be 1..4000 characters"},
		{"check with a figure", func(m func(...any) map[string]any) {
			m(append(check(1, 6), "body")...)["figure"] = map[string]any{
				"id": "f", "kind": "bar", "title": "T", "xLabel": "", "yLabel": "", "unit": "", "categories": []any{"a"},
				"series": []any{map[string]any{"id": "s", "label": "S", "values": []any{1}}}, "description": "D",
			}
		}, "no passage or figure"},
		{"empty example", func(m func(...any) map[string]any) { m(block(0, 4)...)["prompt"] = " " }, "prompt must be"},
		{"broken formula in a prompt", func(m func(...any) map[string]any) { m(block(1, 4)...)["prompt"] = `Find \(\frac{1}{\).` }, "prompt: invalid formula"},
		{"stray formula end", func(m func(...any) map[string]any) { m(append(block(1, 0), "text")...)["en"] = `x\) is odd` }, "text en: invalid formula"},
		{"broken formula in a step", func(m func(...any) map[string]any) {
			m(append(block(1, 1), "items", 1)...)["ru"] = `Вычтите из \(180`
		}, "item 2 ru: invalid formula"},
		{"broken formula in a caption", func(m func(...any) map[string]any) { m(append(block(1, 3), "caption")...)["ru"] = `\(x^\)` }, "caption ru: invalid formula"},
		{"formula in alt", func(m func(...any) map[string]any) { m(append(block(1, 3), "alt")...)["en"] = `angle \(x\)` }, "alt en: invalid formula: formulas are not drawn here"},
		{"diagram without alt", func(m func(...any) map[string]any) { delete(m(block(1, 3)...), "alt") }, "alt is required"},
		{"bad svg", func(m func(...any) map[string]any) { m(block(1, 3)...)["svg"] = `<svg viewBox="0 0 10 10" style="x"/>` }, "attribute style on <svg> is not allowed"},
		{"check without id", func(m func(...any) map[string]any) { delete(m(check(0, 6)...), "id") }, "check without id"},
		{"check id repeats", func(m func(...any) map[string]any) { m(check(1, 6)...)["id"] = "7e000000-0000-4000-8000-000000000001" }, "repeats (first in contrast-signals)"},
		{"select in passage", func(m func(...any) map[string]any) { m(check(0, 6)...)["type"] = "select_in_passage" }, `type "select_in_passage" is not allowed`},
		{"check with a passage", func(m func(...any) map[string]any) {
			m(append(check(0, 6), "body")...)["passage"] = map[string]any{"id": "p", "paragraphs": []any{map[string]any{"sentences": []any{map[string]any{"id": "s1", "text": "A."}}}}}
		}, "no passage or figure"},
		{"four options in text completion", func(m func(...any) map[string]any) {
			g := m(append(check(0, 6), "body", "groups", 0)...)
			g["options"] = g["options"].([]any)[:4]
		}, "text completion needs"},
		{"key outside options", func(m func(...any) map[string]any) { m(check(0, 6)...)["answer"] = []any{"Z"} }, `answer "Z" is not a distinct option`},
		{"wrong option without why", func(m func(...any) map[string]any) {
			e := m(append(check(1, 6), "explanation")...)
			e["options"] = e["options"].([]any)[:2]
		}, "2 of 3 wrong options are explained"},
		{"broken formula in a check", func(m func(...any) map[string]any) {
			m(append(check(1, 6), "body")...)["quantityB"] = `\(65^\)`
		}, "invalid formula"},
		{"numeric check without a key", func(m func(...any) map[string]any) { delete(m(check(1, 7)...), "numericAnswer") }, "numeric entry needs a numeric key only"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			_, err := Parse(edit(t, c.change))
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("got %v, want an error with %q", err, c.want)
			}
		})
	}

	if _, err := Parse(append(fixture(t), []byte(` {}`)...)); err == nil || !strings.Contains(err.Error(), "trailing data") {
		t.Fatalf("trailing data: %v", err)
	}
	if _, err := Parse([]byte(`[]`)); err == nil {
		t.Fatal("an array instead of the file object was accepted")
	}
}

// Мини-проверка в разделе темы: Quant-вопрос в Verbal клиент показал бы не тем экраном.
func TestFitsTopic(t *testing.T) {
	t.Parallel()
	f, err := Parse(fixture(t))
	if err != nil {
		t.Fatal(err)
	}
	tc := *f.Articles[0].Sections[0].Blocks[6].Question
	qc := *f.Articles[1].Sections[0].Blocks[6].Question
	if !FitsTopic(tc, "gre", "verbal") || FitsTopic(tc, "gre", "quant") || FitsTopic(tc, "toefl", "verbal") {
		t.Fatal("text completion fits only GRE Verbal")
	}
	if !FitsTopic(qc, "gre", "quant") || FitsTopic(qc, "gre", "verbal") {
		t.Fatal("quantitative comparison fits only GRE Quant")
	}
	qc.Type = "multiple_choice"
	if !FitsTopic(qc, "gre", "verbal") || !FitsTopic(qc, "gre", "quant") {
		t.Fatal("multiple choice fits both GRE sections (Reading with a passage in the prompt)")
	}
}
