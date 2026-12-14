// Грамматика значений атрибутов схемы — перенос server/internal/theory/svgcheck/values.go, общие случаи —
// api/conformance/svg.json. Значения разбираются по токенам, как их читает сервер, а не проверяются набором символов:
// иначе клиент рисовал бы то, что импорт не пропускает («1e3», «0-1», «M0-1»), и платформы читали бы запись по-разному.
// Число — необязательный минус, цифры и дробь после точки, без экспоненты, по модулю не больше MAX_COORD и не длиннее
// MAX_NUMBER_LENGTH знаков. Между числами — пробелы и не больше одной запятой.

const MAX_COORD = 10000;
const MAX_NUMBER_LENGTH = 16;
const MAX_VIEW_BOX = 640;

/** Сколько чисел у команды пути (заглавная — абсолютные координаты, строчная — относительные). */
const PATH_ARGS: Readonly<Record<string, number>> = { M: 2, L: 2, T: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, A: 7, Z: 0 };

const isWsp = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const isDigit = (c: string) => c >= '0' && c <= '9';

/** Разбор значения слева направо; методы двигают позицию, как scanner на сервере. */
class Scanner {
  i = 0;
  constructor(readonly s: string) {}
  done() { return this.i >= this.s.length; }
  peek() { return this.s[this.i] ?? ''; }
  wsp() { while (!this.done() && isWsp(this.peek())) this.i++; }
  /** Разделитель между числами: пробелы, не больше одной запятой, пробелы; false — разделителя нет. */
  sep() {
    const start = this.i;
    this.wsp();
    if (this.peek() === ',') { this.i++; this.wsp(); }
    return this.i > start;
  }
  startsNumber() { const c = this.peek(); return isDigit(c) || c === '-' || c === '.'; }
  digits() { const start = this.i; while (!this.done() && isDigit(this.peek())) this.i++; return this.i - start; }
  /** Одно число; null — записи числа здесь нет или она вне пределов. */
  number(): number | null {
    const start = this.i;
    if (this.peek() === '-') this.i++;
    const whole = this.digits();
    let fraction = -1;
    if (this.peek() === '.') { this.i++; fraction = this.digits(); }
    if ((whole === 0 && fraction <= 0) || fraction === 0) return null;
    const text = this.s.slice(start, this.i);
    if (text.length > MAX_NUMBER_LENGTH) return null;
    const value = Number(text);
    return Math.abs(value) > MAX_COORD ? null : value;
  }
  /** Одно или несколько чисел через разделитель; останавливается перед тем, что числом не начинается. */
  numbers(): number[] | null {
    const out: number[] = [];
    for (;;) {
      const value = this.number();
      if (value === null) return null;
      out.push(value);
      const mark = this.i;
      if (!this.sep() || !this.startsNumber()) { this.i = mark; return out; }
    }
  }
  /** После значения остались только пробелы. */
  end() { this.wsp(); return this.done(); }
}

/** Значение целиком — одно число, без пробелов вокруг: координата, сдвиг подписи. */
export function svgNumber(value: string): boolean {
  const p = new Scanner(value);
  return p.number() !== null && p.done();
}

/** Размер: число без минуса (и без «-0»). */
export const svgSize = (value: string) => svgNumber(value) && !value.startsWith('-');

/** Пары координат «x,y x,y …», не меньше двух точек. */
export function svgPoints(value: string): boolean {
  const p = new Scanner(value);
  p.wsp();
  const list = p.numbers();
  return list !== null && p.end() && list.length >= 4 && list.length % 2 === 0;
}

/**
 * Данные пути: первой идёт M или m, у каждой команды — группы из своего числа аргументов (повтор группы без новой
 * буквы — та же команда), у дуги A флаги — 0 или 1 и отделены от соседей, у Z аргументов нет.
 */
export function svgPath(value: string): boolean {
  const p = new Scanner(value);
  p.wsp();
  if (p.done()) return false;
  for (let first = true; !p.done(); first = false) {
    const letter = p.peek();
    const command = letter.toUpperCase();
    const argc = /^[A-Za-z]$/.test(letter) && Object.hasOwn(PATH_ARGS, command) ? PATH_ARGS[command]! : undefined;
    if (argc === undefined || (first && command !== 'M')) return false;
    p.i++;
    p.wsp();
    if (argc === 0) continue;
    for (;;) {
      if (!pathGroup(p, command, argc)) return false;
      const mark = p.i;
      if (!p.sep() || !p.startsNumber()) { p.i = mark; p.wsp(); break; }
    }
  }
  return true;
}

function pathGroup(p: Scanner, command: string, argc: number): boolean {
  for (let k = 0; k < argc; k++) {
    if (k > 0 && !p.sep()) return false;
    if (command === 'A' && (k === 3 || k === 4)) {
      if (p.peek() !== '0' && p.peek() !== '1') return false;
      p.i++;
      continue;
    }
    if (p.number() === null) return false;
  }
  return true;
}

/** Цепочка сдвигов translate(x[ y]) и поворотов rotate(a[ cx cy]) через пробел или одну запятую. */
export function svgTransform(value: string): boolean {
  const p = new Scanner(value);
  p.wsp();
  if (p.done()) return false;
  for (;;) {
    const name = p.s.startsWith('translate', p.i) ? 'translate' : p.s.startsWith('rotate', p.i) ? 'rotate' : undefined;
    if (!name) return false;
    p.i += name.length;
    p.wsp();
    if (p.peek() !== '(') return false;
    p.i++;
    p.wsp();
    const args = p.numbers();
    if (args === null) return false;
    p.wsp();
    if (p.peek() !== ')') return false;
    p.i++;
    if (name === 'translate' ? args.length > 2 : args.length !== 1 && args.length !== 3) return false;
    p.wsp();
    if (p.done()) return true;
    if (p.peek() === ',') {
      p.i++;
      p.wsp();
      if (p.done()) return false;
    }
  }
}

/** viewBox «0 0 W H» через одиночные пробелы, 0 < W, H ≤ 640; null — запись не такая. */
export function svgViewBox(value: string): { width: number; height: number } | null {
  const parts = value.split(' ');
  if (parts.length !== 4 || parts[0] !== '0' || parts[1] !== '0') return null;
  const [width, height] = parts.slice(2).map((side) => svgNumber(side) ? Number(side) : NaN) as [number, number];
  return width > 0 && width <= MAX_VIEW_BOX && height > 0 && height <= MAX_VIEW_BOX ? { width, height } : null;
}
