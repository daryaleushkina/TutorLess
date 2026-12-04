import type { NumericEntry } from '@greprep/api-client';
import type { Locale } from '../i18n/locale';

// Подпись варианта внутри русской или английской фразы разбора (#46, решение Даши 04.12.2026): конечный знак
// предложения срезается, иначе «…increase.?»; несколько слов — в кавычках, чтобы было видно, где кончается
// английский текст. Одно слово остаётся как есть. У формулы срезается только одиночная «.» или «?»: «!» там —
// факториал («5!»), а многоточие — период или продолжение ряда («0.333…», «1, 2, 3, …»).
// Правила общие для трёх клиентов — api/conformance/answer-labels.json.
const PROSE_END = /(?:[.!?…]|\s)+$/u;
const FORMULA_END = /(?<![.…])[.?]+$/u;
const WORD = /\p{L}{2,}/gu;
const QUOTES: Record<Locale, readonly [string, string]> = { ru: ['«', '»'], en: ['“', '”'] };
const AND: Record<Locale, string> = { ru: 'и', en: 'and' };
const NBSP = ' ';

export function answerLabel(text: string, locale: Locale): string {
  const trimmed = text.trim();
  const prose = (trimmed.match(WORD) ?? []).length >= 2;
  const bare = prose ? trimmed.replace(PROSE_END, '') : /(?:\.\.\.|…)$/u.test(trimmed) ? trimmed : trimmed.replace(FORMULA_END, '');
  if (!/\s/u.test(bare)) return bare;
  const [open, close] = QUOTES[locale];
  return `${open}${bare}${close}`;
}

/** «equivocal», «equivocal и obdurate», «a, b и c». */
export function answerList(items: readonly string[], locale: Locale): string {
  const labels = items.map((item) => answerLabel(item, locale));
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} ${AND[locale]} ${labels.at(-1)}`;
}

// Единицы у числа (#45): символ валюты слева — вплотную («$22,5»), слово — через неразрывный пробел; справа
// градус вплотную, процент — через пробел по-русски и вплотную по-английски, остальное — через пробел. У дроби
// единиц нет: сервер их там не принимает.
export function withUnits(value: string, entry: NumericEntry | undefined, locale: Locale): string {
  if (entry?.format !== 'number') return value;
  const { unitBefore: before, unitAfter: after } = entry;
  const left = before ? `${before}${isSymbol(before) ? '' : NBSP}` : '';
  const right = after ? `${after === '°' || (after === '%' && locale === 'en') ? '' : NBSP}${after}` : '';
  return `${left}${value}${right}`;
}

function isSymbol(unit: string) { return [...unit].length === 1 && !/[\p{L}\p{N}]/u.test(unit); }
