package theory

import (
	"context"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/devseed"
	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// withTopics — своя база теста с темами набора разработки (статьи фикстуры — для contrast-signals и geometry).
func withTopics(t *testing.T) *pgxpool.Pool {
	t.Helper()
	pool := testdb.New(t)
	set, err := devseed.Load()
	if err != nil {
		t.Fatal(err)
	}
	if err := devseed.Apply(context.Background(), pool, set); err != nil {
		t.Fatal(err)
	}
	return pool
}

func parse(t *testing.T, data []byte) File {
	t.Helper()
	f, err := Parse(data)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func value(t *testing.T, pool *pgxpool.Pool, query string) string {
	t.Helper()
	var v string
	if err := pool.QueryRow(context.Background(), query).Scan(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

const statuses = `SELECT coalesce(string_agg(topic_id || ':' || status, ',' ORDER BY topic_id), '') FROM theory_articles`

const rows = `SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY topic_id)::text, '') FROM theory_articles a`

func apply(t *testing.T, pool *pgxpool.Pool, f File, status string, want int64) {
	t.Helper()
	res, err := Apply(context.Background(), pool, f, status)
	if err != nil {
		t.Fatal(err)
	}
	if res.Changed != want {
		t.Fatalf("%s import changed %d, want %d", status, res.Changed, want)
	}
}

// Черновик → одобрение → правка: статус только растёт, точный повтор ничего не пишет и не двигает updated_at.
func TestApplyStatuses(t *testing.T) {
	t.Parallel()
	pool := withTopics(t)
	f := parse(t, fixture(t))

	apply(t, pool, f, "draft", 2)
	if got := value(t, pool, statuses); got != "contrast-signals:draft,geometry:draft" {
		t.Fatalf("draft import: %s", got)
	}
	before := value(t, pool, rows)
	apply(t, pool, f, "draft", 0)
	if value(t, pool, rows) != before {
		t.Fatal("exact repeat rewrote rows")
	}

	// Черновик обновляется черновым импортом.
	edited := parse(t, edit(t, func(m func(...any) map[string]any) { m("articles", 0)["minutes"] = 3 }))
	apply(t, pool, edited, "draft", 1)
	if got := value(t, pool, `SELECT content->>'minutes' FROM theory_articles WHERE topic_id = 'contrast-signals'`); got != "3" {
		t.Fatalf("draft not updated: %s", got)
	}

	// Одобрение поднимает статус и без правки содержимого.
	apply(t, pool, edited, "approved", 2)
	if got := value(t, pool, statuses); got != "contrast-signals:approved,geometry:approved" {
		t.Fatalf("approved import: %s", got)
	}
	apply(t, pool, edited, "approved", 0)

	// Черновой импорт видимое не меняет: точный повтор проходит, правка одобренной — отказ всего файла.
	apply(t, pool, edited, "draft", 0)
	before = value(t, pool, rows)
	_, err := Apply(context.Background(), pool, f, "draft")
	if err == nil || !strings.Contains(err.Error(), "article contrast-signals is approved and its content changed: review the theory on stage") {
		t.Fatalf("draft over a changed approved article: %v", err)
	}
	if value(t, pool, rows) != before {
		t.Fatal("refused import changed the database")
	}
	if got := value(t, pool, statuses); got != "contrast-signals:approved,geometry:approved" {
		t.Fatalf("draft repeat downgraded: %s", got)
	}

	// Одобренный импорт правит одобренную; снятая остаётся снятой.
	if _, err := pool.Exec(context.Background(), `UPDATE theory_articles SET status = 'retired' WHERE topic_id = 'geometry'`); err != nil {
		t.Fatal(err)
	}
	retired := parse(t, edit(t, func(m func(...any) map[string]any) { m("articles", 1)["minutes"] = 4 }))
	apply(t, pool, retired, "approved", 2)
	if got := value(t, pool, statuses); got != "contrast-signals:approved,geometry:retired" {
		t.Fatalf("approved import over retired: %s", got)
	}
	if got := value(t, pool, `SELECT (content->>'minutes') || ',' || (updated_at > created_at)::text FROM theory_articles WHERE topic_id = 'geometry'`); got != "4,true" {
		t.Fatalf("retired content: %s", got)
	}
	if _, err := Apply(context.Background(), pool, f, "retired"); err == nil {
		t.Fatal("status retired accepted")
	}

	// Черновой импорт снятую статью тоже не правит: её вернут на показ только проверенной.
	before = value(t, pool, rows)
	_, err = Apply(context.Background(), pool, f, "draft")
	if err == nil || !strings.Contains(err.Error(), "article geometry is retired and its content changed: review the theory on stage") {
		t.Fatalf("draft over a changed retired article: %v", err)
	}
	if value(t, pool, rows) != before {
		t.Fatal("refused import changed the database")
	}
}

// id мини-проверки свой: не id задания и не id проверки статьи другой темы в базе (обзор 07.12.2026).
func TestApplyCheckIDs(t *testing.T) {
	t.Parallel()
	pool := withTopics(t)
	ctx := context.Background()
	// d3f00000-…-0001 — задание набора разработки.
	question := parse(t, edit(t, func(m func(...any) map[string]any) { m(check(0, 6)...)["id"] = "d3f00000-0000-4000-8000-000000000001" }))
	if _, err := Apply(ctx, pool, question, "approved"); err == nil || !strings.Contains(err.Error(), "article contrast-signals: check d3f00000-0000-4000-8000-000000000001 has the id of a question") {
		t.Fatalf("check with a question id: %v", err)
	}
	apply(t, pool, parse(t, fixture(t)), "approved", 2)

	// Файл только со статьёй геометрии, чья проверка взяла id проверки контраста из базы, — отказ.
	stolen := parse(t, edit(t, func(m func(...any) map[string]any) {
		m(check(1, 6)...)["id"] = "7e000000-0000-4000-8000-000000000001"
		root := m()
		root["articles"] = root["articles"].([]any)[1:]
	}))
	before := value(t, pool, rows)
	if _, err := Apply(ctx, pool, stolen, "approved"); err == nil || !strings.Contains(err.Error(), "article geometry: check 7e000000-0000-4000-8000-000000000001 is already in the article of contrast-signals") {
		t.Fatalf("check id of another article: %v", err)
	}
	if value(t, pool, rows) != before {
		t.Fatal("refused import changed the database")
	}

	// Обе статьи в одном файле обменялись id: прежние версии импорт перепишет, совпадений после него нет.
	swapped := parse(t, edit(t, func(m func(...any) map[string]any) {
		m(check(0, 6)...)["id"] = "7e000000-0000-4000-8000-000000000002"
		m(check(1, 6)...)["id"] = "7e000000-0000-4000-8000-000000000001"
	}))
	apply(t, pool, swapped, "approved", 2)
	apply(t, pool, parse(t, fixture(t)), "approved", 2)
}

// Тема статьи должна быть в базе, мини-проверки — подходить к её разделу; иначе ничего не пишется.
func TestApplyRejectsTopics(t *testing.T) {
	t.Parallel()
	pool := withTopics(t)
	for _, c := range []struct {
		name   string
		change func(m func(...any) map[string]any)
		want   string
	}{
		{"unknown topic", func(m func(...any) map[string]any) { m("articles", 1)["topic"] = "no-such-topic" }, "article no-such-topic: no such topic in the database"},
		// Quant-вопросы геометрии в теме Verbal.
		{"checks of another section", func(m func(...any) map[string]any) { m("articles", 1)["topic"] = "close-synonyms" }, "article close-synonyms: check 7e000000-0000-4000-8000-000000000002 is quantitative_comparison, which is not in gre verbal"},
	} {
		_, err := Apply(context.Background(), pool, parse(t, edit(t, c.change)), "approved")
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Fatalf("%s: %v", c.name, err)
		}
	}
	if got := value(t, pool, `SELECT count(*)::text FROM theory_articles`); got != "0" {
		t.Fatalf("refused import wrote %s articles", got)
	}
	// Файл, собранный в коде, проверяется так же, как прочитанный.
	if _, err := Apply(context.Background(), pool, File{}, "approved"); err == nil || !strings.Contains(err.Error(), "no articles") {
		t.Fatalf("empty file: %v", err)
	}
}

func TestDecode(t *testing.T) {
	t.Parallel()
	a, err := Decode([]byte(`{"topic":"geometry","minutes":2,"sections":[]}`))
	if err != nil || a.Topic != "geometry" || a.Minutes != 2 {
		t.Fatalf("decode: %+v %v", a, err)
	}
	if _, err := Decode([]byte(`[`)); err == nil {
		t.Fatal("broken content decoded")
	}
}
