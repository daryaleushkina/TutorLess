package essaytopics_test

import (
	"strings"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/essaytopics"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

func TestParse(t *testing.T) {
	t.Parallel()
	f, err := essaytopics.Parse(essaytopics.Sample)
	if err != nil || len(f.Topics) != 5 {
		t.Fatalf("sample: %d topics, %v", len(f.Topics), err)
	}
	ok := `{"exam":"gre","topics":[{"id":"a","claim":"Cities should ban cars from centers.","instructions":"Write a response in which you discuss it."}]}`
	if _, err := essaytopics.Parse([]byte(ok)); err != nil {
		t.Fatal(err)
	}
	bad := map[string]string{
		"extra field":       strings.Replace(ok, `"exam":"gre"`, `"exam":"gre","x":1`, 1),
		"trailing":          ok + "{}",
		"extra brace":       ok + "}", // More() его не видел (ревью s2 качество п. 12)
		"key in other case": strings.Replace(ok, `"exam":`, `"Exam":`, 1),
		"exam":              strings.Replace(ok, `"gre"`, `"toefl"`, 1),
		"empty":             `{"exam":"gre","topics":[]}`,
		"id":                strings.Replace(ok, `"id":"a"`, `"id":"A b"`, 1),
		"short claim":       strings.Replace(ok, "Cities should ban cars from centers.", "Too short.", 1),
		"spaced claim":      strings.Replace(ok, `"claim":"Cities`, `"claim":" Cities`, 1),
		"instructions":      strings.Replace(ok, "Write a response in which you discuss it.", "Discuss it.", 1),
		"not json":          "{",
		"duplicate id":      `{"exam":"gre","topics":[{"id":"a","claim":"Cities should ban cars from centers.","instructions":"Write a response in which you x."},{"id":"a","claim":"Another claim long enough here.","instructions":"Write a response in which you x."}]}`,
		"duplicate claim":   `{"exam":"gre","topics":[{"id":"a","claim":"Cities should ban cars from centers.","instructions":"Write a response in which you x."},{"id":"b","claim":"cities should ban cars from centers.","instructions":"Write a response in which you x."}]}`,
		"long instructions": strings.Replace(ok, "discuss it.", strings.Repeat("x", 1000), 1),
	}
	for name, data := range bad {
		if _, err := essaytopics.Parse([]byte(data)); err == nil {
			t.Errorf("%s: parsed", name)
		}
	}
}

func TestApply(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	pool := testdb.New(t)
	f, err := essaytopics.Parse(essaytopics.Sample)
	if err != nil {
		t.Fatal(err)
	}
	status := func(id string) string {
		t.Helper()
		var s string
		if err := pool.QueryRow(ctx, "SELECT status FROM essay_topics WHERE id = $1", id).Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	if res, err := essaytopics.Apply(ctx, pool, f, "draft"); err != nil || res.Changed != 5 || status("dev-free-museums") != "draft" {
		t.Fatalf("draft import: %+v %v", res, err)
	}
	if res, err := essaytopics.Apply(ctx, pool, f, "draft"); err != nil || res.Changed != 0 {
		t.Fatalf("repeat: %+v %v", res, err)
	}
	if res, err := essaytopics.Apply(ctx, pool, f, "approved"); err != nil || res.Changed != 5 || status("dev-free-museums") != "approved" {
		t.Fatalf("approve: %+v %v", res, err)
	}
	// Черновой импорт не откатывает одобренную и не меняет её текст.
	if res, err := essaytopics.Apply(ctx, pool, f, "draft"); err != nil || res.Changed != 0 || status("dev-free-museums") != "approved" {
		t.Fatalf("draft over approved: %+v %v", res, err)
	}
	changed := f
	changed.Topics = append([]essaytopics.Topic(nil), f.Topics...)
	changed.Topics[0].Claim = "A city that closes its center to cars becomes better for most people."
	if _, err := essaytopics.Apply(ctx, pool, changed, "draft"); err == nil {
		t.Fatal("a draft import changed an approved topic")
	}
	if res, err := essaytopics.Apply(ctx, pool, changed, "approved"); err != nil || res.Changed != 1 {
		t.Fatalf("approved change: %+v %v", res, err)
	}
	if _, err := pool.Exec(ctx, "UPDATE essay_topics SET status = 'retired' WHERE id = 'dev-local-languages'"); err != nil {
		t.Fatal(err)
	}
	if _, err := essaytopics.Apply(ctx, pool, changed, "approved"); err != nil || status("dev-local-languages") != "retired" {
		t.Fatalf("retired topic revived: %v", err)
	}
	if _, err := essaytopics.Apply(ctx, pool, f, "published"); err == nil {
		t.Fatal("unknown status accepted")
	}
	if _, err := essaytopics.Apply(ctx, pool, essaytopics.File{Exam: "gre"}, "draft"); err == nil {
		t.Fatal("empty file accepted")
	}
	if _, err := pool.Exec(ctx, "ALTER TABLE essay_topics RENAME TO unavailable_topics"); err != nil {
		t.Fatal(err)
	}
	if _, err := essaytopics.Apply(ctx, pool, f, "draft"); err == nil {
		t.Fatal("import without the table succeeded")
	}
}
