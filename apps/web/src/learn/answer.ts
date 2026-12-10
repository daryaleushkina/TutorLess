// Проверка ответа «Учить слова» на устройстве — те же правила, что у сервера (server/internal/wordlearn/answer.go):
// без сети человек видит тот же вердикт, который потом поставит сервер. Общий набор примеров —
// api/conformance/word-answers.json (answer.test.ts читает его целиком).
import type { WordStep, WordVerdict } from '@greprep/api-client';

/** С какой длины верного слова одна опечатка — «почти верно»: в коротком слове одна буква меняет слово целиком. */
export const ALMOST_MIN_LETTERS = 5;
/** Предел ответа в знаках Unicode (длиннее фраза из плашек не бывает); договор — WordAnswer.value. */
export const MAX_ANSWER_LETTERS = 512;

const EDGE_PUNCTUATION = new Set(Array.from('.,;:!?…"«»“”„'));
// unicode.IsSpace в Go: ASCII-пробелы, U+0085, U+00A0 и свойство White_Space (Zs, U+2028, U+2029). \s в JS шире (U+FEFF).
const SPACE = /[\t\n\v\f\r\u0085\u2028\u2029\p{Zs}]/u;
const CONTROL = /\p{Cc}/u;

/**
 * Нормальная форма ответа: Unicode NFC, нижний регистр, «ё» как «е», типографские апострофы и дефисы как ASCII, любые
 * пробелы — один пробел, по краям без пробелов и концевой пунктуации. Клавиатура iPhone сама ставит «’» вместо «'», а
 * точку в конце человек ставит машинально — это не ошибка в слове.
 */
export function normalizeAnswer(value: string): string {
  const mapped = Array.from(value.normalize('NFC').toLowerCase(), (ch) => {
    if (ch === 'ё') return 'е';
    if (ch === '’' || ch === '‘' || ch === 'ʼ') return '\'';
    if (ch === '‐' || ch === '\u2011') return '-';
    return SPACE.test(ch) ? ' ' : ch;
  }).join('');
  const chars = Array.from(mapped.split(' ').filter(Boolean).join(' '));
  let start = 0, end = chars.length;
  const edge = (ch: string) => ch === ' ' || EDGE_PUNCTUATION.has(ch);
  while (start < end && edge(chars[start]!)) start++;
  while (end > start && edge(chars[end - 1]!)) end--;
  return chars.slice(start, end).join('');
}

/**
 * Расстояние Дамерау–Левенштейна в варианте «оптимального выравнивания строк»: вставка, удаление, замена и
 * перестановка соседних букв. Для вопроса «ровно одна правка?» совпадает с полным вариантом.
 */
export function editDistance(a: string, b: string): number {
  const x = Array.from(a), y = Array.from(b);
  let prev2 = new Array<number>(y.length + 1).fill(0);
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  let cur = new Array<number>(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= y.length; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) cur[j] = Math.min(cur[j]!, prev2[j - 2]! + 1);
    }
    [prev2, prev, cur] = [prev, cur, prev2];
  }
  return prev[y.length]!;
}

/** Принятый ответ, до которого одна правка: с ним экран «почти верно» (W13) сравнивает написанное по буквам. */
export function almostTarget(accepted: readonly string[], value: string): string | undefined {
  const got = normalizeAnswer(value);
  if (!got) return undefined;
  return accepted.find((a) => {
    const want = normalizeAnswer(a);
    return Array.from(want).length >= ALMOST_MIN_LETTERS && editDistance(got, want) === 1;
  });
}

function typed(accepted: readonly string[], value: string): WordVerdict {
  const got = normalizeAnswer(value);
  if (!got) return 'wrong';
  if (accepted.some((a) => normalizeAnswer(a) === got)) return 'correct';
  return almostTarget(accepted, value) ? 'almost' : 'wrong';
}

function choice(step: WordStep, value: string): WordVerdict | undefined {
  if (value === '') return 'wrong';
  const index = step.options?.indexOf(value) ?? -1;
  if (index < 0 || step.answerIndex === undefined) return undefined;
  return index === step.answerIndex ? 'correct' : 'wrong';
}

function letters(step: WordStep, value: string): WordVerdict | undefined {
  if (value === '') return 'wrong';
  // Собрать можно только из выданных букв и только целиком: «Проверить» ждёт все ячейки.
  const got = Array.from(value).sort(), want = (step.letters ?? []).flatMap((l) => Array.from(l)).sort();
  if (got.length !== want.length || got.some((ch, i) => ch !== want[i])) return undefined;
  return (step.accepted ?? []).some((a) => normalizeAnswer(a) === normalizeAnswer(value)) ? 'correct' : 'wrong';
}

function phrase(step: WordStep, value: string): WordVerdict | undefined {
  if (value === '') return 'wrong';
  const tiles = step.tiles ?? [];
  // Ответ — выбранные плашки через один пробел; плашку нельзя взять дважды.
  const left = [...tiles];
  for (const token of value.split(' ')) {
    const index = left.indexOf(token);
    if (index < 0) return undefined;
    left.splice(index, 1);
  }
  const order = step.tileOrder ?? [];
  if (order.some((i) => i < 0 || i >= tiles.length)) return undefined;
  return normalizeAnswer(value) === normalizeAnswer(order.map((i) => tiles[i]).join(' ')) ? 'correct' : 'wrong';
}

/**
 * Вердикт ответа на шаг; пустой ответ — «Не знаю», он неверный. undefined — ответ не из этого шага (вариант не из
 * списка, не те буквы, ответ на знакомство): сервер отклонил бы его как неверный ввод, экран такой не собирает.
 */
export function checkWordAnswer(step: WordStep, value: string): WordVerdict | undefined {
  if (Array.from(value).length > MAX_ANSWER_LETTERS || Array.from(value).some((ch) => CONTROL.test(ch) && !SPACE.test(ch))) return undefined;
  switch (step.kind) {
    case 'choose_translation': case 'choose_definition': case 'fill_sentence': case 'choose_synonym': return choice(step, value);
    case 'assemble_letters': return letters(step, value);
    case 'assemble_phrase': return phrase(step, value);
    case 'write_meaning': case 'dictation': case 'translate_to_ru': case 'translate_to_en': return typed(step.accepted ?? [], value);
    // Знакомство и «сказать вслух» не проверяются: «выучено» — только по ответам на задания (PRODUCT.md, «Словарь»), а
    // речь распознаёт устройство, и неузнанное слово — не ошибка (макет W16).
    case 'intro': case 'speak': return undefined;
  }
}

export interface LetterMark { letter: string; kind: 'same' | 'extra' | 'missing' }

/**
 * Сравнение по буквам для «почти верно» (W13): общие буквы, лишняя из написанного и пропущенная из верного. Замена —
 * лишняя и пропущенная рядом (сначала лишняя, как в макете). Сравниваются нормальные формы.
 */
export function letterDiff(value: string, target: string): LetterMark[] {
  const a = Array.from(normalizeAnswer(value)), b = Array.from(normalizeAnswer(target));
  // lcs[i][j] — общая подпоследовательность хвостов a[i:] и b[j:].
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  }
  const marks: LetterMark[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { marks.push({ letter: a[i]!, kind: 'same' }); i++; j++; }
    else if (j >= b.length || i < a.length && lcs[i + 1]![j]! >= lcs[i]![j + 1]!) { marks.push({ letter: a[i]!, kind: 'extra' }); i++; }
    else { marks.push({ letter: b[j]!, kind: 'missing' }); j++; }
  }
  return marks;
}
