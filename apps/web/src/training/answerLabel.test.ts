import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { answerLabel, answerList, withUnits } from './answerLabel';

// Общие примеры трёх клиентов (#45, #46): веб, Android и Apple подписывают варианты и единицы одинаково.
const pair = { ru: z.string(), en: z.string() };
const fixture = z.object({
  labels: z.array(z.object({ name: z.string(), text: z.string(), ...pair })),
  lists: z.array(z.object({ name: z.string(), items: z.array(z.string()), ...pair })),
  units: z.array(z.object({ name: z.string(), value: z.string(), unitBefore: z.string().optional(), unitAfter: z.string().optional(), ...pair })),
}).strict().parse(JSON.parse(readFileSync(new URL('../../../../api/conformance/answer-labels.json', import.meta.url), 'utf8')));

describe('answer labels', () => {
  for (const locale of ['ru', 'en'] as const) {
    test.each(fixture.labels)(`$name (${locale})`, (c) => expect(answerLabel(c.text, locale)).toBe(c[locale]));
    test.each(fixture.lists)(`list $name (${locale})`, (c) => expect(answerList(c.items, locale)).toBe(c[locale]));
    test.each(fixture.units)(`units $name (${locale})`, (c) => expect(withUnits(c.value, { format: 'number', unitBefore: c.unitBefore, unitAfter: c.unitAfter }, locale)).toBe(c[locale]));
  }

  test('fraction answers never carry units', () => {
    expect(withUnits('1 / 2', { format: 'fraction', unitAfter: '%' }, 'ru')).toBe('1 / 2');
    expect(withUnits('3', undefined, 'en')).toBe('3');
  });
});
