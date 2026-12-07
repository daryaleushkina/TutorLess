import { expect, it } from 'vitest';
import { mockEn, mockRu } from './mock';

it('перцентили: окно ETS, «< 1» вместо нуля, одинаковые концы — одним числом', () => {
  expect(mockRu.percentile(27, 90, '2022-07-01', '2025-06-30')).toBe('≈ 27–90-й перцентиль по данным ETS (сдававшие 07.2022–06.2025)');
  expect(mockRu.percentile(0, 3, '2022-07-01', '2025-06-30')).toContain('≈ < 1–3-й перцентиль');
  expect(mockRu.percentile(99, 99, '2022-07-01', '2025-06-30')).toContain('≈ 99-й перцентиль');
  expect(mockEn.percentile(21, 92, '2022-07-01', '2025-06-30')).toBe('≈ 21st–92nd percentile by ETS data (test takers 07.2022–06.2025)');
  expect(mockEn.percentile(0, 3, '2022-07-01', '2025-06-30')).toContain('≈ < 1st–3rd percentile');
  expect(mockEn.percentile(11, 11, '2022-07-01', '2025-06-30')).toContain('≈ 11th percentile');
});

it('длительность — неразрывно, не меньше минуты', () => {
  expect(mockRu.duration(7080)).toBe('1 ч 58 мин');
  expect(mockRu.duration(1500)).toBe('25 мин');
  expect(mockRu.duration(10)).toBe('1 мин');
  expect(mockEn.duration(7080)).toBe('1 h 58 min');
  expect(mockEn.duration(60)).toBe('1 min');
});

it('название формы: RU — по порядку, EN — с сервера; слова эссе', () => {
  expect(mockRu.formTitle(2, 'Practice Test 7')).toBe('Пробный экзамен 2');
  expect(mockEn.formTitle(2, 'Practice Test 7')).toBe('Practice Test 7');
  expect([1, 3, 5, 21].map(mockRu.essay)).toEqual(['1 слово · оценка появится позже', '3 слова · оценка появится позже', '5 слов · оценка появится позже', '21 слово · оценка появится позже']);
  expect([1, 2].map(mockEn.essay)).toEqual(['1 word · score coming later', '2 words · score coming later']);
});

it('нет слова «бета»', () => {
  const text = JSON.stringify([mockRu, mockEn], (_key, value: unknown) => typeof value === 'function' ? String(value) : value);
  expect(text.toLowerCase()).not.toMatch(/бета|beta/);
});
