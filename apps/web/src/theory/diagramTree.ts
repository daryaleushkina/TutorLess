// Схема статьи теории — подмножество SVG (договор, TheoryBlock.svg; сервер проверяет то же в internal/theory/svgcheck).
// Разметку не вставляем как есть: разбираем в дерево и оставляем только белый список — элементы, атрибуты и классы
// из договора; незнакомое пропускаем, а не рисуем. Цветов в схеме нет: их дают классы из темы приложения. Значения
// атрибутов — по грамматике сервера (svgValues.ts), общие случаи — api/conformance/svg.json.

import { svgNumber, svgPath, svgPoints, svgSize, svgTransform, svgViewBox } from './svgValues';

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
// Как на сервере: клиент обходит дерево рекурсивно, глубже — не рисуем.
const MAX_DEPTH = 16;
// Предел договора — 20 000 знаков разметки; больше элементов в ней не поместится.
const MAX_ELEMENTS = 4000;

/** Что внутри чего: фигуры пустые, в подписи — только tspan (как svgChildren на сервере). */
const CHILDREN: Record<'svg' | DiagramShape, readonly DiagramShape[]> = {
  svg: ['g', 'line', 'polyline', 'polygon', 'path', 'circle', 'ellipse', 'rect', 'text'],
  g: ['g', 'line', 'polyline', 'polygon', 'path', 'circle', 'ellipse', 'rect', 'text'],
  text: ['tspan'], tspan: [],
  line: [], polyline: [], polygon: [], path: [], circle: [], ellipse: [], rect: [],
};

const oneOf =(...values: string[]) => (value: string) => values.includes(value);

const ATTRIBUTES: Record<string, [keyof DiagramAttributes, (value: string) => boolean]> = {
  x: ['x', svgNumber], y: ['y', svgNumber], x1: ['x1', svgNumber], y1: ['y1', svgNumber], x2: ['x2', svgNumber], y2: ['y2', svgNumber],
  cx: ['cx', svgNumber], cy: ['cy', svgNumber], dx: ['dx', svgNumber], dy: ['dy', svgNumber],
  r: ['r', svgSize], rx: ['rx', svgSize], ry: ['ry', svgSize], width: ['width', svgSize], height: ['height', svgSize],
  points: ['points', svgPoints], d: ['d', svgPath], transform: ['transform', svgTransform],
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
  const box = svgViewBox(root.getAttribute('viewBox') ?? '');
  if (!box) return null;
  const { width, height } = box;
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
