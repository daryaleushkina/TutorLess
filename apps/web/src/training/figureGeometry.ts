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
  /** Подпись занимает [база − ascent, база + descent]; маркер с запасом — [центр − marker, центр + marker]. */
  ascent: number; descent: number; marker: number;
  /** Пределы базовой линии и наименьший шаг между базовыми линиями стопки. */
  top: number; bottom: number; gap: number;
};

/**
 * Подписи значений одной категории линейного графика: ни подпись, ни маркер другого ряда не ложатся на подпись.
 * Сначала каждая подпись — у своей точки: сверху, а если там чужой маркер или подпись — снизу (решение Даши
 * 15.12.2026: нижняя из близких точек подписывается под маркером). Нет места и там — подписи встают стопкой в порядке
 * точек вне маркеров и ведут к своим точкам выносными линиями; не помещается и стопка — подписи расходятся только между
 * собой.
 */
export function figureLineLabels(points: number[], m: LineLabelMetrics): number[] {
  return lineLabelsBeside(points, m) ?? lineLabelsStacked(points, m) ?? figureLabelPositions(points.map((y) => y - m.above), m.top, m.bottom, m.gap);
}

/** Порядок точек сверху вниз; сортировка устойчива, поэтому равные точки остаются в порядке рядов. */
function topDown(points: number[]) { return points.map((_, i) => i).sort((a, b) => points[a]! - points[b]!); }

function lineLabelsBeside(points: number[], m: LineLabelMetrics): number[] | null {
  const taken = points.map((y) => [y - m.marker, y + m.marker] as const);
  const result = Array<number>(points.length);
  for (const index of topDown(points)) {
    const y = points[index]!;
    const baseline = [y - m.above, y + m.below].find((b) => b >= m.top && b <= m.bottom && taken.every(([start, end]) => b - m.ascent >= end || b + m.descent <= start));
    if (baseline === undefined) return null;
    result[index] = baseline;
    taken.push([baseline - m.ascent, baseline + m.descent]);
  }
  return result;
}

/** Стопка в порядке точек: базовые линии не ближе gap, в [top, bottom] и вне маркеров, каждая — как можно ближе к месту над своей точкой, выше её. */
function lineLabelsStacked(points: number[], m: LineLabelMetrics): number[] | null {
  // База b запрещена, если подпись [b − ascent, b + descent] задевает маркер [y − marker, y + marker].
  const blocked = points.map((y) => [y - m.marker - m.descent, y + m.marker + m.ascent] as const);
  const inside = (b: number) => blocked.find(([start, end]) => start < b && b < end);
  const down = (b: number) => { for (let hit = inside(b); hit; hit = inside(b)) b = hit[1]; return b; };
  const up = (b: number) => { for (let hit = inside(b); hit; hit = inside(b)) b = hit[0]; return b; };
  const order = topDown(points);
  // Самое высокое место каждой подписи, чтобы над ней поместились все верхние.
  const highest: number[] = [];
  order.forEach((_, i) => { highest.push(down(i === 0 ? m.top : highest[i - 1]! + m.gap)); });
  if (highest[highest.length - 1]! > m.bottom) return null;
  const result = Array<number>(points.length);
  let below = m.bottom + m.gap;
  for (let i = order.length - 1; i >= 0; i--) {
    const index = order[i]!;
    // Не выше своего самого высокого места: below − gap в плавающей точке бывает на долю ниже highest[i], и up()
    // перенёс бы подпись через весь запрещённый интервал, а следующие — за верх графика (внешнее ревью).
    below = up(Math.max(Math.min(Math.max(points[index]! - m.above, highest[i]!), below - m.gap), highest[i]!));
    result[index] = below;
  }
  return result;
}

export function validFigure(figure: DataFigure) {
  return figure.categories.length > 0 && figure.categories.length <= schemas.dataFigureCategoriesMax && figure.categories.every((label) => label.trim().length > 0)
    && figure.series.length > 0 && figure.series.length <= schemas.dataFigureSeriesMax && figure.series.every((s) => s.values.length === figure.categories.length && s.values.every(Number.isFinite));
}
