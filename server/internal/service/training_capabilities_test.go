package service

import (
	"encoding/json"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/go-faster/yaml"

	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// Правило договора (api/openapi.yaml, параметр TrainingCapabilities): операция, в ответе которой есть QuestionType,
// принимает X-Training-Capabilities — иначе сервер не знает, какие значения клиент разберёт, и новый тип ломает
// ответ установленным приложениям. Как сервер сужает сами значения, проверяют HTTP-тесты (internal/app).
func TestQuestionTypeResponsesTakeCapabilities(t *testing.T) {
	raw, err := os.ReadFile("../../../api/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var spec struct {
		Paths      map[string]map[string]any `yaml:"paths"`
		Components struct {
			Schemas map[string]any `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(raw, &spec); err != nil {
		t.Fatal(err)
	}
	const (
		schemaRef = "#/components/schemas/"
		typeRef   = schemaRef + "QuestionType"
		capsRef   = "#/components/parameters/TrainingCapabilities"
	)
	// mentions — есть ли QuestionType в узле схемы, со ссылками на другие схемы; seen обрывает циклы.
	var mentions func(node any, seen map[string]bool) bool
	mentions = func(node any, seen map[string]bool) bool {
		switch v := node.(type) {
		case map[string]any:
			if ref, ok := v["$ref"].(string); ok {
				if ref == typeRef {
					return true
				}
				name, local := strings.CutPrefix(ref, schemaRef)
				if !local || seen[name] {
					return false
				}
				seen[name] = true
				return mentions(spec.Components.Schemas[name], seen)
			}
			for _, child := range v {
				if mentions(child, seen) {
					return true
				}
			}
		case []any:
			return slices.ContainsFunc(v, func(child any) bool { return mentions(child, seen) })
		}
		return false
	}
	checked := 0
	for path, item := range spec.Paths {
		for method, raw := range item {
			op, ok := raw.(map[string]any)
			if !ok || op["operationId"] == nil {
				continue
			}
			responses, _ := op["responses"].(map[string]any)
			carries := false
			for code, response := range responses {
				if strings.HasPrefix(code, "2") && mentions(response, map[string]bool{}) {
					carries = true
				}
			}
			if !carries {
				continue
			}
			checked++
			params, _ := op["parameters"].([]any)
			if !slices.ContainsFunc(params, func(p any) bool { m, _ := p.(map[string]any); return m["$ref"] == capsRef }) {
				t.Errorf("%s %s (%v): QuestionType in the response without X-Training-Capabilities", method, path, op["operationId"])
			}
		}
	}
	// Защита самой проверки: без найденных операций (переименование схемы) тест прошёл бы впустую.
	if checked < 10 {
		t.Fatalf("only %d operations return QuestionType — the walk lost the schema", checked)
	}
}

// Профили нативных приложений (api/native-question-types.json) — подмножество QuestionType договора: tools/dev/
// native-contract.py вписывает их в перечисление клиента как есть, и опечатка ушла бы и в перечисление, и в
// X-Training-Capabilities, а сервер ответил бы 400 на каждый запрос тренировок.
func TestNativeQuestionTypesAreContractTypes(t *testing.T) {
	raw, err := os.ReadFile("../../../api/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var spec struct {
		Components struct {
			Schemas struct {
				QuestionType struct {
					Enum []string `yaml:"enum"`
				} `yaml:"QuestionType"`
			} `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(raw, &spec); err != nil {
		t.Fatal(err)
	}
	native, err := os.ReadFile("../../../api/native-question-types.json")
	if err != nil {
		t.Fatal(err)
	}
	var profiles map[string][]string
	if err := json.Unmarshal(native, &profiles); err != nil {
		t.Fatal(err)
	}
	contract := spec.Components.Schemas.QuestionType.Enum
	if len(contract) == 0 || len(profiles) == 0 {
		t.Fatalf("empty contract enum %v or profiles %v", contract, profiles)
	}
	for platform, types := range profiles {
		seen := map[string]bool{}
		for _, typ := range types {
			if !slices.Contains(contract, typ) || seen[typ] {
				t.Errorf("%s: %q is not a contract QuestionType or repeats", platform, typ)
			}
			seen[typ] = true
		}
		// Без заголовка сервер отдаёт четыре прежних типа: профиль, где их нет, получил бы незнакомые значения.
		for legacy := range training.LegacyTypes() {
			if !seen[string(legacy)] {
				t.Errorf("%s: legacy type %s is missing", platform, legacy)
			}
		}
	}
}

// Ответ-число в базе — доменный тип, не тип договора: строки, записанные прежним кодеком договора, читаются, а
// поле, которого нет в нынешней схеме (запись более новой версии или убранное из договора), не делает строку
// нечитаемой — иначе тренировка и пробник с вводом числа отвечали бы 500.
func TestStoredNumericIsDomainJSON(t *testing.T) {
	t.Parallel()
	for _, n := range []training.NumericResponse{{Number: "-2,5"}, {Numerator: "3", Denominator: "4"}} {
		raw, err := encodeStoredNumeric(n)
		if err != nil {
			t.Fatal(err)
		}
		got, err := decodeStoredNumeric(raw)
		if err != nil || got != n {
			t.Fatalf("round trip %+v: %s → %+v, %v", n, raw, got, err)
		}
	}
	for raw, want := range map[string]training.NumericResponse{
		`{"number":"1.5"}`:                    {Number: "1.5"},
		`{"numerator":"1","denominator":"3"}`: {Numerator: "1", Denominator: "3"},
		`{"number":"7","unit":"cm"}`:          {Number: "7"},
	} {
		got, err := decodeStoredNumeric([]byte(raw))
		if err != nil || got != want {
			t.Errorf("decode %s = %+v, %v; want %+v", raw, got, err, want)
		}
	}
	if _, err := decodeStoredNumeric([]byte(`"7"`)); err == nil {
		t.Error("a bare string decoded as a numeric answer")
	}
}

// «Ответил ли» по сохранённой позиции — правило домена (Response.Answered) для любой формы ответа: итог тренировки и
// итог пробника не держат своих копий условия по столбцам.
func TestStoredResponseAnswered(t *testing.T) {
	t.Parallel()
	sentence := "s2"
	for _, c := range []struct {
		name     string
		options  []string
		numeric  []byte
		sentence *string
		want     bool
	}{
		{"nothing", []string{}, nil, nil, false},
		{"options", []string{"b"}, nil, nil, true},
		{"number", []string{}, []byte(`{"number":"12"}`), nil, true},
		{"fraction", nil, []byte(`{"numerator":"1","denominator":"2"}`), nil, true},
		{"sentence", []string{}, nil, &sentence, true},
	} {
		r, err := storedResponse(c.options, c.numeric, c.sentence)
		if err != nil || r.Answered() != c.want {
			t.Errorf("%s: answered = %v, %v; want %v", c.name, r.Answered(), err, c.want)
		}
	}
	if _, err := storedResponse(nil, []byte(`[`), nil); err == nil {
		t.Error("a broken stored number was read as an answer")
	}
}
