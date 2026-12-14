package svgcheck

import (
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
)

// Значения атрибутов схемы разбираются по токенам, как их читает клиент, а не проверяются набором символов: иначе
// проходили «1..2», «-,3» и «M e+e- , ,». Число — необязательный минус, цифры и дробная часть после точки, без
// экспоненты, по модулю не больше maxCoord и не длиннее maxNumberLen знаков: схема с «A1e-200 1e-200 …» или cx из
// 400 цифр роняла вёрстку приложения Apple (обзор безопасности 07.12.2026). Между числами — пробелы и не больше
// одной запятой; без разделителя («1-2», «0.5.5») числа не склеиваются: клиенты читали бы такую запись по-разному.

const (
	// maxCoord — предел модуля числа: схема рисуется в viewBox не больше 640, запас — на сдвиги и повороты.
	maxCoord = 10000
	// maxNumberLen — предел записи одного числа в знаках.
	maxNumberLen = 16
)

// pathArgs — сколько чисел у команды пути (заглавная — абсолютные координаты, строчная — относительные).
var pathArgs = map[byte]int{'M': 2, 'L': 2, 'T': 2, 'H': 1, 'V': 1, 'C': 6, 'S': 4, 'Q': 4, 'A': 7, 'Z': 0}

// scanner — разбор значения атрибута слева направо.
type scanner struct {
	s string
	i int
}

func (p *scanner) done() bool { return p.i >= len(p.s) }

func (p *scanner) peek() byte {
	if p.done() {
		return 0
	}
	return p.s[p.i]
}

func isWsp(c byte) bool { return c == ' ' || c == '\t' || c == '\n' || c == '\r' }

func isDigit(c byte) bool { return c >= '0' && c <= '9' }

func (p *scanner) wsp() {
	for !p.done() && isWsp(p.peek()) {
		p.i++
	}
}

// sep — разделитель между числами: пробелы, не больше одной запятой, пробелы; false — разделителя нет.
func (p *scanner) sep() bool {
	start := p.i
	p.wsp()
	if p.peek() == ',' {
		p.i++
		p.wsp()
	}
	return p.i > start
}

// startsNumber — дальше начинается число (а не команда пути, скобка или конец).
func (p *scanner) startsNumber() bool {
	c := p.peek()
	return isDigit(c) || c == '-' || c == '.'
}

// number — одно число по грамматике выше.
func (p *scanner) number() (float64, error) {
	start := p.i
	if p.peek() == '-' {
		p.i++
	}
	whole := p.digits()
	fraction := -1
	if p.peek() == '.' {
		p.i++
		fraction = p.digits()
	}
	text := p.s[start:p.i]
	if (whole == 0 && fraction <= 0) || fraction == 0 {
		return 0, fmt.Errorf("expected a number at %q", rest(p.s[start:]))
	}
	if len(text) > maxNumberLen {
		return 0, fmt.Errorf("number %q is longer than %d characters", text, maxNumberLen)
	}
	v, err := strconv.ParseFloat(text, 64)
	if err != nil || math.Abs(v) > maxCoord {
		return 0, fmt.Errorf("number %q is outside ±%d", text, maxCoord)
	}
	return v, nil
}

func (p *scanner) digits() int {
	start := p.i
	for !p.done() && isDigit(p.peek()) {
		p.i++
	}
	return p.i - start
}

// numbers — одно или несколько чисел через разделитель; останавливается перед тем, что числом не начинается.
func (p *scanner) numbers() ([]float64, error) {
	var out []float64
	for {
		v, err := p.number()
		if err != nil {
			return nil, err
		}
		out = append(out, v)
		mark := p.i
		if !p.sep() || !p.startsNumber() {
			p.i = mark
			return out, nil
		}
	}
}

// end — после значения остались только пробелы.
func (p *scanner) end() error {
	p.wsp()
	if !p.done() {
		return fmt.Errorf("unexpected %q", rest(p.s[p.i:]))
	}
	return nil
}

// rest — начало непрочитанного для сообщения об ошибке.
func rest(s string) string {
	if len(s) > 16 {
		return s[:16] + "…"
	}
	return s
}

// single — значение целиком одно число, без пробелов вокруг: координата, размер, сдвиг подписи.
func single(v string) (float64, error) {
	p := scanner{s: v}
	n, err := p.number()
	if err != nil {
		return 0, err
	}
	if !p.done() {
		return 0, fmt.Errorf("not a single number: %q", rest(v))
	}
	return n, nil
}

func anyNumber(v string) error {
	_, err := single(v)
	return err
}

func size(v string) error {
	n, err := single(v)
	if err != nil {
		return err
	}
	if n < 0 || strings.HasPrefix(v, "-") {
		return errors.New("must not be negative")
	}
	return nil
}

// points — пары координат «x,y x,y …», не меньше двух точек.
func points(v string) error {
	p := scanner{s: v}
	p.wsp()
	list, err := p.numbers()
	if err != nil {
		return err
	}
	if err := p.end(); err != nil {
		return err
	}
	if len(list) < 4 || len(list)%2 != 0 {
		return errors.New("points must be at least two x,y pairs")
	}
	return nil
}

// pathData — данные пути (path data в SVG): первой идёт M или m, у каждой команды — группы из своего числа аргументов (повтор группы без
// новой буквы — та же команда), у дуги A флаги — 0 или 1, у Z аргументов нет.
func pathData(v string) error {
	p := scanner{s: v}
	p.wsp()
	if p.done() {
		return errors.New("empty path")
	}
	for first := true; !p.done(); first = false {
		letter := p.peek()
		command := letter &^ 0x20 // заглавная, если это латинская буква
		argc, ok := pathArgs[command]
		if !ok || (letter != command && letter != command|0x20) {
			return fmt.Errorf("expected a path command at %q", rest(p.s[p.i:]))
		}
		if first && command != 'M' {
			return errors.New("path data must start with M")
		}
		p.i++
		p.wsp()
		if argc == 0 {
			continue
		}
		for {
			if err := p.pathGroup(command, argc); err != nil {
				return fmt.Errorf("%c: %w", letter, err)
			}
			mark := p.i
			if !p.sep() || !p.startsNumber() {
				p.i = mark
				p.wsp()
				break
			}
		}
	}
	return nil
}

// pathGroup — одна группа аргументов команды пути.
func (p *scanner) pathGroup(command byte, argc int) error {
	for k := range argc {
		if k > 0 && !p.sep() {
			return fmt.Errorf("needs %d numbers separated by spaces or commas", argc)
		}
		if command == 'A' && (k == 3 || k == 4) {
			if c := p.peek(); c != '0' && c != '1' {
				return errors.New("arc flags must be 0 or 1")
			}
			p.i++
			continue
		}
		if _, err := p.number(); err != nil {
			return err
		}
	}
	return nil
}

// transform — цепочка сдвигов translate(x[ y]) и поворотов rotate(a[ cx cy]) через пробел или запятую: масштаб и
// перекос клиенты не рисуют.
func transform(v string) error {
	p := scanner{s: v}
	p.wsp()
	if p.done() {
		return errors.New("empty transform")
	}
	for {
		var name string
		switch {
		case strings.HasPrefix(p.s[p.i:], "translate"):
			name = "translate"
		case strings.HasPrefix(p.s[p.i:], "rotate"):
			name = "rotate"
		default:
			return errors.New("only translate(...) and rotate(...) are allowed")
		}
		p.i += len(name)
		p.wsp()
		if p.peek() != '(' {
			return fmt.Errorf("%s needs its arguments in parentheses", name)
		}
		p.i++
		p.wsp()
		args, err := p.numbers()
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		p.wsp()
		if p.peek() != ')' {
			return fmt.Errorf("%s: expected \")\" at %q", name, rest(p.s[p.i:]))
		}
		p.i++
		if (name == "translate" && len(args) > 2) || (name == "rotate" && len(args) != 1 && len(args) != 3) {
			return fmt.Errorf("%s with %d arguments", name, len(args))
		}
		// Между преобразованиями — пробелы и не больше одной запятой; запятая в конце — ошибка.
		p.wsp()
		if p.done() {
			return nil
		}
		if p.peek() == ',' {
			p.i++
			p.wsp()
			if p.done() {
				return errors.New("transform ends with a comma")
			}
		}
	}
}

// viewBox — «0 0 W H» через одиночные пробелы, 0 < W, H ≤ maxViewBox.
func viewBox(v string) error {
	parts := strings.Split(v, " ")
	if len(parts) != 4 || parts[0] != "0" || parts[1] != "0" {
		return fmt.Errorf("viewBox must be \"0 0 W H\", got %q", v)
	}
	for _, side := range parts[2:] {
		n, err := single(side)
		if err != nil || n <= 0 || n > maxViewBox {
			return fmt.Errorf("viewBox width and height must be 0 < side <= %d, got %q", maxViewBox, v)
		}
	}
	return nil
}
