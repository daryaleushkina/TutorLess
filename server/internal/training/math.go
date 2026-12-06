package training

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Формулы Quant (#23, решения Даши 05.12.2026): подмножество TeX внутри \( … \) в строковых полях задания и разбора.
// Сервер разбирает запись, чтобы битая формула не попала в базу; дерево — то же, что у клиентов
// (api/conformance/math.json). Строка без вёрстки и озвучка строятся на клиентах.

// ErrMath — запись формулы не по правилам.
var ErrMath = errors.New("invalid formula")

// MathNode — узел дерева формулы. Лист — K и T, узел с детьми — K и C.
type MathNode struct {
	K string     `json:"k"`
	T string     `json:"t,omitempty"`
	C []MathNode `json:"c,omitempty"`
}

var (
	mathASCIIOps = map[rune]string{
		'+': "+", '-': "−", '=': "=", '<': "<", '>': ">", '(': "(", ')': ")", '[': "[", ']': "]", ',': ",", ';': ";",
		':': ":", '!': "!", '/': "/", '.': ".", '\'': "′", '%': "%",
	}
	mathUnicodeOps = "−×÷·±≤≥≠≈°∠△∥⊥≅∼…′"
	mathUnicodeIDs = "πθαβ"
	mathCommandOps = map[string]string{
		"times": "×", "div": "÷", "cdot": "·", "pm": "±", "le": "≤", "leq": "≤", "ge": "≥", "geq": "≥", "ne": "≠",
		"neq": "≠", "approx": "≈", "angle": "∠", "triangle": "△", "parallel": "∥", "perp": "⊥", "cong": "≅", "sim": "∼",
		"degree": "°", "circ": "°", "ldots": "…", "dots": "…", "cdots": "…", "%": "%", "{": "{", "}": "}",
	}
	mathCommandIDs = map[string]string{"pi": "π", "theta": "θ", "alpha": "α", "beta": "β"}
	mathSpacing    = map[string]bool{",": true, ";": true, ":": true, "!": true, "quad": true, "qquad": true}
	mathIgnored    = map[string]bool{"left": true, "right": true}
	mathNumber     = regexp.MustCompile(`^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|^\.\d+`)
)

type mathParser struct {
	src []rune
	pos int
}

func mathErr(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrMath, fmt.Sprintf(format, args...))
}

// ParseMath — дерево формулы из записи внутри \( … \).
func ParseMath(source string) (MathNode, error) {
	if !utf8.ValidString(source) {
		return MathNode{}, mathErr("invalid UTF-8")
	}
	p := &mathParser{src: []rune(source)}
	items, err := p.row(0)
	if err != nil {
		return MathNode{}, err
	}
	if len(items) == 0 {
		return MathNode{}, mathErr("empty formula")
	}
	return MathNode{K: "row", C: items}, nil
}

func (p *mathParser) peek(offset int) rune {
	if p.pos+offset < len(p.src) {
		return p.src[p.pos+offset]
	}
	return 0
}

func (p *mathParser) skipSpaces() {
	for p.pos < len(p.src) && unicode.IsSpace(p.src[p.pos]) {
		p.pos++
	}
}

func (p *mathParser) startsWith(s string) bool {
	return strings.HasPrefix(string(p.src[p.pos:]), s)
}

func (p *mathParser) isBar() bool {
	return p.peek(0) == '|' || p.startsWith(`\lvert`) || p.startsWith(`\rvert`)
}

func (p *mathParser) consumeBar() {
	if p.peek(0) == '|' {
		p.pos++
	} else {
		p.pos += 6
	}
}

// row читает элементы до stop: '}' — конец группы, ']' — показателя корня, '|' — модуля, 0 — записи.
func (p *mathParser) row(stop rune) ([]MathNode, error) {
	items := []MathNode{}
	for {
		p.skipSpaces()
		if p.pos >= len(p.src) {
			if stop != 0 {
				return nil, mathErr("missing %q", stop)
			}
			return items, nil
		}
		ch := p.src[p.pos]
		switch {
		case (stop == '}' && ch == '}') || (stop == ']' && ch == ']'):
			p.pos++
			return items, nil
		case stop == '|' && p.isBar():
			p.consumeBar()
			return items, nil
		case ch == '}':
			return nil, mathErr(`unexpected "}"`)
		case ch == '^' || ch == '_':
			var err error
			if items, err = p.script(items, ch); err != nil {
				return nil, err
			}
		case ch == '{':
			p.pos++
			inner, err := p.row('}')
			if err != nil {
				return nil, err
			}
			p.skipSpaces()
			// Группа перед ^ или _ — основание целиком, как в TeX; иначе она только группирует.
			if next := p.peek(0); next == '^' || next == '_' {
				items = append(items, MathNode{K: "row", C: inner})
			} else {
				items = append(items, inner...)
			}
		case p.isBar():
			p.consumeBar()
			inner, err := p.row('|')
			if err != nil {
				return nil, err
			}
			if len(inner) == 0 {
				return nil, mathErr("empty absolute value")
			}
			items = append(items, MathNode{K: "abs", C: []MathNode{{K: "row", C: inner}}})
		default:
			atoms, err := p.atom(false)
			if err != nil {
				return nil, err
			}
			items = append(items, atoms...)
		}
	}
}

func isDigit(r rune) bool       { return r >= '0' && r <= '9' }
func isLatinLetter(r rune) bool { return (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') }

// atom — один элемент; single — аргумент без скобок: одна цифра, буква или команда (\frac12, x^2).
func (p *mathParser) atom(single bool) ([]MathNode, error) {
	ch := p.src[p.pos]
	if isDigit(ch) || (ch == '.' && isDigit(p.peek(1))) {
		if single {
			p.pos++
			return []MathNode{{K: "num", T: string(ch)}}, nil
		}
		match := mathNumber.FindString(string(p.src[p.pos:]))
		p.pos += utf8.RuneCountInString(match)
		return []MathNode{{K: "num", T: match}}, nil
	}
	if isLatinLetter(ch) {
		p.pos++
		return []MathNode{{K: "id", T: string(ch)}}, nil
	}
	if ch == '\\' {
		return p.command(single)
	}
	if op, ok := mathASCIIOps[ch]; ok {
		p.pos++
		return []MathNode{{K: "op", T: op}}, nil
	}
	if strings.ContainsRune(mathUnicodeOps, ch) {
		p.pos++
		return []MathNode{{K: "op", T: string(ch)}}, nil
	}
	if strings.ContainsRune(mathUnicodeIDs, ch) {
		p.pos++
		return []MathNode{{K: "id", T: string(ch)}}, nil
	}
	return nil, mathErr("unsupported character %q", ch)
}

func (p *mathParser) command(single bool) ([]MathNode, error) {
	start := p.pos + 1
	end := start
	for end < len(p.src) && isLatinLetter(p.src[end]) {
		end++
	}
	if end == start {
		if start >= len(p.src) {
			return nil, mathErr(`lone "\"`)
		}
		end = start + 1
	}
	name := string(p.src[start:end])
	p.pos = end
	switch name {
	case "frac", "dfrac", "tfrac":
		num, err := p.arg()
		if err != nil {
			return nil, err
		}
		den, err := p.arg()
		if err != nil {
			return nil, err
		}
		return []MathNode{{K: "frac", C: []MathNode{num, den}}}, nil
	case "sqrt":
		p.skipSpaces()
		if p.peek(0) == '[' {
			p.pos++
			index, err := p.row(']')
			if err != nil {
				return nil, err
			}
			if len(index) == 0 {
				return nil, mathErr("empty root index")
			}
			body, err := p.arg()
			if err != nil {
				return nil, err
			}
			return []MathNode{{K: "root", C: []MathNode{{K: "row", C: index}, body}}}, nil
		}
		body, err := p.arg()
		if err != nil {
			return nil, err
		}
		return []MathNode{{K: "sqrt", C: []MathNode{body}}}, nil
	case "overline":
		body, err := p.arg()
		if err != nil {
			return nil, err
		}
		return []MathNode{{K: "over", C: []MathNode{body}}}, nil
	case "text", "mathrm":
		value, err := p.rawGroup()
		if err != nil {
			return nil, err
		}
		return []MathNode{{K: "text", T: value}}, nil
	}
	if mathSpacing[name] || mathIgnored[name] {
		if single {
			return nil, mathErr(`"\%s" is not an argument`, name)
		}
		return nil, nil
	}
	if op, ok := mathCommandOps[name]; ok {
		return []MathNode{{K: "op", T: op}}, nil
	}
	if id, ok := mathCommandIDs[name]; ok {
		return []MathNode{{K: "id", T: id}}, nil
	}
	return nil, mathErr(`unknown command "\%s"`, name)
}

func (p *mathParser) rawGroup() (string, error) {
	p.skipSpaces()
	if p.peek(0) != '{' {
		return "", mathErr(`"\text" needs {…}`)
	}
	for end := p.pos + 1; end < len(p.src); end++ {
		if p.src[end] == '}' {
			value := string(p.src[p.pos+1 : end])
			if strings.TrimSpace(value) == "" {
				return "", mathErr("empty text")
			}
			p.pos = end + 1
			return value, nil
		}
	}
	return "", mathErr(`missing "}"`)
}

func (p *mathParser) arg() (MathNode, error) {
	p.skipSpaces()
	if p.pos >= len(p.src) {
		return MathNode{}, mathErr("missing argument")
	}
	if p.peek(0) == '{' {
		p.pos++
		inner, err := p.row('}')
		if err != nil {
			return MathNode{}, err
		}
		if len(inner) == 0 {
			return MathNode{}, mathErr("empty argument")
		}
		return MathNode{K: "row", C: inner}, nil
	}
	if ch := p.peek(0); ch == '}' || ch == '^' || ch == '_' || ch == ']' {
		return MathNode{}, mathErr("missing argument")
	}
	items, err := p.atom(true)
	if err != nil {
		return MathNode{}, err
	}
	if len(items) != 1 {
		return MathNode{}, mathErr("missing argument")
	}
	return MathNode{K: "row", C: items}, nil
}

func (p *mathParser) script(items []MathNode, mark rune) ([]MathNode, error) {
	p.pos++
	if len(items) == 0 {
		return nil, mathErr("%q without a base", mark)
	}
	base := items[len(items)-1]
	items = items[:len(items)-1]
	value, err := p.arg()
	if err != nil {
		return nil, err
	}
	// x^\circ — градусы, а не степень.
	if mark == '^' && len(value.C) == 1 && value.C[0].K == "op" && value.C[0].T == "°" {
		return append(items, base, value.C[0]), nil
	}
	switch {
	case base.K == "sup" && mark == '_':
		return append(items, MathNode{K: "subsup", C: []MathNode{base.C[0], value, base.C[1]}}), nil
	case base.K == "sub" && mark == '^':
		return append(items, MathNode{K: "subsup", C: []MathNode{base.C[0], base.C[1], value}}), nil
	case base.K == "sup" || base.K == "sub" || base.K == "subsup":
		return nil, mathErr("double %q", mark)
	}
	kind := "sub"
	if mark == '^' {
		kind = "sup"
	}
	return append(items, MathNode{K: kind, C: []MathNode{base, value}}), nil
}

// MathSegment — кусок текста поля: обычный текст или формула.
type MathSegment struct {
	Text string `json:"text,omitempty"`
	Math string `json:"math,omitempty"`
}

// MathSegments делит текст поля на текст и формулы \( … \); любая битая формула или разметка — ErrMath.
func MathSegments(text string) ([]MathSegment, error) {
	out := []MathSegment{}
	pos := 0
	for {
		rest := text[pos:]
		open := strings.Index(rest, `\(`)
		stray := strings.Index(rest, `\)`)
		if stray >= 0 && (open < 0 || stray < open) {
			return nil, mathErr(`"\)" without "\("`)
		}
		if open < 0 {
			if rest != "" {
				out = append(out, MathSegment{Text: rest})
			}
			return out, nil
		}
		if open > 0 {
			out = append(out, MathSegment{Text: rest[:open]})
		}
		closeAt := strings.Index(rest[open+2:], `\)`)
		if closeAt < 0 {
			return nil, mathErr(`"\(" without "\)"`)
		}
		source := rest[open+2 : open+2+closeAt]
		if strings.Contains(source, `\(`) {
			return nil, mathErr("nested formula")
		}
		if _, err := ParseMath(source); err != nil {
			return nil, err
		}
		out = append(out, MathSegment{Math: source})
		pos += open + 2 + closeAt + 2
	}
}
