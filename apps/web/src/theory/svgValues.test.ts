import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { svgNumber, svgPath, svgPoints, svgSize, svgTransform, svgViewBox } from './svgValues';

// Общие случаи схемы теории (api/conformance/svg.json): сервер пропускает при импорте ровно те значения, которые
// рисуют веб, Android и Apple. Документы целиком проверяет diagram.test.tsx — DOMParser есть только в браузере.
const cases = z.object({ valid: z.array(z.string()).min(1), invalid: z.array(z.string()).min(1) }).strict();
const fixture = z.object({
  description: z.string(),
  values: z.object({ number: cases, size: cases, points: cases, path: cases, transform: cases, viewBox: cases }).strict(),
  documents: z.array(z.object({ name: z.string(), svg: z.string(), server: z.boolean(), drawn: z.boolean(),
    draws: z.object({ shapes: z.number().int().min(0), labels: z.array(z.string()) }).strict().optional() }).strict()
    .refine((document) => document.drawn === (document.draws !== undefined), 'draws — ровно у рисуемых схем')).min(1),
  styles: z.object({ description: z.string(), cases: z.array(z.unknown()).min(1) }).strict(),
}).strict().parse(JSON.parse(readFileSync(new URL('../../../../api/conformance/svg.json', import.meta.url), 'utf8')));

const grammar: Record<keyof typeof fixture.values, (value: string) => boolean> = {
  number: svgNumber, size: svgSize, points: svgPoints, path: svgPath, transform: svgTransform,
  viewBox: (value) => svgViewBox(value) !== null,
};

describe.each(Object.entries(fixture.values) as [keyof typeof fixture.values, z.infer<typeof cases>][])('%s', (kind, { valid, invalid }) => {
  test.each(valid)('«%s» — рисуется', (value) => expect(grammar[kind](value)).toBe(true));
  test.each(invalid)('«%s» — не рисуется', (value) => expect(grammar[kind](value)).toBe(false));
});

test('viewBox отдаёт ширину и высоту', () => {
  expect(svgViewBox('0 0 360 .5')).toEqual({ width: 360, height: 0.5 });
});
