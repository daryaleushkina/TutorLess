// Формулы Quant (#23, решения Даши 05.12.2026: вид как на экзамене, на всех платформах). Запись — подмножество TeX
// внутри \( … \) в строковых полях задания и разбора. Разбор, строка без вёрстки и озвучка общие для сервера, веба,
// Android и Apple: их правила закреплены примерами api/conformance/math.json.

export type MathLeaf = { k: 'num' | 'id' | 'op' | 'text'; t: string };
export type MathBox = { k: 'row' | 'frac' | 'sqrt' | 'root' | 'sup' | 'sub' | 'subsup' | 'over' | 'abs'; c: MathNode[] };
export type MathNode = MathLeaf | MathBox;
export type Segment = { text: string } | { math: string };
export type SpeechLanguage = 'en' | 'ru';

export class MathError extends Error {}

const ASCII_OPS: Record<string, string> = {
  '+': '+', '-': '−', '=': '=', '<': '<', '>': '>', '(': '(', ')': ')', '[': '[', ']': ']', ',': ',', ';': ';', ':': ':',
  '!': '!', '/': '/', '.': '.', "'": '′', '%': '%',
};
const UNICODE_OPS = new Set(['−', '×', '÷', '·', '±', '≤', '≥', '≠', '≈', '°', '∠', '△', '∥', '⊥', '≅', '∼', '…', '′']);
const UNICODE_IDS = new Set(['π', 'θ', 'α', 'β']);
const COMMAND_OPS: Record<string, string> = {
  times: '×', div: '÷', cdot: '·', pm: '±', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈',
  angle: '∠', triangle: '△', parallel: '∥', perp: '⊥', cong: '≅', sim: '∼', degree: '°', circ: '°', ldots: '…',
  dots: '…', cdots: '…', '%': '%', '{': '{', '}': '}',
};
const COMMAND_IDS: Record<string, string> = { pi: 'π', theta: 'θ', alpha: 'α', beta: 'β' };
const SPACING = new Set([',', ';', ':', '!', 'quad', 'qquad']);
const IGNORED = new Set(['left', 'right']);
// Группы тысяч — «1,000», «2,500,000»: без ведущего нуля и ровно по три цифры. «(0,100)» и «(1, 250)» — пары чисел.
// Дробная часть — «3.25» или русская «0{,}25», как в TeX (решение Даши 07.12.2026); за «{,}» — цифры или период
// «0{,}\overline{3}». В дереве число хранит запись как есть: «2{,}125» не спутать с тысячами «2,125».
const NUMBER = /^(?:[1-9]\d{0,2}(?:,\d{3})+(?!\d)|\d+)(?:\.\d*|\{,\}(?:\d+|(?=\\overline(?![A-Za-z]))))?|^\.\d+/;
// Целое для смешанного числа — цифры или группы тысяч; «2{,}125» с дробной запятой сюда не подходит.
const INTEGER = /^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)$/;
// Пробелы — только ASCII: у разных платформ «\s» шире или уже, а сервер и клиенты должны принимать одно и то же.
const SPACE = new Set([' ', '\t', '\n', '\r']);
type Stop = '}' | ']' | '|' | 'rvert' | null;

class Parser {
  private pos = 0;
  constructor(private readonly src: string) {}

  parse(): MathNode {
    const items = this.row(null);
    if (this.pos < this.src.length) throw new MathError(`unexpected "${this.src[this.pos]}"`);
    if (!items.length) throw new MathError('empty formula');
    return { k: 'row', c: items };
  }

  // Команда целиком: «\rvertfoo» — не «\rvert» и «foo», а неизвестная команда.
  private commandIs(name: string) {
    return this.src.startsWith(`\\${name}`, this.pos) && !/[A-Za-z]/.test(this.src[this.pos + name.length + 1] ?? '');
  }

  private skipSpaces() { while (this.pos < this.src.length && SPACE.has(this.src[this.pos]!)) this.pos++; }

  // stop: '}' — конец группы, ']' — показателя корня, '|' — модуля из «|», 'rvert' — модуля из \lvert, null — записи.
  private row(stop: Stop): MathNode[] {
    const items: MathNode[] = [];
    for (;;) {
      this.skipSpaces();
      if (this.pos >= this.src.length) {
        if (stop) throw new MathError(`missing "${stop}"`);
        return items;
      }
      const ch = this.src[this.pos]!;
      if (stop === '}' && ch === '}') { this.pos++; return items; }
      if (stop === ']' && ch === ']') { this.pos++; return items; }
      if (stop === '|' && ch === '|') { this.pos++; return items; }
      if (this.commandIs('rvert')) {
        if (stop !== 'rvert') throw new MathError('"\\rvert" without "\\lvert"');
        this.pos += 6;
        return items;
      }
      if (ch === '}') throw new MathError('unexpected "}"');
      if (ch === '^' || ch === '_') { this.script(items, ch); continue; }
      if (ch === '{') {
        this.pos++;
        const inner = this.row('}');
        this.skipSpaces();
        // Группа перед ^ или _ — основание целиком, как в TeX; иначе она только группирует.
        if (this.src[this.pos] === '^' || this.src[this.pos] === '_') {
          if (!inner.length) throw new MathError('empty base');
          items.push({ k: 'row', c: inner });
        } else items.push(...inner);
        continue;
      }
      // «|» открывает модуль или закрывает модуль из «|»; \lvert только открывает, \rvert только закрывает — так
      // пишется вложенный модуль.
      const lvert = this.commandIs('lvert');
      if (ch === '|' || lvert) {
        this.pos += lvert ? 6 : 1;
        const inner = this.row(lvert ? 'rvert' : '|');
        if (!inner.length) throw new MathError('empty absolute value');
        items.push({ k: 'abs', c: [{ k: 'row', c: inner }] });
        continue;
      }
      items.push(...this.atom(false));
    }
  }

  // Один элемент записи; single — аргумент без скобок: одна цифра, буква или команда (\frac12, x^2).
  private atom(single: boolean): MathNode[] {
    const ch = this.src[this.pos]!;
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(this.src[this.pos + 1] ?? ''))) {
      if (single) { this.pos++; return [{ k: 'num', t: ch }]; }
      const match = NUMBER.exec(this.src.slice(this.pos))![0];
      this.pos += match.length;
      return [{ k: 'num', t: match }];
    }
    if (/[A-Za-z]/.test(ch)) { this.pos++; return [{ k: 'id', t: ch }]; }
    if (ch === '\\') return this.command(single);
    if (Object.hasOwn(ASCII_OPS, ch)) { this.pos++; return [{ k: 'op', t: ASCII_OPS[ch]! }]; }
    if (UNICODE_OPS.has(ch)) { this.pos++; return [{ k: 'op', t: ch }]; }
    if (UNICODE_IDS.has(ch)) { this.pos++; return [{ k: 'id', t: ch }]; }
    throw new MathError(`unsupported character "${ch}"`);
  }

  private command(single: boolean): MathNode[] {
    const start = this.pos + 1;
    let end = start;
    while (end < this.src.length && /[A-Za-z]/.test(this.src[end]!)) end++;
    if (end === start) end = start + 1;
    const name = this.src.slice(start, end);
    this.pos = end;
    if (name === 'frac' || name === 'dfrac' || name === 'tfrac') return [{ k: 'frac', c: [this.arg(), this.arg()] }];
    if (name === 'sqrt') {
      this.skipSpaces();
      if (this.src[this.pos] === '[') {
        this.pos++;
        const index = this.row(']');
        if (!index.length) throw new MathError('empty root index');
        return [{ k: 'root', c: [{ k: 'row', c: index }, this.arg()] }];
      }
      return [{ k: 'sqrt', c: [this.arg()] }];
    }
    if (name === 'overline') return [{ k: 'over', c: [this.arg()] }];
    if (name === 'text' || name === 'mathrm') return [{ k: 'text', t: this.rawGroup() }];
    if (single && (SPACING.has(name) || IGNORED.has(name))) throw new MathError(`"\\${name}" is not an argument`);
    if (SPACING.has(name)) return [];
    if (IGNORED.has(name)) return [];
    // Только свои ключи: «in» нашёл бы унаследованные constructor и toString.
    if (Object.hasOwn(COMMAND_OPS, name)) return [{ k: 'op', t: COMMAND_OPS[name]! }];
    if (Object.hasOwn(COMMAND_IDS, name)) return [{ k: 'id', t: COMMAND_IDS[name]! }];
    throw new MathError(`unknown command "\\${name}"`);
  }

  private rawGroup(): string {
    this.skipSpaces();
    if (this.src[this.pos] !== '{') throw new MathError('"\\text" needs {…}');
    const close = this.src.indexOf('}', this.pos + 1);
    if (close < 0) throw new MathError('missing "}"');
    const value = this.src.slice(this.pos + 1, close);
    if (!value.trim()) throw new MathError('empty text');
    this.pos = close + 1;
    return value;
  }

  private arg(): MathNode {
    this.skipSpaces();
    if (this.pos >= this.src.length) throw new MathError('missing argument');
    if (this.src[this.pos] === '{') {
      this.pos++;
      const inner = this.row('}');
      if (!inner.length) throw new MathError('empty argument');
      return { k: 'row', c: inner };
    }
    const ch = this.src[this.pos]!;
    if (ch === '}' || ch === '^' || ch === '_' || ch === ']') throw new MathError('missing argument');
    const items = this.atom(true);
    if (items.length !== 1) throw new MathError('missing argument');
    return { k: 'row', c: items };
  }

  private script(items: MathNode[], mark: '^' | '_') {
    this.pos++;
    const base = items.pop();
    if (!base) throw new MathError(`"${mark}" without a base`);
    const value = this.arg();
    // x^\circ — градусы, а не степень.
    if (mark === '^' && value.k === 'row' && value.c.length === 1 && value.c[0]!.k === 'op' && (value.c[0] as MathLeaf).t === '°') {
      items.push(base, value.c[0]!);
      return;
    }
    if (base.k === 'sup' && mark === '_') { items.push({ k: 'subsup', c: [base.c[0]!, value, base.c[1]!] }); return; }
    if (base.k === 'sub' && mark === '^') { items.push({ k: 'subsup', c: [base.c[0]!, base.c[1]!, value] }); return; }
    if (base.k === 'sup' || base.k === 'sub' || base.k === 'subsup') throw new MathError(`double "${mark}"`);
    items.push({ k: mark === '^' ? 'sup' : 'sub', c: [base, value] });
  }
}

/** Число на экране, в строке и в озвучке: дробная запятая «0{,}25» показывается как «0,25». */
export function numberText(t: string): string { return t.replace('{,}', ','); }

export function parseMath(source: string): MathNode { return new Parser(source).parse(); }

/** Текст поля на куски: обычный текст и формулы \( … \). Битая формула или разметка — MathError. */
export function segments(text: string): Segment[] {
  const out: Segment[] = [];
  let pos = 0;
  for (;;) {
    const open = text.indexOf('\\(', pos);
    const stray = text.indexOf('\\)', pos);
    if (stray >= 0 && (open < 0 || stray < open)) throw new MathError('"\\)" without "\\("');
    if (open < 0) { if (pos < text.length) out.push({ text: text.slice(pos) }); return out; }
    if (open > pos) out.push({ text: text.slice(pos, open) });
    const close = text.indexOf('\\)', open + 2);
    if (close < 0) throw new MathError('"\\(" without "\\)"');
    const source = text.slice(open + 2, close);
    if (source.includes('\\(')) throw new MathError('nested formula');
    parseMath(source);
    out.push({ math: source });
    pos = close + 2;
  }
}

export function hasMath(text: string): boolean { return text.includes('\\('); }

// ---------- строка без вёрстки: вердикт, подписи, запасной вид ----------

const BINARY = new Set(['+', '−', '×', '÷', '·', '±', '=', '≠', '<', '>', '≤', '≥', '≈', '≅', '∼', '∥', '⊥']);
const POSTFIX = new Set([')', ']', '}', '!', '%', '°', '′']);
const SUPERSCRIPT: Record<string, string> = Object.fromEntries([...'0123456789+−=()ni'].map((c, i) => [c, '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ'[i]!]));
const SUBSCRIPT: Record<string, string> = Object.fromEntries([...'0123456789+−=()nikmx'].map((c, i) => [c, [...'₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₙᵢₖₘₓ'][i]!]));
const UNWRAPPED = new Set(['num', 'id', 'abs', 'over', 'sqrt', 'root']);

// Смешанное число — целое и числовая дробь рядом («3\frac{1}{2}» = 3½); число перед другой дробью — множитель.
function isMixed(items: MathNode[], index: number): boolean {
  const prev = items[index - 1], item = items[index]!;
  const integer = (node: MathNode) => node.k === 'row' && node.c.length === 1 && node.c[0]!.k === 'num' && INTEGER.test((node.c[0] as MathLeaf).t);
  return item.k === 'frac' && prev?.k === 'num' && INTEGER.test(prev.t) && integer(item.c[0]!) && integer(item.c[1]!);
}
// Знак умножения в строке и «times» в озвучке — где соседи иначе слились бы: 2·(x + 1)/3, 1/2·3/4, x·1/2, x^k·y,
// √2·3, 2·³√8 (показатель корня иначе читается степенью). «2√8» остаётся как есть.
// Дробь в строке «a/b» связывается слабее соседних «!», «%», «°», «′» и «/»: без скобок «6/3!» и «a/b/c» значили бы
// другое. Озвучка ставит те же скобки.
// Корень так же: «√9!» и «√b/c» читаются как корень из всего.
const TIGHT = new Set(['!', '%', '°', '′', '/']);
function fractionNeedsParens(items: MathNode[], index: number): boolean {
  const prev = items[index - 1], next = items[index + 1], item = items[index]!;
  if (item.k !== 'frac' && item.k !== 'sqrt' && item.k !== 'root') return false;
  return (next?.k === 'op' && TIGHT.has(next.t)) || (item.k === 'frac' && prev?.k === 'op' && prev.t === '/');
}

// Озвучка не видит Unicode-индексов: после степени или индекса, кроме «в квадрате» и «в кубе», следующий множитель
// отделяется «умножить на» — «x в степени n умножить на y».
function speechNeedsTimes(items: MathNode[], index: number): boolean {
  if (needsTimes(items, index)) return true;
  const prev = items[index - 1], item = items[index]!;
  if (prev?.k === 'abs' && !startsWithOp(item)) return true;
  if (!prev || startsWithOp(item) || (prev.k !== 'sup' && prev.k !== 'sub' && prev.k !== 'subsup')) return false;
  const last = prev.c[prev.c.length - 1]!;
  const value = last.k === 'row' && last.c.length === 1 && last.c[0]!.k === 'num' ? (last.c[0] as MathLeaf).t : undefined;
  return prev.k === 'sub' || (value !== '2' && value !== '3');
}

// Скобка со степенью «)²» — всё ещё скобка: перед ней знак не нужен.
function startsWithOp(node: MathNode): boolean {
  if (node.k === 'op') return true;
  if (node.k === 'row') return node.c.length > 0 && startsWithOp(node.c[0]!);
  return (node.k === 'sup' || node.k === 'sub' || node.k === 'subsup') && startsWithOp(node.c[0]!);
}

function needsTimes(items: MathNode[], index: number): boolean {
  const prev = items[index - 1], item = items[index]!;
  if (!prev || prev.k === 'op' || startsWithOp(item) || isMixed(items, index)) return false;
  if (item.k === 'frac' || prev.k === 'frac' || prev.k === 'sqrt' || prev.k === 'root' || item.k === 'root') return true;
  return (prev.k === 'sup' || prev.k === 'sub' || prev.k === 'subsup') && /[\^_]/.test(plainOf(prev));
}

function isUnary(items: MathNode[], index: number): boolean {
  const prev = items[index - 1];
  return !prev || (prev.k === 'op' && !POSTFIX.has(prev.t));
}

function mapped(value: string, table: Record<string, string>): string | undefined {
  const chars = [...value.replace(/\s/g, '')];
  return chars.every((c) => Object.hasOwn(table, c)) ? chars.map((c) => table[c]).join('') : undefined;
}

function group(node: MathNode): string {
  const items = node.k === 'row' ? node.c : [node];
  const text = plainOf(node);
  return items.length === 1 && UNWRAPPED.has(items[0]!.k) ? text : `(${text})`;
}

function script(arg: MathNode, table: Record<string, string>, mark: string): string {
  const text = plainOf(arg);
  const unicode = mapped(text, table);
  if (unicode) return unicode;
  const items = arg.k === 'row' ? arg.c : [arg];
  return items.length === 1 && (items[0]!.k === 'num' || items[0]!.k === 'id') ? `${mark}${text}` : `${mark}(${text})`;
}

// Основание степени или индекса — в скобках, если это не одно число, переменная, скобка, модуль или черта:
// иначе «x + 1²», «3/2²» и «√2²» читались бы с другим значением.
const BARE_BASE = new Set(['num', 'id', 'op', 'abs', 'over', 'text']);
function wrapsBase(node: MathNode): boolean {
  if (node.k === 'row') return node.c.length !== 1 || wrapsBase(node.c[0]!);
  return !BARE_BASE.has(node.k);
}
function base(node: MathNode): string {
  return wrapsBase(node) ? `(${plainOf(node)})` : plainOf(node);
}

function plainOf(node: MathNode): string {
  switch (node.k) {
    case 'num': return numberText(node.t);
    case 'id': case 'op': case 'text': return node.t;
    case 'row': {
      let out = '';
      node.c.forEach((item, index) => {
        if (item.k === 'op' && BINARY.has(item.t) && !((item.t === '+' || item.t === '−') && isUnary(node.c, index))) out += ` ${item.t} `;
        else if (item.k === 'op' && item.t === ',') out += ', ';
        else {
          // Знак умножения и скобки дроби — независимо: x·(6/3)!.
          const text = fractionNeedsParens(node.c, index) ? `(${plainOf(item)})` : plainOf(item);
          out += isMixed(node.c, index) ? ` ${text}` : needsTimes(node.c, index) ? `·${text}` : text;
        }
      });
      return out.replace(/ {2,}/g, ' ').trim();
    }
    case 'frac': return `${group(node.c[0]!)}/${group(node.c[1]!)}`;
    case 'sqrt': return `√${group(node.c[0]!)}`;
    // Показатель без надстрочного знака — «√[k]x», как в TeX: «(k)√x» читалось бы как произведение.
    case 'root': {
      const index = mapped(plainOf(node.c[0]!), SUPERSCRIPT);
      return index ? `${index}√${group(node.c[1]!)}` : `√[${plainOf(node.c[0]!)}]${group(node.c[1]!)}`;
    }
    case 'sup': return base(node.c[0]!) + script(node.c[1]!, SUPERSCRIPT, '^');
    case 'sub': return base(node.c[0]!) + script(node.c[1]!, SUBSCRIPT, '_');
    case 'subsup': return base(node.c[0]!) + script(node.c[1]!, SUBSCRIPT, '_') + script(node.c[2]!, SUPERSCRIPT, '^');
    case 'over': return [...plainOf(node.c[0]!).replace(/\s/g, '')].map((c) => `${c}̅`).join('');
    case 'abs': return `|${plainOf(node.c[0]!)}|`;
  }
}

export function mathPlain(source: string): string { return plainOf(parseMath(source)); }
/** Строка без вёрстки по готовому дереву: экран разбирает формулу один раз. */
export function treePlain(tree: MathNode): string { return plainOf(tree); }

/** Текст поля, где формулы записаны строкой: для вердикта, подписей и подсказок. Битая разметка — как есть. */
export function plainText(text: string): string {
  try { return segments(text).map((s) => 'math' in s ? mathPlain(s.math) : s.text).join(''); } catch { return text; }
}

// ---------- озвучка ----------

type Token = { t: string; kind: 'id' | 'word' | 'open' | 'close' | 'comma' | 'glue' };
const WORDS: Record<SpeechLanguage, Record<string, string>> = {
  en: {
    '+': 'plus', '−': 'minus', '×': 'times', '÷': 'divided by', '·': 'times', '±': 'plus or minus', '=': 'equals',
    '≠': 'is not equal to', '<': 'is less than', '>': 'is greater than', '≤': 'is less than or equal to',
    '≥': 'is greater than or equal to', '≈': 'is approximately', '∠': 'angle', '△': 'triangle', '∥': 'is parallel to',
    '⊥': 'is perpendicular to', '≅': 'is congruent to', '∼': 'is similar to', '%': 'percent', '°': 'degrees',
    '!': 'factorial', '…': 'and so on', '′': 'prime', '/': 'over', π: 'pi', θ: 'theta', α: 'alpha', β: 'beta',
    over: 'over', fraction: 'fraction', numerator: 'numerator', denominator: 'denominator', endFraction: 'end fraction',
    sqrt: 'square root of', cbrt: 'cube root of', root: 'root of degree', rootOf: 'of', endRoot: 'end root',
    squared: 'squared', cubed: 'cubed', power: 'to the power of', endPower: 'end power', sub: 'sub', endSub: 'end sub',
    repeating: 'repeating', segment: 'segment', abs: 'absolute value of', endAbs: 'end absolute value', and: 'and',
    wholeAnd: 'point', wholeOneAnd: 'point', periodAfter: 'with',
  },
  ru: {
    '+': 'плюс', '−': 'минус', '×': 'умножить на', '÷': 'разделить на', '·': 'умножить на', '±': 'плюс-минус', '=': 'равно',
    '≠': 'не равно', '<': 'меньше', '>': 'больше', '≤': 'меньше или равно', '≥': 'больше или равно', '≈': 'примерно равно',
    '∠': 'угол', '△': 'треугольник', '∥': 'параллельна', '⊥': 'перпендикулярна', '≅': 'равен', '∼': 'подобен',
    '%': 'процентов', '°': 'градусов', '!': 'факториал', '…': 'и так далее', '′': 'штрих', '/': 'делить на', π: 'пи',
    θ: 'тета', α: 'альфа', β: 'бета', over: 'делить на', fraction: 'дробь', numerator: 'числитель',
    denominator: 'знаменатель', endFraction: 'конец дроби', sqrt: 'корень из', cbrt: 'кубический корень из',
    root: 'корень степени', rootOf: 'из', endRoot: 'конец корня', squared: 'в квадрате', cubed: 'в кубе',
    power: 'в степени', endPower: 'конец степени', sub: 'с индексом', endSub: 'конец индекса', repeating: 'в периоде',
    segment: 'отрезок', abs: 'модуль', endAbs: 'конец модуля', and: 'и', wholeAnd: 'целых и', wholeOneAnd: 'целая и',
    periodAfter: 'и',
  },
};

function isSimple(node: MathNode): boolean {
  const items = node.k === 'row' ? node.c : [node];
  return items.length === 1 && (items[0]!.k === 'num' || items[0]!.k === 'id');
}

function speechOf(node: MathNode, w: Record<string, string>): Token[] {
  const word = (key: string): Token => ({ t: w[key]!, kind: 'word' });
  const comma: Token = { t: ',', kind: 'comma' };
  const closing = (key: string): Token[] => [comma, word(key), comma];
  switch (node.k) {
    case 'num': return [{ t: numberText(node.t), kind: 'word' }];
    case 'id': return [{ t: Object.hasOwn(w, node.t) ? w[node.t]! : node.t, kind: 'id' }];
    case 'text': return node.t.trim() ? [{ t: node.t.trim(), kind: 'word' }] : [];
    case 'op':
      if ('([{'.includes(node.t)) return [{ t: node.t, kind: 'open' }];
      if (')]}'.includes(node.t)) return [{ t: node.t, kind: 'close' }];
      if (node.t === ',' || node.t === ';') return [{ t: node.t, kind: 'comma' }];
      if (node.t === ':' || node.t === '.') return [{ t: node.t, kind: 'glue' }];
      return [{ t: Object.hasOwn(w, node.t) ? w[node.t]! : node.t, kind: 'word' }];
    case 'row': return node.c.flatMap((item, index) => {
      // Простой модуль, после которого формула продолжается, тоже закрывается вслух: иначе «модуль x y» — это и |x|·y,
      // и |xy|.
      const next = node.c[index + 1];
      const spoken = item.k === 'num' && next !== undefined && isPeriod(next) ? periodPrefix(item.t, w)
        : item.k === 'abs' && isSimple(item.c[0]!) && index < node.c.length - 1 ? [...speechOf(item, w), ...closing('endAbs')] : speechOf(item, w);
      const own = fractionNeedsParens(node.c, index) ? [{ t: '(', kind: 'open' } as Token, ...spoken, { t: ')', kind: 'close' } as Token] : spoken;
      return isMixed(node.c, index) ? [word('and'), ...own] : speechNeedsTimes(node.c, index) ? [{ t: w['·']!, kind: 'word' } as Token, ...own] : own;
    });
    case 'frac': {
      const [a, b] = [node.c[0]!, node.c[1]!];
      if (isSimple(a) && isSimple(b)) return [...speechOf(a, w), word('over'), ...speechOf(b, w)];
      return [word('fraction'), comma, word('numerator'), ...speechOf(a, w), comma, word('denominator'), ...speechOf(b, w), ...closing('endFraction')];
    }
    case 'sqrt': return [word('sqrt'), ...speechOf(node.c[0]!, w), ...(isSimple(node.c[0]!) ? [] : closing('endRoot'))];
    case 'root': {
      const [index, body] = [node.c[0]!, node.c[1]!];
      const cube = index.k === 'row' && index.c.length === 1 && index.c[0]!.k === 'num' && (index.c[0] as MathLeaf).t === '3';
      const head = cube ? [word('cbrt')] : [word('root'), ...speechOf(index, w), word('rootOf')];
      return [...head, ...speechOf(body, w), ...(isSimple(body) ? [] : closing('endRoot'))];
    }
    case 'sup': return [...speechBase(node.c[0]!, w), ...power(node.c[1]!, w)];
    case 'sub': return [...speechBase(node.c[0]!, w), ...index(node.c[1]!, w)];
    case 'subsup': return [...speechBase(node.c[0]!, w), ...index(node.c[1]!, w), ...power(node.c[2]!, w)];
    case 'over': return isPeriod(node) ? [...speechOf(node.c[0]!, w), word('repeating')] : [word('segment'), ...speechOf(node.c[0]!, w)];
    case 'abs': return [word('abs'), ...speechOf(node.c[0]!, w), ...(isSimple(node.c[0]!) ? [] : closing('endAbs'))];
  }
}

/** Черта над цифрами — период десятичной дроби; над буквами — отрезок. */
function isPeriod(node: MathNode): boolean {
  if (node.k !== 'over') return false;
  const items = node.c[0]!.k === 'row' ? node.c[0]!.c : [node.c[0]!];
  return items.every((item) => item.k === 'num');
}

// Число перед периодом звучит с ним одним числом, как читают в школе: «0 целых и 3 в периоде», «0,1 и 6 в
// периоде». Без связки чтение экрана делало паузу на знаке («0, 3 в периоде»), будто это два числа (#58, решение
// Даши 07.12.2026).
function periodPrefix(t: string, w: Record<string, string>): Token[] {
  const whole = t.endsWith('{,}') ? t.slice(0, -3) : t.endsWith('.') ? t.slice(0, -1) : undefined;
  if (whole === undefined) return [{ t: numberText(t), kind: 'word' }, { t: w.periodAfter!, kind: 'word' }];
  // «1 целая», «21 целая», но «11 целых»: согласование с числом, как читают вслух.
  return [{ t: whole, kind: 'word' }, { t: (/(^|[^1])1$/.test(whole) ? w.wholeOneAnd : w.wholeAnd)!, kind: 'word' }];
}

function speechBase(node: MathNode, w: Record<string, string>): Token[] {
  const tokens = speechOf(node, w);
  return wrapsBase(node) ? [{ t: '(', kind: 'open' }, ...tokens, { t: ')', kind: 'close' }] : tokens;
}

function power(arg: MathNode, w: Record<string, string>): Token[] {
  const single = arg.k === 'row' && arg.c.length === 1 && arg.c[0]!.k === 'num' ? (arg.c[0] as MathLeaf).t : undefined;
  if (single === '2') return [{ t: w.squared!, kind: 'word' }];
  if (single === '3') return [{ t: w.cubed!, kind: 'word' }];
  const tail: Token[] = isSimple(arg) ? [] : [{ t: ',', kind: 'comma' }, { t: w.endPower!, kind: 'word' }, { t: ',', kind: 'comma' }];
  return [{ t: w.power!, kind: 'word' }, ...speechOf(arg, w), ...tail];
}

function index(arg: MathNode, w: Record<string, string>): Token[] {
  const tail: Token[] = isSimple(arg) ? [] : [{ t: ',', kind: 'comma' }, { t: w.endSub!, kind: 'word' }, { t: ',', kind: 'comma' }];
  return [{ t: w.sub!, kind: 'word' }, ...speechOf(arg, w), ...tail];
}

function joinSpeech(tokens: Token[]): string {
  // Запятая перед другой запятой, закрывающей скобкой или в конце лишняя: «…, end fraction» в конце формулы.
  const kept = tokens.filter((token, i) => token.kind !== 'comma' || (i > 0 && tokens[i + 1] !== undefined && tokens[i + 1]!.kind !== 'comma' && tokens[i + 1]!.kind !== 'close'));
  let out = '';
  kept.forEach((token, i) => {
    const prev = kept[i - 1];
    const tight = !prev || prev.kind === 'open' || prev.kind === 'glue' || token.kind === 'close' || token.kind === 'comma' || token.kind === 'glue'
      || (token.kind === 'open' && (prev.kind === 'id' || prev.t === WORDS.en['′'] || prev.t === WORDS.ru['′']));
    out += (tight ? '' : ' ') + token.t;
  });
  return out;
}

export function mathSpeech(source: string, language: SpeechLanguage): string { return treeSpeech(parseMath(source), language); }
/** Озвучка по готовому дереву. */
export function treeSpeech(tree: MathNode, language: SpeechLanguage): string { return joinSpeech(speechOf(tree, WORDS[language])); }
