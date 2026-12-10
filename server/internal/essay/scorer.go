package essay

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"
)

// Версии промптов пишутся в каждую оценку. Калибровка подогнана на промпте балла: его правка — новая версия,
// сверка на эталонных эссе (AGENTS.md, «Контент заданий»; greprep essay-reference-check) и новая калибровка.
const (
	ScorePromptVersion   = "issue-rubric-v1"
	TipsPromptVersion    = "tips-v1"
	RewritePromptVersion = "rewrite-v1"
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

// Task — тема эссе.
type Task struct {
	Claim        string
	Instructions string
}

// ScoreMessage — сообщение модели для балла. Формат — тот же, что у пробной оценки (score.py, user_message):
// калибровка подогнана на нём, поэтому без тегов и пометок. От вставок в тексте защищает HasMetaText до модели.
func ScoreMessage(t Task, body string) string {
	return strings.Join([]string{
		`Task: GRE "Analyze an Issue" (current GRE task, 30 minutes)`, "",
		"Statement:", strings.TrimSpace(t.Claim), "",
		"Instructions:", strings.TrimSpace(t.Instructions), "",
		"Essay:", strings.TrimSpace(body),
	}, "\n")
}

// TipsMessage — сообщение модели для советов: текст между метками, язык советов назван явно.
func TipsMessage(t Task, body, locale string) string {
	return strings.Join([]string{
		"Language of title and body: " + languageName(locale), "",
		"Statement:", strings.TrimSpace(t.Claim), "",
		"Instructions:", strings.TrimSpace(t.Instructions), "",
		"=== ESSAY START ===", strings.TrimSpace(body), "=== ESSAY END ===",
	}, "\n")
}

// RewriteMessage — сообщение модели для проверки переписанного абзаца.
func RewriteMessage(t Task, tip *Tip, before, after, locale string) string {
	lines := []string{
		"Language of the comment: " + languageName(locale), "",
		"Statement:", strings.TrimSpace(t.Claim), "",
	}
	if tip != nil {
		lines = append(lines, "Tip:", tip.Title+". "+tip.Body, "")
	} else {
		lines = append(lines, "Tip: none", "")
	}
	lines = append(lines,
		"=== PARAGRAPH BEFORE START ===", strings.TrimSpace(before), "=== PARAGRAPH BEFORE END ===", "",
		"=== PARAGRAPH AFTER START ===", strings.TrimSpace(after), "=== PARAGRAPH AFTER END ===")
	return strings.Join(lines, "\n")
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

// Validate — значения в пределах шкалы: ответ модели — ввод снаружи.
func (r ScoreResult) Validate() error {
	for name, v := range map[string]int{
		"position": r.Position, "development": r.Development, "organization": r.Organization,
		"language": r.Language, "score": r.Score,
	} {
		if v < 0 || v > 6 {
			return fmt.Errorf("score answer: %s %d outside 0–6", name, v)
		}
	}
	if r.Expected < 0 || r.Expected > 6 {
		return fmt.Errorf("score answer: expected %v outside 0–6", r.Expected)
	}
	if strings.TrimSpace(r.Rationale) == "" {
		return errors.New("score answer: empty rationale")
	}
	return nil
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

// ErrBadTips — советы не прошли проверку (вид, длина, цитата не из текста). Вызов можно повторить.
var ErrBadTips = errors.New("essay tips failed validation")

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
		more := t.More
		if kind != TipLanguage {
			more = 0
		}
		if more < 0 || more > 99 {
			return nil, fmt.Errorf("%w: more %d", ErrBadTips, more)
		}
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

// Validate — признак из трёх значений и непустой короткий комментарий.
func (r RewriteAnswer) Validate() error {
	switch r.Applied {
	case "yes", "partly", "no":
	default:
		return fmt.Errorf("rewrite answer: applied %q", r.Applied)
	}
	if c := strings.TrimSpace(r.Comment); c == "" || utf8.RuneCountInString(c) > 1000 {
		return errors.New("rewrite answer: comment empty or too long")
	}
	return nil
}

// Usage — токены вызова (для отчёта о цене; пишутся в оценку).
type Usage struct {
	InputTokens  int
	OutputTokens int
}

// Add — сумма двух вызовов.
func (u Usage) Add(v Usage) Usage {
	return Usage{InputTokens: u.InputTokens + v.InputTokens, OutputTokens: u.OutputTokens + v.OutputTokens}
}

// ErrUnavailable — модель отказала или недоступна; оценка не списывается, человек пробует позже.
var ErrUnavailable = errors.New("essay scoring unavailable")

// Scorer — вызовы модели. Реализации: Anthropic (бой и стенд) и Fake (разработка и e2e).
type Scorer interface {
	// Model — имя модели: калибровка подогнана под конкретную, и с чужой оценка не ставится.
	Model() string
	Score(ctx context.Context, t Task, body string) (ScoreResult, Usage, error)
	Tips(ctx context.Context, t Task, body, locale string) ([]Tip, Usage, error)
	Rewrite(ctx context.Context, t Task, tip *Tip, before, after, locale string) (RewriteAnswer, Usage, error)
}
