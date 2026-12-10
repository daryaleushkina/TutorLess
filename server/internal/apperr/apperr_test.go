package apperr_test

import (
	"net/http"
	"os"
	"slices"
	"testing"

	"github.com/go-faster/yaml"

	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
)

// Коды сервера — ровно схема ErrorCode договора: код, которого нет в договоре, клиенты не узнают, а код договора,
// которого нет на сервере, — устаревшая запись.
func TestCodesMatchContract(t *testing.T) {
	raw, err := os.ReadFile("../../../api/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var spec struct {
		Components struct {
			Schemas struct {
				ErrorCode struct {
					Enum []apperr.Code `yaml:"enum"`
				} `yaml:"ErrorCode"`
			} `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(raw, &spec); err != nil {
		t.Fatal(err)
	}
	contract := slices.Sorted(slices.Values(spec.Components.Schemas.ErrorCode.Enum))
	if got := apperr.All(); !slices.Equal(got, contract) {
		t.Fatalf("apperr codes %v\ncontract ErrorCode %v", got, contract)
	}
}

func TestEveryCodeHasItsStatus(t *testing.T) {
	for _, c := range apperr.All() {
		if c != apperr.Internal && c.Status() == http.StatusInternalServerError {
			t.Errorf("%s falls back to 500", c)
		}
	}
	if got := apperr.Code("made_up").Status(); got != http.StatusInternalServerError {
		t.Errorf("unknown code status = %d, want 500", got)
	}
}
