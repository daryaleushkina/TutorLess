package truncate

import (
	"strings"
	"testing"
)

func TestRunes(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name, s string
		n       int
		want    string
	}{
		{"short", "abc", 5, "abc"},
		{"exact", "abc", 3, "abc"},
		{"empty", "", 3, ""},
		{"zero", "abc", 0, ""},
		{"ascii", "abcdef", 4, "abcd"},
		// Символ кириллицы — два байта: обрезка по байтам разрезала бы «я».
		{"cyrillic", strings.Repeat("я", 200), 128, strings.Repeat("я", 128)},
		{"four bytes", "a😀b😀c", 3, "a😀b"},
		// Неверный байт — один символ; в обрезанной строке он заменяется на U+FFFD, в целой — остаётся как был.
		{"invalid cut", "a\xffbc", 3, "a�b"},
		{"invalid kept", "a\xffb", 3, "a\xffb"},
		{"invalid after the cut", "ab\xff", 2, "ab"},
		{"replacement char", "�ab", 2, "�a"},
	}
	for _, c := range cases {
		if got := Runes(c.s, c.n); got != c.want {
			t.Errorf("%s: Runes(%q, %d) = %q, want %q", c.name, c.s, c.n, got, c.want)
		}
	}
}

// Новая обрезка совпадает со старой string([]rune(s)[:n]) на любых байтах, включая неверный UTF-8.
func FuzzRunes(f *testing.F) {
	for _, s := range []string{"", "abc", "я😀\xff\xc3", "�\xe2\x82"} {
		f.Add(s, 2)
	}
	f.Fuzz(func(t *testing.T, s string, n int) {
		if n < 0 || n > 64 {
			return
		}
		want := s
		if r := []rune(s); len(r) > n {
			want = string(r[:n])
		}
		if got := Runes(s, n); got != want {
			t.Fatalf("Runes(%q, %d) = %q, want %q", s, n, got, want)
		}
	})
}
