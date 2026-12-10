package essay

import (
	"context"
	"fmt"
	"math"
	"strings"
)

// Fake — оценщик без модели для разработки и e2e (ESSAY_SCORER=fake; в бою и на стенде запрещён, config).
// Ответы детерминированы текстом: e2e и снимки экранов не зависят от сети и не тратят деньги. Цитаты советов —
// настоящие фрагменты текста, поэтому проходят ту же проверку CheckTips, что и ответы модели.
type Fake struct {
	// ModelName — модель, которой подмена называется (ESSAY_MODEL): калибровка и цена сверяются у неё так же, как у
	// настоящей, без исключений для подмены в боевом коде (ревью s2b п. 20). Пусто — FakeModel.
	ModelName string
}

// FakeModel — имя модели подмены по умолчанию.
const FakeModel = "fake"

// Model — имя модели подмены.
func (f Fake) Model() string {
	if f.ModelName == "" {
		return FakeModel
	}
	return f.ModelName
}

// Score — «ожидаемый балл» растёт с длиной: 100 слов — 2,0, 300 — 4,0, 500 и больше — 5,5.
func (Fake) Score(ctx context.Context, _ Task, body string) (ScoreResult, Usage, error) {
	if err := ctx.Err(); err != nil {
		return ScoreResult{}, Usage{}, fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	words := CountWords(body)
	expected := math.Min(5.5, 1+float64(words)/100)
	s := int(math.Round(expected))
	return ScoreResult{
		Rationale: "Fake score by length.", Position: s, Development: s, Organization: s, Language: s, Score: s,
		Expected: math.Round(expected*10) / 10,
	}, Usage{InputTokens: words, OutputTokens: 50}, nil
}

// Tips — три совета с цитатами из первого и последнего абзацев.
func (Fake) Tips(ctx context.Context, _ Task, body, locale string) ([]Tip, Usage, error) {
	if err := ctx.Err(); err != nil {
		return nil, Usage{}, fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	ps := Paragraphs(body)
	if len(ps) == 0 {
		return nil, Usage{}, fmt.Errorf("%w: empty essay", ErrBadTips)
	}
	first, last := ps[0], ps[len(ps)-1]
	ru := locale != "en"
	text := func(r, e string) string {
		if ru {
			return r
		}
		return e
	}
	raw := []RawTip{
		{
			Kind: TipArgument, Quote: words(last, 0, 6),
			Title: text("Пример общий, а не конкретный", "The example is generic"),
			Body:  text("Назовите один город или случай и что там изменилось.", "Name one city or case and what changed there."),
		},
		{
			Kind: TipCoherence, Quote: words(first, 0, 5),
			Title: text("Вывод повторяет вступление", "The conclusion repeats the introduction"),
			Body:  text("Закончите тем, что следует из ваших доводов.", "End with what follows from your reasons."),
		},
		{
			Kind: TipLanguage, Quote: words(first, 1, 4), More: 2,
			Title: text("Пропущен артикль", "A missing article"),
			Body:  text("Перед исчисляемым существительным в единственном числе нужен артикль.", "A singular countable noun needs an article."),
		},
	}
	tips, err := CheckTips(body, raw)
	return tips, Usage{InputTokens: CountWords(body), OutputTokens: 120}, err
}

// Rewrite — «применён», если абзац изменился.
func (Fake) Rewrite(ctx context.Context, _ Task, _ *Tip, before, after, locale string) (RewriteAnswer, Usage, error) {
	if err := ctx.Err(); err != nil {
		return RewriteAnswer{}, Usage{}, fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	if strings.TrimSpace(before) == strings.TrimSpace(after) {
		if locale == "en" {
			return RewriteAnswer{Applied: "no", Comment: "The paragraph has not changed."}, Usage{}, nil
		}
		return RewriteAnswer{Applied: "no", Comment: "Абзац не изменился."}, Usage{}, nil
	}
	if locale == "en" {
		return RewriteAnswer{Applied: "yes", Comment: "Now the example is specific. Check the articles once more."}, Usage{}, nil
	}
	return RewriteAnswer{Applied: "yes", Comment: "Теперь пример конкретный. Проверьте ещё раз артикли."}, Usage{}, nil
}

// words — слова абзаца с from по to (не больше, чем есть; хотя бы одно).
func words(p string, from, to int) string {
	f := strings.Fields(p)
	if from >= len(f) {
		from = 0
	}
	if to > len(f) {
		to = len(f)
	}
	if to <= from {
		to = from + 1
	}
	return strings.Join(f[from:to], " ")
}
