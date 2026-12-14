// Package training — правила тренировок без базы: как собрано задание каждого типа, как проверяется ответ,
// сколько времени у «Проверки», что попадает в «Что повторить». Обработчики (internal/service) только
// читают и пишут базу вокруг этих правил.
package training

import (
	"cmp"
	"errors"
	"fmt"
	"iter"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// Type — поддержанные форматы заданий GRE.
type Type string

const (
	TextCompletion         Type = "text_completion"
	SentenceEquivalence    Type = "sentence_equivalence"
	QuantitativeComparison Type = "quantitative_comparison"
	MultipleChoice         Type = "multiple_choice"
	MultipleChoiceMulti    Type = "multiple_choice_multi"
	NumericEntry           Type = "numeric_entry"
	SelectInPassage        Type = "select_in_passage"
)

// Section — раздел экзамена, в котором бывают тренировки.
type Section string

const (
	Verbal Section = "verbal"
	Quant  Section = "quant"
)

// Difficulty — сложность задания (CHECK questions.difficulty в 00002_trainings.sql; sqlc отдаёт столбец этим типом).
type Difficulty string

const (
	DifficultyEasy   Difficulty = "easy"
	DifficultyMedium Difficulty = "medium"
	DifficultyHard   Difficulty = "hard"
)

// Valid — сложность из допустимых.
func (d Difficulty) Valid() bool {
	switch d {
	case DifficultyEasy, DifficultyMedium, DifficultyHard:
		return true
	default:
		return false
	}
}

// NumericFormat — запись ответа-числа: десятичная или дробь в два поля.
type NumericFormat string

const (
	FormatNumber   NumericFormat = "number"
	FormatFraction NumericFormat = "fraction"
)

// FigureKind — вид рисунка Data Interpretation.
type FigureKind string

const (
	FigureBar   FigureKind = "bar"
	FigureLine  FigureKind = "line"
	FigureTable FigureKind = "table"
)

// Mode — «Практика» или «Проверка».
type Mode string

const (
	Practice Mode = "practice"
	Check    Mode = "check"
)

var (
	legacyTypes = []Type{TextCompletion, SentenceEquivalence, QuantitativeComparison, MultipleChoice}
	types       = append(slices.Clone(legacyTypes), MultipleChoiceMulti, NumericEntry, SelectInPassage)
)

// Types — поддержанные типы GRE в порядке конструктора. Списки отдаются на чтение (итератором, без копии):
// общий срез другой пакет мог бы испортить.
func Types() iter.Seq[Type] { return slices.Values(types) }

// LegacyTypes — формы без текста и рисунка для клиента без объявления возможностей.
func LegacyTypes() iter.Seq[Type] { return slices.Values(legacyTypes) }

// Supported — тип из поддержанных (Types).
func Supported(t Type) bool { return slices.Contains(types, t) }

// ExamOf — эти форматы относятся к GRE. Конвейер добавит типы других экзаменов явно, вместе
// с проверкой тела и ответа; одинаковое название формата ещё не делает его типом другого экзамена.
func ExamOf(t Type) string {
	if Supported(t) {
		return "gre"
	}
	return ""
}

// SectionOf — раздел типа задания; пусто — тип неизвестен.
func SectionOf(t Type) Section {
	switch t {
	case TextCompletion, SentenceEquivalence, SelectInPassage:
		return Verbal
	case QuantitativeComparison, MultipleChoice, MultipleChoiceMulti, NumericEntry:
		return Quant
	default:
		return ""
	}
}

// PaceSeconds — темп экзамена на вопрос: Verbal 12 вопросов за 18 минут, Quant 12 за 21 (вторые секции —
// 15 за 23 и 26, тот же темп). Это и время «Проверки», и оценка «~12 мин» на кнопке «Начать».
func PaceSeconds(s Section) int {
	if s == Quant {
		return 105
	}
	return 90
}

// TimeLimitSeconds — время «Проверки» на n вопросов.
func TimeLimitSeconds(s Section, n int) int { return PaceSeconds(s) * n }

// TimedOut учитывает сигнал конца таймера только у «Проверки»: у «Практики» таймера нет.
func TimedOut(mode Mode, requested bool) bool { return requested && mode == Check }

// DurationSeconds — целые секунды от начала до конца, не больше лимита, если он есть.
// Обработчик заранее ограничивает дату конца началом и временем получения запроса.
func DurationSeconds(startedAt, finishedAt time.Time, timeLimitSeconds *int) int {
	duration := finishedAt.Sub(startedAt)
	if timeLimitSeconds != nil {
		duration = min(duration, time.Duration(*timeLimitSeconds)*time.Second)
	}
	return int(duration / time.Second)
}

// Resumable — незаконченную тренировку можно продолжить: «Практику» всегда, «Проверку» — пока от начала не
// прошёл её лимит. Без лимита продолжать можно в любом режиме.
func Resumable(mode Mode, startedAt time.Time, finishedAt *time.Time, timeLimitSeconds *int, now time.Time) bool {
	if finishedAt != nil {
		return false
	}
	if mode == Practice || timeLimitSeconds == nil {
		return true
	}
	return startedAt.Add(time.Duration(*timeLimitSeconds) * time.Second).After(now)
}

// MaxQuestions — больше вопросов в одной тренировке не бывает (TrainingRequest.count в договоре).
const MaxQuestions = 50

// TimedCount — вопросов в «Проверке на время»: как в первой секции экзамена.
const TimedCount = 12

// blank — пропуск в тексте Text Completion и Sentence Equivalence.
const blank = "___"

// Text — строка на двух языках интерфейса.
type Text struct {
	Ru string `json:"ru"`
	En string `json:"en"`
}

// Option — вариант ответа.
type Option struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

// Group — варианты одного пропуска Text Completion; у остальных типов группа одна.
type Group struct {
	Options []Option `json:"options"`
}

// Body — условие задания; хранится в questions.body.
type Body struct {
	Prompt       string       `json:"prompt"`
	Condition    string       `json:"condition,omitempty"`
	QuantityA    string       `json:"quantityA,omitempty"`
	QuantityB    string       `json:"quantityB,omitempty"`
	Groups       []Group      `json:"groups"`
	SelectCount  int          `json:"selectCount"`
	NumericEntry *NumericSpec `json:"numericEntry,omitempty"`
	Passage      *Passage     `json:"passage,omitempty"`
	Figure       *Figure      `json:"figure,omitempty"`
}

// OptionExplanation — «Почему не …?»: чем соблазняет неверный вариант и чем плох.
type OptionExplanation struct {
	OptionID string `json:"optionId"`
	Text     Text   `json:"text"`
}

// Explanation — разбор; хранится в questions.explanation.
type Explanation struct {
	Solution Text                `json:"solution"`
	Options  []OptionExplanation `json:"options"`
}

// Question — задание целиком.
type Question struct {
	Type          Type
	Body          Body
	Answer        []string
	Explanation   Explanation
	NumericAnswer *NumericResponse
}

// Пределы — те же, что в договоре (api/openapi.yaml, Question): задание, которое договор не пропустит, не
// должно попасть в базу.
const (
	maxPrompt   = 4000
	maxSide     = 500
	maxOptionID = 16
	maxOption   = 500
)

// ErrInvalid — задание собрано неверно; подробность — в обёртке.
var ErrInvalid = errors.New("invalid question")

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(format, args...))
}

// Validate проверяет, что задание собрано по правилам своего типа, ключ указывает на варианты и каждый
// неверный вариант разобран (PRODUCT.md, «Разбор ошибок»).
func Validate(q Question) error {
	b := q.Body
	if b.Prompt == "" || utf8.RuneCountInString(b.Prompt) > maxPrompt {
		return invalid("prompt must be 1..%d characters", maxPrompt)
	}
	for _, s := range []string{b.Condition, b.QuantityA, b.QuantityB} {
		if utf8.RuneCountInString(s) > maxSide {
			return invalid("condition and quantities must be at most %d characters", maxSide)
		}
	}
	if err := validateMaterials(q); err != nil {
		return err
	}
	if err := validateShape(q); err != nil {
		return err
	}
	ids := map[string]int{} // вариант → номер группы
	for gi, g := range b.Groups {
		for _, o := range g.Options {
			if o.ID == "" || len(o.ID) > maxOptionID {
				return invalid("option id must be 1..%d bytes", maxOptionID)
			}
			if o.Text == "" || utf8.RuneCountInString(o.Text) > maxOption {
				return invalid("option %s text must be 1..%d characters", o.ID, maxOption)
			}
			if _, dup := ids[o.ID]; dup {
				return invalid("option id %s repeats", o.ID)
			}
			ids[o.ID] = gi
		}
	}
	if err := validateAnswer(q, ids); err != nil {
		return err
	}
	if err := validateExplanation(q, ids); err != nil {
		return err
	}
	return validateFormulas(q)
}

// validateFormulas — формулы \( … \) во всех полях, которые видит человек, записаны по правилам (#23).
func validateFormulas(q Question) error {
	fields := []struct{ name, text string }{
		{"prompt", q.Body.Prompt},
		{"condition", q.Body.Condition},
		{"quantity A", q.Body.QuantityA},
		{"quantity B", q.Body.QuantityB},
		{"solution ru", q.Explanation.Solution.Ru},
		{"solution en", q.Explanation.Solution.En},
	}
	for _, g := range q.Body.Groups {
		for _, o := range g.Options {
			fields = append(fields, struct{ name, text string }{"option " + o.ID, o.Text})
		}
	}
	for _, o := range q.Explanation.Options {
		fields = append(fields, struct{ name, text string }{"why not " + o.OptionID + " ru", o.Text.Ru}, struct{ name, text string }{"why not " + o.OptionID + " en", o.Text.En})
	}
	for _, f := range fields {
		if _, err := MathSegments(f.text); err != nil {
			return fmt.Errorf("%w: %s: %w", ErrInvalid, f.name, err)
		}
	}
	// Подписи графика, единицы у поля и текст RC клиенты рисуют простым текстом: формула там была бы сырой записью.
	plain := []string{}
	if f := q.Body.Figure; f != nil {
		plain = append(plain, f.Title, f.XLabel, f.YLabel, f.Unit, f.Description)
		plain = append(plain, f.Categories...)
		for _, s := range f.Series {
			plain = append(plain, s.Label)
		}
	}
	if n := q.Body.NumericEntry; n != nil {
		plain = append(plain, n.UnitBefore, n.UnitAfter)
	}
	if p := q.Body.Passage; p != nil {
		for _, paragraph := range p.Paragraphs {
			for _, s := range paragraph.Sentences {
				plain = append(plain, s.Text)
			}
		}
	}
	for _, text := range plain {
		if strings.Contains(text, `\(`) || strings.Contains(text, `\)`) {
			return fmt.Errorf("%w: %w: formulas are not drawn in figure labels, units and passages", ErrInvalid, ErrMath)
		}
	}
	return nil
}

// validateShape — число пропусков, групп, вариантов и ответов по типу, как в GRE.
func validateShape(q Question) error {
	b := q.Body
	blanks := strings.Count(b.Prompt, blank)
	sizes := make([]int, len(b.Groups))
	for i, g := range b.Groups {
		sizes[i] = len(g.Options)
	}
	switch q.Type {
	case TextCompletion:
		// Один пропуск — пять вариантов; два-три пропуска — по три на каждый.
		ok := slices.Equal(sizes, []int{5}) || slices.Equal(sizes, []int{3, 3}) || slices.Equal(sizes, []int{3, 3, 3})
		if !ok || blanks != len(sizes) || b.SelectCount != 1 {
			return invalid("text completion needs 1 blank with 5 options or 2-3 blanks with 3 options each")
		}
	case SentenceEquivalence:
		if !slices.Equal(sizes, []int{6}) || blanks != 1 || b.SelectCount != 2 {
			return invalid("sentence equivalence needs 1 blank, 6 options, 2 answers")
		}
	case QuantitativeComparison:
		if !slices.Equal(sizes, []int{4}) || b.SelectCount != 1 || b.QuantityA == "" || b.QuantityB == "" {
			return invalid("quantitative comparison needs quantities A and B and 4 options")
		}
	case MultipleChoiceMulti:
		if len(sizes) != 1 || sizes[0] < 2 || sizes[0] > 10 || b.SelectCount < 0 || b.SelectCount > sizes[0] {
			return invalid("multiple answers need 2..10 options and a valid selectCount")
		}
		if b.Passage != nil && sizes[0] != 3 {
			return invalid("reading multiple answers need 3 options")
		}
	case NumericEntry:
		if len(sizes) != 0 || b.SelectCount != 0 || b.NumericEntry == nil {
			return invalid("numeric entry needs no groups and a numeric format")
		}
	case SelectInPassage:
		if len(sizes) != 0 || b.SelectCount != 0 || b.Passage == nil {
			return invalid("select in passage needs a passage and no groups")
		}
	case MultipleChoice:
		if !slices.Equal(sizes, []int{5}) || b.SelectCount != 1 {
			return invalid("multiple choice needs 5 options and 1 answer")
		}
	default:
		return invalid("unknown question type %q", q.Type)
	}
	return nil
}

// validateAnswer — в каждой группе ровно selectCount верных.
func validateAnswer(q Question, ids map[string]int) error {
	if q.Type == NumericEntry {
		if len(q.Answer) != 0 || q.NumericAnswer == nil {
			return invalid("numeric entry needs a numeric key only")
		}
		if _, err := numericValue(*q.NumericAnswer, q.Body.NumericEntry.Format); err != nil {
			return invalid("numeric key: %v", err)
		}
		return nil
	}
	if q.NumericAnswer != nil {
		return invalid("numeric key outside numeric entry")
	}
	if q.Type == SelectInPassage {
		if len(q.Answer) != 1 || !hasSentence(q.Body.Passage, q.Answer[0]) {
			return invalid("key must name one passage sentence")
		}
		return nil
	}
	if q.Type == MultipleChoiceMulti && (len(q.Answer) == 0 || len(q.Answer) > 10) {
		return invalid("multiple answers need a nonempty key")
	}

	perGroup := make([]int, len(q.Body.Groups))
	seen := map[string]bool{}
	for _, id := range q.Answer {
		g, ok := ids[id]
		if !ok || seen[id] {
			return invalid("answer %q is not a distinct option", id)
		}
		seen[id] = true
		perGroup[g]++
	}
	for g, n := range perGroup {
		if (q.Type != MultipleChoiceMulti || q.Body.SelectCount != 0) && n != q.Body.SelectCount {
			return invalid("group %d has %d answers, want %d", g+1, n, q.Body.SelectCount)
		}
	}
	return nil
}

// validateExplanation — разбор на обоих языках, и у каждого неверного варианта своё «Почему не».
func validateExplanation(q Question, ids map[string]int) error {
	e := q.Explanation
	if e.Solution.Ru == "" || e.Solution.En == "" {
		return invalid("solution must be in Russian and English")
	}
	explained := map[string]bool{}
	for _, o := range e.Options {
		if _, ok := ids[o.OptionID]; !ok || slices.Contains(q.Answer, o.OptionID) || explained[o.OptionID] {
			return invalid("explanation for %q is not for a distinct wrong option", o.OptionID)
		}
		if o.Text.Ru == "" || o.Text.En == "" {
			return invalid("explanation for %s must be in Russian and English", o.OptionID)
		}
		explained[o.OptionID] = true
	}
	want := len(ids) - len(q.Answer)
	if q.Type == SelectInPassage {
		want = 0
	}
	if len(explained) != want {
		return invalid("%d of %d wrong options are explained", len(explained), want)
	}
	return nil
}

// ErrBadAnswer — ответ не подходит к заданию (чужой вариант, лишний выбор, «Не знаю» с выбором).
var ErrBadAnswer = errors.New("answer does not fit the question")

// checkOptions — ответ на задание с вариантами (ветка CheckResponse): ответ собран из вариантов задания, и верен
// ли он. Пустой ответ — «не ответил»: correct=false, ошибки нет. Верен только полный ответ: в Text Completion с
// тремя пропусками и в Sentence Equivalence балл, как в GRE, — лишь за все верные части. «Не знаю» вместе с
// выбором и другие формы ответа CheckResponse отклоняет раньше.
func checkOptions(q Question, optionIDs []string) (correct bool, err error) {
	group := map[string]int{}
	for gi, g := range q.Body.Groups {
		for _, o := range g.Options {
			group[o.ID] = gi
		}
	}
	perGroup := make([]int, len(q.Body.Groups))
	seen := map[string]bool{}
	for _, id := range optionIDs {
		g, ok := group[id]
		if !ok || seen[id] {
			return false, fmt.Errorf("%w: option %q", ErrBadAnswer, id)
		}
		seen[id] = true
		perGroup[g]++
		if (q.Type != MultipleChoiceMulti || q.Body.SelectCount != 0) && perGroup[g] > q.Body.SelectCount {
			return false, fmt.Errorf("%w: too many options in group %d", ErrBadAnswer, g+1)
		}
	}
	if len(optionIDs) != len(q.Answer) {
		return false, nil
	}
	for _, id := range q.Answer {
		if !seen[id] {
			return false, nil
		}
	}
	return true, nil
}

// Result — вопрос сессии после ответов: всё, что нужно для итога.
type Result struct {
	Position int
	TopicID  string
	Title    Text
	Answered bool // есть ответ любой формы — варианты, число, предложение (Response.Answered)
	DontKnow bool
	Correct  bool
}

// TopicToReview — тема из «Что повторить» (макет R15).
type TopicToReview struct {
	TopicID   string
	Title     Text
	Mistakes  int
	Positions []int
}

// Summary — итог тренировки.
type Summary struct {
	Correct    int
	Total      int
	Unanswered int
	Review     []TopicToReview
}

// maxReview — сколько тем в «Что повторить» (PRODUCT.md: 1–3 темы).
const maxReview = 3

// Summarize считает итог. Ошибка для «Что повторить» — неверный ответ, «Не знаю» и пропуск. Когда время
// «Проверки» вышло, неотвеченное — «не успел»: это не ошибка темы (решение Даши 06.10.2026).
func Summarize(results []Result, timedOut bool) Summary {
	s := Summary{Total: len(results)}
	byTopic := map[string]*TopicToReview{}
	var order []*TopicToReview
	for _, r := range results {
		if r.Correct {
			s.Correct++
			continue
		}
		if !r.Answered {
			s.Unanswered++
			if timedOut && !r.DontKnow {
				continue
			}
		}
		t := byTopic[r.TopicID]
		if t == nil {
			t = &TopicToReview{TopicID: r.TopicID, Title: r.Title}
			byTopic[r.TopicID] = t
			order = append(order, t)
		}
		t.Mistakes++
		t.Positions = append(t.Positions, r.Position)
	}
	// Больше ошибок — выше; поровну — какая встретилась раньше.
	slices.SortStableFunc(order, func(a, b *TopicToReview) int {
		if c := cmp.Compare(b.Mistakes, a.Mistakes); c != 0 {
			return c
		}
		return cmp.Compare(a.Positions[0], b.Positions[0])
	})
	for _, t := range order[:min(len(order), maxReview)] {
		s.Review = append(s.Review, *t)
	}
	return s
}
