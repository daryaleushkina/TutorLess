package service

import "testing"

// Слова эссе — как у счётчика на экране (apps/web/src/mock/rules.test.ts, те же примеры).
func TestCountWords(t *testing.T) {
	cases := map[string]int{
		"": 0, "  ": 0, "One two": 2, "It’s well-known: 42 cities!": 4, "don't — stop": 2, "Улицы и площади": 3,
		"a\nb\tc": 3, "I think - no, I know": 5, "'quoted' word": 2, "- ’ '": 0,
	}
	for text, want := range cases {
		if got := countWords(text); got != want {
			t.Errorf("countWords(%q) = %d, want %d", text, got, want)
		}
	}
}
