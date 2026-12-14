package strictjson

import (
	"encoding/json"
	"net/netip"
	"strings"
	"testing"
)

type source struct {
	URL  string `json:"url"`
	Name string `json:"name,omitempty"`
}

type base struct {
	Kind string `json:"kind"`
}

// selfParsed разбирает себя сам: его ключи strictjson не трогает.
type selfParsed struct{ raw string }

func (s *selfParsed) UnmarshalJSON(data []byte) error {
	s.raw = string(data)
	return nil
}

type doc struct {
	base
	ID      string             `json:"id"`
	Sources []source           `json:"sources"`
	ByLang  map[string]*source `json:"byLang"`
	Main    *source            `json:"main"`
	Body    json.RawMessage    `json:"body"`
	Any     any                `json:"any"`
	Own     selfParsed         `json:"own"`
	Addr    netip.Addr         `json:"addr"`
	Skipped string             `json:"-"`
	Plain   int
}

func TestDecodeAcceptsAStrictDocument(t *testing.T) {
	t.Parallel()
	d, err := Decode[doc]([]byte(`{"kind":"k","id":"a","sources":[{"url":"u"}],"byLang":{"ru":{"url":"r"}},"main":null,
		"body":{"Free":1},"any":{"X":2},"own":{"Whatever":3},"addr":"1.2.3.4","Plain":4}  `))
	if err != nil {
		t.Fatal(err)
	}
	if d.Kind != "k" || d.ID != "a" || d.Sources[0].URL != "u" || d.ByLang["ru"].URL != "r" || d.Plain != 4 || d.Own.raw != `{"Whatever":3}` {
		t.Fatalf("decoded %+v", d)
	}
}

func TestDecodeRefuses(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ name, json, want string }{
		{"unknown field", `{"id":"a","extra":1}`, "unknown field"},
		{"case of a field", `{"ID":"a"}`, `"ID"`},
		{"case inside a slice", `{"sources":[{"URL":"u"}]}`, `sources: [0]: field "URL"`},
		{"case in a later element", `{"sources":[{"url":"u"},{"url":"v"},{"Url":"w"}]}`, `sources: [2]: field "Url"`},
		{"case inside a map", `{"byLang":{"ru":{"Url":"r"}}}`, `byLang: ru: field "Url"`},
		{"case behind a pointer", `{"main":{"NAME":"n","url":"u"}}`, `main: field "NAME"`},
		{"case of an embedded field", `{"Kind":"k"}`, `"Kind"`},
		{"skipped field", `{"Skipped":"x"}`, "unknown field"},
		{"second value", `{"id":"a"} {"id":"b"}`, "after the JSON value"},
		{"extra brace", `{"id":"a"}}`, "after the JSON value"},
		{"extra bracket", `{"id":"a"}]`, "after the JSON value"},
		{"not JSON", `{"id":`, "decode"},
		// Повтор не сливается с первым вхождением: иначе ключ в чужом регистре внутри первого прошёл бы незамеченным.
		{"repeated object with a wrong case inside", `{"main":{"URL":"u"},"main":{"url":"u"}}`, `main: field "URL"`},
		{"repeated object", `{"main":{"url":"u"},"main":{"name":"n"}}`, `"main" repeats`},
		{"repeated field", `{"id":"a","id":"b"}`, `"id" repeats`},
		{"repeated map key", `{"byLang":{"ru":{"url":"r"},"ru":{"url":"s"}}}`, `byLang: field "ru" repeats`},
	} {
		_, err := Decode[doc]([]byte(c.json))
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: err = %v, want it to mention %q", c.name, err, c.want)
		}
	}
	if _, err := Decode[[]source]([]byte(`[{"url":"u"}] ]`)); err == nil {
		t.Error("an array with a trailing bracket was accepted")
	}
}

func TestIntoFillsThePointer(t *testing.T) {
	t.Parallel()
	var s source
	if err := Into([]byte(`{"url":"u","name":"n"}`), &s); err != nil || s != (source{URL: "u", Name: "n"}) {
		t.Fatalf("Into: %+v, %v", s, err)
	}
	if err := Into([]byte(`{"Url":"u"}`), &s); err == nil {
		t.Fatal("Into accepted a key in another case")
	}
}
