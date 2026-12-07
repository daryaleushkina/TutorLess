import { expect, it } from 'vitest';
import { learnEn, learnRu } from './learn';

it('формы числа и состав занятия без пустых частей', () => {
  expect([1, 3, 5, 21].map((n) => `${n} ${learnRu.todayDue(n)}`)).toEqual(['1 слово на\u00a0сегодня', '3 слова на\u00a0сегодня', '5 слов на\u00a0сегодня', '21 слово на\u00a0сегодня']);
  expect(learnRu.composition(1, 0, 0)).toBe('1\u00a0новое');
  expect(learnRu.composition(0, 3, 3)).toBe('3\u00a0знакомых');
  expect(learnRu.composition(2, 1, 1)).toBe('1\u00a0знакомое и\u00a02\u00a0новых');
  // Число «на сегодня» из W1 связано с составом: из 12 со сроком в занятие идут 5.
  expect(learnRu.composition(5, 5, 12)).toBe('5 из\u00a012 на\u00a0сегодня и\u00a05\u00a0новых');
  expect(learnEn.composition(0, 2, 2)).toBe('2\u00a0familiar');
  expect(learnEn.composition(3, 0, 0)).toBe('3\u00a0new');
  expect(learnEn.composition(5, 5, 12)).toBe('5 of\u00a012 for today and 5\u00a0new');
  expect(learnRu.wordOf(3, 10)).toBe('Слово 3 из\u00a010');
  expect(learnRu.learnedUnit(2)).toBe('слова в\u00a0копилке');
  expect(learnEn.learnedUnit(1)).toBe('word banked');
});

it('время занятия: меньше минуты и минуты по формам', () => {
  expect(learnRu.duration(0)).toBe('Меньше чем за\u00a0минуту');
  expect(learnRu.duration(1)).toBe('За\u00a01\u00a0минуту');
  expect(learnRu.duration(3)).toBe('За\u00a03\u00a0минуты');
  expect(learnEn.duration(0)).toBe('In under a minute');
  expect(learnEn.duration(1)).toBe('In 1\u00a0minute');
  expect(learnEn.duration(7)).toBe('In 7\u00a0minutes');
  // «Каждое» — только когда слов в копилке больше одного.
  expect(learnRu.firstTry(1)).toBe('с\u00a0первого верного ответа');
  expect(learnRu.firstTry(3)).toBe('каждое\u00a0— с\u00a0первого верного ответа');
  expect(learnEn.firstTry(1)).toBe('right on the first try');
  expect(learnEn.firstTry(2)).toBe('each right on the first try');
});

it('подписи для диктора: собрано и сравнение по буквам', () => {
  expect(learnRu.collected('', 7)).toBe('Осталось букв: 7');
  expect(learnRu.collected('lac', 4)).toBe('Собрано: lac, осталось букв: 4');
  expect(learnEn.collected('', 2)).toBe('Letters left: 2');
  expect(learnRu.diff('ubiquitous', 't', 'o')).toBe('Верно: ubiquitous. Лишняя буква t. Пропущена буква o');
  expect(learnEn.diff('dogma', '', 'o')).toBe('Correct: dogma. Missing letter o');
});
