// Поведение — как у калькулятора на экзамене GRE (решение Даши 17.11.2026: «всё как на реальном экзамене»).
// Источник — ETS, «GRE Guidelines to Using the On-screen Calculator»: на дисплее до 8 цифр, результат больше
// 99 999 999 — ошибка, результат меньше 0,0000001 — ноль, ошибку снимает только C, порядок действий
// арифметический, √ и ± действуют на число на дисплее, память — как у обычного калькулятора.
const DISPLAY_DIGITS = 8;
const LIMIT = 10n ** BigInt(DISPLAY_DIGITS);
const ROOT_DIGITS = 30;
const MAX_TOKENS = 256;
type Fraction = { n: bigint; d: bigint };
type Operator = '+' | '−' | '×' | '÷';
type Token = Fraction | Operator | '(' | ')';
export type CalculatorError = 'division_zero' | 'negative_root' | 'overflow' | 'parentheses' | 'incomplete';
export interface CalculatorState {
  tokens: Token[]; entry: string; value: Fraction | null; memory: Fraction;
  /** Точное значение того, что сейчас на дисплее: с ним работают √, ± и M+, когда своего операнда ещё нет. */
  shown: Fraction;
  display: string; expression: string; error: CalculatorError | null; evaluated: boolean;
  announcement: number;
}
class CalculationError extends Error {
  constructor(readonly code: CalculatorError) { super(code); }
}
const zero: Fraction = { n: 0n, d: 1n };
const abs = (n: bigint) => n < 0n ? -n : n;
const power = (n: number) => 10n ** BigInt(n);
function fraction(n: bigint, d = 1n): Fraction {
  if (!d) throw new CalculationError('division_zero');
  if (d < 0n) { n = -n; d = -d; }
  let a = abs(n), b = d;
  while (b) { const next = a % b; a = b; b = next; }
  return { n: n / a, d: d / a };
}
function decimal(input: string): Fraction {
  const [whole, part = ''] = input.replace('-', '').split('.');
  const value = fraction(BigInt(`${whole || '0'}${part}`), power(part.length));
  return input.startsWith('-') ? { ...value, n: -value.n } : value;
}
/** Дисплей на 8 цифр: целая часть и знаки после точки делят их между собой; округление — половина от нуля. */
function format(value: Fraction): string {
  const n = abs(value.n);
  // Меньше 10⁻⁷ по модулю — ноль, как у ETS (и без «-0»).
  if (n * power(DISPLAY_DIGITS - 1) < value.d) return '0';
  // Больше 99 999 999 — ERROR, как у ETS, ещё до округления: 99 999 999,4 тоже больше.
  if (n > (LIMIT - 1n) * value.d) throw new CalculationError('overflow');
  const whole = n / value.d;
  const decimals = Math.max(0, DISPLAY_DIGITS - (whole ? whole.toString().length : 1));
  const scaled = (n * power(decimals) * 2n + value.d) / (value.d * 2n);
  const digits = scaled.toString().padStart(decimals + 1, '0');
  const integer = digits.slice(0, digits.length - decimals);
  const tail = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return `${value.n < 0n ? '-' : ''}${integer}${tail ? `.${tail}` : ''}`;
}
function operation(a: Fraction, op: Operator, b: Fraction): Fraction {
  return op === '+' ? fraction(a.n * b.d + b.n * a.d, a.d * b.d)
    : op === '−' ? fraction(a.n * b.d - b.n * a.d, a.d * b.d)
    : op === '×' ? fraction(a.n * b.n, a.d * b.d) : fraction(a.n * b.d, a.d * b.n);
}
function isqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let root = 1n << BigInt(Math.ceil(n.toString(2).length / 2));
  for (;;) {
    const next = (root + n / root) / 2n;
    if (next >= root) return root;
    root = next;
  }
}
function sqrt(value: Fraction): Fraction {
  if (value.n < 0n) throw new CalculationError('negative_root');
  // Полные квадраты — точно: иначе (1 ÷ 9) √ × 3 − 1 оставляет хвост вместо нуля.
  const [n, d] = [isqrt(value.n), isqrt(value.d)];
  if (n * n === value.n && d * d === value.d) return fraction(n, d);
  // Остальное — 30 верных знаков, намного больше 8 на дисплее.
  return fraction(isqrt(value.n * value.d * power(ROOT_DIGITS * 2)), value.d * power(ROOT_DIGITS));
}
const isNumber = (token: Token | undefined): token is Fraction => typeof token === 'object';
const isOperator = (token: Token | undefined): token is Operator => token === '+' || token === '−' || token === '×' || token === '÷';
function evaluate(tokens: Token[]): Fraction {
  let cursor = 0;
  const atom = (): Fraction => {
    const token = tokens[cursor++];
    if (isNumber(token)) return token;
    if (token === '(') {
      const result = sum();
      if (tokens[cursor++] !== ')') throw new CalculationError('parentheses');
      return result;
    }
    throw new CalculationError(token === ')' ? 'parentheses' : 'incomplete');
  };
  const product = (): Fraction => {
    let result = atom();
    while (tokens[cursor] === '×' || tokens[cursor] === '÷') {
      const op = tokens[cursor++] as Operator;
      result = operation(result, op, atom());
    }
    return result;
  };
  const sum = (): Fraction => {
    let result = product();
    while (tokens[cursor] === '+' || tokens[cursor] === '−') {
      const op = tokens[cursor++] as Operator;
      result = operation(result, op, product());
    }
    return result;
  };
  const result = sum();
  if (cursor !== tokens.length) throw new CalculationError('parentheses');
  return result;
}
const expression = (tokens: Token[]) => tokens.map((token) => isNumber(token) ? format(token) : token).join(' ');
const current = (state: CalculatorState): Fraction | null => state.entry ? decimal(state.entry) : state.value;
function flush(state: CalculatorState): Token[] {
  const value = current(state);
  return value ? [...state.tokens, value] : [...state.tokens];
}
const digitCount = (entry: string) => entry.replace(/[-.]/g, '').length;
/** Число встаёт на дисплей (format проверяет лимит) и озвучивается. */
const showing = (state: CalculatorState, value: Fraction): CalculatorState =>
  ({ ...state, entry: '', value, shown: value, display: format(value), announcement: state.announcement + 1 });
export function initialCalculator(): CalculatorState {
  return { tokens: [], entry: '', value: null, memory: zero, shown: zero, display: '', expression: '', error: null, evaluated: false, announcement: 0 };
}
const cleared = (state: CalculatorState): CalculatorState => ({ ...initialCalculator(), memory: state.memory, announcement: state.announcement });
/** Копия состояния не содержит DOM, React и долговременного хранилища. */
export function pressCalculator(previous: CalculatorState, input: string): CalculatorState {
  const key = input === ',' ? '.' : input === '*' ? '×' : input === '/' ? '÷' : input === '-' ? '−' : input;
  if (key === 'C') return cleared(previous);
  // Ошибку снимает только C — как на экзамене.
  if (previous.error) return previous;
  let state = { ...previous, tokens: [...previous.tokens] };
  try {
    if (key === 'MC') return { ...state, memory: zero };
    if (/^[0-9.]$/.test(key)) {
      if (state.evaluated) state = cleared(state);
      if (!state.entry && !state.value && state.tokens.at(-1) === ')') state.tokens.push('×');
      let entry = state.entry || (key === '.' ? '0' : '');
      if (key === '.' && entry.includes('.')) return state;
      entry = (entry + key).replace(/^(-?)0+(?=\d)/, '$1');
      if (digitCount(entry) > DISPLAY_DIGITS) return state;
      return { ...state, entry, value: null, shown: decimal(entry), display: entry, expression: expression(state.tokens) };
    }
    if (key === 'CE') {
      if (state.evaluated) return cleared(state);
      if (!current(state) && state.tokens.at(-1) === ')') removeGroup(state);
      return { ...state, entry: '', value: null, shown: zero, display: '', expression: expression(state.tokens) };
    }
    if (key === 'MR') {
      if (state.evaluated) state = cleared(state);
      else if (state.tokens.at(-1) === ')') removeGroup(state);
      return { ...showing(state, state.memory), expression: expression(state.tokens) };
    }
    if (key === 'M+') {
      // В память — число с дисплея; ввод на этом заканчивается, следующая цифра начинает новое число.
      const value = current(state) ?? state.shown;
      const memory = operation(state.memory, '+', value);
      format(memory);
      return state.entry ? { ...state, entry: '', value, memory } : { ...state, memory };
    }
    if (key === '±' || key === '√') {
      if (key === '±' && state.entry) {
        // У нуля знака нет: «-0» не показывается и не уходит в ответ.
        if (!decimal(state.entry).n) return state;
        const entry = state.entry.startsWith('-') ? state.entry.slice(1) : `-${state.entry}`;
        return { ...state, entry, shown: decimal(entry), display: entry, announcement: state.announcement + 1 };
      }
      if (state.evaluated) state = { ...state, evaluated: false };
      let value = current(state);
      if (!value && state.tokens.at(-1) === ')') value = removeGroup(state);
      // После знака действия берётся число с дисплея: 9 + √ — это 9 + 3.
      value ??= state.shown;
      return { ...showing(state, key === '±' ? { ...value, n: -value.n } : sqrt(value)), expression: expression(state.tokens) };
    }
    if (key === '(') {
      const tokens = state.evaluated ? [] : flush(state);
      if (isNumber(tokens.at(-1)) || tokens.at(-1) === ')') tokens.push('×');
      tokens.push('(');
      state = { ...state, tokens, entry: '', value: null, evaluated: false, expression: expression(tokens) };
    } else if (key === ')') {
      const tokens = flush(state);
      if (tokens.filter((token) => token === '(').length <= tokens.filter((token) => token === ')').length) throw new CalculationError('parentheses');
      tokens.push(')');
      const group = evaluate(tokens.slice(lastGroupStart(tokens)));
      state = { ...state, tokens, entry: '', value: null, shown: group, display: format(group), expression: expression(tokens) };
    } else if (isOperator(key as Token)) {
      const tokens = state.evaluated ? [current(state) ?? zero] : flush(state);
      if (isOperator(tokens.at(-1))) tokens[tokens.length - 1] = key as Operator;
      else {
        // Знак в начале или после «(» действует на ноль: «− (2 + 3)» — это 0 − 5.
        if (!tokens.length || tokens.at(-1) === '(') tokens.push(zero);
        tokens.push(key as Operator);
      }
      state = { ...state, tokens, entry: '', value: null, evaluated: false, expression: expression(tokens) };
    } else if (key === '=') {
      if (state.evaluated || !state.tokens.length && !current(state)) return state;
      const tokens = flush(state);
      return { ...showing({ ...state, tokens: [] }, evaluate(tokens)), expression: `${expression(tokens)} =`, evaluated: true };
    } else return state;
    if (state.tokens.length > MAX_TOKENS) throw new CalculationError('overflow');
    return state;
  } catch (error) {
    if (!(error instanceof CalculationError)) throw error;
    return { ...previous, error: error.code, display: '', announcement: previous.announcement + 1 };
  }
}
function lastGroupStart(tokens: Token[]): number {
  let nesting = 0;
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (tokens[i] === ')') nesting++;
    else if (tokens[i] === '(' && --nesting === 0) return i;
  }
  throw new CalculationError('parentheses');
}
function removeGroup(state: CalculatorState): Fraction {
  const start = lastGroupStart(state.tokens);
  const value = evaluate(state.tokens.slice(start));
  state.tokens = state.tokens.slice(0, start);
  return value;
}
/** В ответ уходит ровно то, что на дисплее (Transfer Display у ETS); точка в конце ввода не нужна. */
export function calculatorAnswer(state: CalculatorState): string | undefined {
  if (state.error || !state.display) return;
  return state.display.replace(/\.$/, '');
}
