package svgcheck

import (
	"encoding/json"
	"os"
	"slices"
	"testing"
)

// svgFixture — общие случаи сервера и трёх клиентов (api/conformance/svg.json): клиенты рисуют только то, что сервер
// пропускает при импорте, и каждое значение атрибута решают так же.
type svgFixture struct {
	Values    map[string]struct{ Valid, Invalid []string } `json:"values"`
	Documents []struct {
		Name   string `json:"name"`
		SVG    string `json:"svg"`
		Server bool   `json:"server"`
		Drawn  bool   `json:"drawn"`
		// Draws — что рисует клиент; сверяют клиенты, сервер проверяет только, что поле есть ровно у рисуемых.
		Draws *struct {
			Shapes int      `json:"shapes"`
			Labels []string `json:"labels"`
		} `json:"draws"`
	} `json:"documents"`
}

// svgGrammar — проверка сервера для каждого вида значения из файла случаев.
var svgGrammar = map[string]func(string) error{
	"number": anyNumber, "size": size, "points": points, "path": pathData, "transform": transform, "viewBox": viewBox,
}

func loadSVGFixture(t *testing.T) svgFixture {
	t.Helper()
	raw, err := os.ReadFile("../../../../api/conformance/svg.json")
	if err != nil {
		t.Fatal(err)
	}
	var f svgFixture
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Documents) == 0 {
		t.Fatal("empty svg fixture")
	}
	return f
}

func TestSVGConformanceValues(t *testing.T) {
	t.Parallel()
	f := loadSVGFixture(t)
	kinds := make([]string, 0, len(f.Values))
	for kind := range f.Values {
		kinds = append(kinds, kind)
	}
	slices.Sort(kinds)
	if want := []string{"number", "path", "points", "size", "transform", "viewBox"}; !slices.Equal(kinds, want) {
		t.Fatalf("kinds %v, want %v", kinds, want)
	}
	for kind, cases := range f.Values {
		check := svgGrammar[kind]
		if len(cases.Valid) == 0 || len(cases.Invalid) == 0 {
			t.Errorf("%s: needs valid and invalid cases", kind)
		}
		for _, v := range cases.Valid {
			if err := check(v); err != nil {
				t.Errorf("%s %q: want valid, got %v", kind, v, err)
			}
		}
		for _, v := range cases.Invalid {
			if check(v) == nil {
				t.Errorf("%s %q: want invalid", kind, v)
			}
		}
	}
}

func TestSVGConformanceDocuments(t *testing.T) {
	t.Parallel()
	for _, d := range loadSVGFixture(t).Documents {
		if err := Validate(d.SVG); (err == nil) != d.Server {
			t.Errorf("%s: server %v, got error %v", d.Name, d.Server, err)
		}
		// Схема, которую клиент не рисует, не может пройти импорт: иначе статья показала бы вместо схемы описание.
		if d.Server && !d.Drawn {
			t.Errorf("%s: accepted by the server but not drawn", d.Name)
		}
		// У рисуемой схемы клиенты сверяют, что от неё остаётся; без draws враждебный случай проверял бы только «рисуется».
		if d.Drawn != (d.Draws != nil) || (d.Draws != nil && (d.Draws.Shapes < 0 || d.Draws.Labels == nil)) {
			t.Errorf("%s: draws must be set exactly for drawn documents, with shapes and labels", d.Name)
		}
	}
}
