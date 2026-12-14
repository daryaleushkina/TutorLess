// Package svgcheck — проверка схемы статьи теории: подмножество SVG (FORMAT.md, «Схема — подмножество SVG»). Клиент
// рисует её из разобранного дерева, а не вставкой разметки, поэтому здесь — белый список: элемент, атрибут, класс или
// значение не из списка — отказ импорта. Цветов в схеме нет: их задаёт тема приложения через классы.
package svgcheck

import (
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"unicode/utf8"
)

// maxSVG — предел разметки схемы, как TheoryBlock.svg в договоре.
const maxSVG = 20000

const (
	svgNamespace = "http://www.w3.org/2000/svg"
	maxViewBox   = 640
	// maxDepth — вложенность элементов: клиенты обходят дерево рекурсивно.
	maxDepth = 16
)

// svgChildren — какие элементы бывают внутри какого. Фигуры пустые, в подписи — только tspan: клиент рисует
// дерево, и элемент в неожиданном месте он бы молча пропустил.
var svgChildren = map[string][]string{
	"svg":   {"g", "line", "polyline", "polygon", "path", "circle", "ellipse", "rect", "text"},
	"g":     {"g", "line", "polyline", "polygon", "path", "circle", "ellipse", "rect", "text"},
	"text":  {"tspan"},
	"tspan": nil, "line": nil, "polyline": nil, "polygon": nil, "path": nil, "circle": nil, "ellipse": nil, "rect": nil,
}

// svgClasses — классы схемы: каждый клиент сопоставляет их своей теме.
var svgClasses = map[string]bool{
	"line": true, "thin": true, "dashed": true, "bold": true, "accent": true, "area": true, "area-accent": true,
	"point": true, "label": true, "label-small": true, "label-accent": true, "muted": true,
}

// svgShapes — фигуры: каждой нужен штрих или заливка (svgPaint). Подписи text и tspan цвет берут из темы сами.
var svgShapes = map[string]bool{
	"line": true, "polyline": true, "polygon": true, "path": true, "circle": true, "ellipse": true, "rect": true,
}

// svgPaint — классы, которые делают фигуру видимой (правило SVG_VISIBLE в check_theory.py): штрих дают line, accent
// и muted, заливку — area, area-accent и point; thin, dashed и bold только меняют линию. На вебе у корня схемы
// fill и stroke none (Theory.module.css), так что фигура с одними thin или dashed не рисуется вовсе.
var svgPaint = map[string]bool{"line": true, "accent": true, "muted": true, "area": true, "area-accent": true, "point": true}

// svgFrame — открытый элемент схемы: его имя и есть ли штрих или заливка у него самого или у его групп. Классы
// группы действуют на фигуры внутри: на вебе stroke и fill наследуются по CSS, у Apple классы складываются.
type svgFrame struct {
	name    string
	painted bool
}

// svgAttr — проверка значения атрибута; nil — атрибут не из белого списка.
var svgAttr = map[string]func(string) error{
	"x": anyNumber, "y": anyNumber, "x1": anyNumber, "y1": anyNumber, "x2": anyNumber, "y2": anyNumber,
	"cx": anyNumber, "cy": anyNumber, "dx": anyNumber, "dy": anyNumber,
	"r": size, "rx": size, "ry": size, "width": size, "height": size,
	"points": points, "d": pathData, "transform": transform,
	"text-anchor":       oneOf("start", "middle", "end"),
	"dominant-baseline": oneOf("auto", "middle", "central", "hanging", "alphabetic"),
	"class":             classes,
}

// Validate проверяет схему по белому списку: корень <svg viewBox="0 0 W H"> (W, H ≤ 640) без width и height,
// разрешённые элементы, атрибуты, классы и значения (грамматика значений — values.go), transform — только translate
// и rotate; у каждой фигуры — штрих или заливка от своего класса или класса группы (svgPaint). Из сущностей — только
// пять встроенных в XML (&lt; &gt; &amp; &quot; &apos;): числовые ссылки прятали бы невидимые символы; CDATA нет.
func Validate(svg string) error {
	if strings.TrimSpace(svg) == "" || utf8.RuneCountInString(svg) > maxSVG {
		return fmt.Errorf("svg must be 1..%d characters", maxSVG)
	}
	if strings.Contains(svg, "&#") {
		return errors.New("svg: character references are not allowed, write the character itself")
	}
	// CDATA разбор Go отдаёт обычным текстом, а разборы клиентов — по-разному; в схеме он не нужен. Вне CDATA «<» в
	// разметке бывает только в тегах, так что подстрока его и означает.
	if strings.Contains(svg, "<![CDATA[") {
		return errors.New("svg: CDATA sections are not allowed, escape < as &lt;")
	}
	dec := xml.NewDecoder(strings.NewReader(svg))
	dec.Strict = true
	var stack []svgFrame
	root := false
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("svg does not parse: %w", err)
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if len(stack) == 0 && root {
				return errors.New("svg: one root element only")
			}
			if err := svgElement(t, stack); err != nil {
				return err
			}
			painted, err := svgPainted(t, stack)
			if err != nil {
				return err
			}
			root = true
			stack = append(stack, svgFrame{name: t.Name.Local, painted: painted})
		case xml.EndElement:
			stack = stack[:len(stack)-1]
		case xml.CharData:
			if len(stack) == 0 || (stack[len(stack)-1].name != "text" && stack[len(stack)-1].name != "tspan") {
				if strings.TrimSpace(string(t)) != "" {
					return errors.New("svg: text outside <text> and <tspan>")
				}
				continue
			}
			// В подписях схемы формулы не верстаются: подпись — простой текст (°, ², √, π, −, ≤).
			if strings.Contains(string(t), `\(`) || strings.Contains(string(t), `\)`) {
				return errors.New("svg: formulas are not drawn in diagram labels")
			}
		case xml.Comment:
			return errors.New("svg: comments are not allowed")
		case xml.ProcInst:
			return errors.New("svg: processing instructions are not allowed")
		case xml.Directive:
			return errors.New("svg: DOCTYPE and other directives are not allowed")
		}
	}
	if !root {
		return errors.New("svg: no root element")
	}
	return nil
}

func svgElement(t xml.StartElement, stack []svgFrame) error {
	name := t.Name.Local
	// Пространство имён — только SVG (xmlns на корне) или никакого: префиксы (xlink:, svg:) не разрешены.
	if t.Name.Space != "" && t.Name.Space != svgNamespace {
		return fmt.Errorf("svg: element %s:%s is not allowed", t.Name.Space, name)
	}
	if _, ok := svgChildren[name]; !ok {
		return fmt.Errorf("svg: element <%s> is not allowed", name)
	}
	if len(stack) >= maxDepth {
		return fmt.Errorf("svg: elements nested deeper than %d", maxDepth)
	}
	if len(stack) == 0 {
		if name != "svg" {
			return errors.New("svg: the root must be <svg>")
		}
		return svgRoot(t)
	}
	parent := stack[len(stack)-1].name
	if !slices.Contains(svgChildren[parent], name) {
		return fmt.Errorf("svg: <%s> is not allowed inside <%s>", name, parent)
	}
	attrs, err := attributes(t)
	if err != nil {
		return err
	}
	for _, a := range attrs {
		check := svgAttr[a.key]
		if check == nil {
			return fmt.Errorf("svg: attribute %s on <%s> is not allowed", a.key, name)
		}
		if err := check(a.value); err != nil {
			return fmt.Errorf("svg: <%s %s=%q>: %w", name, a.key, a.value, err)
		}
	}
	return nil
}

// attr — атрибут элемента: ключ «пространство:имя» (без пространства — имя) и значение.
type attr struct{ key, value string }

// attributes — атрибуты элемента; повтор — отказ: XML-разбор Go его пропускает, а разбор в браузере и на устройствах —
// нет.
func attributes(t xml.StartElement) ([]attr, error) {
	out := make([]attr, 0, len(t.Attr))
	seen := map[string]bool{}
	for _, a := range t.Attr {
		key := a.Name.Local
		if a.Name.Space != "" {
			key = a.Name.Space + ":" + key
		}
		if seen[key] {
			return nil, fmt.Errorf("svg: attribute %s repeats on <%s>", key, t.Name.Local)
		}
		seen[key] = true
		out = append(out, attr{key: key, value: a.Value})
	}
	return out, nil
}

// svgPainted — есть ли штрих или заливка у элемента: свой класс из svgPaint или такой же у одной из его групп.
// Фигура без них — отказ: клиенты рисуют её по-разному (Android — линией по умолчанию), а на вебе её нет вовсе.
// Атрибуты элемента уже проверил svgElement, у корня класса не бывает.
func svgPainted(t xml.StartElement, stack []svgFrame) (bool, error) {
	painted := len(stack) > 0 && stack[len(stack)-1].painted
	var class string
	for _, a := range t.Attr {
		if a.Name.Space == "" && a.Name.Local == "class" {
			class = a.Value
		}
	}
	for c := range strings.FieldsSeq(class) {
		painted = painted || svgPaint[c]
	}
	if svgShapes[t.Name.Local] && !painted {
		return false, fmt.Errorf("svg: <%s class=%q> draws nothing: it needs a stroke (line, accent, muted) or a fill "+
			"(area, area-accent, point) of its own or from a group; thin, dashed and bold only change the line", t.Name.Local, class)
	}
	return painted, nil
}

// svgRoot — у корня только viewBox «0 0 W H» и необязательный xmlns SVG: размер на экране задаёт клиент.
func svgRoot(t xml.StartElement) error {
	var box string
	attrs, err := attributes(t)
	if err != nil {
		return err
	}
	for _, a := range attrs {
		switch {
		case a.key == "viewBox":
			box = a.value
		case a.key == "xmlns" && a.value == svgNamespace:
		default:
			return fmt.Errorf("svg: attribute %s on <svg> is not allowed", a.key)
		}
	}
	if err := viewBox(box); err != nil {
		return fmt.Errorf("svg: %w", err)
	}
	return nil
}

func oneOf(values ...string) func(string) error {
	return func(v string) error {
		if !slices.Contains(values, v) {
			return fmt.Errorf("must be one of %s", strings.Join(values, ", "))
		}
		return nil
	}
}

func classes(v string) error {
	names := strings.Fields(v)
	if len(names) == 0 {
		return errors.New("empty class")
	}
	for _, c := range names {
		if !svgClasses[c] {
			return fmt.Errorf("class %q is not allowed", c)
		}
	}
	return nil
}
