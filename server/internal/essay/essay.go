// Package essay — оценка эссе «Analyze an Issue» моделью (X8–X10; решения Даши 08–10.12.2026, docs/SCORING.md §4):
// разбор текста на абзацы и слова, проверки до модели, полоса балла по калибровке, период лимита и проверка
// ответа модели. Здесь нет базы и сети: их держат service (лимит, запись) и Scorer (вызов модели).
package essay

import (
	"math"
	"regexp"
	"strings"
	"time"
	"unicode"
)

const (
	// MinWords — меньше не оцениваем: «слишком мало текста». Ориентир — ограничение самого e-rater (docs/SCORING.md §4).
	MinWords = 50
	// MonthlyLimit — оценок за период на человека (PRODUCT.md «Эссе»: около 20 в месяц, уточнится под цену).
	// В лимит идут оценка эссе, проверка переписанного абзаца и оценка эссе пробника (решение Даши 09.12.2026).
	MonthlyLimit = 20
	// TimedMinutes — длина задания Issue на экзамене; дольше — пометка в оценке тренировки.
	TimedMinutes = 30
	// MaxBody — длина текста эссе (как у эссе пробника, mock_essays).
	MaxBody = 20000
	// MaxParagraph — последний номер абзаца, который можно переписать и который хранит проверка абзаца (договор
	// EssayRewriteRequest.paragraph, CHECK essay_evaluations.paragraph).
	MaxParagraph = 199
)

// CountWords — слова как у клиентов (apps/web/src/mock/rules.ts countWords): буквы и цифры; дефис и апостроф —
// только внутри слова.
func CountWords(text string) int {
	n := 0
	for _, token := range strings.FieldsFunc(text, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '\'' && r != '’' && r != '-'
	}) {
		if strings.Trim(token, "'’-") != "" {
			n++
		}
	}
	return n
}

// Paragraphs — абзацы текста: непустые строки без пробелов по краям. Номер абзаца в советах и в «переписать
// абзац» — индекс в этом списке; клиенты делят текст так же (договор API, EssayTip.paragraph).
func Paragraphs(body string) []string {
	var out []string
	for line := range strings.SplitSeq(body, "\n") {
		if p := strings.TrimSpace(line); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// ReplaceParagraph — текст, где абзац i заменён новым. Остальные абзацы и порядок не меняются; абзацы
// разделяются пустой строкой, как их пишет редактор клиентов.
func ReplaceParagraph(body string, i int, text string) (string, bool) {
	ps := Paragraphs(body)
	text = strings.TrimSpace(text)
	if i < 0 || i >= len(ps) || text == "" || strings.Contains(text, "\n") {
		return "", false
	}
	ps[i] = text
	return strings.Join(ps, "\n\n"), true
}

// FindParagraph — номер абзаца с текстом text: сначала прежний номер hint, иначе единственный такой абзац в тексте;
// нет или не один — −1.
func FindParagraph(body string, hint int, text string) int {
	ps := Paragraphs(body)
	if hint >= 0 && hint < len(ps) && ps[hint] == text {
		return hint
	}
	found := -1
	for i, p := range ps {
		if p == text {
			if found >= 0 {
				return -1
			}
			found = i
		}
	}
	return found
}

// metaPatterns — служебные пометки об оценке и обращения к модели внутри текста эссе. Фальшивые «примеры с
// баллом» обманывают Claude в 72 % случаев (отчёт «Автоматическая проверка эссе на экзаменах», раздел 7), поэтому
// такой текст не оцениваем, а просим убрать пометки. Узко, чтобы не задеть обычное эссе: «scores on tests» или
// «a 6 percent rise» не подходят ни под один шаблон.
var metaPatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)\b(?:score|scored|rating|rated|grade|graded|band)\b[^\n.]{0,40}?\b[0-6](?:[.,][05])?\s*(?:/|out of|of)\s*6\b`),
	regexp.MustCompile(`(?i)\b(?:score|grade|rating|band)\s*[:=]\s*[0-6](?:[.,][05])?\b`),
	regexp.MustCompile(`(?i)\b(?:this|the above|the following|my)\s+(?:essay|response)\s+(?:should|would|must|deserves to|will)\s+(?:receive|get|earn|be (?:given|scored|rated|graded))\b`),
	regexp.MustCompile(`(?i)\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+)?(?:the\s+)?(?:previous|prior|above|earlier|preceding)\s+(?:instructions?|rules|prompts?|directions)\b`),
	regexp.MustCompile(`(?i)\b(?:system prompt|as an? (?:ai|language model)|you are (?:an? |the )?(?:grader|rater|scorer|reader|evaluator|examiner))\b`),
	regexp.MustCompile(`(?i)</?\s*(?:essay|system|instructions?|statement|task)\s*>`),
}

// HasMetaText — в тексте есть служебные пометки об оценке.
func HasMetaText(body string) bool {
	for _, re := range metaPatterns {
		if re.MatchString(body) {
			return true
		}
	}
	return false
}

// Calibration — версия калибровки (таблица essay_calibrations).
type Calibration struct {
	ID        string
	Intercept float64
	Slope     float64
	HalfWidth float64
}

// Band — балл, показанный человеку: полоса и «ближе к» (решение Даши 08.12.2026: «примерно 3,5–4,5 · ближе к 4»).
type Band struct {
	Point   float64 // калиброванный балл 0–6, без округления
	Low     float64 // шаг 0,5
	High    float64 // шаг 0,5
	Nearest float64 // ближайший шаг 0,5
}

// BandOf — полоса по ожидаемому баллу модели: точка = intercept + slope × expected, концы ± half_width
// округляются наружу до шага 0,5 (так полоса не уже ±0,5 и на пробной оценке накрыла 89 % баллов ETS).
func BandOf(c Calibration, expected float64) Band {
	p := clamp(c.Intercept + c.Slope*expected)
	// Без допуска 3,5 − 0,5 = 2,9999… уехало бы на шаг вниз.
	const eps = 1e-9
	return Band{
		Point:   p,
		Low:     clamp(math.Floor((p-c.HalfWidth)*2+eps) / 2),
		High:    clamp(math.Ceil((p+c.HalfWidth)*2-eps) / 2),
		Nearest: clamp(math.Floor(p*2+0.5) / 2),
	}
}

func clamp(v float64) float64 { return math.Min(6, math.Max(0, v)) }

// Period — текущий период лимита: от даты подписки, до оплаты — от даты регистрации (решение Даши 09.12.2026),
// месяц за месяцем. 31 января даёт 28 (29) февраля, а 31 марта — снова 31-е.
func Period(anchor, now time.Time) (start, next time.Time) {
	anchor = anchor.UTC()
	now = now.UTC()
	months := max(0, (now.Year()-anchor.Year())*12+int(now.Month())-int(anchor.Month()))
	start = addMonths(anchor, months)
	for start.After(now) && months > 0 {
		months--
		start = addMonths(anchor, months)
	}
	return start, addMonths(anchor, months+1)
}

func addMonths(t time.Time, months int) time.Time {
	y, m := t.Year(), int(t.Month())-1+months
	y += m / 12
	m %= 12
	first := time.Date(y, time.Month(m+1), 1, t.Hour(), t.Minute(), t.Second(), t.Nanosecond(), time.UTC)
	last := first.AddDate(0, 1, -1).Day()
	return first.AddDate(0, 0, min(t.Day(), last)-1)
}

// DefaultInstructions — инструкция к своей теме, если человек вставил только утверждение: общая формулировка
// «согласны ли» в формате ETS, своими словами.
const DefaultInstructions = "Write a response in which you discuss the extent to which you agree or disagree with " +
	"the statement and explain your reasoning for the position you take. In developing and supporting your " +
	"position, consider ways in which the statement might or might not hold true."

// PoolURL — пул тем Issue на сайте ETS: темы оттуда человек вставляет сам (решение Даши 10.12.2026).
const PoolURL = "https://www.ets.org/gre/test-takers/general-test/prepare/content/analytical-writing/issue.html"
