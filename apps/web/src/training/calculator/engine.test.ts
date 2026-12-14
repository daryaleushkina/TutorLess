import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { calculatorAnswer, initialCalculator, pressCalculator, type CalculatorState } from './engine';

// Общие примеры трёх клиентов (api/conformance/calculator.json): веб, Android и Apple считают одинаково.
const sequence = z.union([z.object({ keys: z.string() }), z.object({ press: z.array(z.string()) })]);
const cases = z.object({
  $comment: z.string(),
  displays: z.array(z.intersection(sequence, z.object({ display: z.string() }))),
  errors: z.array(z.object({ keys: z.string(), error: z.enum(['division_zero', 'negative_root', 'overflow', 'parentheses', 'incomplete']) })),
  errorKeys: z.array(z.string()),
  answers: z.array(z.object({ keys: z.string(), answer: z.string().nullable() })),
  announcements: z.array(z.object({ keys: z.string(), count: z.int().nonnegative() })),
  overflowKey: z.string(),
  overflowCount: z.int().positive(),
}).strict().parse(JSON.parse(readFileSync(new URL('../../../../../api/conformance/calculator.json', import.meta.url), 'utf8')));

// Строка разбирается на клавиши; M+, MR, MC, CE и C — пробелами вокруг: «5 M+ C».
const keys = (expression: string) => expression.split(' ').flatMap((part) => /^(M\+|MR|MC|CE|C)$/.test(part) ? [part] : [...part]);
const calculate = (input: string[]) => input.reduce<CalculatorState>(pressCalculator, initialCalculator());
const pressed = (c: z.infer<typeof sequence>) => 'keys' in c ? keys(c.keys) : c.press;

test.each(cases.displays.map((c) => ({ ...c, name: 'keys' in c ? c.keys : c.press.join(' ') })))('дисплей $name', (c) =>
  expect(calculate(pressed(c)).display).toBe(c.display));

test.each(cases.errors)('ошибка $keys: снимает только C', ({ keys: input, error }) => {
  const state = calculate(keys(input));
  expect(state.error).toBe(error);
  expect(state.display).toBe('');
  for (const key of cases.errorKeys) expect(pressCalculator(state, key)).toBe(state);
  const clear = pressCalculator(state, 'C');
  expect(clear.error).toBeNull();
  expect(pressCalculator(clear, '7').display).toBe('7');
});

test.each(cases.answers)('в ответ после «$keys»', (c) => expect(calculatorAnswer(calculate(keys(c.keys)))).toBe(c.answer ?? undefined));

test.each(cases.announcements)('объявлено после «$keys»', (c) => expect(calculate(keys(c.keys)).announcement).toBe(c.count));

test('выражение ограничено', () => {
  expect(calculate(Array<string>(cases.overflowCount).fill(cases.overflowKey)).error).toBe('overflow');
});
