import { expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import type { DataFigure as Figure } from '@greprep/api-client';
import { DataFigure } from './DataFigure';
import { I18nProvider } from '../i18n/i18n';
import { page, userEvent } from 'vitest/browser';
import { openStoredTraining } from '../test/app';
import { questionFixture, trainingSession } from '../test/training';
import { storedTraining } from './model';
import { trainingRepository } from './repository';
import { useState } from 'react';
import * as geometry from './figureGeometry';
vi.mock('./figureGeometry', { spy: true });

const figure: Figure = { id: 'synthetic', kind: 'bar', title: 'Synthetic data', xLabel: 'Day', yLabel: 'Orders', unit: 'orders',
  categories: ['Monday', 'Tuesday', 'Wednesday'], series: [{ id: 'east', label: 'East', values: [-12, 0, 30] }], description: 'East: Monday −12, Tuesday 0, Wednesday 30 orders.' };

for (const kind of ['bar', 'line', 'table'] as const) test(`${kind}: описание доступно, подписи и все значения видны`, async () => {
  const screen = await render(<DataFigure figure={{ ...figure, kind }} />);
  await expect.element(screen.getByRole('figure', { name: figure.description })).toBeVisible();
  await expect.element(screen.getByText(figure.title)).toBeVisible();
  await expect.element(screen.getByText('Monday', { exact: true })).toBeVisible();
  await expect.element(screen.getByText('−12', { exact: true }).last()).toBeVisible();
});

test('таблица: настоящие заголовки строк и столбцов; прокрутка остаётся внутри рамки, включая клавиатуру', async () => {
  await render(<DataFigure figure={{ ...figure, kind: 'table', series: Array.from({ length: 20 }, (_, i) => ({ id: String(i), label: `Synthetic long series ${i}`, values: [-12, 0, 30] })) }} />);
  await expect.element(page.getByRole('columnheader', { name: 'Day', exact: true })).toBeVisible();
  await expect.element(page.getByRole('rowheader', { name: 'Monday', exact: true })).toBeVisible();
  const scroll = document.querySelector<HTMLElement>('[data-figure-scroll]')!;
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
  expect(scroll.scrollWidth).toBeGreaterThan(scroll.clientWidth);
  scroll.focus(); await userEvent.keyboard('{ArrowRight}');
  await expect.poll(() => scroll.scrollLeft).toBeGreaterThan(0);
});

for (const kind of ['bar', 'line'] as const) test(`${kind}: 100 длинных категорий, 20 рядов, отрицательные и нулевые значения`, async () => {
  const categories = Array.from({ length: 100 }, (_, i) => `Synthetic category ${i} ` + 'x'.repeat(180));
  const series = Array.from({ length: 20 }, (_, i) => ({ id: String(i), label: `Series ${i}`, values: categories.map((_, j) => j % 3 === 0 ? 0 : (i + 1) * (j % 2 ? -1 : 1)) }));
  await render(<DataFigure figure={{ ...figure, kind, categories, series }} />);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
  const svg = document.querySelector('[data-figure-scroll] svg')!;
  expect(svg.innerHTML).not.toMatch(/NaN|Infinity/);
  expect(svg.querySelectorAll('[data-series]')).toHaveLength(20);
  expect(svg.querySelectorAll('[data-marker]')).toHaveLength(2000);
  const shapes = document.querySelectorAll('li svg');
  expect(new Set([...shapes].map((node) => node.querySelector('g')!.innerHTML + (node instanceof SVGElement ? node.style.strokeDasharray : ''))).size).toBe(20);
});

// Пунктир различает линии рядов; рваный контур маленького маркера только мешает его узнать.
test('пунктир ряда не переходит на контур маркеров — на графике и в легенде', async () => {
  const series = Array.from({ length: 5 }, (_, i) => ({ id: String(i), label: `Series ${i}`, values: [1, 2, 3] }));
  await render(<DataFigure figure={{ ...figure, kind: 'line', series }} />);
  const markers = document.querySelectorAll('[data-marker="4"] > *');
  expect(markers.length).toBe(4);
  for (const marker of markers) expect(getComputedStyle(marker).strokeDasharray).toBe('none');
});

test('нулевой график и единственная точка не дают вырожденную геометрию', async () => {
  for (const kind of ['bar', 'line'] as const) {
    const view = await render(<DataFigure figure={{ ...figure, kind, categories: ['Only point'], series: [{ id: 'one', label: 'One', values: [0] }] }} />);
    expect(view.container.innerHTML).not.toMatch(/NaN|Infinity/);
    await view.unmount();
  }
});

test('нет подписей осей и единицы; язык и категория берутся из словаря', async () => {
  const view = await render(<I18nProvider locale="en"><DataFigure figure={{ ...figure, kind: 'table', unit: '', xLabel: '', yLabel: '' }} /></I18nProvider>);
  await expect.element(view.getByRole('columnheader', { name: 'Category' })).toBeVisible();
  expect(view.container.querySelector('[data-figure-scroll]')?.hasAttribute('role')).toBe(false);
});

test('повреждённые данные: вместо мусора текстовое описание и понятное сообщение', async () => {
  const view = await render(<I18nProvider locale="en"><DataFigure figure={{ ...figure, series: [{ id: 'bad', label: 'Bad', values: [Infinity] }] }} /></I18nProvider>);
  await expect.element(view.getByText('The figure could not be drawn. Its data is described below.')).toBeVisible();
  await expect.element(view.getByText(figure.description)).toBeVisible();
  expect(view.container.querySelector('svg')).toBeNull();
});

test('общий рисунок остаётся после ответа, назад и вперёд, в списке, разборе и жалобе', async () => {
  const { app } = await bootFigures();
  const drawn = () => app.screen.getByRole('figure', { name: figure.description });
  await expect.element(drawn()).toBeVisible();
  await app.screen.getByRole('button', { name: 'Не знаю', exact: true }).click();
  await expect.element(drawn()).toBeVisible();
  await app.screen.getByRole('button', { name: 'Дальше', exact: true }).click();
  await expect.element(drawn()).toBeVisible();
  await app.screen.getByRole('button', { name: 'Предыдущий вопрос', exact: true }).click();
  await expect.element(drawn()).toBeVisible();
  await app.screen.getByRole('button', { name: 'К вопросу 2', exact: true }).click();
  await app.screen.getByRole('button', { name: 'Не знаю', exact: true }).click();
  await app.screen.getByRole('button', { name: 'К итогу', exact: true }).click();
  await app.screen.getByRole('link', { name: 'Все ответы и разборы' }).click();
  await expect.poll(() => document.querySelectorAll('[data-data-figure]').length).toBe(2);
  await app.screen.getByRole('link', { name: /^Вопрос 1,/ }).click();
  await expect.element(drawn()).toBeVisible();
  await app.screen.getByRole('button', { name: 'Следующий', exact: true }).click();
  await expect.element(drawn()).toBeVisible();
  await app.screen.getByRole('button', { name: 'Предыдущий вопрос', exact: true }).click();
  await expect.element(drawn()).toBeVisible();
  await app.screen.getByRole('link', { name: 'Сообщить об ошибке' }).click();
  await expect.element(app.screen.getByRole('heading', { name: 'Сообщить об ошибке', exact: true })).toBeVisible();
  await expect.poll(() => document.querySelectorAll('[data-data-figure]').length).toBe(1);
  await expect.element(drawn()).toBeVisible();
});

for (const [yLabel, unit, expected] of [['Orders', 'orders', 'Orders'], ['Orders', 'thousands', 'Orders · thousands'], ['', 'orders', 'orders']]) test(`подпись оси и единица: ${expected}`, async () => {
  const view = await render(<DataFigure figure={{ ...figure, yLabel: yLabel!, unit: unit! }} />);
  await expect.element(view.getByText(expected!, { exact: true }).first()).toBeVisible();
});

async function bootFigures(data = figure, check = false, nextData = data) {
  const q = { ...questionFixture('multiple_choice'), figure: data };
  const training = storedTraining(trainingSession({ mode: check ? 'check' : 'practice', timeLimitSeconds: check ? 300 : undefined, section: 'quant', items: [0, 1].map((position) => ({ position, question: { ...q, figure: position === 0 ? data : nextData, id: `00000000-0000-4000-8000-00000000000${position}` } })) }), Date.now());
  const app = await openStoredTraining(training);
  await expect.element(app.screen.getByRole('figure', { name: data.description })).toBeVisible();
  return { app, training };
}

test('стрелки прокручивают широкую таблицу, сохраняя текущий вопрос проверки', async () => {
  const { app } = await bootFigures({ ...figure, kind: 'table', series: Array.from({ length: 6 }, (_, i) => ({ ...figure.series[0]!, id: String(i), label: `Series ${i}` })) }, true);
  const scroll = document.querySelector<HTMLElement>('[data-figure-scroll]')!;
  scroll.focus(); await userEvent.keyboard('{ArrowRight}');
  await expect.poll(() => scroll.scrollLeft).toBeGreaterThan(0);
  await expect.element(app.screen.getByLabelText('Вопрос 1 из 2', { exact: true })).toBeVisible();
});

test('длинные широкие буквы в соседних категориях не накладываются', async () => {
  await render(<DataFigure figure={{ ...figure, categories: ['W'.repeat(200), 'M'.repeat(200)], series: [{ id: 'wide', label: 'Wide', values: [1, 2] }] }} />);
  const labels = document.querySelectorAll<SVGTextElement>('svg > text');
  const first = labels[0]!.getBBox(); const second = labels[1]!.getBBox();
  expect(first.x + first.width).toBeLessThanOrEqual(second.x);
});


test('непереполненный график не получает роль, подпись прокрутки и место в табуляции; стрелка меняет вопрос после клика', async () => {
  const data = { ...figure, categories: ['A'], series: [{ id: 's', label: 'S', values: [1] }] };
  const { app } = await bootFigures(data, true);
  const scroll = document.querySelector<HTMLElement>('[data-figure-scroll]')!;
  expect(scroll.scrollWidth).toBe(scroll.clientWidth);
  expect(scroll.hasAttribute('tabindex')).toBe(false);
  expect(scroll.hasAttribute('role')).toBe(false);
  expect(scroll.hasAttribute('aria-label')).toBe(false);
  await userEvent.click(scroll);
  await userEvent.keyboard('{ArrowRight}');
  await expect.element(app.screen.getByLabelText('Вопрос 2 из 2', { exact: true })).toBeVisible();
});

test('ResizeObserver включает и снимает доступность прокрутки при изменении размеров', async () => {
  let notify = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { notify = callback; }
    observe() {} disconnect = disconnect;
  });
  const view = await render(<DataFigure figure={{ ...figure, kind: 'table' }} />);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  Object.defineProperties(scroll, { scrollWidth: { configurable: true, value: 1000 }, clientWidth: { configurable: true, value: 500 } });
  notify();
  await expect.element(view.getByRole('region', { name: /Synthetic data/ })).toBeVisible();
  expect(scroll.tabIndex).toBe(0);
  Object.defineProperty(scroll, 'clientWidth', { configurable: true, value: 1000 });
  notify();
  await expect.poll(() => scroll.hasAttribute('tabindex')).toBe(false);
  await view.unmount(); expect(disconnect).toHaveBeenCalled();
});

test('без ResizeObserver рисунок остаётся доступен и измеряется при первом показе', async () => {
  vi.stubGlobal('ResizeObserver', undefined);
  const view = await render(<DataFigure figure={{ ...figure, kind: 'table', series: Array.from({ length: 20 }, (_, i) => ({ ...figure.series[0]!, id: String(i), label: `Series ${i}` })) }} />);
  await expect.element(view.getByRole('region', { name: /Synthetic data/ })).toBeVisible();
});

for (const kind of ['bar', 'line'] as const) test(`${kind}: SVG имеет масштаб 1:1, увеличенный шрифт не сталкивает категории`, async () => {
  const view = await render(<div style={{ width: 500 }}><DataFigure figure={{ ...figure, kind, categories: ['mmmmmmmmmmmmmmmmmm', 'wwwwwwwwwwwwwwwwww'], series: [{ id: 's', label: 'Series', values: [1, 2] }] }} /></div>);
  const svg = view.container.querySelector<SVGSVGElement>('[data-figure-scroll] svg')!;
  await expect.poll(() => svg.getBoundingClientRect().width / svg.viewBox.baseVal.width).toBeCloseTo(1);
  const originalHeight = svg.viewBox.baseVal.height;
  document.documentElement.dataset.textSize = 'large';
  await expect.poll(() => svg.viewBox.baseVal.height).toBeGreaterThan(originalHeight);
  await expect.poll(() => {
    const labels = svg.querySelectorAll<SVGTextElement>('svg > text');
    const first = labels[0]!.getBBox(); const second = labels[1]!.getBBox();
    return first.x + first.width <= second.x;
  }).toBe(true);
  expect(svg.getBoundingClientRect().width / svg.viewBox.baseVal.width).toBeCloseTo(1);
});

test('геометрия не пересчитывается от несвязанного состояния родителя; bar не разводит метки линий', async () => {
  vi.mocked(geometry.figureScale).mockClear(); vi.mocked(geometry.figureLineLabels).mockClear();
  function Parent() { const [count, setCount] = useState(0); return <><button onClick={() => setCount(count + 1)}>Count {count}</button><DataFigure figure={figure} /></>; }
  const view = await render(<Parent />);
  await expect.element(view.getByRole('figure')).toBeVisible();
  const calls = vi.mocked(geometry.figureScale).mock.calls.length;
  await view.getByRole('button', { name: 'Count 0' }).click();
  expect(vi.mocked(geometry.figureScale).mock.calls.length).toBe(calls);
  expect(geometry.figureLineLabels).not.toHaveBeenCalled();
});

for (const review of [false, true]) test(`новый рисунок сбрасывает прокрутку и фокус: ${review ? 'разбор' : 'сессия'}`, async () => {
  const data = { ...figure, kind: 'table' as const, series: Array.from({ length: 10 }, (_, i) => ({ ...figure.series[0]!, id: String(i), label: `Series ${i}` })) };
  const next = { ...data, id: 'another-table', title: 'Another table' };
  const { app, training } = await bootFigures(data, true, next);
  if (review) {
    const owner = await trainingRepository.store.currentOwner(); if (!owner) throw new Error('fixture owner missing');
    await trainingRepository.store.put(owner, { ...training, finish: { finishedAt: new Date().toISOString(), timedOut: false } });
  }
  if (review) await app.router.navigate({ to: '/training/$trainingId/review/$position', params: { trainingId: training.session.id, position: 0 } });
  await expect.element(app.screen.getByRole('figure')).toBeVisible();
  const scroll = document.querySelector<HTMLElement>('[data-figure-scroll]')!;
  scroll.scrollLeft = scroll.scrollWidth; scroll.focus();
  expect(scroll.scrollLeft).toBeGreaterThan(0);
  await app.screen.getByRole('button', { name: review ? 'Следующий' : 'Пропустить', exact: true }).click();
  await expect.element(app.screen.getByText('Another table', { exact: true })).toBeVisible();
  expect(document.querySelector('[data-figure-scroll]')).not.toBe(scroll);
  expect(document.querySelector('[data-figure-scroll]')?.scrollLeft).toBe(0);
  expect(document.activeElement).not.toBe(scroll);
});

test('таблица отделяет шапку линией и выравнивает заголовки чисел над значениями', async () => {
  const view = await render(<DataFigure figure={{ ...figure, kind: 'table' }} />);
  const headers = view.container.querySelectorAll('thead th');
  expect(getComputedStyle(headers[0]!).borderBottomWidth).not.toBe('0px');
  expect(getComputedStyle(headers[0]!).textAlign).toBe('left');
  expect(getComputedStyle(headers[1]!).textAlign).toBe('right');
  expect(getComputedStyle(view.container.querySelector('tbody tr:last-child th')!).borderBottomWidth).toBe('0px');
});

test('подписи осей обрезают внешние пробелы; пустая подпись таблицы берёт перевод', async () => {
  const view = await render(<I18nProvider locale="en"><DataFigure figure={{ ...figure, kind: 'table', xLabel: '  ', yLabel: ' Orders ', unit: ' orders ' }} /></I18nProvider>);
  await expect.element(view.getByRole('columnheader', { name: 'Category', exact: true })).toBeVisible();
  await expect.element(view.getByText('Orders', { exact: true })).toBeVisible();
});

for (const theme of ['light', 'dark']) test(`все пять цветов графики имеют контраст не ниже 3:1: ${theme}`, async () => {
  document.documentElement.dataset.theme = theme;
  const view = await render(<DataFigure figure={{ ...figure, series: Array.from({ length: 5 }, (_, i) => ({ ...figure.series[0]!, id: String(i), label: `Series ${i}` })) }} />);
  const root = getComputedStyle(view.container.querySelector('figure')!);
  const luminance = (color: string) => {
    const channels = color.match(/\d+/g)!.slice(0, 3).map(Number).map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
  };
  const background = luminance(root.backgroundColor);
  for (const series of view.container.querySelectorAll('[data-series]')) {
    const color = luminance(getComputedStyle(series).color);
    expect((Math.max(color, background) + 0.05) / (Math.min(color, background) + 0.05)).toBeGreaterThanOrEqual(3);
  }
  expect((view.container.querySelector('[data-series]') as SVGElement).style.color).toBe('var(--color-quant)');
});

const wideTable = (categories = figure.categories): Figure => ({ ...figure, kind: 'table', categories, series: Array.from({ length: 8 }, (_, i) => ({ id: String(i), label: `Series ${i}`, values: categories.map(() => i * 10) })) });
const frameOf = (scroll: HTMLElement) => scroll.closest<HTMLElement>('[data-figure-frame]')!;
const fades = (scroll: HTMLElement) => [frameOf(scroll).hasAttribute('data-fade-start'), frameOf(scroll).hasAttribute('data-fade-end')];
/** Положения прокрутки таблицы, где столбец встаёт ровно за закреплённым. */
const columnStarts = (scroll: HTMLElement) => {
  const [pinned, ...rest] = [...scroll.querySelectorAll('thead th')];
  return rest.map((cell) => cell.getBoundingClientRect().left + scroll.scrollLeft - pinned!.getBoundingClientRect().right);
};
/** Цвет пикселя страницы в точке (CSS px) по настоящему снимку экрана. */
async function pixelAt(x: number, y: number) {
  const image = new Image();
  image.src = `data:image/png;base64,${await page.screenshot({ save: false })}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.width; canvas.height = image.height;
  const context = canvas.getContext('2d')!;
  context.drawImage(image, 0, 0);
  return [...context.getImageData(Math.round(x) * devicePixelRatio, Math.round(y) * devicePixelRatio, 1, 1).data.slice(0, 3)];
}
const rgb = (color: string) => color.match(/\d+/g)!.slice(0, 3).map(Number);

// #116: полосы прокрутки в мобильном вебе нет — у края, за которым есть данные, знак (у таблицы — тень).
test('знак у того края, за которым есть данные, и ни у одного — у рисунка без прокрутки', async () => {
  const view = await render(<DataFigure figure={wideTable()} />);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  await expect.poll(() => fades(scroll)).toEqual([false, true]);
  scroll.scrollLeft = columnStarts(scroll)[1]!;
  await expect.poll(() => fades(scroll)).toEqual([true, true]);
  scroll.scrollLeft = scroll.scrollWidth;
  await expect.poll(() => fades(scroll)).toEqual([true, false]);
  // У таблицы левая тень — у закреплённого столбца, не у края рамки (его занимает сам столбец).
  const cornerFade = getComputedStyle(view.container.querySelector('tbody th')!, '::after');
  await expect.poll(() => cornerFade.opacity).toBe('1');
  expect(getComputedStyle(frameOf(scroll), '::before').opacity).toBe('0');
  // Правая тень гаснет плавно (--motion-duration-press).
  await expect.poll(() => getComputedStyle(frameOf(scroll), '::after').opacity).toBe('0');
  await view.unmount();
  const chart = await render(<DataFigure figure={{ ...figure, kind: 'line', series: [{ id: 's', label: 'S', values: [1, 2, 3] }] }} />);
  const still = chart.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  expect(still.scrollWidth).toBe(still.clientWidth);
  expect(fades(still)).toEqual([false, false]);
});

test('график шире рамки: затухание у левого края рамки после прокрутки', async () => {
  const categories = Array.from({ length: 12 }, (_, i) => `Category ${i}`);
  const view = await render(<DataFigure figure={{ ...figure, kind: 'bar', categories, series: [{ id: 's', label: 'S', values: categories.map((_, i) => i) }] }} />);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  scroll.scrollLeft = 40;
  await expect.poll(() => getComputedStyle(frameOf(scroll), '::before').opacity).toBe('1');
});

// Затухание — поверх содержимого, а не под ним: внешнее ревью нашло левый слой под SVG при верной opacity. Проверяем пиксель.
test('левое затухание графика лежит поверх столбца у края рамки', async () => {
  const categories = Array.from({ length: 12 }, (_, i) => `Category ${i}`);
  const view = await render(<DataFigure figure={{ ...figure, kind: 'bar', categories, series: [{ id: 's', label: 'S', values: categories.map(() => 100) }] }} />);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  const bar = view.container.querySelectorAll('[data-figure-scroll] rect')[4]!;
  scroll.scrollLeft += bar.getBoundingClientRect().left - scroll.getBoundingClientRect().left;
  await expect.poll(() => getComputedStyle(frameOf(scroll), '::before').opacity).toBe('1');
  const pixel = await pixelAt(scroll.getBoundingClientRect().left + 1, bar.getBoundingClientRect().top + bar.getBoundingClientRect().height / 2);
  const surface = rgb(getComputedStyle(view.container.querySelector('figure')!).backgroundColor);
  for (const [index, channel] of pixel.entries()) expect(Math.abs(channel - surface[index]!), `пиксель ${pixel} против фона ${surface}`).toBeLessThanOrEqual(16);
});

test('увеличенный текст расширяет таблицу — затухание появляется без изменения ширины рамки', async () => {
  const view = await render(<div style={{ width: 330 }}><DataFigure figure={{ ...figure, kind: 'table', series: [0, 1].map((i) => ({ id: String(i), label: `Series ${i}`, values: [1, 2, 3] })) }} /></div>);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  expect(scroll.scrollWidth).toBe(scroll.clientWidth);
  expect(fades(scroll)).toEqual([false, false]);
  document.documentElement.dataset.textSize = 'large';
  try {
    await expect.poll(() => scroll.scrollWidth > scroll.clientWidth).toBe(true);
    await expect.poll(() => fades(scroll)).toEqual([false, true]);
  } finally { delete document.documentElement.dataset.textSize; }
});

test('первый столбец таблицы закреплён: подписи строк остаются у края при прокрутке, числа уходят под них', async () => {
  const view = await render(<DataFigure figure={wideTable()} />);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  const row = view.container.querySelector('tbody tr')!;
  const label = row.querySelector('th')!, number = row.querySelector('td')!;
  const left = label.getBoundingClientRect().left, numberLeft = number.getBoundingClientRect().left;
  const target = columnStarts(scroll)[1]!;
  scroll.scrollLeft = target;
  await expect.poll(() => number.getBoundingClientRect().left).toBeCloseTo(numberLeft - target, 0);
  expect(label.getBoundingClientRect().left).toBeCloseTo(left, 0);
  expect(view.container.querySelector('thead th')!.getBoundingClientRect().left).toBeCloseTo(left, 0);
  // Ячейка закреплённого столбца непрозрачна и выше чисел, линия строки уезжает вместе с ней.
  expect(getComputedStyle(label).backgroundColor).toBe(getComputedStyle(view.container.querySelector('figure')!).backgroundColor);
  expect(document.elementFromPoint(label.getBoundingClientRect().right - 2, label.getBoundingClientRect().top + 4)?.closest('th')).toBe(label);
  expect(getComputedStyle(label).borderBottomWidth).not.toBe('0px');
});

// Решение Даши 15.12.2026: столбец не остаётся наполовину под закреплённым — без заголовка и знака («30» вместо −30).
test('прокрутка таблицы прилипает к началам столбцов, и крайнее положение — тоже', async () => {
  const view = await render(<DataFigure figure={wideTable()} />);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  const starts = columnStarts(scroll);
  scroll.scrollLeft = (starts[1]! + starts[2]!) / 2 + 3;
  await expect.poll(() => starts.some((start) => Math.abs(scroll.scrollLeft - start) < 1), { timeout: 4000 }).toBe(true);
  scroll.scrollLeft = scroll.scrollWidth;
  await expect.poll(() => scroll.scrollLeft).toBe(scroll.scrollWidth - scroll.clientWidth);
  const pinnedRight = view.container.querySelector('thead th')!.getBoundingClientRect().right;
  const firstVisible = [...view.container.querySelectorAll('thead th')].slice(1).find((cell) => cell.getBoundingClientRect().right > pinnedRight + 1)!;
  expect(firstVisible.getBoundingClientRect().left).toBeCloseTo(pinnedRight, 0);
});

// Над пустым полем ячейки затухание не видно — у таблицы тень (решение Даши после обзора интерфейса): пиксель у края темнее фона.
test('тень у правого края таблицы видна и над пустым полем ячейки', async () => {
  const view = await render(<DataFigure figure={wideTable()} />);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  await expect.poll(() => getComputedStyle(frameOf(scroll), '::after').opacity).toBe('1');
  const header = view.container.querySelector('thead th')!.getBoundingClientRect();
  const surface = rgb(getComputedStyle(view.container.querySelector('figure')!).backgroundColor);
  const edge = await pixelAt(scroll.getBoundingClientRect().right - 1, header.top + 3);
  // В светлой теме тень темнее фона, в тёмной — светлее (кромка, как глубина слоями у тёмных поверхностей).
  expect(Math.abs(surface.reduce((sum, channel) => sum + channel, 0) - edge.reduce((sum, channel) => sum + channel, 0)), `край ${edge} против фона ${surface}`).toBeGreaterThan(15);
});

// #133 (решение Даши 16.12.2026, вариант C): у края рамки не бывает обрезанного столбца — «−10» читался как «−1».
// Длинные заголовки чисел переносятся, столбцы данных одной ширины, окно — закреплённый столбец и целые столбцы.
const parcels = (): Figure => ({ ...wideTable(), series: Array.from({ length: 6 }, (_, i) => ({ id: String(i), label: `Depot ${i + 1} — weekly parcels`, values: figure.categories.map((_, row) => (row - 1) * 10 + i) })) });
const dataHeads = (root: Element) => [...root.querySelectorAll<HTMLElement>('thead th')].slice(1);

test('столбцы данных одной ширины, длинный заголовок переносится, а не растягивает столбец', async () => {
  const view = await render(<div style={{ width: 500 }}><DataFigure figure={parcels()} /></div>);
  const heads = dataHeads(view.container);
  await expect.poll(() => new Set(heads.map((cell) => Math.round(cell.getBoundingClientRect().width))).size).toBe(1);
  const line = Number.parseFloat(getComputedStyle(heads[0]!).lineHeight);
  expect(heads[0]!.getBoundingClientRect().height, 'заголовок в несколько строк').toBeGreaterThan(line * 1.5);
});

test('окно таблицы — закреплённый столбец и целые столбцы при любой прокрутке', async () => {
  const view = await render(<div style={{ width: 500 }}><DataFigure figure={parcels()} /></div>);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  const right = () => scroll.getBoundingClientRect().right;
  const wholeAtEdge = () => dataHeads(view.container).some((cell) => Math.abs(cell.getBoundingClientRect().right - right()) < 1);
  await expect.poll(wholeAtEdge).toBe(true);
  // Столбцы растянуты поровну на всё место рядом с закреплённым: пустой полосы у края окна нет — только остаток целых
  // пикселей, меньше числа видимых столбцов.
  const visible = dataHeads(view.container).filter((cell) => cell.getBoundingClientRect().right <= right() + 1).length;
  expect(frameOf(scroll).getBoundingClientRect().right - right()).toBeLessThan(visible);
  for (const start of columnStarts(scroll)) {
    scroll.scrollLeft = start;
    await expect.poll(wholeAtEdge, { timeout: 2000 }).toBe(true);
  }
});

test('под таблицей — сколько столбцов слева и справа за краем', async () => {
  const view = await render(<div style={{ width: 500 }}><DataFigure figure={parcels()} /></div>);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  await expect.element(view.getByText(/^ещё \d+\sстолбц/)).toBeVisible();
  expect(view.container.textContent).not.toMatch(/слева/);
  scroll.scrollLeft = scroll.scrollWidth;
  await expect.element(view.getByText(/слева$/)).toBeVisible();
  await expect.poll(() => view.container.textContent).not.toMatch(/ещё \d+\sстолбц/);
});

// Внешнее ревью: подпись «← N слева» меняется при прокрутке и перерисовывает рисунок — замер столбцов (принудительная
// раскладка всей таблицы) от этого не повторяется, только от данных, ширины рамки и шрифта.
test('прокрутка таблицы не перемеряет её столбцы', async () => {
  const view = await render(<div style={{ width: 500 }}><DataFigure figure={parcels()} /></div>);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  await expect.element(view.getByText(/^ещё \d+\sстолбц/)).toBeVisible();
  let measured = 0;
  const watch = new MutationObserver((records) => { measured += records.filter((record) => record.attributeName === 'data-measuring').length; });
  watch.observe(scroll, { attributes: true });
  // Сначала раскладка устаивается (догрузка шрифта меняет ширины, и подгонка честно сходится за пару проходов).
  const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await expect.poll(async () => { measured = 0; await frames(); await frames(); return measured; }).toBe(0);
  for (const start of columnStarts(scroll).slice(1)) {
    scroll.scrollLeft = start;
    await expect.element(view.getByText(/слева$/)).toBeVisible();
  }
  watch.disconnect();
  expect(measured, 'включений замера при прокрутке').toBe(0);
});

// Внешнее ревью: рядом с закреплённым нет места и для одного наименьшего столбца (96 px) — окно из целых столбцов
// невозможно, таблица листается своей раскладкой, без подписи с неверными счётчиками.
test('рамка уже двух наименьших столбцов — своя раскладка без окна и подписи', async () => {
  const view = await render(<div style={{ width: 200 }}><DataFigure figure={parcels()} /></div>);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  await expect.poll(() => scroll.scrollWidth > scroll.clientWidth).toBe(true);
  expect(view.container.textContent).not.toMatch(/столбц|слева/);
  const cells = dataHeads(view.container).map((cell) => cell.getBoundingClientRect().width);
  expect(Math.min(...cells), `ширины ${cells}`).toBeGreaterThanOrEqual(95);
});

// Внешнее ревью #133: длинное слово заголовка, которое не входит рядом с закреплённым, не отменяет окно — столбец один
// и целый, слово переносится внутри; своя раскладка — только когда не входит само число.
const oneCell = (cell: HTMLElement) => { const range = document.createRange(); range.selectNodeContents(cell); return range.getClientRects().length; };
const frames = (count: number) => new Promise<void>((resolve) => { const step = (left: number) => left ? requestAnimationFrame(() => step(left - 1)) : resolve(); step(count); });

test('длинное слово заголовка не обрезает число у края: окно из одного целого столбца', async () => {
  const words: Figure = { ...wideTable(), series: Array.from({ length: 3 }, (_, i) => ({ id: String(i), label: 'Telecommunications', values: figure.categories.map(() => -12345678 - i) })) };
  // Рамка 244 px (как во внешнем ревью): «Telecommunications» шире места рядом с закреплённым, число — нет.
  const view = await render(<div style={{ width: 274 }}><DataFigure figure={words} /></div>);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  await expect.poll(() => scroll.style.getPropertyValue('--figure-column')).not.toBe('');
  await expect.element(view.getByText(/^ещё 2\sстолбца/)).toBeVisible();
  const first = view.container.querySelector<HTMLElement>('tbody td')!;
  expect(first.getBoundingClientRect().right, 'число целиком в окне').toBeLessThanOrEqual(scroll.getBoundingClientRect().right + 0.5);
  for (const cell of view.container.querySelectorAll<HTMLElement>('tbody td')) expect(oneCell(cell), cell.textContent!).toBe(1);
});

// Внешнее ревью #133: число столбцов — по целой ширине, иначе округлённый вниз столбец выходил уже числа и тот переносился.
test('столбец после округления не уже самого длинного числа', async () => {
  const long: Figure = { ...wideTable(), series: Array.from({ length: 4 }, (_, i) => ({ id: String(i), label: 'Units', values: figure.categories.map(() => -111111111 - i) })) };
  const view = await render(<div data-testid="width" style={{ width: 340 }}><DataFigure figure={long} /></div>);
  const box = view.container.querySelector<HTMLElement>('[data-testid="width"]')!;
  await document.fonts.ready;
  // Перебор ширины ловит рамку, где дробный наименьший столбец входил дважды, а округлённый вниз выходил уже числа.
  for (let width = 340; width <= 420; width += 1) {
    box.style.width = `${width}px`;
    await frames(3);
    for (const cell of view.container.querySelectorAll<HTMLElement>('tbody td')) expect(oneCell(cell), `${width} px: ${cell.textContent}`).toBe(1);
  }
});

// Обзор интерфейса #133: заголовок числа переносится в 2–3 строки, не больше (решение Даши) — настоящий заголовок пакета
// на телефоне уходил в четыре; и вся шапка стоит по низу: «Day» — вровень с последней строкой заголовков чисел.
const books = (): Figure => ({ ...wideTable(), series: Array.from({ length: 4 }, (_, i) => ({ id: String(i), label: `Books loaned in ${2020 + i} (thousands)`, values: figure.categories.map(() => 100 + i) })) });
const textBox = (cell: Element) => { const range = document.createRange(); range.selectNodeContents(cell); return range.getBoundingClientRect(); };

// Подгонка столбцов меняет размеры наблюдаемых узлов (таблица, рамка): замер прямо в отклике ResizeObserver давал
// «ResizeObserver loop completed with undelivered notifications» при сужении рамки и догрузке шрифта на телефоне (e2e #133).
test('сужение рамки перемеряет таблицу без ошибки ResizeObserver', async () => {
  // Длинные заголовки: от ширины столбца меняется число их строк, а с ним высота таблицы и рамки.
  const depots: Figure = { ...wideTable(), series: Array.from({ length: 10 }, (_, i) => ({ id: String(i), label: `Depot ${i + 1} — weekly parcels`, values: figure.categories.map(() => i * 5) })) };
  const view = await render(<div data-testid="width" style={{ width: 360 }}><DataFigure figure={depots} /></div>);
  await document.fonts.ready;
  await frames(5);
  const errors: string[] = [];
  const onError = (event: ErrorEvent) => { errors.push(event.message); };
  window.addEventListener('error', onError);
  const box = view.container.querySelector<HTMLElement>('[data-testid="width"]')!;
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  const before = scroll.style.getPropertyValue('--figure-column');
  try {
    for (const width of [330, 300, 280, 260, 240, 300, 360]) { box.style.width = `${width}px`; await frames(3); }
  } finally { window.removeEventListener('error', onError); }
  expect(errors).toEqual([]);
  // Замер всё ещё идёт: на прежней ширине — прежние столбцы.
  expect(scroll.style.getPropertyValue('--figure-column')).toBe(before);
});

test('заголовок числа — не больше трёх строк, и шапка стоит по низу', async () => {
  const view = await render(<div style={{ width: 360 }}><DataFigure figure={books()} /></div>);
  const heads = dataHeads(view.container);
  await expect.poll(() => heads[0]!.getBoundingClientRect().width).toBeGreaterThan(0);
  const line = Number.parseFloat(getComputedStyle(heads[0]!).lineHeight);
  await expect.poll(() => Math.max(...heads.map((cell) => Math.round(textBox(cell).height / line)))).toBeLessThanOrEqual(3);
  const day = view.container.querySelector('thead th')!;
  expect(Math.abs(textBox(day).bottom - textBox(heads[0]!).bottom), '«Day» вровень с низом заголовков').toBeLessThan(1);
});

test('числовой столбец не шире видимого рядом с закреплённым: длинное число видно целиком', async () => {
  const view = await render(<div style={{ width: 300 }}><DataFigure figure={{ ...wideTable(['Synthetic category with a very long name', 'B', 'C']), series: [{ id: 'n', label: 'N', values: [9007199254740991, 1, 2] }, { id: 'm', label: 'M', values: [1, 2, 3] }] }} /></div>);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  const pinned = () => view.container.querySelector('thead th')!.getBoundingClientRect().width;
  await expect.poll(() => view.container.querySelector('td')!.getBoundingClientRect().width).toBeLessThanOrEqual(scroll.clientWidth - pinned() + 0.5);
});

test('без ResizeObserver таблица перемеряется после своей же раскладки: переполнение, роль и тень', async () => {
  vi.stubGlobal('ResizeObserver', undefined);
  // Ширина, на которой первый замер (до ширины закреплённого столбца) переполнения ещё не видит, а итоговая таблица — да.
  const view = await render(<div style={{ width: 330 }}><DataFigure figure={{ ...wideTable(['Synthetic category with a very long name', 'B', 'C']), series: [0, 1].map((i) => ({ id: String(i), label: `S${i}`, values: [1, 2, 3] })) }} /></div>);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  expect(scroll.scrollWidth).toBeGreaterThan(scroll.clientWidth);
  await expect.poll(() => scroll.hasAttribute('role')).toBe(true);
  expect(fades(scroll)).toEqual([false, true]);
});

// Обзор интерфейса: график выходил за рамку на ~9 px одного правого поля — и листался, и затухал поверх последнего столбца.
test('график, которому не хватает только правого поля, не листается и не затухает', async () => {
  // 360 px: столбцы помещаются, а с полным правым полем график шире рамки на ~17 px (замер до правки).
  const view = await render(<div style={{ width: 360 }}><DataFigure figure={{ ...figure, kind: 'bar', series: [{ id: 'east', label: 'East', values: [18, 24, 30] }, { id: 'west', label: 'West', values: [12, 20, 28] }] }} /></div>);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  await expect.poll(() => scroll.scrollWidth).toBe(scroll.clientWidth);
  expect(scroll.hasAttribute('role')).toBe(false);
  expect(fades(scroll)).toEqual([false, false]);
});

test('закреплённый столбец с длинными подписями не шире половины рамки', async () => {
  const view = await render(<DataFigure figure={wideTable(['Synthetic category with a very long name that wraps', 'B', 'C'])} />);
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  // Половина рамки, а не окна прокрутки: окно таблицы — целые столбцы (#133) и бывает уже рамки.
  await expect.poll(() => view.container.querySelector('tbody th')!.getBoundingClientRect().width).toBeLessThanOrEqual(frameOf(scroll).clientWidth / 2 + 0.5);
});

// #116, п. 3: ряды [6, 14] и [7.25, 12] — квадрат второго ряда закрывал «6». Решение Даши 15.12.2026: нижняя из близких
// точек подписывается под своим маркером.
test('линии с близкими значениями: подпись не задевает маркеры, нижняя точка подписана снизу, подписи поверх рядов', async () => {
  const view = await render(<DataFigure figure={{ ...figure, kind: 'line', categories: ['Monday', 'Tuesday'], series: [{ id: 'a', label: 'A', values: [6, 14] }, { id: 'b', label: 'B', values: [7.25, 12] }] }} />);
  const svg = view.container.querySelector<SVGSVGElement>('[data-figure-scroll] svg')!;
  const box = (node: Element) => node.getBoundingClientRect();
  const values = [...svg.querySelectorAll<SVGTextElement>('[data-value-series]')];
  const markers = [...svg.querySelectorAll('[data-series] [data-marker]')];
  expect(values.map((node) => node.textContent)).toEqual(['6', '14', '7.25', '12']);
  for (const value of values) for (const marker of markers) {
    const a = box(value), b = box(marker);
    expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, `${value.textContent} задевает маркер`).toBe(true);
  }
  const markerOf = (series: number, category: number) => box(svg.querySelectorAll('[data-series]')[series]!.querySelectorAll('[data-marker]')[category]!);
  expect(box(values[2]!).bottom).toBeLessThanOrEqual(markerOf(1, 0).top);
  expect(box(values[0]!).top).toBeGreaterThanOrEqual(markerOf(0, 0).bottom);
  // Подписи — последним слоем и с ореолом цвета фона.
  const series = [...svg.querySelectorAll('[data-series]')];
  for (const value of values) {
    expect(value.closest('[data-series]')).toBeNull();
    expect(series.at(-1)!.compareDocumentPosition(value) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  expect(getComputedStyle(values[0]!).paintOrder).toMatch(/^stroke/);
  expect(getComputedStyle(values[0]!).stroke).toBe(getComputedStyle(view.container.querySelector('figure')!).backgroundColor);
});

// Решение Даши 15.12.2026 и внешнее ревью: ореол подписи (3 px за глифом) не стирает ни чужой маркер, ни свою линию у
// маркера — линия видна за его краем хотя бы на 4 px (10 px от центра).
test('ореол подписей не задевает маркеры, своя линия доходит до маркера', async () => {
  const series = [{ id: 'a', label: 'Store A', values: [6, 14, 9, 18] }, { id: 'b', label: 'Store B', values: [7.25, 12, 9, 15.5] }];
  const view = await render(<DataFigure figure={{ ...figure, kind: 'line', categories: ['1', '2', '3', '4'], series }} />);
  const svg = view.container.querySelector<SVGSVGElement>('[data-figure-scroll] svg')!;
  const origin = svg.getBoundingClientRect();
  const halo = 3, reach = 10;
  await document.fonts.ready;
  // Рамка глифов, а не em-квадрата шрифта: высота цифр — по canvas measureText того же шрифта, ширина — по длине текста.
  const context = document.createElement('canvas').getContext('2d')!;
  const grown = (node: Element) => {
    const text = node as SVGTextElement, style = getComputedStyle(text);
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const glyphs = context.measureText(text.textContent!), width = text.getComputedTextLength();
    const x = origin.left + Number(text.getAttribute('x')), baseline = origin.top + Number(text.getAttribute('y'));
    return { left: x - width / 2 - halo, right: x + width / 2 + halo, top: baseline - glyphs.actualBoundingBoxAscent - halo, bottom: baseline + glyphs.actualBoundingBoxDescent + halo };
  };
  const inside = (x: number, y: number, b: ReturnType<typeof grown>) => x > b.left && x < b.right && y > b.top && y < b.bottom;
  const groups = [...svg.querySelectorAll('[data-series]')];
  const labels = [...svg.querySelectorAll('[data-value-series]')];
  for (const label of labels) for (const marker of svg.querySelectorAll('[data-series] [data-marker]')) {
    const a = grown(label), b = marker.getBoundingClientRect();
    expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, `ореол «${label.textContent}» задевает маркер`).toBe(true);
  }
  groups.forEach((group, index) => {
    const points = group.querySelector('polyline')!.getAttribute('points')!.split(' ').map((pair) => pair.split(',').map(Number) as [number, number]);
    points.forEach(([x, y], category) => {
      const box = grown(labels[index * points.length + category]!);
      for (const neighbour of [points[category - 1], points[category + 1]]) {
        if (!neighbour) continue;
        const length = Math.hypot(neighbour[0] - x, neighbour[1] - y);
        for (let d = 7; d <= reach; d++) {
          const px = origin.left + x + (neighbour[0] - x) * d / length, py = origin.top + y + (neighbour[1] - y) * d / length;
          expect(inside(px, py, box), `линия ${series[index]!.label} у точки ${category + 1} уходит под свою подпись`).toBe(false);
        }
      }
    });
  });
});

// Внешнее ревью: «воздух» ужимается только у подписей категорий — длинные числа не сходятся и не выходят за график.
test('график с длинными числами не ужимается до наложения подписей', async () => {
  const view = await render(<div style={{ width: 458 }}><DataFigure figure={{ ...figure, kind: 'line', categories: ['A', 'B'], series: [{ id: 'n', label: 'N', values: [8888888888888888, 8888888888888888] }] }} /></div>);
  const svg = view.container.querySelector<SVGSVGElement>('[data-figure-scroll] svg')!;
  const scroll = view.container.querySelector<HTMLElement>('[data-figure-scroll]')!;
  // Шрифт загружен, и график перестроен по замеренной ширине рамки, а не по первому кадру без неё.
  await document.fonts.ready;
  await expect.poll(() => scroll.style.getPropertyValue('--figure-frame')).toBe(`${scroll.clientWidth}px`);
  const [first, second] = [...svg.querySelectorAll<SVGTextElement>('[data-value-series]')].map((node) => node.getBoundingClientRect());
  // Ореолы (по 3 px за глифом) тоже не сходятся.
  expect(first!.right + 3).toBeLessThanOrEqual(second!.left - 3);
  expect(second!.right + 3).toBeLessThanOrEqual(svg.getBoundingClientRect().right);
});
