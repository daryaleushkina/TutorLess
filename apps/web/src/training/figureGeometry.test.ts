import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import type { DataFigure } from '@greprep/api-client';
import { figureLabel, figureLabelUnits, figureLabelPositions, figureLineLabels, figureScale, figureValue, validFigure } from './figureGeometry';

// Общие примеры трёх клиентов: веб, Android и Apple строят шкалу, подписи и переносы рисунка одинаково.
const numbers = z.array(z.number());
const lineMetrics = z.object({ above: z.number(), below: z.number(), ascent: z.number(), descent: z.number(), marker: z.number(), top: z.number(), bottom: z.number(), gap: z.number() }).strict();
const cases = z.object({
  $comment: z.string(),
  scale: z.array(z.object({ name: z.string(), series: z.array(numbers), ticks: numbers, ratios: z.array(z.tuple([z.number(), z.number()])) })),
  bounds: z.array(z.object({ name: z.string(), values: numbers })),
  values: z.array(z.object({ value: z.number(), text: z.string() })),
  units: z.array(z.object({ text: z.string(), units: z.number() })),
  labels: z.array(z.object({ name: z.string(), text: z.string(), limit: z.number().optional(), lines: z.array(z.string()) })),
  keep: z.array(z.object({ text: z.string(), repeat: z.int().positive(), limit: z.number().optional() })),
  positions: z.array(z.object({ name: z.string(), positions: numbers, top: z.number(), bottom: z.number(), gap: z.number(), placed: numbers })),
  lineLabels: z.object({ metrics: lineMetrics, cases: z.array(lineMetrics.partial().extend({ name: z.string(), points: numbers, own: z.array(z.array(z.tuple([z.number(), z.number()]))).optional(), placed: numbers }).strict()) }).strict(),
  valid: z.array(z.object({ name: z.string(), categories: z.array(z.string()), series: z.array(numbers), valid: z.boolean() })),
}).strict().parse(JSON.parse(readFileSync(new URL('../../../../api/conformance/figure-geometry.json', import.meta.url), 'utf8')));

const series = (values: number[][]) => values.map((v, index) => ({ id: `s${index}`, label: `Series ${index}`, values: v }));
const figure = (categories: string[], values: number[][]): DataFigure => ({ id: 'test', kind: 'bar', title: 'Synthetic', xLabel: '', yLabel: '', unit: '', description: 'Synthetic data.', categories, series: series(values) });

describe('figure geometry (api/conformance/figure-geometry.json)', () => {
  test.each(cases.scale)('шкала $name', (c) => {
    const scale = figureScale(series(c.series));
    expect(scale.ticks.map((tick) => tick.value)).toEqual(c.ticks);
    for (const [value, ratio] of c.ratios) expect(scale.ratio(value)).toBeCloseTo(ratio, 12);
    // Деление стоит там же, где значение его подписи.
    for (const tick of scale.ticks) expect(tick.ratio).toBe(scale.ratio(Number(figureValue(tick.value).replace('−', '-'))));
  });
  test.each(cases.bounds)('конечная шкала с нулём: $name', (c) => {
    const { ratio, ticks } = figureScale(series([c.values]));
    for (const value of [...c.values, 0]) { expect(ratio(value)).toBeGreaterThanOrEqual(0); expect(ratio(value)).toBeLessThanOrEqual(1); }
    expect(ticks.every((tick) => Number.isFinite(tick.value) && Number.isFinite(tick.ratio))).toBe(true);
    expect(ratio(Math.max(...c.values))).toBeLessThanOrEqual(ratio(Math.min(...c.values)));
  });
  test.each(cases.values)('подпись числа $value', (c) => expect(figureValue(c.value)).toBe(c.text));
  test.each(cases.units)('ширина «$text»', (c) => expect(figureLabelUnits(c.text)).toBe(c.units));
  test.each(cases.labels)('перенос $name', (c) => expect(figureLabel(c.text, c.limit)).toEqual(c.lines));
  test.each(cases.keep)('перенос без потерь: $text × $repeat', (c) => {
    const label = c.text.repeat(c.repeat);
    const lines = figureLabel(label, c.limit);
    expect(lines.join('')).toBe(label);
    expect(lines.every((line) => figureLabelUnits(line) <= (c.limit ?? 18))).toBe(true);
  });
  test.each(cases.positions)('подписи точек: $name', (c) => expect(figureLabelPositions(c.positions, c.top, c.bottom, c.gap)).toEqual(c.placed));
  test.each(cases.lineLabels.cases)('подписи линий у маркеров: $name', ({ name: _, points, placed, own, ...metrics }) => expect(figureLineLabels(points, { ...cases.lineLabels.metrics, ...metrics }, own)).toEqual(placed));
  test.each(cases.valid)('рисуется: $name', (c) => expect(validFigure(figure(c.categories, c.series))).toBe(c.valid));
});

// Модуль грузят все экраны тренировки: движок без Intl.Segmenter (Firefox до 125) не должен их ронять.
test('без Intl.Segmenter модуль грузится и переносит метки по кодовым точкам', async () => {
  vi.resetModules();
  vi.stubGlobal('Intl', Object.create(Intl, { Segmenter: { value: undefined } }));
  try {
    const geometry = await import('./figureGeometry');
    expect(geometry.figureLabel('a'.repeat(40)).join('')).toBe('a'.repeat(40));
    expect(geometry.figureLabelUnits('WW')).toBe(4);
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

// NaN и бесконечность в JSON не записать: этот случай — только здесь.
test('не рисуем бесконечные данные', () => {
  expect(validFigure(figure(['A', 'B', 'C'], [[NaN, 0, Infinity]]))).toBe(false);
});
