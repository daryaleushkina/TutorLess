package theory

import (
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Схема статьи — подмножество SVG (FORMAT.md, «Схема — подмножество SVG»). Клиент рисует её из разобранного
// дерева, а не вставкой разметки, поэтому здесь — белый список: элемент, атрибут, класс или значение не из списка
// — отказ импорта. Цветов в схеме нет: их задаёт тема приложения через классы.

// MaxSVG — предел разметки схемы, как TheoryBlock.svg в договоре.
const MaxSVG = 20000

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

var (
	svgNumber = `-?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)`
	// Координата и размер — одно число: так их разбирает любой клиент.
	numberValue = regexp.MustCompile(`^` + svgNumber + `$`)
	viewBoxRe   = regexp.MustCompile(`^0 0 (` + svgNumber + `) (` + svgNumber + `)$`)
	// Путь — только команды и числа; разбирает его клиент.
	pathData = regexp.MustCompile(`^\s*[Mm][MmLlHhVvCcSsQqTtAaZz0-9.,eE+\-\s]*$`)
	pointsRe = regexp.MustCompile(svgNumber)
	pointsOK = regexp.MustCompile(`^[0-9.,\s-]+$`)
	// transform — цепочка translate(...) и rotate(...).
	transformCall = regexp.MustCompile(`^\s*(translate|rotate)\(([^()]*)\)`)
	argsSplit     = regexp.MustCompile(`[\s,]+`)
)

// svgAttr — проверка значения атрибута; nil — атрибут не из белого списка.
var svgAttr = map[string]func(string) error{
	"x": anyNumber, "y": anyNumber, "x1": anyNumber, "y1": anyNumber, "x2": anyNumber, "y2": anyNumber,
	"cx": anyNumber, "cy": anyNumber, "dx": anyNumber, "dy": anyNumber,
	"r": size, "rx": size, "ry": size, "width": size, "height": size,
	"points": points, "d": path, "transform": transform,
	"text-anchor":       oneOf("start", "middle", "end"),
	"dominant-baseline": oneOf("auto", "middle", "central", "hanging", "alphabetic"),
	"class":             classes,
}

// ValidateSVG проверяет схему по белому списку: корень <svg viewBox="0 0 W H"> (W, H ≤ 640) без width и height,
// разрешённые элементы, атрибуты, классы и значения, transform — только translate и rotate. Из сущностей — только
// пять встроенных в XML (&lt; &gt; &amp; &quot; &apos;): числовые ссылки прятали бы невидимые символы.
func ValidateSVG(svg string) error {
	if strings.TrimSpace(svg) == "" || utf8.RuneCountInString(svg) > MaxSVG {
		return fmt.Errorf("svg must be 1..%d characters", MaxSVG)
	}
	if strings.Contains(svg, "&#") {
		return errors.New("svg: character references are not allowed, write the character itself")
	}
	dec := xml.NewDecoder(strings.NewReader(svg))
	dec.Strict = true
	var stack []string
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
			root = true
			stack = append(stack, t.Name.Local)
		case xml.EndElement:
			stack = stack[:len(stack)-1]
		case xml.CharData:
			if len(stack) == 0 || (stack[len(stack)-1] != "text" && stack[len(stack)-1] != "tspan") {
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

func svgElement(t xml.StartElement, stack []string) error {
	name := t.Name.Local
	// Пространство имён — только SVG (xmlns на корне) или никакого: префиксы (xlink:, svg:) не разрешены.
	if t.Name.Space != "" && t.Name.Space != svgNamespace {
		return fmt.Errorf("svg: element %s:%s is not allowed", t.Name.Space, name)
	}
	if _, ok := svgChildren[name]; !ok && name != "svg" {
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
	parent := stack[len(stack)-1]
	if !slices.Contains(svgChildren[parent], name) {
		return fmt.Errorf("svg: <%s> is not allowed inside <%s>", name, parent)
	}
	seen := map[string]bool{}
	for _, a := range t.Attr {
		key := a.Name.Local
		if a.Name.Space != "" {
			key = a.Name.Space + ":" + key
		}
		// Повтор атрибута XML-разбор Go пропускает, а разбор в браузере и на устройствах — нет.
		if seen[key] {
			return fmt.Errorf("svg: attribute %s repeats on <%s>", key, name)
		}
		seen[key] = true
		check := svgAttr[key]
		if check == nil {
			return fmt.Errorf("svg: attribute %s on <%s> is not allowed", key, name)
		}
		if err := check(a.Value); err != nil {
			return fmt.Errorf("svg: <%s %s=%q>: %w", name, key, a.Value, err)
		}
	}
	return nil
}

// svgRoot — у корня только viewBox «0 0 W H» и необязательный xmlns SVG: размер на экране задаёт клиент.
func svgRoot(t xml.StartElement) error {
	var viewBox string
	seen := map[string]bool{}
	for _, a := range t.Attr {
		key := a.Name.Local
		if a.Name.Space != "" {
			key = a.Name.Space + ":" + key
		}
		if seen[key] {
			return fmt.Errorf("svg: attribute %s repeats on <svg>", key)
		}
		seen[key] = true
		switch {
		case key == "viewBox":
			viewBox = a.Value
		case key == "xmlns" && a.Value == svgNamespace:
		default:
			return fmt.Errorf("svg: attribute %s on <svg> is not allowed", key)
		}
	}
	m := viewBoxRe.FindStringSubmatch(viewBox)
	if m == nil {
		return fmt.Errorf("svg: viewBox must be \"0 0 W H\", got %q", viewBox)
	}
	for _, side := range m[1:] {
		v, err := strconv.ParseFloat(side, 64)
		if err != nil || v <= 0 || v > maxViewBox {
			return fmt.Errorf("svg: viewBox width and height must be 0 < side <= %d, got %q", maxViewBox, viewBox)
		}
	}
	return nil
}

func anyNumber(v string) error {
	if !numberValue.MatchString(v) {
		return errors.New("not a number")
	}
	return nil
}

func size(v string) error {
	if !numberValue.MatchString(v) || strings.HasPrefix(v, "-") {
		return errors.New("not a non-negative number")
	}
	return nil
}

// points — пары координат «x,y x,y …», не меньше двух точек.
func points(v string) error {
	n := len(pointsRe.FindAllString(v, -1))
	if !pointsOK.MatchString(v) || n < 4 || n%2 != 0 {
		return errors.New("points must be at least two x,y pairs")
	}
	return nil
}

func path(v string) error {
	if !pathData.MatchString(v) {
		return errors.New("path data must start with M and use only path commands and numbers")
	}
	return nil
}

// transform — только сдвиг translate(x[, y]) и поворот rotate(a[, cx, cy]): масштаб и перекос клиенты не рисуют.
func transform(v string) error {
	rest := strings.TrimSpace(v)
	if rest == "" {
		return errors.New("empty transform")
	}
	for rest != "" {
		m := transformCall.FindStringSubmatch(rest)
		if m == nil {
			return errors.New("only translate(...) and rotate(...) are allowed")
		}
		args := argsSplit.Split(strings.TrimSpace(m[2]), -1)
		for _, a := range args {
			if !numberValue.MatchString(a) {
				return fmt.Errorf("%s arguments must be numbers", m[1])
			}
		}
		if (m[1] == "translate" && len(args) > 2) || (m[1] == "rotate" && len(args) != 1 && len(args) != 3) {
			return fmt.Errorf("%s with %d arguments", m[1], len(args))
		}
		rest = strings.TrimSpace(rest[len(m[0]):])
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
