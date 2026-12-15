import { schemas, type DataFigure } from '@greprep/api-client';

// Десятичные целые дают шаги 1/2/5 без накопления ошибки float. Пределы оси
// нормализуются до вычитания: даже диапазон ±Number.MAX_VALUE остаётся конечным.
const SCALE_INTERVALS = 4;
const NICE_STEPS = [1n, 2n, 5n, 10n];
function decimal(value: number) {
  const [mantissa, power = '0'] = String(value).split('e');
  const [whole, fraction = ''] = mantissa!.split('.');
  return { coefficient: BigInt(whole! + fraction), exponent: Number(power) - fraction.length };
}
export function figureScale(series: DataFigure['series']) {
  const values = series.flatMap((s) => s.values);
  const decimals = values.map(decimal);
  const exponent = Math.min(...decimals.map((v) => v.exponent), 0) - 1;
  const integer = (v: ReturnType<typeof decimal>) => v.coefficient * 10n ** BigInt(v.exponent - exponent);
  const integers = decimals.map(integer);
  const low = integers.reduce((a, b) => a < b ? a : b, 0n);
  const high = integers.reduce((a, b) => a > b ? a : b, 0n) || (low === 0n ? 10n ** BigInt(-exponent) : 0n);
  const range = high - low;
  const decade = 10n ** BigInt(Math.max(0, (range / BigInt(SCALE_INTERVALS)).toString().length - 1));
  let step = NICE_STEPS.find((candidate) => candidate * decade * BigInt(SCALE_INTERVALS) >= range)! * decade;
  // Деления меньше минимального представимого числа слиплись бы в одинаковые нули.
  if (exponent < -324) step = step > 5n * 10n ** BigInt(-324 - exponent) ? step : 5n * 10n ** BigInt(-324 - exponent);
  const bottom = low < 0n ? -((-low + step - 1n) / step) * step : 0n;
  const top = (high + step - 1n) / step * step;
  const normalExponent = Math.max(bottom.toString().replace('-', '').length, top.toString().length) - 1 + exponent;
  const normalized = (v: bigint) => Number(`${v}e${exponent - normalExponent}`);
  const lower = normalized(bottom), upper = normalized(top);
  const ratio = (value: number) => (upper - normalized(integer(decimal(value)))) / (upper - lower);
  const ticks: { value: number; ratio: number }[] = [];
  for (let tick = bottom; tick <= top; tick += step) {
    const value = Number(`${tick}e${exponent}`);
    // Край оси может лежать за пределом Number, но не превращается в подпись Infinity.
    if (Number.isFinite(value)) ticks.push({ value, ratio: ratio(value) });
  }
  return { ratio, ticks };
}

export function figureValue(value: number) { return String(value).replace(/^-/, '−'); }

// Модуль грузят все экраны тренировки, а Intl.Segmenter есть не везде (Firefox до 125): без него — кодовые точки.
let segmenter: Intl.Segmenter | null | undefined;
const graphemes = (text: string) => {
  if (segmenter === undefined) segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;
  return segmenter ? Array.from(segmenter.segment(text), (part) => part.segment) : Array.from(text);
};

/** Консервативная ширина в долях обычной буквы: широкие глифы не налезают на соседнюю категорию. */
export function figureLabelUnits(label: string): number {
  return graphemes(label).reduce((sum, character) => sum + (/[WM]|[^\u0000-\u024f]/u.test(character) ? 2 : /[A-Zmw]/.test(character) ? 1.5 : 1), 0);
}

/** Переносит и слова, и неразрывные длинные метки, сохраняя весь текст. */
export function figureLabel(label: string, limit = 18): string[] {
  const lines: string[] = [];
  let line = '';
  const append = (part: string) => {
    if (line && figureLabelUnits(line + ' ' + part) > limit) { lines.push(line); line = ''; }
    line += (line ? ' ' : '') + part;
  };
  for (const word of label.trim().split(/[ \t\r\n\f\v]+/)) {
    if (/[\u00a0\u202f]/u.test(word)) { append(word); continue; }
    let part = '';
    for (const character of graphemes(word)) {
      if (part && figureLabelUnits(part + character) > limit) { append(part); part = ''; }
      part += character;
    }
    if (part) append(part);
  }
  if (line) lines.push(line);
  return lines;
}

/** Подписи совпадающих точек расходятся по вертикали, порядок рядов сохраняет привязку. */
export function figureLabelPositions(positions: number[], top: number, bottom: number, gap: number): number[] {
  const sorted = positions.map((y, index) => ({ y, index })).sort((a, b) => a.y - b.y);
  const placed = sorted.map((point, i) => Math.max(top + i * gap, point.y));
  for (let i = placed.length - 1; i >= 0; i--) placed[i] = Math.min(placed[i]!, bottom - (placed.length - 1 - i) * gap, placed[i + 1] === undefined ? bottom : placed[i + 1]! - gap);
  const result = Array<number>(positions.length);
  sorted.forEach((point, i) => { result[point.index] = placed[i]!; });
  return result;
}

/** Размеры подписей значений линейного графика в координатах рисунка (y растёт вниз). */
export type LineLabelMetrics = {
  /** Базовая линия подписи над точкой — на столько выше центра маркера; под точкой — на столько ниже. */
  above: number; below: number;
  /** Подпись с ореолом занимает [база − ascent, база + descent]; маркер с запасом — [центр − marker, центр + marker]. */
  ascent: number; descent: number; marker: number;
  /** Пределы базовой линии и наименьший шаг между базовыми линиями стопки. */
  top: number; bottom: number; gap: number;
};

/** Отрезок по вертикали [начало, конец]. */
export type Span = readonly [number, number];

/**
 * Подписи значений одной категории линейного графика: ни подпись, ни маркер другого ряда не ложатся на подпись.
 * Каждая подпись — у своей точки: сверху, а если там чужой маркер, подпись или своя линия — снизу (решения Даши
 * 15.12.2026: нижняя из близких точек подписывается под маркером, подпись не ложится на свою линию — иначе ореол
 * отрывает линию от маркера). own[i] — по вертикали, где своя линия ряда i проходит у маркера под шириной подписи. Нет
 * места и там — ближайшее свободное место с выносной линией, в порядке точек, а соседние подписи остаются у своих точек.
 * Не нашлось и его — подписи всей категории встают стопкой в порядке точек вне маркеров; не помещается и стопка —
 * подписи расходятся только между собой.
 */
export function figureLineLabels(points: number[], m: LineLabelMetrics, own: readonly (readonly Span[])[] = []): number[] {
  return lineLabelsBeside(points, m, own) ?? lineLabelsStacked(points, m, own) ?? figureLabelPositions(points.map((y) => y - m.above), m.top, m.bottom, m.gap);
}

/** Порядок точек сверху вниз; сортировка устойчива, поэтому равные точки остаются в порядке рядов. */
function topDown(points: number[]) { return points.map((_, i) => i).sort((a, b) => points[a]! - points[b]!); }

function lineLabelsBeside(points: number[], m: LineLabelMetrics, own: readonly (readonly Span[])[]): number[] | null {
  const taken: Span[] = points.map((y) => [y - m.marker, y + m.marker]);
  const result = Array<number>(points.length);
  const order = topDown(points);
  for (const [i, index] of order.entries()) {
    const y = points[index]!;
    // База b запрещена, если подпись [b − ascent, b + descent] задевает занятое: маркеры, поставленные подписи, свою линию.
    const blocked = [...taken, ...(own[index] ?? [])].map(([start, end]): Span => [start - m.descent, end + m.ascent]);
    const inside = (b: number) => blocked.find(([start, end]) => start < b && b < end);
    // Порядок подписей — порядок точек: не выше подписей верхних точек и не ниже следующей точки ниже (совпадающая точка
    // не в счёт: её маркер — тот же, что свой).
    const next = order.find((lower) => points[lower]! > y);
    const ceiling = Math.max(m.top, ...order.slice(0, i).map((upper) => result[upper]!));
    const floor = Math.min(m.bottom, next === undefined ? Infinity : points[next]!);
    // Над точкой, иначе под ней; занято — ближайшее свободное выше места над точкой или ниже места под ней (при равенстве
    // — выше), с выносной линией. Свободное своё место сдвига не требует и выигрывает само.
    const above = y - m.above, below = y + m.below;
    let up = above, down = below;
    for (let hit = inside(up); hit; hit = inside(up)) up = hit[0];
    for (let hit = inside(down); hit; hit = inside(down)) down = hit[1];
    const baseline = [{ b: up, shift: above - up }, { b: down, shift: down - below }]
      .filter((option) => option.b >= ceiling && option.b <= floor).sort((x, z) => x.shift - z.shift)[0]?.b;
    if (baseline === undefined) return null;
    result[index] = baseline;
    taken.push([baseline - m.ascent, baseline + m.descent]);
  }
  return result;
}

/**
 * Стопка в порядке точек: базовые линии не ближе gap, в [top, bottom], вне маркеров и своей линии, каждая — как можно
 * ближе к месту над своей точкой, выше него.
 */
function lineLabelsStacked(points: number[], m: LineLabelMetrics, own: readonly (readonly Span[])[]): number[] | null {
  // База b запрещена, если подпись [b − ascent, b + descent] задевает маркер [y − marker, y + marker] или свою линию.
  const blocking = ([start, end]: Span): Span => [start - m.descent, end + m.ascent];
  const markers = points.map((y): Span => blocking([y - m.marker, y + m.marker]));
  const blockedFor = points.map((_, index) => [...markers, ...(own[index] ?? []).map(blocking)]);
  const inside = (index: number, b: number) => blockedFor[index]!.find(([start, end]) => start < b && b < end);
  const down = (index: number, b: number) => { for (let hit = inside(index, b); hit; hit = inside(index, b)) b = hit[1]; return b; };
  const up = (index: number, b: number) => { for (let hit = inside(index, b); hit; hit = inside(index, b)) b = hit[0]; return b; };
  const order = topDown(points);
  // Самое высокое место каждой подписи, чтобы над ней поместились все верхние.
  const highest: number[] = [];
  order.forEach((index, i) => { highest.push(down(index, i === 0 ? m.top : highest[i - 1]! + m.gap)); });
  if (highest[highest.length - 1]! > m.bottom) return null;
  const result = Array<number>(points.length);
  let below = m.bottom + m.gap;
  for (let i = order.length - 1; i >= 0; i--) {
    const index = order[i]!;
    // Не выше своего самого высокого места: below − gap в плавающей точке бывает на долю ниже highest[i], и up()
    // перенёс бы подпись через весь запрещённый интервал, а следующие — за верх графика (внешнее ревью).
    below = up(index, Math.max(Math.min(Math.max(points[index]! - m.above, highest[i]!), below - m.gap), highest[i]!));
    result[index] = below;
  }
  return result;
}

export function validFigure(figure: DataFigure) {
  return figure.categories.length > 0 && figure.categories.length <= schemas.dataFigureCategoriesMax && figure.categories.every((label) => label.trim().length > 0)
    && figure.series.length > 0 && figure.series.length <= schemas.dataFigureSeriesMax && figure.series.every((s) => s.values.length === figure.categories.length && s.values.every(Number.isFinite));
}
