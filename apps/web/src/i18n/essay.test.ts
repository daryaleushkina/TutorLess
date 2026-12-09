import { describe, expect, it } from 'vitest';
import { essayEn, essayRu } from './essay';

describe('тексты эссе', () => {
  it('остаток оценок: глагол согласуется с числом, число не отрывается', () => {
    expect(essayRu.quota(17, 20, '14 января')).toBe('Осталось 17 из 20 оценок до 14 января');
    expect(essayRu.quota(1, 20, '14 января')).toMatch(/^Осталась 1 из/);
    expect(essayRu.quota(21, 40, '14 января')).toMatch(/^Осталась 21 из/);
    expect(essayRu.quota(11, 20, '14 января')).toMatch(/^Осталось 11 из/);
    expect(essayRu.quotaOf(18, 20)).toBe('18 из 20');
    expect(essayRu.evaluate(1, 20)).toBe('Оценить эссе · осталась 1 из 20');
    expect(essayRu.evaluate(undefined, 20)).toBe('Оценить эссе');
    expect(essayEn.evaluate(undefined, 20)).toBe('Score the essay');
    expect(essayEn.quota(17, 20, 'January 14')).toBe('17 of 20 scores left until January 14');
  });
  it('советы: число советов словом, «ещё N мест», время письма', () => {
    expect([0, 1, 2, 3].map(essayRu.tipsTitle)).toEqual(['Советов нет', 'Один совет', 'Два совета', 'Три совета']);
    expect(essayRu.tipsTitle(4)).toBe('Советы');
    expect(essayEn.tipsTitle(4)).toBe('Tips');
    expect([1, 2, 5].map(essayRu.more)).toEqual(['Ещё 1 место — найдите сами', 'Ещё 2 места — найдите сами', 'Ещё 5 мест — найдите сами']);
    expect(essayEn.more(1)).toBe('1 more — find it yourself');
    expect(essayRu.overTime(34)).toBe('Писали 34 минуты — дольше 30');
    expect(essayRu.overTime(35)).toBe('Писали 35 минут — дольше 30');
    expect(essayRu.overTime(undefined)).toBe('Писали дольше 30 минут');
    expect(essayEn.overTime(undefined)).toBe('Written in more than 30 minutes');
    expect(essayRu.editing(4, undefined)).toBe('Абзац 4 · правите сейчас');
    expect(essayEn.scoreTitle(1, true)).toBe('Practice test essay · 1 word');
    expect(essayRu.scoreTitle(312, true)).toBe('Эссе пробника · 312 слов');
  });
  it('лимит закончился: с датой и без неё', () => {
    expect(essayRu.errors.limit('14 января')).toBe('Оценки на этот месяц закончились — новые будут 14 января');
    expect(essayRu.errors.limit(undefined)).toBe('Оценки на этот месяц закончились');
    expect(essayEn.errors.limit(undefined)).toBe('You’ve used this month’s scores');
  });
  it('без «балла GRE», «официального» и упоминания оценщика', () => {
    const text = JSON.stringify([essayRu, essayEn], (_key, value: unknown) => typeof value === 'function' ? String(value) : value).toLowerCase();
    expect(text).not.toMatch(/балл gre|gre score|официальн|official|модел|\bai\b|ии\b|нейросет/);
  });
});
