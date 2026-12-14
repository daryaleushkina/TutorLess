package essay

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"math"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Версии промптов пишутся в каждую оценку. Калибровка подогнана на промпте балла: его правка — новая версия,
// сверка на эталонных эссе (AGENTS.md, «Контент заданий»; greprep essay-reference-check) и новая калибровка.
const (
	ScorePromptVersion   = "issue-rubric-v1"
	TipsPromptVersion    = "tips-v2"
	RewritePromptVersion = "rewrite-v2"
)

// ScorePrompt — рубрика своими словами; дословно та, на которой подогнана калибровка v1
// (TutorLess-content, research/essay-scores/trial/rubric.md, 09.12.2026).
//
//go:embed prompts/score.md
var ScorePrompt string

//go:embed prompts/tips.md
var TipsPrompt string

//go:embed prompts/rewrite.md
var RewritePrompt string

// Task — тема эссе. User — непрозрачный id человека для провайдера (metadata.user_id): по нему Anthropic различает
// злоупотребление одного человека, а не всего ключа; ни почты, ни имени в нём нет.
type Task struct {
	Claim        string
	Instructions string
	User         string
}

// ScoreMessage — сообщение модели для балла. Формат — тот же, что у пробной оценки (score.py, user_message):
// калибровка подогнана на нём, поэтому без тегов и пометок. От вставок в тексте защищает допуск до модели:
// MetaFragment (отказ с пометкой) и CutMetaText (эссе пробника, service/essays.go essayGate).
func ScoreMessage(t Task, body string) string {
	return strings.Join([]string{
		`Task: GRE "Analyze an Issue" (current GRE task, 30 minutes)`, "",
		"Statement:", strings.TrimSpace(t.Claim), "",
		"Instructions:", strings.TrimSpace(t.Instructions), "",
		"Essay:", strings.TrimSpace(body),
	}, "\n")
}

// TipsMessage — сообщение модели для советов: тема и текст — в XML-тегах с экранированием (ревью s2b п. 3, OWASP
// LLM01): закрыть тег из текста эссе нельзя, и модель видит, где кончаются данные. Язык советов назван явно.
func TipsMessage(t Task, body, locale string) string {
	return strings.Join([]string{
		"Language of title and body: " + languageName(locale), "",
		tagged("statement", t.Claim),
		tagged("instructions", t.Instructions),
		tagged("essay", body),
	}, "\n")
}

// tagged — данные в XML-теге: &, < и > экранированы, края без пробелов.
func tagged(name, text string) string {
	return "<" + name + ">\n" + xmlEscaper.Replace(strings.TrimSpace(text)) + "\n</" + name + ">"
}

var xmlEscaper = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")

// unescapeQuote — цитата модели в исходных символах: промпт просит писать их, но экранированная цитата иначе не
// нашлась бы в тексте эссе.
func unescapeQuote(q string) string {
	return strings.NewReplacer("&lt;", "<", "&gt;", ">", "&amp;", "&").Replace(q)
}

// RewriteMessage — сообщение модели для проверки переписанного абзаца.
func RewriteMessage(t Task, tip *Tip, before, after, locale string) string {
	// Прошлый совет — ответ модели, но для этого вызова он данные, как и абзацы: тоже в теге.
	advice := "none"
	if tip != nil {
		advice = tip.Title + ". " + tip.Body
	}
	return strings.Join([]string{
		"Language of the comment: " + languageName(locale), "",
		tagged("statement", t.Claim),
		tagged("tip", advice),
		tagged("paragraph_before", before),
		tagged("paragraph_after", after),
	}, "\n")
}

func languageName(locale string) string {
	if locale == "en" {
		return "English"
	}
	return "Russian"
}

// ScoreResult — балл модели (ответ на ScorePrompt).
type ScoreResult struct {
	Rationale    string  `json:"rationale"`
	Position     int     `json:"position"`
	Development  int     `json:"development"`
	Organization int     `json:"organization"`
	Language     int     `json:"language"`
	Score        int     `json:"score"`
	Expected     float64 `json:"expected"`
}

// Validate — значения в пределах шкалы: ответ модели — ввод снаружи (OWASP LLM05). Ошибка — ErrBadAnswer.
func (r ScoreResult) Validate() error {
	for name, v := range map[string]int{
		"position": r.Position, "development": r.Development, "organization": r.Organization,
		"language": r.Language, "score": r.Score,
	} {
		if v < 0 || v > 6 {
			return fmt.Errorf("%w: score %s %d outside 0–6", ErrBadAnswer, name, v)
		}
	}
	if r.Expected < 0 || r.Expected > 6 {
		return fmt.Errorf("%w: score expected %v outside 0–6", ErrBadAnswer, r.Expected)
	}
	// Ответ согласован сам с собой (ревью s2b п. 3): «ожидаемый» балл, который переводит калибровка, не дальше 1 от
	// целого балла и 1,5 от среднего четырёх признаков. Иначе ответ испорчен или его сдвинула вставка в тексте, и в
	// полосу он не идёт. Пороги проверить на эталонных эссе при новой калибровке (essay-reference-check).
	traits := float64(r.Position+r.Development+r.Organization+r.Language) / 4
	if math.Abs(r.Expected-float64(r.Score)) > 1 || math.Abs(r.Expected-traits) > 1.5 {
		return fmt.Errorf("%w: score expected %v does not match score %d and traits %.2f", ErrBadAnswer, r.Expected, r.Score, traits)
	}
	if strings.TrimSpace(r.Rationale) == "" {
		return fmt.Errorf("%w: empty rationale", ErrBadAnswer)
	}
	return modelText("rationale", r.Rationale)
}

// Виды советов в порядке показа (решение Даши 08.12.2026): мысль, связность, язык.
const (
	TipArgument  = "argument"
	TipCoherence = "coherence"
	TipLanguage  = "language"
)

// TipOrder — порядок советов на экране.
var TipOrder = []string{TipArgument, TipCoherence, TipLanguage}

// Tip — совет. Paragraph — номер абзаца (Paragraphs) с цитатой: его считает сервер по тексту, а не модель.
type Tip struct {
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	Quote     string `json:"quote"`
	Body      string `json:"body"`
	More      int    `json:"more"`
	Paragraph int    `json:"paragraph"`
}

// RawTip — совет, как его отдаёт модель.
type RawTip struct {
	Kind  string `json:"kind"`
	Title string `json:"title"`
	Quote string `json:"quote"`
	Body  string `json:"body"`
	More  int    `json:"more"`
}

// TipsAnswer — ответ модели на TipsPrompt.
type TipsAnswer struct {
	Tips []RawTip `json:"tips"`
}

// maxQuote — самая длинная цитата совета.
const maxQuote = 300

// ErrBadTips — советы не прошли проверку (вид, длина, цитата не из текста). Вызов можно повторить; ответ оплачен —
// это ErrBadAnswer.
var ErrBadTips = fmt.Errorf("%w: tips failed validation", ErrBadAnswer)

// CheckTips — три совета по одному каждого вида в порядке показа; цитата найдена в тексте дословно (с
// точностью до пробелов, кавычек и регистра), и её абзац — номер совета. Совет с выдуманной цитатой не уйдёт
// человеку: он искал бы в своём тексте то, чего там нет.
func CheckTips(body string, raw []RawTip) ([]Tip, error) {
	paragraphs := Paragraphs(body)
	norm := make([]string, len(paragraphs))
	for i, p := range paragraphs {
		norm[i] = normalizeQuote(p)
	}
	byKind := map[string]RawTip{}
	for _, t := range raw {
		if _, dup := byKind[t.Kind]; dup {
			return nil, fmt.Errorf("%w: kind %q twice", ErrBadTips, t.Kind)
		}
		byKind[t.Kind] = t
	}
	if len(raw) != len(TipOrder) {
		return nil, fmt.Errorf("%w: %d tips, want %d", ErrBadTips, len(raw), len(TipOrder))
	}
	out := make([]Tip, 0, len(TipOrder))
	for _, kind := range TipOrder {
		t, ok := byKind[kind]
		if !ok {
			return nil, fmt.Errorf("%w: no %s tip", ErrBadTips, kind)
		}
		title, text := strings.TrimSpace(t.Title), strings.TrimSpace(t.Body)
		if title == "" || utf8.RuneCountInString(title) > 80 || text == "" || utf8.RuneCountInString(text) > 600 {
			return nil, fmt.Errorf("%w: %s tip title or body length", ErrBadTips, kind)
		}
		for name, v := range map[string]string{"title": title, "body": text, "quote": t.Quote} {
			if err := modelText(kind+" tip "+name, v); err != nil {
				return nil, fmt.Errorf("%w: %w", ErrBadTips, err)
			}
		}
		more := t.More
		if kind != TipLanguage {
			more = 0
		}
		if more < 0 || more > 99 {
			return nil, fmt.Errorf("%w: more %d", ErrBadTips, more)
		}
		t.Quote = unescapeQuote(t.Quote)
		q := normalizeQuote(t.Quote)
		// Цитата — фрагмент в 3–20 слов (промпт); предел — с запасом, но ниже договора (EssayTip.quote ≤ 1000), иначе
		// клиент отверг бы уже записанную оценку.
		if n := utf8.RuneCountInString(q); n < 3 || n > maxQuote {
			return nil, fmt.Errorf("%w: %s tip quote length %d", ErrBadTips, kind, n)
		}
		para := -1
		for i, p := range norm {
			if strings.Contains(p, q) {
				para = i
				break
			}
		}
		if para < 0 {
			return nil, fmt.Errorf("%w: %s tip quote not in the essay", ErrBadTips, kind)
		}
		out = append(out, Tip{
			Kind: kind, Title: strings.TrimSuffix(title, "."), Quote: trimQuote(t.Quote), Body: text,
			More: more, Paragraph: para,
		})
	}
	return out, nil
}

var quoteReplacer = strings.NewReplacer("’", "'", "‘", "'", "“", `"`, "”", `"`, "«", `"`, "»", `"`, "—", "-", "–", "-")

// QuoteIn — есть ли цитата совета в абзаце (с той же точностью, что проверка CheckTips).
func QuoteIn(quote, paragraph string) bool {
	q := normalizeQuote(quote)
	return q != "" && strings.Contains(normalizeQuote(paragraph), q)
}

// normalizeQuote — для поиска цитаты: регистр, кавычки, тире, пробелы и многоточия по краям не важны.
func normalizeQuote(s string) string {
	s = strings.ToLower(quoteReplacer.Replace(trimQuote(s)))
	return strings.Join(strings.Fields(s), " ")
}

// trimQuote — цитата без кавычек и многоточий по краям: их добавляет модель, а экран рисует свои.
func trimQuote(s string) string {
	return strings.Trim(strings.TrimSpace(s), " \t\"'“”«»‘’….")
}

// RewriteAnswer — ответ модели на RewritePrompt.
type RewriteAnswer struct {
	Applied string `json:"applied"`
	Comment string `json:"comment"`
}

// Validate — признак из трёх значений и непустой короткий комментарий без служебных символов. Ошибка — ErrBadAnswer.
func (r RewriteAnswer) Validate() error {
	switch r.Applied {
	case "yes", "partly", "no":
	default:
		return fmt.Errorf("%w: rewrite applied %q", ErrBadAnswer, r.Applied)
	}
	if c := strings.TrimSpace(r.Comment); c == "" || utf8.RuneCountInString(c) > 1000 {
		return fmt.Errorf("%w: rewrite comment empty or too long", ErrBadAnswer)
	}
	return modelText("comment", r.Comment)
}

// modelText — текст ответа модели, который сервер запишет и покажет человеку: верный UTF-8 без управляющих (кроме
// перевода строки и табуляции) и невидимых символов форматирования. NUL Postgres не запишет вовсе, а оплаченная
// оценка не должна падать на записи (ревью s2b п. 1, OWASP LLM05 «Improper Output Handling»).
func modelText(field, s string) error {
	if !utf8.ValidString(s) {
		return fmt.Errorf("%w: %s is not valid UTF-8", ErrBadAnswer, field)
	}
	for _, r := range s {
		if r == '\n' || r == '\t' {
			continue
		}
		if unicode.Is(unicode.Cc, r) || unicode.Is(unicode.Cf, r) {
			return fmt.Errorf("%w: %s has a control character %U", ErrBadAnswer, field, r)
		}
	}
	return nil
}

// Usage — токены вызова. Входные — раздельно: обычные, прочитанные из кэша и записанные в кэш стоят по-разному
// (ревью s2b п. 16), и по ним считается цена оценки (Price).
type Usage struct {
	InputTokens      int
	CacheReadTokens  int
	CacheWriteTokens int
	OutputTokens     int
}

// Add — сумма двух вызовов.
func (u Usage) Add(v Usage) Usage {
	return Usage{
		InputTokens: u.InputTokens + v.InputTokens, CacheReadTokens: u.CacheReadTokens + v.CacheReadTokens,
		CacheWriteTokens: u.CacheWriteTokens + v.CacheWriteTokens, OutputTokens: u.OutputTokens + v.OutputTokens,
	}
}

// ErrUnavailable — провайдер недоступен: сеть, срок, 429, 5xx или запрос не принят. Ответа модели нет, это не вина
// человека: в его дневной потолок неудач не идёт, а подряд идущие такие сбои закрывают оценку всем на время
// (предохранитель в service).
var ErrUnavailable = errors.New("essay scoring unavailable")

// ErrBadAnswer — модель ответила, но ответ не годится: отказ, обрезан, не по схеме, вне шкалы, цитата не из текста,
// служебные символы. Вызов оплачен, поэтому неудача идёт в дневной потолок человека.
var ErrBadAnswer = errors.New("essay model answer rejected")

// Scorer — вызовы модели. Реализации: Anthropic (бой и стенд) и Fake (разработка и e2e).
type Scorer interface {
	// Model — имя модели: калибровка подогнана под конкретную, и с чужой оценка не ставится.
	Model() string
	Score(ctx context.Context, t Task, body string) (ScoreResult, Usage, error)
	Tips(ctx context.Context, t Task, body, locale string) ([]Tip, Usage, error)
	Rewrite(ctx context.Context, t Task, tip *Tip, before, after, locale string) (RewriteAnswer, Usage, error)
}
