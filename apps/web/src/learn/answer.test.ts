import { readFileSync } from 'node:fs';
import { schemas, type WordStep } from '@greprep/api-client';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { almostTarget, checkWordAnswer, editDistance, letterDiff, MAX_ANSWER_LETTERS, normalizeAnswer } from './answer';

// Тот же файл читает сервер (TestAnswerConformance): без сети клиент обязан давать тот же вердикт.
const fixture = z.object({
  normalize: z.array(z.object({ name: z.string(), input: z.string(), output: z.string() }).strict()),
  checks: z.array(z.object({ name: z.string(), step: schemas.WordStep, value: z.string(), verdict: schemas.WordVerdict.optional(), badAnswer: z.literal(true).optional() }).strict()
    .refine((c) => (c.verdict === undefined) === (c.badAnswer === true), 'либо verdict, либо badAnswer')),
}).strict().parse(JSON.parse(readFileSync(new URL('../../../../api/conformance/word-answers.json', import.meta.url), 'utf8')));

describe('общий договор проверки ответов слов', () => {
  for (const c of fixture.normalize) test(`нормальная форма: ${c.name}`, () => expect(normalizeAnswer(c.input)).toBe(c.output));
  for (const c of fixture.checks) test(`вердикт: ${c.name}`, () => expect(checkWordAnswer(c.step, c.value)).toBe(c.badAnswer ? undefined : c.verdict));
});

const word = 'd3f00000-0000-4000-8000-000000000001';
const step = (over: Partial<WordStep>): WordStep => ({ position: 0, wordId: word, kind: 'write_meaning', ...over });

describe('ветки, которых нет в общем файле', () => {
  test('пробелы Unicode — как в Go: неразрывный и узкий схлопываются, BOM остаётся знаком', () => {
    expect(normalizeAnswer('a\u00a0\u2009\u0085b')).toBe('a b');
    expect(normalizeAnswer('a\ufeffb')).toBe('a\ufeffb');
    expect(normalizeAnswer('‘laconic’ ‐ ok!')).toBe('\'laconic\' - ok');
  });
  test('расстояние: пустые строки, перестановка и две правки', () => {
    expect(editDistance('', 'abc')).toBe(3);
    expect(editDistance('abc', '')).toBe(3);
    expect(editDistance('ab', 'ba')).toBe(1);
    expect(editDistance('ca', 'abc')).toBe(3);
  });
  test('«почти верно» ищет принятое слово от пяти букв, пустой ответ — без цели', () => {
    expect(almostTarget(['zeal', 'zealous'], 'zealos')).toBe('zealous');
    expect(almostTarget(['zeal'], 'zeel')).toBeUndefined();
    expect(almostTarget(['zealous'], '  ')).toBeUndefined();
  });
  test('слишком длинный ответ и управляющий знак — не из шага; перевод строки — пробел', () => {
    expect(checkWordAnswer(step({ accepted: ['a'] }), 'a'.repeat(MAX_ANSWER_LETTERS + 1))).toBeUndefined();
    expect(checkWordAnswer(step({ accepted: ['laconic'] }), 'lac\u0007onic')).toBeUndefined();
    expect(checkWordAnswer(step({ accepted: ['laconic reply'] }), 'laconic\nreply')).toBe('correct');
  });
  test('выбор без ключа, буквы и плашки без ключа шага', () => {
    expect(checkWordAnswer(step({ kind: 'choose_definition', options: ['a', 'b', 'c', 'd'] }), 'a')).toBeUndefined();
    expect(checkWordAnswer(step({ kind: 'choose_definition' }), 'a')).toBeUndefined();
    expect(checkWordAnswer(step({ kind: 'assemble_letters' }), 'abc')).toBeUndefined();
    expect(checkWordAnswer(step({ kind: 'assemble_letters', letters: ['b', 'a'] }), 'ab')).toBe('wrong');
    expect(checkWordAnswer(step({ kind: 'assemble_letters', letters: ['b', 'a'] }), 'abb')).toBeUndefined();
    expect(checkWordAnswer(step({ kind: 'assemble_phrase' }), 'Его')).toBeUndefined();
    expect(checkWordAnswer(step({ kind: 'assemble_phrase', tiles: ['Его', 'ответ'], tileOrder: [5] }), 'Его')).toBeUndefined();
    expect(checkWordAnswer(step({ kind: 'assemble_phrase', tiles: ['Его', 'ответ'] }), 'Его')).toBe('wrong');
    expect(checkWordAnswer(step({ kind: 'write_meaning' }), 'laconic')).toBe('wrong');
    expect(checkWordAnswer(step({ kind: 'assemble_letters', letters: ['b', 'a'] }), '')).toBe('wrong');
    expect(checkWordAnswer(step({ kind: 'assemble_phrase', tiles: ['Его', 'ответ'], tileOrder: [0, 1] }), '')).toBe('wrong');
    expect(checkWordAnswer(step({ kind: 'translate_to_ru', accepted: ['лаконичный'] }), 'Лаконичный!')).toBe('correct');
  });
});

describe('сравнение по буквам (W13)', () => {
  const marks = (value: string, target: string) => letterDiff(value, target).map((m) => m.kind === 'same' ? m.letter : m.kind === 'extra' ? `-${m.letter}` : `+${m.letter}`).join('');
  test('замена — лишняя и пропущенная рядом, как в макете', () => expect(marks('ubiquittus', 'ubiquitous')).toBe('ubiquit-t+ous'));
  test('пропуск, лишняя и перестановка', () => {
    expect(marks('ubiquitus', 'ubiquitous')).toBe('ubiquit+ous');
    expect(marks('ubiquittous', 'ubiquitous')).toBe('ubiquit-tous');
    expect(marks('ubiqiutous', 'ubiquitous')).toBe('ubiq-iu+itous');
  });
  test('сравниваются нормальные формы; хвосты целиком', () => {
    expect(marks(' Dgoma.', 'dogma')).toBe('d-go+gma');
    expect(marks('', 'ab')).toBe('+a+b');
    expect(marks('ab', '')).toBe('-a-b');
  });
});
