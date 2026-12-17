import type { DataFigure as Figure } from '@greprep/api-client';
import { memo, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useI18n } from '../i18n/i18n';
import { useShell } from '../shellContext';
import { figureLabel, figureLabelUnits, figureLineLabels, figureScale, figureValue, validFigure, type Span } from './figureGeometry';
import { noBreakBeforeDash } from '../math/dash';
import styles from './DataFigure.module.css';

// Цвета графики имеют ≥ 3:1 к поверхности в обеих темах; Quant остаётся первым по R12.
const SERIES_COLORS = ['quant', 'verbal', 'exam', 'words', 'essay-ink'];
const SERIES_DASHES = ['none', '6 3', '2 3', '8 3 2 3', '1 2'];
const seriesStyle = (index: number): CSSProperties => ({ color: `var(--color-${SERIES_COLORS[index % SERIES_COLORS.length]})`, strokeDasharray: SERIES_DASHES[Math.floor(index / MARKER_SHAPES)] });

// Координаты символов SVG, а не отступы интерфейса. Размер текста берётся из токена.
const MARKER_SHAPES = 4;
const MARKER_RADIUS = 4;
// Треугольник и ромб на четверть крупнее: при той же площади, что у круга, они не выглядят мельче.
const MARKER_POINT = MARKER_RADIUS * 1.25;
const LEGEND_WIDTH = 32;
const LEGEND_HEIGHT = 16;
// Контур маркера — две толщины линии (--size-hairline × 2 в CSS): половина его выходит за фигуру.
const MARKER_EXTENT = MARKER_POINT + 1;
const EDGE_SLACK = 1;

function Marker({ index, x = 0, y = 0 }: { index: number; x?: number; y?: number }) {
  const shape = index % MARKER_SHAPES;
  return <g transform={`translate(${x} ${y})`} className={styles.marker} data-marker={index}>
    {shape === 0 ? <circle r={MARKER_RADIUS} /> : shape === 1 ? <rect x={-MARKER_RADIUS} y={-MARKER_RADIUS} width={MARKER_RADIUS * 2} height={MARKER_RADIUS * 2} /> : <path d={shape === 2 ? `M0 ${-MARKER_POINT} ${MARKER_POINT} ${MARKER_RADIUS} ${-MARKER_POINT} ${MARKER_RADIUS}Z` : `M0 ${-MARKER_POINT} ${MARKER_POINT} 0 0 ${MARKER_POINT} ${-MARKER_POINT} 0Z`} />}
  </g>;
}

export const DataFigure = memo(function DataFigure({ figure }: { figure: Figure }) {
  const { t, locale } = useI18n();
  const valid = useMemo(() => validFigure(figure), [figure]);
  // Маршрутизатор восстанавливает прокрутку по селектору; новая рамка не наследует её от старой.
  const scrollId = useId();
  const frame = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const font = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState({ width: 0, fontSize: 0, overflow: false, pinned: 0, window: 0 });
  // Столбцы таблицы (#133): ширина одного, сколько их в окне и всего — для подписи «← N слева · ещё N →».
  const columns = useRef({ pinned: 0, width: 0, visible: 0, total: 0 });
  // Края, за которыми есть данные (#116): у графика там затухание к фону карточки (решение Даши 15.12.2026 — без подписи
  // «листается»), у таблицы — тень у края (её решение после обзора интерфейса: над пустым полем ячейки затухание не видно,
  // а числа под ним бледнеют и читаются неверно).
  const [edges, setEdges] = useState({ start: false, end: false, left: 0, right: 0 });
  const measureEdges = useCallback(() => {
    const element = frame.current;
    if (!element) return;
    // Дробная прокрутка на экранах с масштабом не дотягивает до края на доли пикселя.
    const { width, visible, total } = columns.current;
    const hidden = width > 0 ? Math.max(0, total - visible) : 0;
    const left = hidden > 0 ? Math.min(hidden, Math.round(element.scrollLeft / width)) : 0;
    const next = { start: element.scrollLeft > EDGE_SLACK, end: element.scrollWidth - element.clientWidth - element.scrollLeft > EDGE_SLACK, left, right: hidden - left };
    setEdges((previous) => previous.start === next.start && previous.end === next.end && previous.left === next.left && previous.right === next.right ? previous : next);
  }, []);
  const measure = useCallback(() => {
    const element = frame.current, metric = font.current, outer = box.current;
    if (!element || !metric || !outer) return;
    const fontSize = Number.parseFloat(getComputedStyle(metric).fontSize);
    columns.current = fitTableColumns(element, outer.clientWidth) ?? { pinned: 0, width: 0, visible: 0, total: 0 };
    const table = columns.current;
    const window = table.visible < table.total ? table.pinned + table.visible * table.width : 0;
    // Ширина рамки — снаружи окна прокрутки: окно таблицы уже рамки, и замер по нему подстраивался бы сам под себя.
    const next = { width: outer.clientWidth, fontSize, overflow: element.scrollWidth > element.clientWidth, pinned: table.pinned, window };
    setSize((previous) => previous.width === next.width && previous.fontSize === next.fontSize && previous.overflow === next.overflow && previous.pinned === next.pinned && previous.window === next.window ? previous : next);
    measureEdges();
  }, [measureEdges]);
  // Замер повторяется, пока меняются его итоги: новые ширины (рамка, закреплённый столбец, окно) меняют содержимое, а без
  // ResizeObserver повторного замера иначе не было бы (внешнее ревью). Перерисовка от прокрутки (знаки у краёв, подпись
  // «← N слева») столбцы не перемеряет: замер — принудительная раскладка всей таблицы (внешнее ревью #133).
  useLayoutEffect(() => { measure(); }, [measure, figure, size.width, size.fontSize, size.overflow, size.pinned, size.window]);
  useLayoutEffect(() => {
    const element = frame.current, metric = font.current;
    if (!element || !metric) return;
    if (typeof ResizeObserver === 'undefined') return;
    // Замер — в следующем кадре, а не в самом отклике: подгонка меняет размеры наблюдаемых узлов (таблица, рамка), а
    // изменение изнутри отклика браузер в том же кадре не доставляет — «ResizeObserver loop completed with undelivered
    // notifications» при сужении рамки и догрузке шрифта (#133). Несколько откликов до кадра — один замер.
    let pending = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(measure);
    });
    observer.observe(element);
    if (box.current) observer.observe(box.current);
    // Проба в 1 em меняет размер и при увеличении текста без изменения ширины рамки.
    observer.observe(metric);
    // Содержимое (график, таблица) перестраивается уже после замера пробы: ширина прокрутки меняется без смены рамки.
    for (const child of element.children) if (child !== metric) observer.observe(child);
    return () => {
      cancelAnimationFrame(pending);
      observer.disconnect();
    };
  }, [figure, measure]);
  const xLabel = figure.xLabel.trim();
  const axisLabel = [figure.yLabel.trim(), figure.unit.trim()].filter((label, index, labels) => label && labels.findIndex((other) => other.toLowerCase() === label.toLowerCase()) === index).join(' · ');
  return <figure className={styles.figure} aria-label={figure.description} lang="en" data-data-figure={figure.kind} data-calculator-avoid>
    <figcaption className={styles.title}>{figure.title}</figcaption>
    {!valid ? <><p lang={locale}>{t.training.figure_unavailable}</p><p>{figure.description}</p></> : <>
      {axisLabel && <p className={styles.axis}>{axisLabel}</p>}
      {figure.kind !== 'table' && <ul className={styles.legend}>{figure.series.map((series, index) => <li key={index}>
        <svg viewBox={`0 0 ${LEGEND_WIDTH} ${LEGEND_HEIGHT}`} aria-hidden="true" style={seriesStyle(index)}><line x1={0} y1={LEGEND_HEIGHT / 2} x2={LEGEND_WIDTH} y2={LEGEND_HEIGHT / 2} /><Marker index={index} x={LEGEND_WIDTH / 2} y={LEGEND_HEIGHT / 2} /></svg><span>{series.label}</span>
      </li>)}</ul>}
      <div ref={box} className={styles.frame} data-figure-kind={figure.kind} data-fade-start={edges.start ? '' : undefined} data-fade-end={edges.end ? '' : undefined} style={size.window ? { '--figure-window': `${size.window}px` } as CSSProperties : undefined} data-figure-frame>
      <div ref={frame} data-scroll-restoration-id={`figure/${figure.id}/${scrollId}`} className={styles.scroll} tabIndex={size.overflow ? 0 : undefined} role={size.overflow ? 'region' : undefined} aria-label={size.overflow ? t.training.figure_scroll(figure.title) : undefined} lang={locale} onScroll={measureEdges} style={{ '--figure-frame': `${size.width}px`, '--figure-pinned': `${size.pinned}px` } as CSSProperties} data-figure-scroll>
        <span ref={font} className={styles.fontMetric} aria-hidden="true" />
        {figure.kind === 'table' ? <table lang="en" aria-label={figure.title}>
          <thead><tr><th scope="col" lang={xLabel ? 'en' : locale}>{xLabel || t.training.figure_category}</th>{figure.series.map((series, index) => <th scope="col" key={index}>{noBreakBeforeDash(series.label)}</th>)}</tr></thead>
          <tbody>{figure.categories.map((category, row) => <tr key={row}><th scope="row">{category}</th>{figure.series.map((series, index) => <td key={index}>{figureValue(series.values[row]!)}</td>)}</tr>)}</tbody>
        </table> : <Chart figure={figure} frameWidth={size.width} fontSize={size.fontSize} />}
      </div>
      </div>
      {/* Сколько целых столбцов за краями окна (#133): числа у края не обрезаются, а скрытое названо словами. Таблица и так
          целиком в дереве доступности — подпись для глаз, диктору она повторяла бы то, что он уже читает. */}
      {(edges.left > 0 || edges.right > 0) && <p className={styles.tableMore} aria-hidden="true" lang={locale} style={{ maxWidth: size.window || undefined }}>
        <span>{edges.left > 0 ? t.training.figureLeft(edges.left) : ''}</span><span>{edges.right > 0 ? t.training.figureMore(edges.right) : ''}</span>
      </p>}
      {figure.kind !== 'table' && xLabel && <p className={styles.xAxis}>{xLabel}</p>}
    </>}
  </figure>;
});

/**
 * Столбцы таблицы (#133, решение Даши 16.12.2026, вариант C): у края окна не бывает обрезанного числа («−10» читался как
 * «−1»). Помещается таблица — своя раскладка, растянутая на рамку. Не помещается — все столбцы данных одной ширины, а
 * окно прокрутки — закреплённый столбец и целые столбцы: при прилипании к началам столбцов (#116) у края всегда граница
 * столбца, и крайнее положение встаёт ровно. Ширина — наименьшая допустимая (самое длинное слово заголовка, самое
 * широкое число, наименьший столбец), растянутая поровну на всё место рядом с закреплённым: сколько таких столбцов
 * входит, столько и видно, без пустой полосы у края; длинный заголовок переносится. Не таблица — undefined.
 */
function fitTableColumns(element: HTMLElement, frameWidth: number): { pinned: number; width: number; visible: number; total: number } | undefined {
  const heads = element.querySelector('thead tr')?.children;
  if (!heads) return undefined;
  element.style.removeProperty('--figure-column');
  const [pinned, ...natural] = [...heads].map((cell) => cell.getBoundingClientRect().width);
  if (natural.length === 0) return undefined;
  const room = frameWidth - pinned!;
  // Полпикселя запаса: дробные ширины на экранах с масштабом не должны отнимать целый столбец.
  if (natural.reduce((sum, width) => sum + width, 0) <= room + 0.5) return { pinned: pinned!, width: 0, visible: natural.length, total: natural.length };
  // Замер наименьшей ширины: заголовок — по самому длинному слову, число — одной строкой (data-measuring в CSS).
  element.setAttribute('data-measuring', '');
  const cells = [...heads].slice(1).filter((cell) => cell instanceof HTMLElement);
  for (const cell of cells) fitHeaderLines(cell, room);
  // Наименьший столбец — в целых пикселях: ширина ниже округляется вниз, и столбцы считаются по ней, иначе округлённый
  // столбец выходил уже числа и тот переносился (внешнее ревью #133).
  const widest = () => Math.ceil(Math.max(...cells.map((cell) => cell.getBoundingClientRect().width)));
  let narrowest = widest();
  for (const cell of cells) cell.style.removeProperty('width');
  if (narrowest > room) {
    // Длинное слово заголовка не входит рядом с закреплённым: столбец один и целый, слово переносится внутри
    // (overflow-wrap: anywhere, как вне замера; так же на Android). Своя раскладка — только когда не входит само число.
    element.setAttribute('data-measuring', 'numbers');
    const numbers = widest();
    if (numbers <= room) narrowest = Math.floor(room);
  }
  element.removeAttribute('data-measuring');
  // Рядом с закреплённым нет места и для одного числа — окно из целых столбцов невозможно: своя раскладка.
  if (narrowest > room) return { pinned: pinned!, width: 0, visible: natural.length, total: natural.length };
  const visible = Math.min(natural.length, Math.floor(room / narrowest));
  // Целые пиксели: дробную ширину раскладка округляет по-разному от прохода к проходу, ширина таблицы качается, и отклик
  // ResizeObserver запускал бы подгонку по кругу (внешнее ревью). Остаток меньше числа видимых столбцов, столбец не уже
  // наименьшего: room / visible ≥ narrowest.
  const width = Math.floor(room / visible);
  element.style.setProperty('--figure-column', `${width}px`);
  return { pinned: pinned!, width, visible, total: natural.length };
}

// Заголовок числа переносится не больше чем в три строки (#133, решение Даши 16.12.2026: «в 2–3 строки»).
const HEADER_LINES = 3;

/**
 * Заголовок числа — не больше трёх строк (обзор интерфейса #133): в замере ячейка расширяется до наименьшей ширины, при
 * которой её текст столько и занимает, но не шире места рядом с закреплённым. Строки считаются по прямоугольнику текста:
 * ячейки одной строки таблицы — одной высоты.
 */
function fitHeaderLines(cell: HTMLElement, room: number) {
  const range = document.createRange();
  range.selectNodeContents(cell);
  const line = Number.parseFloat(getComputedStyle(cell).lineHeight);
  const fits = () => Math.round(range.getBoundingClientRect().height / line) <= HEADER_LINES;
  if (fits()) return;
  let low = Math.floor(cell.getBoundingClientRect().width), high = Math.floor(room);
  cell.style.width = `${high}px`;
  if (!fits()) return;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    cell.style.width = `${middle}px`;
    if (fits()) high = middle; else low = middle;
  }
  cell.style.width = `${high}px`;
}

// Множители координат SVG выражены в измеренном размере шрифта подписи.
// Это геометрия рисунка, не новые размеры интерфейса: шрифт задаёт --font-caption.
const GLYPH_EM = 0.62;
// Подписи значений — полужирные моноширинные цифры Onest: 0,673 em на знак (замер measureText), шире обычной буквы.
const VALUE_GLYPH_EM = 0.68;
const CELL_PADDING_EM = 1.25;
const MIN_CELL_EM = 3.1;
const RIGHT_PADDING_EM = 1.25;
const PLOT_HEIGHT_EM = 14;
const SERIES_HEIGHT_EM = 1.7;
const TOP_PADDING_EM = 2.15;
const CATEGORY_OFFSET_EM = 3.2;
const LABEL_LINE_EM = 1.45;
const VALUE_ABOVE_EM = 0.8;
const VALUE_BELOW_EM = 1.4;
const TEXT_BASELINE_EM = 0.3;
const TICK_GAP_EM = 0.62;
const LABEL_TOP_EM = 1.1;
// Подпись значения от базовой линии: цифры Onest 600 поднимаются на 0,716 em и опускаются на 0,01 em (замер canvas
// measureText); ореол учитывается отдельно (VALUE_HALO).
const VALUE_ASCENT_EM = 0.72;
const VALUE_DESCENT_EM = 0.02;
// Подпись под точкой линии — зеркально подписи над ней: от маркера до цифр тот же просвет.
const LINE_BELOW_EM = VALUE_ABOVE_EM + VALUE_ASCENT_EM;
// Ореол подписи (.values .value: обводка в шесть толщин линии) выходит за глиф на три; линия ряда — две толщины.
const VALUE_HALO = 3;
const LINE_HALF = 1;
// Своя линия должна заметно доходить до маркера: за его краем видны хотя бы 4 px; дальше она может пройти под уголком
// подписи, как любая чужая линия. Шире — подписи у линий средней крутизны уходили бы в стопку без нужды.
const OWN_LINE_REACH = MARKER_EXTENT + 4;

function Chart({ figure, frameWidth, fontSize }: { figure: Figure; frameWidth: number; fontSize: number }) {
  const scale = useMemo(() => figureScale(figure.series), [figure]);
  const labels = useMemo(() => figure.categories.map((label) => figureLabel(label)), [figure]);
  const geometry = useMemo(() => {
    const textWidth = (text: string) => figureLabelUnits(text) * fontSize * GLYPH_EM;
    const padding = fontSize * CELL_PADDING_EM;
    const valueText = (text: string) => figureLabelUnits(text) * fontSize * VALUE_GLYPH_EM;
    const valueWidth = Math.max(fontSize * MIN_CELL_EM, ...figure.series.flatMap((series) => series.values.map((value) => valueText(figureValue(value)) + padding)));
    const labelWidth = Math.max(...labels.flatMap((lines) => lines.map((line) => textWidth(line) + padding)));
    const values = figure.kind === 'bar' ? valueWidth * figure.series.length : valueWidth;
    const step = Math.max(labelWidth, values);
    const left = Math.max(fontSize * MIN_CELL_EM, ...scale.ticks.map((tick) => textWidth(figureValue(tick.value)) + padding));
    // Рисунок листается, только когда за краем данные: если хватает ужать правое поле и половину воздуха вокруг подписей
    // категорий (их ширина и так с запасом), он встаёт в рамку — иначе листался бы ради пустоты, с затуханием поверх
    // последнего столбца (обзор интерфейса). Место под числа не ужимается: длинные числа с ореолом сошлись бы (внешнее ревью).
    const content = left + figure.categories.length * step;
    const fits = left + figure.categories.length * Math.max(labelWidth - padding / 2, values) <= frameWidth;
    const right = fits ? Math.max(0, Math.min(fontSize * RIGHT_PADDING_EM, frameWidth - content)) : fontSize * RIGHT_PADDING_EM;
    const width = fits ? frameWidth : content + right;
    const stride = (width - left - right) / figure.categories.length;
    const plotHeight = fontSize * Math.max(PLOT_HEIGHT_EM, figure.series.length * SERIES_HEIGHT_EM);
    const top = fontSize * TOP_PADDING_EM;
    const y = (value: number) => top + scale.ratio(value) * plotHeight;
    const x = (category: number) => left + stride * (category + 0.5);
    const categoryY = top + plotHeight + fontSize * CATEGORY_OFFSET_EM;
    const labelGap = fontSize * LABEL_LINE_EM;
    const height = categoryY + Math.max(...labels.map((lines) => lines.length)) * labelGap;
    const metrics = { above: fontSize * VALUE_ABOVE_EM, below: fontSize * LINE_BELOW_EM, ascent: fontSize * VALUE_ASCENT_EM + VALUE_HALO, descent: fontSize * VALUE_DESCENT_EM + VALUE_HALO,
      marker: MARKER_EXTENT, top: fontSize * LABEL_TOP_EM, bottom: top + plotHeight - fontSize * TICK_GAP_EM, gap: labelGap };
    // Своя линия у маркера: по вертикали — куда отрезки к соседним категориям доходят у точки (OWN_LINE_REACH, не дальше
    // полуширины подписи с ореолом), чтобы ореол не оторвал линию от маркера (решение Даши 15.12.2026).
    const ownLine = (values: number[], category: number): Span[] => {
      const reach = Math.min(stride, OWN_LINE_REACH, valueText(figureValue(values[category]!)) / 2 + VALUE_HALO) / stride;
      const from = y(values[category]!);
      return [category - 1, category + 1].filter((neighbour) => neighbour >= 0 && neighbour < values.length).map((neighbour) => {
        const to = from + (y(values[neighbour]!) - from) * reach;
        return [Math.min(from, to) - LINE_HALF, Math.max(from, to) + LINE_HALF];
      });
    };
    const lineLabels = figure.kind === 'line' ? figure.categories.map((_, category) =>
      figureLineLabels(figure.series.map((series) => y(series.values[category]!)), metrics, figure.series.map((series) => ownLine(series.values, category)))) : [];
    // Точка значения: у линии — центр категории, у столбцов — свой столбец в группе; подпись — над точкой или под ней.
    const points = figure.series.map((series, index) => series.values.map((value, category) => {
      const pointX = figure.kind === 'line' ? x(category) : x(category) + (index - (figure.series.length - 1) / 2) * valueWidth;
      const pointY = y(value);
      return { x: pointX, y: pointY, label: figure.kind === 'line' ? lineLabels[category]![index]! : pointY + fontSize * (value < 0 ? VALUE_BELOW_EM : -VALUE_ABOVE_EM) };
    }));
    return { valueWidth, left, right, width, plotHeight, top, y, x, categoryY, labelGap, height, points };
  }, [figure, frameWidth, fontSize, scale, labels]);
  const { valueWidth, left, right, width, plotHeight, top, y, x, categoryY, labelGap, height, points } = geometry;
  const zero = y(0);
  // Выносная линия кончается у края подписи: над точкой — под текстом, под точкой — над ним, на том же расстоянии от
  // точки, что у подписи сверху.
  const connectorEnd = (point: { y: number; label: number }) => point.label < point.y ? point.label + fontSize * TEXT_BASELINE_EM : point.label - fontSize * (VALUE_ASCENT_EM + TEXT_BASELINE_EM);
  return <svg className={styles.chart} viewBox={`0 0 ${width} ${height}`} style={{ width, height }} aria-hidden="true" lang="en">
    {scale.ticks.map((tick, index) => <g key={index} className={styles.grid}>
      <line x1={left} x2={width - right} y1={top + tick.ratio * plotHeight} y2={top + tick.ratio * plotHeight} />
      <text className={styles.tick} x={left - fontSize * TICK_GAP_EM} y={top + tick.ratio * plotHeight + fontSize * TEXT_BASELINE_EM}>{figureValue(tick.value)}</text>
    </g>)}
    <line className={styles.zero} x1={left} x2={width - right} y1={zero} y2={zero} />
    {figure.series.map((series, index) => <g key={index} style={seriesStyle(index)} data-series={series.id}>
      {figure.kind === 'line' && <polyline className={styles.line} points={points[index]!.map((point) => `${point.x},${point.y}`).join(' ')} />}
      {points[index]!.map((point, category) => <g key={category}>
        {figure.kind === 'bar' && <rect className={styles.bar} x={point.x - valueWidth / 3} y={Math.min(zero, point.y)} width={valueWidth * 2 / 3} height={Math.abs(zero - point.y)} />}
        {figure.kind === 'line' && <line className={styles.connector} x1={point.x} x2={point.x} y1={point.y} y2={connectorEnd(point)} />}
        <Marker index={index} x={point.x} y={point.y} />
      </g>)}
    </g>)}
    {/* Подписи значений — поверх всех рядов и с ореолом цвета фона: чужая линия, проходящая под числом, его не режет. */}
    <g className={styles.values}>{figure.series.map((series, index) => points[index]!.map((point, category) =>
      <text key={`${index}/${category}`} className={styles.value} x={point.x} y={point.label} data-value-series={index}>{figureValue(series.values[category]!)}</text>))}</g>
    {labels.map((lines, category) => <text className={styles.category} key={category} x={x(category)} y={categoryY}>{lines.map((line, index) => <tspan key={index} x={x(category)} dy={index === 0 ? 0 : labelGap}>{line}</tspan>)}</text>)}
  </svg>;
}

/** Рисунок повторяется над каждым вопросом; на компьютере материал и вопрос рядом. */
export function FigureQuestion({ figure, children }: { figure: Figure; children: ReactNode }) {
  const { shell } = useShell();
  return <div className={styles.columns} data-shell={shell} data-figure-question><DataFigure figure={figure} /><div className={styles.question}>{children}</div></div>;
}
