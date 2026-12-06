import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { MathError, mathPlain, mathSpeech, parseMath, plainText, segments } from './math';

// Общие примеры формул (#23): сервер, веб, Android и Apple разбирают, пишут строкой и озвучивают одинаково.
const fixture = z.object({
  description: z.string(),
  formulas: z.array(z.object({ name: z.string(), source: z.string(), tree: z.unknown(), plain: z.string(), speech: z.object({ en: z.string(), ru: z.string() }) })),
  invalidFormulas: z.array(z.object({ name: z.string(), source: z.string() })),
  texts: z.array(z.object({ name: z.string(), text: z.string(), segments: z.array(z.union([z.object({ text: z.string() }), z.object({ math: z.string() })])), plain: z.string() })),
  invalidTexts: z.array(z.object({ name: z.string(), text: z.string() })),
}).strict().parse(JSON.parse(readFileSync(new URL('../../../../api/conformance/math.json', import.meta.url), 'utf8')));

describe('formulas', () => {
  test.each(fixture.formulas)('$name: tree', (c) => expect(parseMath(c.source)).toEqual(c.tree));
  test.each(fixture.formulas)('$name: plain', (c) => expect(mathPlain(c.source)).toBe(c.plain));
  test.each(fixture.formulas)('$name: speech en', (c) => expect(mathSpeech(c.source, 'en')).toBe(c.speech.en));
  test.each(fixture.formulas)('$name: speech ru', (c) => expect(mathSpeech(c.source, 'ru')).toBe(c.speech.ru));
  test.each(fixture.invalidFormulas)('$name is rejected', (c) => expect(() => parseMath(c.source)).toThrow(MathError));
  test.each(fixture.texts)('text $name', (c) => {
    expect(segments(c.text)).toEqual(c.segments);
    expect(plainText(c.text)).toBe(c.plain);
  });
  test.each(fixture.invalidTexts)('text $name is rejected', (c) => expect(() => segments(c.text)).toThrow(MathError));
  test('broken markup stays readable as is', () => expect(plainText('If \\(x > 1, then')).toBe('If \\(x > 1, then'));
});
