import { describe, expect, it } from 'vitest';
import { noBreakBeforeDash } from './dash';

// Обзор интерфейса #142: «красивый» перенос уносил тире в начало строки («полнота / — thorough.»). По норме типографики
// пробел перед тире, отделённым пробелами, неразрывный — тире остаётся в конце строки; дефис и тире в диапазоне не
// трогаем, формулы \\( … \\) — тоже (там исходник TeX).
describe('неразрывный пробел перед тире', () => {
  it.each([
    ['нужна полнота — thorough.', 'нужна полнота\u00a0— thorough.'],
    ['Depot 1 — weekly parcels', 'Depot 1\u00a0— weekly parcels'],
    ['range 2–3 days', 'range 2–3 days'],
    ['a – b', 'a\u00a0– b'],
    ['well-known', 'well-known'],
    ['уже\u00a0— готово', 'уже\u00a0— готово'],
    ['конец —', 'конец —'],
    ['два  — пробела', 'два\u00a0\u00a0— пробела'],
    ['x \\(a – b\\) — y', 'x \\(a – b\\)\u00a0— y'],
  ])('%s', (text, expected) => {
    expect(noBreakBeforeDash(text)).toBe(expected);
  });
});
