package theory

import (
	"strings"
	"testing"
)

// wrap — схема 200×100 с одним элементом внутри.
func wrap(inner string) string {
	return `<svg viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg">` + inner + `</svg>`
}

// Всё, что FORMAT.md разрешает и что встречается в статьях: дуги, кривые, сущности, подписи с tspan, поворот.
func TestValidateSVGAccepts(t *testing.T) {
	t.Parallel()
	for _, svg := range []string{
		`<svg viewBox="0 0 640 640"></svg>`,
		`<svg viewBox="0 0 420.5 120"/>`,
		wrap(`<g class="thin"><line x1="0" y1="0" x2="10" y2="10" class="line dashed"/><rect x="1" y="2" width="3" height="4" rx="1" ry="1" class="area"/></g>`),
		wrap(`<polyline points="40,30 48,36 40,42" class="line accent"/><polygon points="0,0 10,0 5,8" class="area-accent"/><polyline points=" 1 2 , 3 4 " class="muted"/>`),
		wrap(`<path d="M 20.5 70 A 12 12 0 0 1 32.25 81 a 3,3 0 1,0 6,0" class="line"/><path d="M200,40 C200,75 60,75 60,44 S 1 2 3 4 Q 1 2 3 4 T 5 6 L 5 6 7 8 H 7 V 8 Z m1 -0 0.5 .5 l -1 -1 h2 v-2 z" class="line"/>`),
		wrap(`<circle cx="5" cy="5" r="3" class="point"/><ellipse cx="5" cy="5" rx="3" ry="2" class="line muted"/>`),
		wrap(`<text x="10" y="20" text-anchor="middle" dominant-baseline="middle" class="label">x &lt; 3 &amp; y &gt; 2, 60°, √2, π<tspan dx="1" dy="4" class="label-small">1</tspan></text>`),
		wrap(`<text x="8" y="90" transform="rotate(-90 8 90)" class="label-small">y</text><g transform="translate(10, 20) rotate(45),translate(-0.5)"><line x1="0" y1="0" x2="1" y2="1" class="line"/></g>`),
		wrap(`<circle cx="10000" cy="-10000" r="0.25" class="point"/><rect x="0" y="0" width="1.5" height=".5" class="area"/>`),
		// Фигура видна, если штрих или заливку даёт она сама или любая из её групп: на вебе stroke и fill наследуются
		// по CSS, у Apple классы групп складываются с классами фигуры. Подписи и пустые группы правило не касается.
		wrap(`<g class="line"><line x1="0" y1="0" x2="1" y2="1" class="thin dashed"/></g>`),
		wrap(`<g class="area"><g transform="translate(1)"><rect x="0" y="0" width="1" height="1"/></g></g>`),
		wrap(`<g class="accent dashed"><line x1="0" y1="0" x2="1" y2="1"/><path d="M 0 0 L 1 1"/></g><g class="thin"/>`),
		wrap(`<polygon points="0,0 1,0 1,1" class="bold muted"/><ellipse cx="5" cy="5" rx="3" ry="2" class="area-accent"/>`),
		wrap(`<g class="thin"><text x="1" y="1">A</text></g><text x="1" y="2" class="dashed">B<tspan>C</tspan></text>`),
	} {
		if err := ValidateSVG(svg); err != nil {
			t.Errorf("%s: %v", svg, err)
		}
	}
}

// Каждый запрет FORMAT.md — свой отказ: клиент рисует схему из дерева, и чужое в нём он бы молча пропустил или
// показал не так.
func TestValidateSVGRejects(t *testing.T) {
	t.Parallel()
	cases := []struct{ name, svg, want string }{
		{"empty", ``, "svg must be"},
		{"too long", wrap(strings.Repeat(" ", MaxSVG)), "svg must be"},
		{"not xml", `<svg viewBox="0 0 10 10">`, "does not parse"},
		{"not svg root", `<g/>`, "the root must be <svg>"},
		{"two roots", `<svg viewBox="0 0 10 10"/><svg viewBox="0 0 10 10"/>`, "one root element only"},
		{"no viewBox", `<svg/>`, "viewBox must be"},
		{"viewBox not at zero", `<svg viewBox="1 0 10 10"/>`, "viewBox must be"},
		{"viewBox too wide", `<svg viewBox="0 0 641 100"/>`, "0 < side <= 640"},
		{"viewBox too tall", `<svg viewBox="0 0 100 700"/>`, "0 < side <= 640"},
		{"viewBox zero", `<svg viewBox="0 0 0 100"/>`, "0 < side <= 640"},
		{"width on root", `<svg viewBox="0 0 10 10" width="10"/>`, "attribute width on <svg> is not allowed"},
		{"height on root", `<svg viewBox="0 0 10 10" height="10"/>`, "attribute height on <svg> is not allowed"},
		{"foreign xmlns", `<svg viewBox="0 0 10 10" xmlns="http://example.com/ns"/>`, "element http://example.com/ns:svg is not allowed"},
		{"xmlns prefix", `<svg viewBox="0 0 10 10" xmlns:xlink="http://www.w3.org/1999/xlink"/>`, "attribute xmlns:xlink on <svg> is not allowed"},
		{"style on root", `<svg viewBox="0 0 10 10" style="fill:red"/>`, "attribute style on <svg> is not allowed"},
		{"script", wrap(`<script>alert(1)</script>`), "element <script> is not allowed"},
		{"image", wrap(`<image x="0" y="0" width="1" height="1"/>`), "element <image> is not allowed"},
		{"foreignObject", wrap(`<foreignObject x="0" y="0" width="1" height="1"/>`), "element <foreignObject> is not allowed"},
		{"use", wrap(`<use x="0" y="0"/>`), "element <use> is not allowed"},
		{"style element", wrap(`<style>.line{}</style>`), "element <style> is not allowed"},
		{"a link", wrap(`<a><text x="1" y="1">x</text></a>`), "element <a> is not allowed"},
		{"nested svg", wrap(`<svg viewBox="0 0 1 1"/>`), "<svg> is not allowed inside <svg>"},
		{"prefixed element", `<svg viewBox="0 0 10 10" xmlns:s="http://www.w3.org/2000/svg"><s:g/></svg>`, "xmlns:s"},
		{"style attribute", wrap(`<line x1="0" y1="0" x2="1" y2="1" style="stroke:red"/>`), "attribute style on <line> is not allowed"},
		{"fill", wrap(`<rect x="0" y="0" width="1" height="1" fill="red"/>`), "attribute fill on <rect> is not allowed"},
		{"stroke", wrap(`<line x1="0" y1="0" x2="1" y2="1" stroke="red"/>`), "attribute stroke on <line> is not allowed"},
		{"href", wrap(`<text x="1" y="1" href="https://example.com">x</text>`), "attribute href on <text> is not allowed"},
		{"xlink href", `<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><g xlink:href="#a"/></svg>`, "attribute xlink:href on <g> is not allowed"},
		{"event handler", wrap(`<circle cx="1" cy="1" r="1" onclick="alert(1)"/>`), "attribute onclick on <circle> is not allowed"},
		{"onload on root", `<svg viewBox="0 0 10 10" onload="alert(1)"/>`, "attribute onload on <svg> is not allowed"},
		{"id attribute", wrap(`<g id="a"/>`), "attribute id on <g> is not allowed"},
		{"xmlns on a child", wrap(`<g xmlns="http://www.w3.org/2000/svg"/>`), "attribute xmlns on <g> is not allowed"},
		{"repeated attribute", wrap(`<line x1="0" x1="1" y1="0" x2="1" y2="1"/>`), "attribute x1 repeats"},
		{"unknown class", wrap(`<line x1="0" y1="0" x2="1" y2="1" class="line red"/>`), `class "red" is not allowed`},
		{"empty class", wrap(`<line x1="0" y1="0" x2="1" y2="1" class=" "/>`), "empty class"},
		{"empty transform", wrap(`<g transform=" "/>`), "empty transform"},
		{"repeated root attribute", `<svg viewBox="0 0 10 10" viewBox="0 0 20 20"/>`, "attribute viewBox repeats on <svg>"},
		{"scale", wrap(`<g transform="scale(2)"/>`), "only translate(...) and rotate(...)"},
		{"matrix", wrap(`<g transform="translate(1) matrix(1 0 0 1 0 0)"/>`), "only translate(...) and rotate(...)"},
		{"skew", wrap(`<g transform="skewX(10)"/>`), "only translate(...) and rotate(...)"},
		{"rotate with two numbers", wrap(`<g transform="rotate(10 20)"/>`), "rotate with 2 arguments"},
		{"translate with words", wrap(`<g transform="translate(a)"/>`), `translate: expected a number at "a)"`},
		{"coordinate with units", wrap(`<circle cx="5px" cy="5" r="1"/>`), `not a single number: "5px"`},
		{"negative radius", wrap(`<circle cx="5" cy="5" r="-1"/>`), "must not be negative"},
		{"one point", wrap(`<polyline points="1,2"/>`), "at least two x,y pairs"},
		{"odd points", wrap(`<polygon points="1,2 3,4 5"/>`), "at least two x,y pairs"},
		{"path without move", wrap(`<path d="L 1 2"/>`), "path data must start with M"},
		{"path with url", wrap(`<path d="M 1 2 url(#x)"/>`), `expected a path command at "url(#x)"`},
		{"bad anchor", wrap(`<text x="1" y="1" text-anchor="left">x</text>`), "must be one of start, middle, end"},
		{"bad baseline", wrap(`<text x="1" y="1" dominant-baseline="bottom">x</text>`), "must be one of"},
		{"shape inside text", wrap(`<text x="1" y="1"><line x1="0" y1="0" x2="1" y2="1"/></text>`), "<line> is not allowed inside <text>"},
		{"tspan outside text", wrap(`<tspan>x</tspan>`), "<tspan> is not allowed inside <svg>"},
		{"child of a shape", wrap(`<rect x="0" y="0" width="1" height="1" class="area"><title>x</title></rect>`), "element <title> is not allowed"},
		// Фигура без штриха и заливки — ни своей, ни от групп — на вебе не рисуется (у корня fill и stroke none):
		// правило SVG_VISIBLE из check_theory.py.
		{"line without a class", wrap(`<line x1="0" y1="0" x2="1" y2="1"/>`), `<line class=""> draws nothing`},
		{"thin line", wrap(`<line x1="0" y1="0" x2="1" y2="1" class="thin"/>`), `<line class="thin"> draws nothing`},
		{"dashed bold path", wrap(`<path d="M 0 0 L 1 1" class="dashed bold"/>`), `<path class="dashed bold"> draws nothing`},
		{"label class on a shape", wrap(`<rect x="0" y="0" width="1" height="1" class="label"/>`), `<rect class="label"> draws nothing`},
		{"thin group", wrap(`<g class="thin"><polyline points="0,0 1,1" class="dashed"/></g>`), `<polyline class="dashed"> draws nothing`},
		{"nested groups without paint", wrap(`<g class="bold"><g class="dashed"><circle cx="1" cy="1" r="1"/></g></g>`), `<circle class=""> draws nothing`},
		{"paint of a sibling group", wrap(`<g class="line"/><g><ellipse cx="1" cy="1" rx="1" ry="1"/></g>`), `<ellipse class=""> draws nothing`},
		{"polygon after a painted group closes", wrap(`<g class="area"><rect x="0" y="0" width="1" height="1"/></g><polygon points="0,0 1,0 1,1"/>`), `<polygon class=""> draws nothing`},
		{"text outside text", wrap(`loose words`), "text outside <text> and <tspan>"},
		{"formula in a label", wrap(`<text x="1" y="1">\(x^2\)</text>`), "formulas are not drawn in diagram labels"},
		{"character reference", wrap(`<text x="1" y="1">&#x202E;x</text>`), "character references are not allowed"},
		{"unknown entity", wrap(`<text x="1" y="1">&nbsp;</text>`), "does not parse"},
		{"doctype", `<!DOCTYPE svg [<!ENTITY a "b">]><svg viewBox="0 0 10 10"/>`, "DOCTYPE and other directives"},
		{"comment", wrap(`<!-- note -->`), "comments are not allowed"},
		{"xml declaration", `<?xml version="1.0"?><svg viewBox="0 0 10 10"/>`, "processing instructions"},
		{"too deep", wrap(strings.Repeat("<g>", 16) + strings.Repeat("</g>", 16)), "nested deeper than 16"},
		{"cdata", wrap(`<text x="1" y="2"><![CDATA[a < b]]></text>`), "CDATA sections are not allowed"},
		// Грамматика значений — по токенам (обзор 07.12.2026): набор допустимых символов ещё не делает запись числами.
		{"points with a lone minus", wrap(`<polyline points="1,2 -,3 4"/>`), `expected a number at "-,3 4"`},
		{"points with two dots", wrap(`<polyline points="1..2,3,4"/>`), "expected a number"},
		{"points glued by minus", wrap(`<polyline points="1,2-3,4"/>`), "unexpected"},
		{"points trailing comma", wrap(`<polyline points="1,2 3,4,"/>`), "unexpected"},
		{"translate with an empty argument", wrap(`<g transform="translate(1,,2)"/>`), `expected ")"`},
		{"translate without arguments", wrap(`<g transform="translate()"/>`), "expected a number"},
		{"transform with a trailing comma", wrap(`<g transform="translate(1),"/>`), "ends with a comma"},
		{"translate without parentheses", wrap(`<g transform="translate 1"/>`), "arguments in parentheses"},
		{"path of separators", wrap(`<path d="M e+e- , ,"/>`), `M: expected a number at "e+e- , ,"`},
		{"bare move", wrap(`<path d="M"/>`), "M: expected a number"},
		{"empty path", wrap(`<path d=" "/>`), "empty path"},
		{"odd move", wrap(`<path d="M 1 2 3"/>`), "M: needs 2 numbers"},
		{"short curve", wrap(`<path d="M 1 2 C 1 2 3 4 5"/>`), "C: needs 6 numbers"},
		{"arc flag 2", wrap(`<path d="M 1 2 A 3 3 0 2 0 4 4"/>`), "arc flags must be 0 or 1"},
		{"close with numbers", wrap(`<path d="M 1 2 L 3 4 Z 5 6"/>`), `expected a path command at "5 6"`},
		{"unknown command", wrap(`<path d="M 1 2 B 3 4"/>`), "expected a path command"},
		{"comma before a command", wrap(`<path d="M 1 2, L 3 4"/>`), "expected a path command"},
		// Числа без экспоненты, по модулю до 10000, не длиннее 16 знаков: иначе вёрстка на устройстве падала (обзор
		// безопасности 07.12.2026).
		{"exponent in an arc", wrap(`<path d="M 0 0 A1e-200 1e-200 0 0 0 1 1"/>`), "A: needs 7 numbers"},
		{"exponent in a coordinate", wrap(`<circle cx="1e3" cy="1" r="1"/>`), "not a single number"},
		{"400 digits", wrap(`<circle cx="` + strings.Repeat("9", 400) + `" cy="1" r="1"/>`), "longer than 16 characters"},
		{"long fraction", wrap(`<line x1="0.00000000000000001" y1="0" x2="1" y2="1"/>`), "longer than 16 characters"},
		{"coordinate over 10000", wrap(`<line x1="10000.5" y1="0" x2="1" y2="1"/>`), "outside ±10000"},
		{"huge point", wrap(`<polyline points="0,0 99999,1"/>`), "outside ±10000"},
		{"huge path", wrap(`<path d="M 0 0 L -20000 1"/>`), "outside ±10000"},
		{"huge rotation", wrap(`<g transform="rotate(36000)"/>`), "outside ±10000"},
		{"exponent in transform", wrap(`<g transform="translate(1e2)"/>`), `expected ")"`},
		{"spaces around a coordinate", wrap(`<circle cx=" 5" cy="5" r="1"/>`), "expected a number"},
		{"viewBox with exponent", `<svg viewBox="0 0 1e2 100"/>`, "viewBox width and height"},
		{"viewBox with double spaces", `<svg viewBox="0 0  100 100"/>`, "viewBox must be"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			err := ValidateSVG(c.svg)
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("got %v, want an error with %q", err, c.want)
			}
		})
	}
}
