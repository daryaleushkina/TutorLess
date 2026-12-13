// Эссе с оценкой (X8–X10): чистые правила экрана — абзацы и слова как у сервера, полоса балла, пометки советов в
// тексте, «было — стало» по словам, таймер 30 минут. Сервер — server/internal/essay/essay.go.
import type { Essay, EssayBand, EssayTip } from '@greprep/api-client';
import type { Locale } from '../i18n/locale';
import { countWords } from '../mock/rules';

export { countWords };
/** Длина задания Issue на экзамене; таймер тренировки — по желанию (решение Даши 09.12.2026). */
export const TIMED_MINUTES = 30;
/** Меньше не оцениваем (essay.MinWords): экран говорит это сразу, без запроса. */
export const MIN_WORDS = 50;
export const MAX_BODY = 20000;
/**
 * Срок запросов оценки эссе (тренировка и пробник) и проверки абзаца: по договору ответ за 10–30 с, сервер ждёт модель
 * до 75 с — общий срок запроса 15 с (http.ts) обрывал обычную оценку в «ожидание» с опросом (обзор 10.12.2026).
 * Приложения Android и Apple ждут 90–100 с.
 */
export const SCORING_DEADLINE_MS = 100_000;
/** Минуты письма в договоре — не больше суток (EssayEvaluate.minutes). */
const MAX_MINUTES = 1440;

/**
 * Пробелы по краям — как strings.TrimSpace в Go (unicode.IsSpace): в отличие от String.prototype.trim там есть U+0085 и
 * нет U+FEFF. Иначе номер абзаца в совете разошёлся бы с абзацем на экране.
 */
const GO_SPACE = '[\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
const EDGES = new RegExp(`^${GO_SPACE}+|${GO_SPACE}+$`, 'gu');
const goTrim = (line: string) => line.replace(EDGES, '');

/** Абзацы — непустые строки без пробелов по краям (essay.Paragraphs); номер абзаца в советах — индекс здесь. */
export const paragraphs = (body: string) => body.split('\n').map(goTrim).filter(Boolean);

const SPACES = new RegExp(`${GO_SPACE}+`, 'gu');
/**
 * Тот же абзац с точностью до пробелов — как strings.Fields на сервере: такую «правку» он отклоняет (400), а
 * случайное нажатие не должно стоить оценки, поэтому кнопка проверки ждёт настоящей правки.
 */
export const sameText = (a: string, b: string) => a.split(SPACES).filter(Boolean).join(' ') === b.split(SPACES).filter(Boolean).join(' ');

/** Абзац для проверки — одна строка: перевод строки в поле правки становится пробелом. */
export const oneParagraph = (text: string) => text.replace(/\s*\n\s*/g, ' ');

const number = (value: number, locale: Locale) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);

/** Полоса «3,5–4,5» (в русском — десятичная запятая) и «ближе к»; концы одинаковые — одним числом. */
export function bandText(band: EssayBand, locale: Locale) {
  const low = number(band.low, locale);
  const high = number(band.high, locale);
  return { range: low === high ? low : `${low}–${high}`, low, high, nearest: number(band.nearest, locale) };
}

export interface Mark { start: number; end: number; tips: number[] }

/**
 * Пометки советов в абзаце: цитата подсвечена, номер совета (с единицы) — после неё. Цитата, которой в абзаце нет, —
 * номер в конце абзаца; цитата внутри уже подсвеченной (или задевающая её) — номер рядом с той же пометкой.
 */
export function marks(text: string, tips: readonly EssayTip[], paragraph: number): Mark[] {
  const found: Mark[] = [];
  tips.forEach((tip, index) => {
    if (tip.paragraph !== paragraph) return;
    const at = tip.quote ? text.indexOf(tip.quote) : -1;
    const start = at === -1 ? text.length : at;
    const end = at === -1 ? text.length : at + tip.quote.length;
    const overlap = found.find((mark) => start < mark.end && end > mark.start || start === mark.start && end === mark.end);
    if (overlap) overlap.tips.push(index + 1);
    else found.push({ start, end, tips: [index + 1] });
  });
  return found.sort((a, b) => a.start - b.start);
}

export interface DiffPart { kind: 'same' | 'del' | 'ins'; text: string }

/** Больше — «было» и «стало» целиком: таблица LCS на десятки миллионов ячеек не нужна абзацу. */
const DIFF_CELLS = 4_000_000;

/**
 * «Было — стало» по словам (наибольшая общая подпоследовательность): слово с пробелом после него — одна единица,
 * сравниваются слова без пробелов. Соседние части одного вида склеены.
 */
export function wordDiff(before: string, after: string): DiffPart[] {
  const a = before.match(/\S+\s*/g) ?? [];
  const b = after.match(/\S+\s*/g) ?? [];
  const parts: DiffPart[] = [];
  const push = (kind: DiffPart['kind'], text: string) => {
    const last = parts.at(-1);
    if (last?.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  if (a.length * b.length > DIFF_CELLS) {
    if (before) push('del', before);
    if (after) push('ins', after);
    return parts;
  }
  const word = (token: string) => token.trimEnd();
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] = word(a[i]!) === word(b[j]!) ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    // При равенстве — сначала убранное: «было» читается перед «стало».
    if (i < a.length && j < b.length && word(a[i]!) === word(b[j]!)) { push('same', b[j]!); i++; j++; }
    else if (i < a.length && (j === b.length || table[(i + 1) * width + j]! >= table[i * width + j + 1]!)) push('del', a[i++]!);
    else push('ins', b[j++]!);
  }
  return joinIslands(parts);
}

/**
 * Одно-два общих слова между правками — тоже правка: иначе «было — стало» рвётся на клочки («and», «center to»), а
 * читать нужно мысль абзаца. Убранное и добавленное вокруг такого островка склеиваются: сначала «было», потом «стало».
 */
function joinIslands(parts: DiffPart[]): DiffPart[] {
  const out: DiffPart[] = [];
  let del = '';
  let ins = '';
  const flush = () => {
    if (del) out.push({ kind: 'del', text: del });
    if (ins) out.push({ kind: 'ins', text: ins });
    del = '';
    ins = '';
  };
  parts.forEach((part, index) => {
    const island = part.kind === 'same' && index > 0 && index < parts.length - 1 && part.text.trim().split(/\s+/).length <= 2;
    if (part.kind === 'same' && !island) { flush(); out.push(part); return; }
    if (part.kind !== 'ins') del += part.text;
    if (part.kind !== 'del') ins += part.text;
  });
  flush();
  return out;
}

/**
 * Эссе по часам устройства (#79): startedAt сервера с поправкой serverNow − время получения ответа, как у тренировки
 * (training/model.ts, deviceStartedAt) и пробника. Таймер 30 минут и минуты письма считает устройство, и спешащие или
 * отстающие часы иначе съели бы или добавили время. Приводится каждый ответ сервера с эссе в момент получения; без
 * serverNow (старый сервер или уже приведённое эссе) — как есть, поэтому повторное приведение ничего не меняет.
 */
export function essayOnDevice(essay: Essay, receivedAt: number): Essay {
  if (!essay.serverNow) return essay;
  const { serverNow, ...rest } = essay;
  return { ...rest, startedAt: new Date(Date.parse(essay.startedAt) - (Date.parse(serverNow) - receivedAt)).toISOString() };
}

/** Осталось секунд таймера 30 минут от начала эссе (часы устройства); не больше 30 минут и не меньше нуля. */
export function secondsLeft(startedAt: string, now: number): number {
  const total = TIMED_MINUTES * 60;
  return Math.min(total, Math.max(0, Math.ceil(total - (now - Date.parse(startedAt)) / 1000)));
}

/** Минуты письма для оценки (дольше 30 — пометка): от начала эссе, целые вверх, не больше суток. */
export const minutesSince = (startedAt: string, now: number) => Math.min(MAX_MINUTES, Math.max(0, Math.ceil((now - Date.parse(startedAt)) / 60_000)));

/**
 * Отметка сохранения — целые секунды, как сервер хранит и отдаёт: по часам устройства, но не раньше своей прошлой и
 * сохранения на сервере, каждой плюс секунда. Сервер оставляет самый поздний текст по отметке и запоздавшее молча
 * отбрасывает — с отстающими часами (последнее сохранение сделано устройством, которое спешит) набор иначе пропадал бы.
 */
export function nextSavedAt(now: number, server: string, previous: string | undefined): string {
  const second = 1000;
  const floor = Math.max(Date.parse(server) + second, previous === undefined ? 0 : Date.parse(previous) + second);
  return new Date(Math.max(Math.floor(now / second) * second, floor)).toISOString();
}
