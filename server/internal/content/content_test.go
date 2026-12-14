package content

import "testing"

func TestImportStatus(t *testing.T) {
	t.Parallel()
	for _, s := range []string{"draft", "approved"} {
		if got, err := ParseImport(s); err != nil || string(got) != s {
			t.Errorf("%s: %q, %v", s, got, err)
		}
	}
	for _, s := range []string{"retired", "", "Draft", "live"} {
		if _, err := ParseImport(s); err == nil {
			t.Errorf("%q accepted", s)
		}
	}
}
