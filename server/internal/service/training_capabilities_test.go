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
		for _, legacy := range training.LegacyTypes {
			if !seen[string(legacy)] {
				t.Errorf("%s: legacy type %s is missing", platform, legacy)
			}
		}
	}
}
