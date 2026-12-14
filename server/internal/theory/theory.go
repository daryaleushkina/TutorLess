// Package theory — теория GRE по темам (макет R18, решения Даши 07.12.2026): статья на тему заданий, в ней 1–3
// раздела с сутью, приёмом по шагам, ловушками, двумя разобранными примерами, таблицами, схемами и мини-проверкой.
// Файл статей готовит приватный репозиторий контента (gre/theory, формат — FORMAT.md там же) и проверяет своим
// check_theory.py; сервер повторяет те же правила, потому что статья — платный контент, который клиенты рисуют
// из разобранного дерева: битая формула, чужой элемент схемы или неверная мини-проверка не должны попасть в базу.
package theory

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/daryaleushkina/greprepapp/server/internal/strictjson"
	"github.com/daryaleushkina/greprepapp/server/internal/theory/svgcheck"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// Kind — вид блока раздела.
type Kind string

const (
	KindText    Kind = "text"
	KindSteps   Kind = "steps"
	KindTraps   Kind = "traps"
	KindTable   Kind = "table"
	KindExample Kind = "example"
	KindDiagram Kind = "diagram"
	KindCheck   Kind = "check"
)

// File — файл статей: {"articles": [...]}.
type File struct {
	Articles []Article `json:"articles"`
}

// Article — статья одной темы; заголовок страницы — название темы из базы, в файле его нет.
type Article struct {
	Topic    string    `json:"topic"`
	Minutes  int       `json:"minutes"`
	Sections []Section `json:"sections"`
}

// Section — раздел статьи; блоки — в порядке на экране.
type Section struct {
	ID     string        `json:"id"`
	Title  training.Text `json:"title"`
	Blocks []Block       `json:"blocks"`
}

// Block — блок раздела. Одна плоская структура, как TheoryBlock в договоре: у каждого вида — свои поля, поле
// чужого вида — ошибка (fieldsOf).
type Block struct {
	Kind     Kind              `json:"kind"`
	Text     *training.Text    `json:"text,omitempty"`
	Items    []training.Text   `json:"items,omitempty"`
	Head     []training.Text   `json:"head,omitempty"`
	Rows     [][]training.Text `json:"rows,omitempty"`
	Prompt   string            `json:"prompt,omitempty"`
	Solution *training.Text    `json:"solution,omitempty"`
	SVG      string            `json:"svg,omitempty"`
	Alt      *training.Text    `json:"alt,omitempty"`
	Caption  *training.Text    `json:"caption,omitempty"`
	Question *Check            `json:"question,omitempty"`
}

// Check — мини-проверка: задание в формате пакета, но без темы, сложности и общих материалов. Тема и раздел — у
// статьи, сложность — easy: проверка учит приёму раздела, а не трудности экзамена.
type Check struct {
	ID            uuid.UUID                 `json:"id"`
	Type          training.Type             `json:"type"`
	Body          training.Body             `json:"body"`
	Answer        []string                  `json:"answer"`
	NumericAnswer *training.NumericResponse `json:"numericAnswer,omitempty"`
	Explanation   training.Explanation      `json:"explanation"`
}

// Question — мини-проверка в виде правил тренировки: её показывают и проверяют так же, как задание.
func (c Check) Question() training.Question {
	return training.Question{Type: c.Type, Body: c.Body, Answer: c.Answer, NumericAnswer: c.NumericAnswer, Explanation: c.Explanation}
}

// Пределы — те же, что в договоре (api/openapi.yaml, TheoryArticle и соседние схемы): статья, которую договор не
// пропустит, не должна попасть в базу.
const (
	minMinutes   = 1
	maxMinutes   = 8
	maxSections  = 3
	maxBlocks    = 40
	maxTopicID   = 64
	maxText      = 4000
	maxPrompt    = 4000
	maxTableCols = 6
	maxTableRows = 20
	minSteps     = 2
	maxSteps     = 6
	minTraps     = 2
	maxTraps     = 5
	minExamples  = 2
	minChecks    = 1
	maxChecks    = 2
)

// CheckDifficulty — сложность мини-проверки статьи: она показывается заданием, а сложности в статье нет.
const CheckDifficulty = training.DifficultyEasy

// checkTypes — виды мини-проверки (FORMAT.md): без выбора предложения — у проверки нет общего текста.
var checkTypes = map[training.Type]bool{
	training.MultipleChoice: true, training.MultipleChoiceMulti: true, training.NumericEntry: true,
	training.QuantitativeComparison: true, training.TextCompletion: true, training.SentenceEquivalence: true,
}

// sectionID — короткий латинский слаг, как в check_theory.py: по нему клиент держит место на странице.
var sectionID = regexp.MustCompile(`^[a-z0-9-]{2,40}$`)

// fieldsOf — какие поля бывают у блока каждого вида.
var fieldsOf = map[Kind][]string{
	KindText:    {"text"},
	KindSteps:   {"items"},
	KindTraps:   {"items"},
	KindTable:   {"head", "rows"},
	KindExample: {"prompt", "solution"},
	KindDiagram: {"svg", "alt", "caption"},
	KindCheck:   {"question"},
}

// Parse разбирает файл статей: лишнее поле или данные после объекта — ошибка, а не молча выброшенный контент.
func Parse(data []byte) (File, error) {
	f, err := strictjson.Decode[File](data)
	if err != nil {
		return File{}, fmt.Errorf("decode theory: %w", err)
	}
	if err := Validate(f); err != nil {
		return File{}, err
	}
	return f, nil
}

// Validate проверяет файл целиком по правилам FORMAT.md, которые можно проверить без базы. Что тема есть и
// мини-проверки подходят к её разделу, проверяет Apply.
func Validate(f File) error {
	if len(f.Articles) == 0 {
		return errors.New("theory file has no articles")
	}
	topics := map[string]bool{}
	checks := map[uuid.UUID]string{}
	for _, a := range f.Articles {
		if a.Topic == "" || utf8.RuneCountInString(a.Topic) > maxTopicID {
			return fmt.Errorf("article %q: topic must be 1..%d characters", a.Topic, maxTopicID)
		}
		if topics[a.Topic] {
			return fmt.Errorf("duplicate article for topic %s", a.Topic)
		}
		topics[a.Topic] = true
		if err := validateArticle(a, checks); err != nil {
			return fmt.Errorf("article %s: %w", a.Topic, err)
		}
	}
	return nil
}

func validateArticle(a Article, checks map[uuid.UUID]string) error {
	if a.Minutes < minMinutes || a.Minutes > maxMinutes {
		return fmt.Errorf("minutes must be %d..%d", minMinutes, maxMinutes)
	}
	if len(a.Sections) == 0 || len(a.Sections) > maxSections {
		return fmt.Errorf("an article needs 1..%d sections", maxSections)
	}
	ids := map[string]bool{}
	for _, s := range a.Sections {
		if !sectionID.MatchString(s.ID) {
			return fmt.Errorf("section id %q must be a slug of 2..40 lowercase latin letters, digits and dashes", s.ID)
		}
		if ids[s.ID] {
			return fmt.Errorf("duplicate section %s", s.ID)
		}
		ids[s.ID] = true
		if err := validateSection(a.Topic, s, checks); err != nil {
			return fmt.Errorf("section %s: %w", s.ID, err)
		}
	}
	return nil
}

func validateSection(topic string, s Section, checks map[uuid.UUID]string) error {
	if err := richText("title", s.Title); err != nil {
		return err
	}
	if len(s.Blocks) > maxBlocks {
		return fmt.Errorf("at most %d blocks", maxBlocks)
	}
	count := map[Kind]int{}
	for i, b := range s.Blocks {
		if err := validateBlock(b, checks); err != nil {
			return fmt.Errorf("block %d (%s): %w", i+1, b.Kind, err)
		}
		// Мини-проверки закрывают раздел (FORMAT.md, «Раздел»; TheorySection.blocks в договоре): клиенты рисуют
		// блоки по порядку, и проверка посреди раздела спрашивала бы о том, что ещё не объяснено.
		if count[KindCheck] > 0 && b.Kind != KindCheck {
			return fmt.Errorf("block %d (%s): checks go at the end of a section", i+1, b.Kind)
		}
		if b.Kind == KindCheck {
			checks[b.Question.ID] = topic
		}
		count[b.Kind]++
	}
	// Состав раздела — FORMAT.md, «Раздел»: суть, приём, ловушки, два примера и 1–2 мини-проверки.
	for _, k := range []Kind{KindText, KindSteps, KindTraps} {
		if count[k] == 0 {
			return fmt.Errorf("a section needs a %s block", k)
		}
	}
	if count[KindExample] < minExamples {
		return fmt.Errorf("a section needs %d examples", minExamples)
	}
	if count[KindCheck] < minChecks || count[KindCheck] > maxChecks {
		return fmt.Errorf("a section needs %d..%d checks", minChecks, maxChecks)
	}
	return nil
}

// present — какие поля блока заполнены.
func present(b Block) []string {
	var out []string
	add := func(ok bool, name string) {
		if ok {
			out = append(out, name)
		}
	}
	add(b.Text != nil, "text")
	add(b.Items != nil, "items")
	add(b.Head != nil, "head")
	add(b.Rows != nil, "rows")
	add(b.Prompt != "", "prompt")
	add(b.Solution != nil, "solution")
	add(b.SVG != "", "svg")
	add(b.Alt != nil, "alt")
	add(b.Caption != nil, "caption")
	add(b.Question != nil, "question")
	return out
}

func validateBlock(b Block, checks map[uuid.UUID]string) error {
	allowed, ok := fieldsOf[b.Kind]
	if !ok {
		return fmt.Errorf("unknown block kind %q", b.Kind)
	}
	// Поле чужого вида клиент не покажет: в файле это ошибка составителя, а не лишние данные.
	for _, f := range present(b) {
		if !slices.Contains(allowed, f) {
			return fmt.Errorf("field %s does not belong to a %s block", f, b.Kind)
		}
	}
	switch b.Kind {
	case KindText:
		if b.Text == nil {
			return errors.New("text is required")
		}
		return richText("text", *b.Text)
	case KindSteps:
		return list(b.Items, minSteps, maxSteps)
	case KindTraps:
		return list(b.Items, minTraps, maxTraps)
	case KindTable:
		return table(b.Head, b.Rows)
	case KindExample:
		if strings.TrimSpace(b.Prompt) == "" || utf8.RuneCountInString(b.Prompt) > maxPrompt {
			return fmt.Errorf("prompt must be 1..%d characters", maxPrompt)
		}
		if _, err := training.MathSegments(b.Prompt); err != nil {
			return fmt.Errorf("prompt: %w", err)
		}
		if b.Solution == nil {
			return errors.New("solution is required")
		}
		return richText("solution", *b.Solution)
	case KindDiagram:
		if err := svgcheck.Validate(b.SVG); err != nil {
			return err
		}
		if b.Alt == nil {
			return errors.New("alt is required")
		}
		// alt читает экранный диктор как есть: формула там прозвучала бы сырой записью.
		if err := plainText("alt", *b.Alt); err != nil {
			return err
		}
		if b.Caption != nil {
			return richText("caption", *b.Caption)
		}
		return nil
	default: // KindCheck
		if b.Question == nil {
			return errors.New("question is required")
		}
		return validateCheck(*b.Question, checks)
	}
}

func validateCheck(c Check, checks map[uuid.UUID]string) error {
	// id нужен клиенту, чтобы держать ответ на проверку; повтор в файле — две проверки с одним состоянием.
	if err := training.ContentID("check", c.ID); err != nil {
		return err
	}
	if topic, dup := checks[c.ID]; dup {
		return fmt.Errorf("check %s repeats (first in %s)", c.ID, topic)
	}
	if !checkTypes[c.Type] {
		return fmt.Errorf("check %s: type %q is not allowed in theory", c.ID, c.Type)
	}
	// Отрывок Reading — прямо в prompt (FORMAT.md): общих текстов и рисунков у статьи нет.
	if c.Body.Passage != nil || c.Body.Figure != nil {
		return fmt.Errorf("check %s: no passage or figure in theory", c.ID)
	}
	if err := training.Validate(c.Question()); err != nil {
		return fmt.Errorf("check %s: %w", c.ID, err)
	}
	return nil
}

// fitsTopic — мини-проверка того же экзамена и раздела, что тема статьи: Quant-вопрос в теме Verbal клиент
// показал бы не тем экраном.
func fitsTopic(c Check, exam string, section training.Section) bool {
	return training.ExamOf(c.Type) == exam && training.FitsSection(c.Type, section)
}

// richText — строка на двух языках с формулами \( … \) (training.MathSegments): обе непустые и в пределе.
func richText(name string, t training.Text) error {
	return bilingual(name, t, func(s string) error {
		_, err := training.MathSegments(s)
		return err
	})
}

// plainText — строка на двух языках без формул: поле рисуется простым текстом, и разметка \( … \) была бы видна как есть.
func plainText(name string, t training.Text) error {
	return bilingual(name, t, func(s string) error {
		if strings.Contains(s, `\(`) || strings.Contains(s, `\)`) {
			return fmt.Errorf("%w: formulas are not drawn here", training.ErrMath)
		}
		return nil
	})
}

// bilingual — обе строки непустые, в пределе и проходят check.
func bilingual(name string, t training.Text, check func(string) error) error {
	for _, v := range []struct{ lang, s string }{{"ru", t.Ru}, {"en", t.En}} {
		if strings.TrimSpace(v.s) == "" || utf8.RuneCountInString(v.s) > maxText {
			return fmt.Errorf("%s %s must be 1..%d characters", name, v.lang, maxText)
		}
		if err := check(v.s); err != nil {
			return fmt.Errorf("%s %s: %w", name, v.lang, err)
		}
	}
	return nil
}

func list(items []training.Text, lo, hi int) error {
	if len(items) < lo || len(items) > hi {
		return fmt.Errorf("needs %d..%d items", lo, hi)
	}
	for i, it := range items {
		if err := richText(fmt.Sprintf("item %d", i+1), it); err != nil {
			return err
		}
	}
	return nil
}

func table(head []training.Text, rows [][]training.Text) error {
	if len(head) == 0 || len(head) > maxTableCols {
		return fmt.Errorf("a table needs 1..%d columns", maxTableCols)
	}
	if len(rows) == 0 || len(rows) > maxTableRows {
		return fmt.Errorf("a table needs 1..%d rows", maxTableRows)
	}
	for i, h := range head {
		if err := richText(fmt.Sprintf("head %d", i+1), h); err != nil {
			return err
		}
	}
	for r, row := range rows {
		if len(row) != len(head) {
			return fmt.Errorf("row %d has %d cells, the head has %d", r+1, len(row), len(head))
		}
		for c, cell := range row {
			if err := richText(fmt.Sprintf("row %d cell %d", r+1, c+1), cell); err != nil {
				return err
			}
		}
	}
	return nil
}
