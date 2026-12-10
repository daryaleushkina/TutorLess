// Разбор схемы теории (белый список SVG) — в браузере: DOMParser есть только там.
import { describe, expect, test } from 'vitest';
import { render } from 'vitest-browser-react';
import conformance from '../../../../api/conformance/svg.json';
import { DiagramFigure } from './Diagram';
import { parseDiagram, type DiagramElement, type DiagramNode } from './diagramTree';
import styles from './Theory.module.css';

const svg = (inner: string, root = 'viewBox="0 0 200 120" xmlns="http://www.w3.org/2000/svg"') => `<svg ${root}>${inner}</svg>`;
const only = (source: string) => parseDiagram(source)!.children[0] as DiagramElement;

describe('разбор схемы', () => {
  test('все фигуры договора, их атрибуты и классы — под именами React', () => {
    const diagram = parseDiagram(svg(`
      <g transform="translate(10, 5) rotate(30 0 0)">
        <line x1="0" y1="1.5" x2="-3" y2=".5" class="line dashed"/>
        <polyline points="0,0 10,10 20,0" class="thin"/><polygon points="0,0 1,1 2,0" class="area line"/>
        <path d="M0 0 L10 10 A5 5 0 0 1 20 20 Z" class="bold accent"/>
        <circle cx="1" cy="2" r="3" class="point"/><ellipse cx="1" cy="2" rx="3" ry="4" class="area-accent"/>
        <rect x="0" y="0" width="5" height="6" rx="1" class="muted"/>
        <text x="70" y="44" text-anchor="middle" dominant-baseline="central" class="label-accent">x<tspan dy="4" class="label-small">1</tspan></text>
        <text x="1" y="2" class="label">A</text>
      </g>`));
    expect(diagram).toMatchObject({ width: 200, height: 120 });
    const group = diagram!.children[0] as DiagramElement;
    expect(group).toMatchObject({ tag: 'g', attributes: { transform: 'translate(10, 5) rotate(30 0 0)' } });
    expect(group.children.map((node) => typeof node === 'string' ? node : node.tag)).toEqual(['line', 'polyline', 'polygon', 'path', 'circle', 'ellipse', 'rect', 'text', 'text']);
    expect(group.children[0]).toEqual({ tag: 'line', attributes: { x1: '0', y1: '1.5', x2: '-3', y2: '.5' }, classes: ['line', 'dashed'], children: [] });
    expect(group.children[3]).toMatchObject({ attributes: { d: 'M0 0 L10 10 A5 5 0 0 1 20 20 Z' }, classes: ['bold', 'accent'] });
    expect(group.children[7]).toEqual({ tag: 'text', attributes: { x: '70', y: '44', textAnchor: 'middle', dominantBaseline: 'central' }, classes: ['label-accent'],
      children: ['x', { tag: 'tspan', attributes: { dy: '4' }, classes: ['label-small'], children: ['1'] }] });
  });

  test('незнакомое пропускается: элементы, атрибуты, классы, значения и чужое пространство имён', () => {
    const diagram = parseDiagram(svg(`
      <script>alert(1)</script><image href="https://example.com/x.png"/><foreignObject><div>x</div></foreignObject>
      <use href="#a"/><a href="https://example.com"><circle cx="1" cy="1" r="1"/></a>
      <circle cx="1" cy="1" r="-2" fill="red" stroke="red" style="fill:red" onclick="alert(1)" constructor="x" toString="y" __proto__="z" class="point danger point"/>
      <line x1="1e3" y1="calc(1)" x2="1px" y2="2" class="line"/>
      <polyline points="0,0 10" /><polygon points="0,0 1,1 a,b"/>
      <path d="L0 0"/><path d="M0 0 url(x)"/>
      <rect x="0" y="0" width="1" height="1" transform="scale(2)"/><rect transform="rotate(1 2)"/><rect transform="translate(1 2 3)"/>
      <text x="1" y="1" text-anchor="left" dominant-baseline="text-top"><circle r="1"/>ok</text>
      <x:circle xmlns:x="https://example.com/x" cx="1" cy="1" r="1"/><toString/><constructor/>
      <g><g><text>deep</text></g></g>
      plain text between shapes`));
    const nodes = diagram!.children as DiagramElement[];
    expect(nodes.map((node) => node.tag)).toEqual(['circle', 'line', 'polyline', 'polygon', 'path', 'path', 'rect', 'rect', 'rect', 'text', 'g']);
    expect(nodes[0]).toEqual({ tag: 'circle', attributes: { cx: '1', cy: '1' }, classes: ['point'], children: [] });
    expect(nodes[1]!.attributes).toEqual({ y2: '2' });
    expect(nodes[2]!.attributes).toEqual({});
    expect(nodes[3]!.attributes).toEqual({});
    expect(nodes[4]!.attributes).toEqual({});
    expect(nodes[5]!.attributes).toEqual({});
    expect(nodes.slice(6, 9).map((node) => node.attributes.transform)).toEqual([undefined, undefined, undefined]);
    expect(nodes[9]).toEqual({ tag: 'text', attributes: { x: '1', y: '1' }, classes: [], children: ['ok'] });
  });

  test('transform — та же запись, что пропускает сервер: пробел перед скобкой и одна запятая между звеньями', () => {
    expect(only(svg('<g transform="translate(10, 20) rotate(45),translate(-0.5)"/>')).attributes.transform).toBe('translate(10, 20) rotate(45),translate(-0.5)');
    expect(only(svg('<text transform="rotate (-90 8 90)">y</text>')).attributes.transform).toBe('rotate (-90 8 90)');
    for (const bad of ['translate(1),', 'translate(1),,rotate(2)', 'translate(1) , , rotate(2)']) {
      expect(only(svg(`<g transform="${bad}"/>`)).attributes.transform, bad).toBeUndefined();
    }
  });

  test('как на сервере: у элемента пространство имён SVG или никакого — и без xmlns на корне, и со своим xmlns', () => {
    const plainRoot = parseDiagram('<svg viewBox="0 0 10 10"><circle xmlns="http://www.w3.org/2000/svg" r="1"/><line x1="0" y1="0" x2="1" y2="1"/></svg>')!;
    expect(plainRoot.children.map((node) => (node as DiagramElement).tag)).toEqual(['circle', 'line']);
    const svgRoot = parseDiagram(svg('<circle xmlns="" r="1"/><x:rect xmlns:x="https://example.com/x" width="1" height="1"/>'))!;
    expect(svgRoot.children.map((node) => (node as DiagramElement).tag)).toEqual(['circle']);
  });

  test('как на сервере: у элемента не больше 15 предков, считая svg — глубже не рисуем', () => {
    const deep = (levels: number) => '<g>'.repeat(levels) + '<circle r="1"/>' + '</g>'.repeat(levels);
    const leaf = (node: DiagramElement): DiagramElement => node.children.length ? leaf(node.children[0] as DiagramElement) : node;
    expect(leaf(only(svg(deep(14)))).tag).toBe('circle');
    expect(leaf(only(svg(deep(15)))).tag).toBe('g');
  });

  test('корень без viewBox «0 0 W H» в пределах 640, не svg, с DOCTYPE или битая разметка — рисовать нечего', () => {
    for (const source of [
      svg('', 'viewBox="0 0 641 100"'), svg('', 'viewBox="0 0 0 100"'), svg('', 'viewBox="1 0 100 100"'), svg('', 'viewBox="0 0 100"'), svg('', ''),
      svg('', 'viewBox="0 0 100 100" xmlns="http://www.w3.org/1999/xhtml"'),
      '<g viewBox="0 0 10 10"/>', '<svg viewBox="0 0 10 10"><line></svg>', 'not xml',
      '<!DOCTYPE svg [<!ENTITY x "boom">]><svg viewBox="0 0 10 10"><text>&x;</text></svg>',
    ]) expect(parseDiagram(source), source).toBeNull();
    expect(parseDiagram(svg('<line x1="0" y1="0" x2="1" y2="1"/>', 'viewBox="0 0 640 640"'))).toMatchObject({ width: 640, height: 640 });
    expect(parseDiagram('<svg viewBox="0 0 10 10"><text>A &lt; B</text></svg>')!.children).toEqual([{ tag: 'text', attributes: {}, classes: [], children: ['A < B'] }]);
  });
});

// Что от схемы рисуется: число фигур (в группах тоже) и текст каждой подписи — так же это сводят Android и Apple.
function drawnMarks(nodes: DiagramNode[]): { shapes: number; labels: string[] } {
  const out = { shapes: 0, labels: [] as string[] };
  const text = (node: DiagramNode): string => typeof node === 'string' ? node : node.children.map(text).join('');
  for (const node of nodes) {
    if (typeof node === 'string') continue;
    if (node.tag === 'g') {
      const inner = drawnMarks(node.children);
      out.shapes += inner.shapes; out.labels.push(...inner.labels);
    } else if (node.tag === 'text') out.labels.push(text(node));
    else out.shapes += 1;
  }
  return out;
}

// Общие случаи (api/conformance/svg.json): схему, которую пропускает сервер, клиент рисует, а без корня svg с верным
// viewBox, с DOCTYPE или битую — нет. Чужое внутри верного корня клиент пропускает, а не бросает всю схему: от
// враждебной разметки (script, on*, href, use, foreignObject, style) остаются только фигуры и подписи белого списка.
test.each(conformance.documents)('общий случай $name', (document) => {
  const diagram = parseDiagram(document.svg);
  expect(diagram !== null).toBe(document.drawn);
  if (diagram) expect(drawnMarks(diagram.children)).toEqual('draws' in document ? document.draws : undefined);
});

// Каскад оформления (api/conformance/svg.json, styles): вычисленный стиль каждого элемента сводится к токенам темы и
// сравнивается с ожидаемым — так же, как его сводят Android и Apple. Цвета раздела — от обёртки экрана теории.
describe('общий каскад оформления', () => {
  const TOKENS = { text: '--color-text', 'text-2': '--color-text-2', 'text-3': '--color-text-3', 'surface-3': '--color-surface-3', accent: '--color-verbal-ink', 'accent-soft': '--color-verbal-soft' } as const;
  type Expect = { path: string; stroke?: string; width?: number; dashed?: boolean; fill?: string; size?: number; color?: string; bold?: boolean };
  const cases = conformance.styles.cases as { name: string; svg: string; expect: Expect[] }[];
  test.each(cases)('$name', async ({ svg: source, expect: expected }) => {
    const screen = await render(<div className={styles.screen} data-section="verbal"><DiagramFigure svg={source} alt="Каскад" caption={undefined} language="ru" /></div>);
    const image = screen.getByRole('img', { name: 'Каскад' }).element();
    const probe = document.createElement('span');
    image.parentElement!.append(probe);
    const token = (value: string) => {
      if (value === 'none') return 'none';
      for (const [name, variable] of Object.entries(TOKENS)) {
        probe.style.color = `var(${variable})`;
        if (getComputedStyle(probe).color === value) return name;
      }
      return value;
    };
    const at = (path: string) => path.split('/').reduce<Element>((node, index) => node.children[Number(index)]!, image);
    for (const want of expected) {
      const style = getComputedStyle(at(want.path));
      if (want.size !== undefined) {
        expect({ size: parseFloat(style.fontSize), color: token(style.fill), bold: Number(style.fontWeight) >= 700 }, `${want.path}`)
          .toEqual({ size: want.size, color: want.color, bold: want.bold });
      } else {
        const stroke = token(style.stroke);
        expect({ stroke, width: stroke === 'none' ? 0 : parseFloat(style.strokeWidth), dashed: style.strokeDasharray !== 'none', fill: token(style.fill) }, `${want.path}`)
          .toEqual({ stroke: want.stroke, width: want.width, dashed: want.dashed, fill: want.fill });
      }
    }
  });
});

describe('схема на экране', () => {
  test('рисуется React-элементами с классами темы; описание — для диктора; подпись с формулой', async () => {
    const screen = await render(<DiagramFigure svg={svg('<polygon points="20,100 180,100 70,20" class="line area"/><text x="5" y="5" class="label-small">50°</text>')}
      alt="Треугольник" caption="\\(x = 70\\)" language="ru" />);
    const image = screen.getByRole('img', { name: 'Треугольник' });
    await expect.element(image).toBeVisible();
    const element = image.element();
    expect(element.querySelector('polygon')?.getAttribute('class')).toMatch(/dLine.*dArea/);
    expect(element.querySelector('text')?.textContent).toBe('50°');
    expect(getComputedStyle(element.querySelector('polygon')!).fill).not.toBe('none');
    expect(screen.container.querySelector('figcaption')?.textContent).toContain('x');
    // Вне страницы теории просмотра во весь экран нет — и кнопки для него тоже.
    expect(screen.getByRole('button').elements()).toHaveLength(0);
  });

  test('классы группы действуют на подписи внутри, свой класс подписи главнее; подписи без обводки', async () => {
    const screen = await render(<DiagramFigure svg={svg('<g class="muted"><text x="1" y="10">a</text></g><g class="label-small line"><text x="1" y="30">b</text><text x="1" y="50" class="label">c</text></g>')}
      alt="Подписи" caption={undefined} language="ru" />);
    const texts = [...screen.getByRole('img', { name: 'Подписи' }).element().querySelectorAll('text')].map((node) => getComputedStyle(node));
    expect(texts.map((style) => style.stroke)).toEqual(['none', 'none', 'none']);
    expect(texts[1]!.fontSize).toBe('13px');
    expect(texts[2]!.fontSize).toBe('16px');
    expect(texts[0]!.fill).not.toBe(texts[2]!.fill);
  });

  test('muted без line — толщина 2, как у line; tspan с accent не обводится', async () => {
    const screen = await render(<DiagramFigure svg={svg('<line x1="0" y1="0" x2="100" y2="0" class="dashed muted"/><text x="1" y="20" class="label">x<tspan class="accent">1</tspan></text>')}
      alt="Толщины" caption={undefined} language="ru" />);
    const image = screen.getByRole('img', { name: 'Толщины' }).element();
    expect(getComputedStyle(image.querySelector('line')!).strokeWidth).toBe('2px');
    expect(getComputedStyle(image.querySelector('tspan')!).stroke).toBe('none');
  });

  test('схема шире колонки ужимается до неё без прокрутки, узкая — не больше 115 % задуманной', async () => {
    const screen = await render(<div style={{ width: '300px' }}><DiagramFigure svg={svg('<line x1="0" y1="0" x2="600" y2="100" class="line"/>', 'viewBox="0 0 600 120"')} alt="Длинная" caption={undefined} language="ru" /></div>);
    const figure = screen.getByRole('figure').element();
    // Рамка 300 минус поля по 16 и линии рамки по 1.
    expect(screen.getByRole('img', { name: 'Длинная' }).element().getBoundingClientRect().width).toBeCloseTo(266, 0);
    expect(figure.scrollWidth).toBe(figure.clientWidth);
    expect(screen.getByRole('region').elements()).toHaveLength(0);
    const narrow = await render(<div style={{ width: '600px' }}><DiagramFigure svg={svg('<line x1="0" y1="0" x2="200" y2="100" class="line"/>')} alt="Узкая" caption={undefined} language="ru" /></div>);
    expect(narrow.getByRole('img', { name: 'Узкая' }).element().getBoundingClientRect().width).toBeCloseTo(230, 0);
  });

  test('не разобралась — вместо схемы её описание словами', async () => {
    const screen = await render(<DiagramFigure svg="<svg>" alt="Описание схемы" caption={undefined} language="en" />);
    await expect.element(screen.getByText('Couldn’t draw the diagram. What it shows:')).toBeVisible();
    await expect.element(screen.getByText('Описание схемы')).toBeVisible();
    expect(screen.container.querySelector('svg')).toBeNull();
  });
});
