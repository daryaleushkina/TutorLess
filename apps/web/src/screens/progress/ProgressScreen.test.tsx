import type { Progress, ProgressCalendar, ProgressWeek, TrainingHistory } from '@greprep/api-client';
import { page } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { apiError, claimTrainingStorage, clickRecovering, fakeServer, json, renderApp, user, type Handler } from '../../test/app';
import { givenAnswer, trainingOptions, trainingSession } from '../../test/training';
import { storedTraining } from '../../training/model';
import { trainingRepository } from '../../training/repository';
import { mockCatalog } from '../../test/mock';

// «Сегодня» — пятница 4 декабря 2026 (пояс браузера тестов — Москва): текущая неделя началась 30 ноября.
const NOW = new Date(2026, 11, 4, 18, 0);
const MONDAYS = ['2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30'];
const weekly = (values: readonly ([number, number] | null)[]): ProgressWeek[] => values.map((value, index) => ({ start: MONDAYS[index]!, correct: value?.[0] ?? 0, total: value?.[1] ?? 0 }));
const none = { correct: 0, total: 0 };

const PROGRESS: Progress = {
  sections: [
    { section: 'verbal', correct: 68, total: 100, before: { correct: 31, total: 50 }, weeks: weekly([null, null, [29, 50], [31, 50], [40, 70], [50, 80], [60, 90], [68, 100]]) },
    { section: 'quant', correct: 20, total: 27, before: none, weeks: weekly([null, null, null, null, null, null, [10, 14], [20, 27]]) },
    { section: 'essay', ...none, before: none, weeks: weekly(Array(8).fill(null)) },
  ],
  types: [
    { section: 'verbal', questionType: 'text_completion', correct: 37, total: 60 },
    { section: 'verbal', questionType: 'sentence_equivalence', correct: 31, total: 40 },
    { section: 'quant', questionType: 'quantitative_comparison', correct: 20, total: 27 },
  ],
  weakTopic: { topicId: 'cause', title: { ru: 'Причина', en: 'Cause' }, section: 'verbal', questionType: 'sentence_equivalence', total: 12, accuracy: 52.9 },
};
const EMPTY: Progress = { sections: PROGRESS.sections.map((section) => ({ ...section, ...none, before: none, weeks: weekly(Array(8).fill(null)) })), types: [], weakTopic: null };
const MONTHS: Record<string, ProgressCalendar> = {
  '2026-12': { month: '2026-12', days: [{ day: 1, minutes: 10 }, { day: 3, minutes: 300 }, { day: 4, minutes: 30 }], minutes: 400, firstMonth: '2026-10' },
  '2026-11': { month: '2026-11', days: [2, 9, 16, 23, 30].map((day) => ({ day, minutes: 27 })), minutes: 135, firstMonth: '2026-10' },
  '2026-10': { month: '2026-10', days: [{ day: 12, minutes: 20 }, { day: 13, minutes: 25 }], minutes: 45, firstMonth: '2026-10' },
};
const id = (n: number) => `00000000-0000-4000-8000-00000000020${n}`;
const HISTORY: TrainingHistory = { next: null, items: [
  { id: id(1), section: 'verbal', questionTypes: ['text_completion'], mode: 'practice', startedAt: new Date(2026, 11, 4, 14, 20).toISOString(), size: 10, answered: 4, correct: 3, resumable: true },
  { id: id(2), section: 'quant', questionTypes: ['quantitative_comparison'], mode: 'practice', startedAt: new Date(2026, 11, 3, 9, 0).toISOString(), finishedAt: new Date(2026, 11, 3, 9, 15).toISOString(), durationSeconds: 900, size: 15, answered: 15, correct: 13, resumable: false },
  { id: id(3), section: 'verbal', questionTypes: ['text_completion', 'sentence_equivalence'], mode: 'check', startedAt: new Date(2026, 9, 2, 10, 0).toISOString(), finishedAt: new Date(2026, 9, 2, 10, 18).toISOString(), durationSeconds: 1080, size: 12, answered: 12, correct: 9, resumable: false },
] };

const calendar: Handler = (req) => {
  const month = new URL(req.url).searchParams.get('month') ?? '';
  return MONTHS[month] ? json(MONTHS[month]) : json({ month, days: [], minutes: 0, firstMonth: '2026-10' });
};
const handlers = (over: Record<string, Handler> = {}) => ({
  'GET /api/me': () => json(user()), 'GET /api/trainings/options': () => json(trainingOptions()),
  'GET /api/progress': () => json(PROGRESS), 'GET /api/progress/calendar': calendar, 'GET /api/history': () => json(HISTORY), ...over,
});

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

test('G1: точность разделов с ответами, изменение за 2 недели, типы, слабая тема, календарь и короткая история', async () => {
  const server = fakeServer(handlers());
  const { screen } = await renderApp({ path: '/progress' });
  const accuracy = screen.getByRole('region', { name: 'Точность' });
  await expect.element(accuracy).toBeVisible();
  // Verbal: 68 % сейчас и 62 % две недели назад; у Quant тогда ответов не было — изменения нет. Эссе без ответов не показано.
  await expect.element(accuracy.getByText('68 %', { exact: true }).first()).toBeVisible();
  await expect.element(accuracy.getByText('+6 % за 2 недели')).toBeVisible();
  await expect.element(accuracy.getByText('74 %', { exact: true }).first()).toBeVisible();
  expect(accuracy.getByText(/за\s2\sнедели/).elements()).toHaveLength(1);
  expect(accuracy.getByText('Эссе').elements()).toHaveLength(0);
  await expect.element(accuracy.getByRole('list', { name: 'Типы заданий Verbal' }).getByRole('listitem').first()).toMatchTextContent(/Text Completion\s*62\s%/);
  await expect.element(accuracy.getByRole('list', { name: 'Типы заданий Quant' })).toMatchTextContent(/Quantitative Comparison\s*74\s%/);
  await expect.element(screen.getByRole('heading', { name: 'Слабее всего — Причина' })).toBeVisible();
  await expect.element(screen.getByText('52 % верно за 30 дней')).toBeVisible();
  await expect.element(screen.getByRole('heading', { name: 'Декабрь' })).toBeVisible();
  await expect.element(screen.getByText('3 дня · 6 ч 40 мин')).toBeVisible();
  const history = screen.getByRole('region', { name: 'История' }).getByRole('link');
  // У незаконченной счёта нет: ход уже в подписи.
  await expect.element(history.nth(0)).toMatchTextContent('Text CompletionСегодня, 14:20 · не закончена · 4 из 10');
  await expect.element(history.nth(0)).not.toHaveAccessibleName(/верно/);
  await expect.element(history.nth(1)).toMatchTextContent('Quantitative ComparisonВчера · 15 мин13/15');
  await expect.element(history.nth(2)).toMatchTextContent('Verbal2 октября · 18 мин9/12');
  await expect.element(screen.getByRole('region', { name: 'История' }).getByRole('link', { name: 'Вся история' })).toBeVisible();
  const query = (path: string) => new URL(server.requests.find((request) => new URL(request.url).pathname === path)!.url).searchParams;
  expect(query('/api/progress').get('exam')).toBe('gre');
  expect(query('/api/progress').get('tz')).toBe('Europe/Moscow');
  expect(query('/api/progress').getAll('types')).toContain('select_in_passage');
  expect(server.requests.find((request) => request.url.includes('/api/progress?'))!.headers.get('X-Training-Capabilities')).toContain('figure');
  expect(query('/api/progress/calendar').get('month')).toBe('2026-12');
  expect(query('/api/history').get('limit')).toBe('3');
  // Без заголовка сервер скрыл бы из истории тренировки новых форм.
  expect(server.requests.find((request) => new URL(request.url).pathname === '/api/history')!.headers.get('X-Training-Capabilities')).toContain('figure');
});

test('график: неделя без ответов — разрыв, у диктора — таблица значений; одна неделя с ответами — без графика', async () => {
  fakeServer(handlers());
  const { screen } = await renderApp({ path: '/progress' });
  const table = screen.getByRole('table', { name: 'Точность за всё время на конец каждой недели' });
  await expect.element(table).toBeInTheDocument();
  const rows = table.getByRole('row');
  await expect.element(rows.nth(1)).toHaveTextContent('12 окт.ответов ещё нетответов ещё нет');
  await expect.element(rows.nth(8)).toHaveTextContent('30 нояб.68 %74 %');
  // Verbal — один отрезок без двух первых недель; у Quant — две последние недели.
  await expect.poll(() => document.querySelectorAll('figure path').length).toBe(2);
  await expect.element(screen.getByText('12 окт.', { exact: true }).first()).toBeVisible();
});

test('одна неделя с ответами — график не рисуется, числа остаются', async () => {
  const single = { ...PROGRESS, sections: [{ ...PROGRESS.sections[0]!, before: none, weeks: weekly([...Array(7).fill(null), [68, 100]]) }] };
  fakeServer(handlers({ 'GET /api/progress': () => json(single) }));
  const { screen } = await renderApp({ path: '/progress' });
  await expect.element(screen.getByText('68 %', { exact: true })).toBeVisible();
  expect(document.querySelector('figure')).toBeNull();
});

test('«Потренировать» открывает конструктор с темой, и конструктор выбирает её', async () => {
  const server = fakeServer(handlers({ 'POST /api/trainings': () => apiError(503, 'unavailable') }));
  const { screen, router } = await renderApp({ path: '/progress' });
  await screen.getByRole('link', { name: 'Потренировать' }).click();
  await expect.poll(() => router.state.location.pathname).toBe('/training/new');
  expect(router.state.location.search).toEqual({ section: 'verbal', type: 'sentence_equivalence', topic: 'cause' });
  await expect.element(screen.getByRole('button', { name: /Темы и сложность.*1 из 2/ })).toBeVisible();
  await screen.getByRole('button', { name: /^Начать ·/ }).click();
  await expect.poll(() => server.requests.some((request) => request.method === 'POST')).toBe(true);
  expect(await server.requests.find((request) => request.method === 'POST')!.json()).toMatchObject({ section: 'verbal', questionTypes: ['sentence_equivalence'], topicIds: ['cause'] });
});

test('тема, которой нет у типа, отбрасывается молча — открыты все темы', async () => {
  fakeServer(handlers());
  const { screen } = await renderApp({ path: '/training/new?section=verbal&type=sentence_equivalence&topic=deleted' });
  await expect.element(screen.getByRole('button', { name: /Темы и сложность.*все/ })).toBeVisible();
});

test('пробник (#65): последняя попытка с оценкой — карточка со строкой к итогу; без оценки и без попыток — карточки нет', async () => {
  const ATTEMPTS = [
  { id: '00000000-0000-4000-8000-0000000007a1', formId: 'dev-practice-1', title: 'Practice Test 1', scope: 'full', startedAt: new Date(2026, 11, 2, 10, 0).toISOString(), finishedAt: new Date(2026, 11, 2, 12, 0).toISOString(), abandoned: false, verbal: { point: 156, low: 152, high: 160 }, quant: { point: 158, low: 155, high: 162 } },
  { id: '00000000-0000-4000-8000-0000000007a2', formId: 'dev-practice-2', title: 'Practice Test 2', scope: 'essay', startedAt: new Date(2026, 10, 20, 10, 0).toISOString(), finishedAt: new Date(2026, 10, 20, 10, 30).toISOString(), abandoned: false },
];
  fakeServer(handlers({ 'GET /api/mocks': () => json(mockCatalog({ attempts: [ATTEMPTS[1]!, ATTEMPTS[0]!] })) }));
  const { screen } = await renderApp({ path: '/progress' });
  const card = screen.getByRole('region', { name: 'Пробный экзамен' });
  await expect.element(card.getByRole('link', { name: /Пробный экзамен 1.*2 декабря.*V.152–160 · Q.155–162.*наша оценка/ }))
    .toHaveAttribute('href', `/exam/mock/${ATTEMPTS[0]!.id}/result`);
});
test('пробник без оценки — карточки нет', async () => {
  const ATTEMPTS = [
  { id: '00000000-0000-4000-8000-0000000007a1', formId: 'dev-practice-1', title: 'Practice Test 1', scope: 'full', startedAt: new Date(2026, 11, 2, 10, 0).toISOString(), finishedAt: new Date(2026, 11, 2, 12, 0).toISOString(), abandoned: false, verbal: { point: 156, low: 152, high: 160 }, quant: { point: 158, low: 155, high: 162 } },
  { id: '00000000-0000-4000-8000-0000000007a2', formId: 'dev-practice-2', title: 'Practice Test 2', scope: 'essay', startedAt: new Date(2026, 10, 20, 10, 0).toISOString(), finishedAt: new Date(2026, 10, 20, 10, 30).toISOString(), abandoned: false },
];
  fakeServer(handlers({ 'GET /api/mocks': () => json(mockCatalog({ attempts: [ATTEMPTS[1]!] })) }));
  const { screen } = await renderApp({ path: '/progress' });
  await expect.element(screen.getByRole('heading', { name: 'Декабрь' })).toBeVisible();
  await expect.element(screen.getByRole('region', { name: 'Пробный экзамен' })).not.toBeInTheDocument();
});
test('нет слабой темы — нет и блока', async () => {
  fakeServer(handlers({ 'GET /api/progress': () => json({ ...PROGRESS, weakTopic: null }) }));
  const { screen } = await renderApp({ path: '/progress' });
  await expect.element(screen.getByRole('heading', { name: 'Декабрь' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Потренировать' }).elements()).toHaveLength(0);
});

/** Контраст двух цветов getComputedStyle (rgb/rgba) по WCAG. */
function contrast(a: string, b: string): number {
  const luminance = (color: string) => {
    const [r, g, bl] = color.match(/[\d.]+/g)!.slice(0, 3).map((part) => {
      const c = Number(part) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

describe('календарь', () => {
  test('назад — до месяца первого ответа, вперёд — до текущего; смена месяца объявляется', async () => {
    const server = fakeServer(handlers());
    const { screen } = await renderApp({ path: '/progress' });
    const previous = screen.getByRole('button', { name: 'Предыдущий месяц, Ноябрь' });
    await expect.element(previous).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Следующий месяц, Январь 2027 г.' })).toHaveAttribute('aria-disabled', 'true');
    // Playwright не нажимает aria-disabled сам: нажатие человека передаётся принудительно.
    await screen.getByRole('button', { name: 'Следующий месяц, Январь 2027 г.' }).click({ force: true });
    await expect.element(screen.getByRole('heading', { name: 'Декабрь' })).toBeVisible();
    await previous.click();
    await expect.element(screen.getByRole('heading', { name: 'Ноябрь' })).toBeVisible();
    await expect.element(screen.getByText('5 дней · 2 ч 15 мин')).toBeVisible();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Ноябрь: 5 дней · 2 ч 15 мин' })).toBeInTheDocument();
    await screen.getByRole('button', { name: 'Предыдущий месяц, Октябрь' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Октябрь' })).toBeVisible();
    const first = screen.getByRole('button', { name: 'Предыдущий месяц, Сентябрь' });
    await expect.element(first).toHaveAttribute('aria-disabled', 'true');
    await first.click({ force: true });
    await expect.element(screen.getByRole('heading', { name: 'Октябрь' })).toBeVisible();
    // Фокус остаётся на выключенной стрелке: aria-disabled, а не disabled, не выбрасывает его в начало страницы.
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Предыдущий месяц, Сентябрь');
    const months = server.requests.filter((request) => request.url.includes('/calendar')).map((request) => new URL(request.url).searchParams.get('month'));
    expect(months).not.toContain('2026-09');
    expect(months).not.toContain('2027-01');
    await screen.getByRole('button', { name: 'Следующий месяц, Ноябрь' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Ноябрь' })).toBeVisible();
  });

  test('дни с занятиями и сегодня — в таблице месяца с понедельника', async () => {
    fakeServer(handlers());
    const { screen } = await renderApp({ path: '/progress' });
    const month = screen.getByRole('table', { name: 'Дни с занятиями: 1, 3 и 4 декабря' });
    await expect.element(month).toBeInTheDocument();
    await expect.element(month.getByRole('columnheader').first()).toHaveTextContent('Пнпонедельник');
    const cells = month.getByRole('cell');
    // Декабрь 2026 начинается во вторник: первая клетка пустая.
    expect(cells.nth(0).element().textContent).toBe('');
    // Оттенок по минутам дня, и диктор слышит то же, что видно по оттенку и подписи под месяцем.
    await expect.element(cells.nth(1)).toHaveTextContent('1, занимались, меньше 15 мин');
    await expect.element(cells.nth(2)).toHaveTextContent('2');
    await expect.element(cells.nth(3)).toHaveTextContent('3, занимались, больше 45 мин');
    expect(cells.nth(1).element().querySelector('[data-level]')?.getAttribute('data-level')).toBe('1');
    expect(cells.nth(2).element().querySelector('[data-level]')).toBeNull();
    expect(cells.nth(3).element().querySelector('[data-level]')?.getAttribute('data-level')).toBe('3');
    await expect.element(screen.getByText('15–45', { exact: true })).toBeVisible();
    await expect.element(cells.nth(4)).toHaveAttribute('aria-current', 'date');
  });

  test('ступени видны: три разных цвета и размера, светлый к клетке не меньше 3 : 1, подпись такая же — в обеих темах', async () => {
    fakeServer(handlers());
    const { screen } = await renderApp({ path: '/progress' });
    const cells = screen.getByRole('table', { name: 'Дни с занятиями: 1, 3 и 4 декабря' }).getByRole('cell');
    await expect.element(cells.nth(1)).toHaveTextContent('1, занимались, меньше 15 мин');
    // Ступень — квадрат ::after внутри клетки: его цвет и доля ширины клетки; у пустой клетки — только её фон.
    const mark = (element: Element) => { const after = getComputedStyle(element, '::after');
      return { color: after.backgroundColor, share: Number.parseFloat(after.width) / element.getBoundingClientRect().width }; };
    const cell = (index: number) => cells.nth(index).element().firstElementChild!;
    const day = (index: number) => mark(cell(index)).color;
    const swatch = (label: string) => mark(screen.getByText(label, { exact: true }).element().querySelector('[data-level]')!);
    try {
      for (const theme of ['light', 'dark']) {
        document.documentElement.dataset.theme = theme;
        // 1-е — меньше 15 минут, 4-е — 15–45, 3-е — больше 45, 2-е — без занятий.
        const [light, medium, dark] = [day(1), day(4), day(3)];
        const empty = getComputedStyle(cell(2)).backgroundColor;
        expect(new Set([light, medium, dark, empty]).size, theme).toBe(4);
        expect(contrast(light, getComputedStyle(cell(1)).backgroundColor), theme).toBeGreaterThanOrEqual(3);
        // Второй признак, кроме цвета: доля заливки растёт со ступенью — и в клетках, и в подписи.
        const shares = [1, 4, 3].map((index) => mark(cell(index)).share);
        expect(shares[0]! < shares[1]! && shares[1]! < shares[2]!, `${theme}: ${shares}`).toBe(true);
        const legend = [swatch('меньше 15'), swatch('15–45'), swatch('больше 45 мин')];
        expect(legend.map((entry) => entry.color), theme).toEqual([light, medium, dark]);
        expect(legend[0]!.share < legend[1]!.share && legend[1]!.share < legend[2]!.share, theme).toBe(true);
      }
    } finally { delete document.documentElement.dataset.theme; }
  });

  test('месяц не загрузился — сообщение и повтор внутри карточки, остальной экран на месте', async () => {
    let fail = true;
    fakeServer(handlers({ 'GET /api/progress/calendar': (req) => fail && req.url.includes('2026-11') ? apiError(500, 'internal') : calendar(req) }));
    await claimTrainingStorage();
    const { screen, queryClient } = await renderApp({ path: '/progress' });
    await screen.getByRole('button', { name: 'Предыдущий месяц, Ноябрь' }).click();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Не получилось загрузить месяц.' })).toBeVisible();
    await expect.element(screen.getByRole('region', { name: 'Точность' })).toBeVisible();
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { fail = false; });
    await expect.element(screen.getByText('5 дней · 2 ч 15 мин')).toBeVisible();
  });
});

test('история: продолжить незаконченную, законченная — тренировка из истории (G8), «Вся история» — G7', async () => {
  fakeServer(handlers());
  const { screen, router } = await renderApp({ path: '/progress' });
  await screen.getByRole('link', { name: /^Text Completion/ }).click();
  await expect.poll(() => router.state.location.pathname).toBe(`/training/${id(1)}`);
  await router.navigate({ to: '/progress' });
  await screen.getByRole('link', { name: /^Quantitative Comparison/ }).click();
  await expect.poll(() => router.state.location.pathname).toBe(`/progress/history/${id(2)}`);
  // Открыли с «Прогресса» — «Назад» вернёт сюда, а не во всю историю.
  expect(router.state.location.search).toEqual({ from: 'progress' });
  await router.navigate({ to: '/progress' });
  await screen.getByRole('link', { name: 'Вся история' }).click();
  await expect.poll(() => router.state.location.pathname).toBe('/progress/history');
  await expect.element(screen.getByRole('heading', { level: 1, name: 'История' })).toBeVisible();
});

test('история: тренировки нет на устройстве — сессия берёт её с сервера; без сети — «Нет сети», а не «тренировки нет»', async () => {
  const remote = trainingSession({ id: id(1) });
  let online = false;
  fakeServer(handlers({ [`GET /api/trainings/${id(1)}`]: () => online ? json(remote) : Promise.reject(new TypeError('Failed to fetch')) }));
  const { screen } = await renderApp({ path: '/progress' });
  await screen.getByRole('link', { name: /^Text Completion/ }).click();
  await expect.element(screen.getByRole('heading', { name: 'Нет сети' })).toBeVisible();
  await expect.element(screen.getByText('Тренировка загрузится, когда сеть вернётся.')).toBeVisible();
  await expect.element(screen.getByRole('status').filter({ hasText: 'Нет сети' })).toBeVisible();
  online = true;
  await screen.getByRole('button', { name: 'Попробовать снова' }).click();
  await expect.element(screen.getByText('1 из 3', { exact: true })).toBeVisible();
  await expect.element(screen.getByRole('heading', { name: 'Нет сети' })).not.toBeInTheDocument();
});

test('история: сбой сервера при загрузке тренировки — «Не получилось загрузить» с повтором, не «тренировки нет»', async () => {
  let broken = true;
  fakeServer(handlers({ [`GET /api/history`]: () => json({ items: [{ ...HISTORY.items[1]! }], next: null }),
    [`GET /api/trainings/${id(2)}`]: () => broken ? apiError(500, 'internal') : json(trainingSession({ id: id(2), finishedAt: new Date(2026, 11, 3, 9, 15).toISOString() })) }));
  const { screen } = await renderApp({ path: '/progress' });
  await screen.getByRole('link', { name: /^Quantitative Comparison/ }).click();
  await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить тренировку' })).toBeVisible();
  broken = false;
  await screen.getByRole('button', { name: 'Попробовать снова' }).click();
  await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить тренировку' })).not.toBeInTheDocument();
});

test('история: «Проверка» с вышедшим временем без конца открывается сессией — она закроется по лимиту и покажет итог', async () => {
  const expired = { ...HISTORY.items[0]!, mode: 'check' as const, resumable: false };
  fakeServer(handlers({ 'GET /api/history': () => json({ items: [expired], next: null }) }));
  const { screen, router } = await renderApp({ path: '/progress' });
  await screen.getByRole('link', { name: /^Text Completion/ }).click();
  await expect.poll(() => router.state.location.pathname).toBe(`/training/${id(1)}`);
});

test('экран оставили на ночь: при возврате на него «сегодня» и текущий месяц — новые', async () => {
  const { requests } = fakeServer(handlers());
  const { screen } = await renderApp({ path: '/progress' });
  await expect.element(screen.getByRole('heading', { name: 'Декабрь' })).toBeVisible();
  vi.setSystemTime(new Date(2027, 0, 1, 9, 0));
  window.dispatchEvent(new Event('focus'));
  await expect.element(screen.getByRole('heading', { name: 'Январь' })).toBeVisible();
  expect(requests.some((req) => new URL(req.url).searchParams.get('month') === '2027-01')).toBe(true);
});

test('очередь ответов ушла после возврата сети — статистика и история запрашиваются заново', async () => {
  const { requests } = fakeServer({ ...handlers(), [`POST /api/trainings/${trainingSession().id}/answers`]: () => new Response(null, { status: 204 }) });
  const { screen } = await renderApp({ path: '/progress' });
  await expect.element(screen.getByRole('region', { name: 'История' })).toBeVisible();
  const count = (path: string) => requests.filter((req) => new URL(req.url).pathname === path).length;
  const before = { progress: count('/api/progress'), history: count('/api/history') };
  // Сигнал — круг очереди, в котором сервер принял ответы (событие synced), а не любая запись на устройстве.
  vi.spyOn(trainingRepository, 'requestSync').mockImplementation(() => {});
  const owner = (await trainingRepository.store.currentOwner())!;
  await trainingRepository.store.put(owner, { ...storedTraining(trainingSession(), Date.now()), answers: { 0: givenAnswer() }, unsent: [0] });
  await trainingRepository.sync();
  await expect.poll(() => count('/api/progress')).toBeGreaterThan(before.progress);
  await expect.poll(() => count('/api/history')).toBeGreaterThan(before.history);
});

describe('пусто, загрузка, ошибка', () => {
  test('ни одного ответа — заголовок и одна строка, без кнопок (решение Даши 12.10.2026)', async () => {
    fakeServer(handlers({ 'GET /api/progress': () => json(EMPTY) }));
    const { screen } = await renderApp({ path: '/progress' });
    await expect.element(screen.getByText('После первой тренировки здесь появятся точность по разделам, слабые темы и календарь занятий.')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Точность' }).elements()).toHaveLength(0);
    expect(screen.getByRole('heading', { level: 1, name: 'Прогресс' }).element().closest('section')!.querySelectorAll('a, button')).toHaveLength(0);
  });

  test('загрузка — скелет и статус для диктора, затем данные', async () => {
    let release = (_response: Response) => {};
    const held = new Promise<Response>((resolve) => { release = resolve; });
    fakeServer(handlers({ 'GET /api/progress': () => held }));
    const { screen } = await renderApp({ path: '/progress' });
    await expect.element(screen.getByRole('status').filter({ hasText: 'Загружаем прогресс' })).toBeInTheDocument();
    await expect.element(screen.getByRole('heading', { name: 'Прогресс' })).toBeVisible();
    expect(document.querySelector('section[aria-busy="true"]')).not.toBeNull();
    release(json(PROGRESS));
    await expect.element(screen.getByRole('region', { name: 'Точность' })).toBeVisible();
    expect(document.querySelector('section[aria-busy="true"]')).toBeNull();
  });

  test('ошибка сервера — объяснение и повтор, который восстанавливает экран', async () => {
    let fail = true;
    fakeServer(handlers({ 'GET /api/progress': () => fail ? apiError(500, 'internal') : json(PROGRESS) }));
    await claimTrainingStorage();
    const { screen, queryClient } = await renderApp({ path: '/progress' });
    await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить прогресс' })).toBeVisible();
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { fail = false; });
    await expect.element(screen.getByRole('region', { name: 'Точность' })).toBeVisible();
  });

  test('нет сети — своё состояние и повтор', async () => {
    let fail = true;
    fakeServer(handlers({ 'GET /api/history': () => { if (fail) throw new TypeError('network'); return json(HISTORY); } }));
    await claimTrainingStorage();
    const { screen, queryClient } = await renderApp({ path: '/progress' });
    await expect.element(screen.getByText('Прогресс загрузится, когда сеть вернётся.')).toBeVisible();
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { fail = false; });
    await expect.element(screen.getByRole('region', { name: 'История' })).toBeVisible();
  });
});

test('широкий сайт: точность слева, календарь и история справа', async () => {
  await page.viewport(1280, 800);
  try {
    fakeServer(handlers());
    const { screen } = await renderApp({ path: '/progress' });
    const accuracy = screen.getByRole('region', { name: 'Точность' });
    await expect.element(accuracy).toBeVisible();
    const left = accuracy.element().getBoundingClientRect();
    const right = screen.getByRole('region', { name: 'Декабрь' }).element().getBoundingClientRect();
    expect(right.left).toBeGreaterThan(left.right);
    expect(Math.abs(right.top - left.top)).toBeLessThan(200);
  } finally { await page.viewport(390, 844); }
});
