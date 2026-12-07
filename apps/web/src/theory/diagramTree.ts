// Схема статьи теории — подмножество SVG (договор, TheoryBlock.svg; сервер проверяет то же в internal/theory/svg.go).
// Разметку не вставляем как есть: разбираем в дерево и оставляем только белый список — элементы, атрибуты и классы
// из договора; незнакомое пропускаем, а не рисуем. Цветов в схеме нет: их дают классы из темы приложения.

export const DIAGRAM_CLASSES = ['line', 'thin', 'dashed', 'bold', 'accent', 'area', 'area-accent', 'point', 'label', 'label-small', 'label-accent', 'muted'] as const;
export type DiagramClass = typeof DIAGRAM_CLASSES[number];

export type DiagramShape = 'g' | 'line' | 'polyline' | 'polygon' | 'path' | 'circle' | 'ellipse' | 'rect' | 'text' | 'tspan';
/** Атрибуты под именами React; значения уже проверены. */
export interface DiagramAttributes {
  x?: string; y?: string; x1?: string; y1?: string; x2?: string; y2?: string; cx?: string; cy?: string; dx?: string; dy?: string;
  r?: string; rx?: string; ry?: string; width?: string; height?: string;
  points?: string; d?: string; transform?: string; textAnchor?: string; dominantBaseline?: string;
}
export interface DiagramElement { tag: DiagramShape; attributes: DiagramAttributes; classes: DiagramClass[]; children: DiagramNode[] }
/** Строка — текст подписи: бывает только внутри text и tspan. */
export type DiagramNode = DiagramElement | string;
export interface Diagram { width: number; height: number; children: DiagramNode[] }

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const MAX_SIDE = 640;
// Как на сервере: клиент обходит дерево рекурсивно, глубже — не рисуем.
const MAX_DEPTH = 16;
// Предел договора — 20 000 знаков разметки; больше элементов в ней не поместится.
const MAX_ELEMENTS = 4000;

const NUMBER = '-?(?:[0-9]+(?:\\.[0-9]+)?|\\.[0-9]+)';
const numberValue = new RegExp(`^${NUMBER}$`);
const viewBoxValue = new RegExp(`^0 0 (${NUMBER}) (${NUMBER})$`);
const pathData = /^\s*[Mm][MmLlHhVvCcSsQqTtAaZz0-9.,eE+\-\s]*$/;
const pointsValue = /^[0-9.,\s-]+$/;
// Как на сервере (svgvalues.go): пробелы перед скобкой допустимы, между звеньями — пробелы и не больше одной запятой.
const transformCall = new RegExp(`^\\s*(translate|rotate)\\s*\\(\\s*(${NUMBER}(?:[\\s,]+${NUMBER})*)\\s*\\)`);

/** Что внутри чего: фигуры пустые, в подписи — только tspan (как svgChildren на сервере). */
const CHILDREN: Record<'svg' | DiagramShape, readonly DiagramShape[]> = {
  svg: ['g', 'line', 'polyline', 'polygon', 'path', 'circle', 'ellipse', 'rect', 'text'],
  g: ['g', 'line', 'polyline', 'polygon', 'path', 'circle', 'ellipse', 'rect', 'text'],
  text: ['tspan'], tspan: [],
  line: [], polyline: [], polygon: [], path: [], circle: [], ellipse: [], rect: [],
};

const anyNumber = (value: string) => numberValue.test(value);
const size = (value: string) => numberValue.test(value) && !value.startsWith('-');
function points(value: string): boolean {
  const count = value.match(new RegExp(NUMBER, 'g'))?.length ?? 0;
  return pointsValue.test(value) && count >= 4 && count % 2 === 0;
}
const oneOf = (...values: string[]) => (value: string) => values.includes(value);
function transform(value: string): boolean {
  let rest = value.trim();
  if (!rest) return false;
  while (rest) {
    const call = transformCall.exec(rest);
    if (!call) return false;
    const count = call[2]!.split(/[\s,]+/).length;
    if (call[1] === 'translate' ? count > 2 : count !== 1 && count !== 3) return false;
    rest = rest.slice(call[0].length).trim();
    if (rest.startsWith(',')) {
      rest = rest.slice(1).trim();
      if (!rest) return false;
    }
  }
  return true;
}

const ATTRIBUTES: Record<string, [keyof DiagramAttributes, (value: string) => boolean]> = {
  x: ['x', anyNumber], y: ['y', anyNumber], x1: ['x1', anyNumber], y1: ['y1', anyNumber], x2: ['x2', anyNumber], y2: ['y2', anyNumber],
  cx: ['cx', anyNumber], cy: ['cy', anyNumber], dx: ['dx', anyNumber], dy: ['dy', anyNumber],
  r: ['r', size], rx: ['rx', size], ry: ['ry', size], width: ['width', size], height: ['height', size],
  points: ['points', points], d: ['d', (value) => pathData.test(value)], transform: ['transform', transform],
  'text-anchor': ['textAnchor', oneOf('start', 'middle', 'end')],
  'dominant-baseline': ['dominantBaseline', oneOf('auto', 'middle', 'central', 'hanging', 'alphabetic')],
};

const svgSpace = (element: Element) => element.namespaceURI === null || element.namespaceURI === SVG_NAMESPACE;
const isClass = (name: string): name is DiagramClass => (DIAGRAM_CLASSES as readonly string[]).includes(name);
// Только свои ключи таблиц: имя элемента или атрибута «constructor» не должно находить свойство прототипа.
const isShape = (name: string): name is DiagramShape => name !== 'svg' && Object.hasOwn(CHILDREN, name);

/**
 * Разбор схемы. null — нарисовать нечего: разметка не разбирается, корень не svg с viewBox «0 0 W H», есть DOCTYPE
 * (сущности из него — путь для подмены текста). Тогда экран показывает словесное описание схемы.
 */
export function parseDiagram(source: string): Diagram | null {
  const parsed = new DOMParser().parseFromString(source, 'image/svg+xml');
  const root = parsed.documentElement;
  if (parsed.doctype || parsed.getElementsByTagName('parsererror').length || root.localName !== 'svg' || !svgSpace(root)) return null;
  const box = viewBoxValue.exec(root.getAttribute('viewBox') ?? '');
  const width = Number(box?.[1]), height = Number(box?.[2]);
  if (!box || !(width > 0 && width <= MAX_SIDE && height > 0 && height <= MAX_SIDE)) return null;
  let budget = MAX_ELEMENTS;
  const walk = (parent: Element, allowed: readonly DiagramShape[], depth: number): DiagramNode[] => {
    const out: DiagramNode[] = [];
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
        // Текст — только в подписях; переносы и отступы разметки между элементами — не текст.
        if (allowed.includes('tspan') || parent.localName === 'tspan') out.push(node.nodeValue ?? '');
        continue;
      }
      // Как на сервере: у каждого элемента пространство имён SVG или никакого (xmlns на корне может и не быть).
      if (!(node instanceof Element) || !svgSpace(node) || !isShape(node.localName) || !allowed.includes(node.localName)) continue;
      if (depth >= MAX_DEPTH || --budget < 0) continue;
      const attributes: DiagramAttributes = {};
      for (const attribute of node.attributes) {
        const rule = attribute.namespaceURI === null && Object.hasOwn(ATTRIBUTES, attribute.localName) ? ATTRIBUTES[attribute.localName] : undefined;
        if (rule?.[1](attribute.value)) attributes[rule[0]] = attribute.value;
      }
      const classes = (node.getAttribute('class') ?? '').split(/\s+/).filter(isClass);
      out.push({ tag: node.localName, attributes, classes: [...new Set(classes)], children: walk(node, CHILDREN[node.localName], depth + 1) });
    }
    return out;
  };
  return { width, height, children: walk(root, CHILDREN.svg, 1) };
}
