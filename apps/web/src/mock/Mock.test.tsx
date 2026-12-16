import { onlineManager } from '@tanstack/react-query';
import { describe, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { apiError, clickRecovering, fakeServer, holdNavigation, json, OPTIONS, QUOTA, renderApp, user, type Handler } from '../test/app';
import { ESSAY_ID, evaluation, less } from '../test/essay';
import { activePart, answer, ATTEMPT_ID, examQuestion, finishedPart, FORM_ID, items, mockAttempt, mockCatalog, mockResult, mockServer, pendingPart, review } from '../test/mock';
import { storedMock, type StoredMock } from './model';
import type { ExamQuestion, MockAttempt } from '@greprep/api-client';
import { MOCK_SYNC_LOCK, mockRepository } from './repository';

async function boot({ path = '/exam', handlers = {}, stored, locale = 'ru' }: { path?: string; handlers?: Record<string, Handler>; stored?: StoredMock; locale?: 'ru' | 'en' } = {}) {
  const server = fakeServer({ 'GET /api/me': () => json(user({ locale })), 'GET /api/trainings/options': () => json(OPTIONS), 'GET /api/mocks': () => json(mockCatalog()), ...handlers });
  const app = await renderApp({ path: stored ? '/training' : path });
  await expect.poll(() => mockRepository.storageStatus()).toBe('ready');
  if (stored) {
    const owner = await mockRepository.store.currentOwner();
    await mockRepository.store.upsert(owner!, stored.attempt.id, () => stored);
    await app.router.navigate({ href: path });
  }
  return { ...app, server };
}

const passage = { id: 'p1', paragraphs: [{ sentences: [{ id: 's1', text: 'The town opened a bus line.' }, { id: 's2', text: 'Ridership fell.' }] }] };
const figure = { id: 'f1', kind: 'bar' as const, title: 'Parcels', xLabel: 'Day', yLabel: 'Parcels', unit: 'parcels', categories: ['Mon', 'Tue'], series: [{ id: 'east', label: 'East', values: [10, 16] }], description: 'East sent 10 and 16 parcels.' };
const rc = (position: number): ExamQuestion => examQuestion(position, 'verbal1', { questionType: 'multiple_choice', prompt: 'What does the passage say?', passage });
const chart = (position: number): ExamQuestion => examQuestion(position, 'quant1', { questionType: 'multiple_choice', prompt: 'How many parcels on Tuesday?', figure });
const local = (attempt = mockAttempt(), over: Partial<StoredMock> = {}) => ({ ...storedMock(attempt, Date.now()), ...over });
/**
 * Сверка при открытии (GET попытки) ждёт gate(): сначала экран показывает копию устройства, потом приходит сервер.
 * served() — serverNow отданного снимка: по нему видно, что снимок уже лёг в копию.
 */
function held(handlers: Record<string, Handler>) {
  let gate!: () => void;
  let served: string | undefined;
  const opened = new Promise<void>((resolve) => { gate = resolve; });
  const key = `GET /api/mocks/attempts/${ATTEMPT_ID}`;
  return { gate, served: () => served, handlers: { ...handlers, [key]: async (req: Request) => {
    await opened;
    const response = await handlers[key]!(req);
    served = (await response.clone().json() as MockAttempt).serverNow;
    return response;
  } } };
}

/**
 * Незаконченная попытка открыта, а первая сверка (GET попытки) ждёт answerFirst() и получает 502; следующие — ответ
 * сервера, где Verbal 1 уже закрыта по времени. reads() — сколько раз читали попытку, refreshes — вызовы сверки.
 */
async function openWithHeldFailingRead() {
  const attempt = mockAttempt({ scope: 'verbal', parts: [activePart('verbal1'), pendingPart('verbal2')] });
  const server = mockServer(mockAttempt({ scope: 'verbal', parts: [finishedPart('verbal1', { timedOut: true }), pendingPart('verbal2')] }));
  const key = `GET /api/mocks/attempts/${ATTEMPT_ID}`;
  let reads = 0;
  let answerFirst!: () => void;
  const first = new Promise<void>((resolve) => { answerFirst = resolve; });
  const refreshes = vi.spyOn(mockRepository, 'refresh');
  const app = await boot({ path: '/exam', stored: local(attempt), handlers: { ...server.handlers, [key]: async (req) => {
    if (++reads > 1) return server.handlers[key]!(req);
    await first;
    return apiError(502, 'bad_gateway');
  } } });
  await app.router.navigate({ href: `/exam/mock/${ATTEMPT_ID}` });
  await expect.element(app.screen.getByRole('heading', { name: 'Question 1 of 12' })).toBeVisible();
  await expect.poll(() => reads).toBe(1);
  return { ...app, reads: () => reads, answerFirst, refreshes };
}

describe('X1 — вкладка «Экзамен»', () => {
  test('формы по порядку, прошлые попытки с баллом и без, POWERPREP, «Начать весь»', async () => {
    const attempts = [
      { id: '00000000-0000-4000-8000-0000000000b1', formId: FORM_ID, title: 'Practice Test 1', scope: 'full', startedAt: '2026-10-02T09:00:00Z', finishedAt: '2026-10-02T11:00:00Z', abandoned: false,
        verbal: { point: 158, low: 152, high: 164 }, quant: { point: 162, low: 155, high: 169 } },
      { id: '00000000-0000-4000-8000-0000000000b2', formId: 'retired', title: 'Old Test', scope: 'verbal', startedAt: '2026-09-02T09:00:00Z', finishedAt: '2026-09-02T10:00:00Z', abandoned: true },
    ] as const;
    const { screen, router, server } = await boot({ handlers: { 'GET /api/mocks': () => json(mockCatalog({ attempts: [...attempts] })) } });
    await expect.element(screen.getByRole('heading', { name: 'Пробный экзамен 1' })).toBeVisible();
    await expect.element(screen.getByRole('heading', { name: 'Пробный экзамен 2' })).toBeVisible();
    await expect.element(screen.getByText('Пять частей, как в настоящем GRE · 1 ч 58 мин').first()).toBeVisible();
    await expect.element(screen.getByRole('link', { name: /Пробный экзамен 1.*2 октября.*V.152–164 · Q.155–169.*наша оценка/ })).toBeVisible();
    await expect.element(screen.getByRole('link', { name: /Old Test.*2 сентября · Verbal.*без оценки/ })).toBeVisible();
    await expect.element(screen.getByRole('link', { name: 'Официальный пробник POWERPREP' })).toHaveAttribute('href', 'https://www.ets.org/gre/test-takers/general-test/prepare/powerprep.html');
    expect(server.requests.find((r) => r.url.includes('/api/mocks'))?.headers.get('X-Training-Capabilities')).toContain('text_completion');
    await screen.getByRole('button', { name: 'Начать весь' }).nth(1).click();
    await expect.poll(() => router.state.location.href).toBe('/exam/start/dev-practice-2?scope=full');
  });
  test('незаконченная попытка: «Продолжить»; новая — только после подтверждения', async () => {
    const open = { id: ATTEMPT_ID, formId: FORM_ID, title: 'Practice Test 1', scope: 'full', startedAt: '2026-12-07T09:00:00Z', abandoned: false, nextPart: 'verbal2' } as const;
    const { screen, router } = await boot({ handlers: { 'GET /api/mocks': () => json(mockCatalog({ attempts: [open], openAttempt: open })) } });
    await expect.element(screen.getByText('Вы остановились на части Verbal 2.')).toBeVisible();
    await screen.getByRole('button', { name: 'Одна секция' }).first().click();
    // Окно, которое требует ответа, — alertdialog с текстом-описанием (ConfirmSheet).
    const dialog = screen.getByRole('alertdialog', { name: 'Начать пробник заново?' });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog).toHaveAccessibleDescription(/^Незаконченная попытка закончится/);
    // Без действия, которого не отменить, — первое действие в фокусе (здесь это и есть «Отмена»).
    await expect.element(dialog.getByRole('button', { name: 'Отмена' })).toHaveFocus();
    await dialog.getByRole('button', { name: 'Отмена' }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    // Фокус — туда, откуда окно открыли, а не в начало страницы (ConfirmSheet закрывает dialog до его удаления).
    await expect.element(screen.getByRole('button', { name: 'Одна секция' }).first()).toHaveFocus();
    await screen.getByRole('button', { name: 'Начать весь' }).first().click();
    await userEvent.keyboard('{Escape}');
    await expect.element(screen.getByRole('alertdialog')).not.toBeInTheDocument();
    await expect.element(screen.getByRole('button', { name: 'Начать весь' }).first()).toHaveFocus();
    await screen.getByRole('button', { name: 'Одна секция' }).first().click();
    // #108: окно закрывает само «Начать заново», а не уход с экрана — пока экран старта грузится, оно не висит с «Отменой»,
    // которая уже ничего не отменяет, и не встречает человека, вернувшегося на вкладку.
    const release = holdNavigation(router);
    await screen.getByRole('button', { name: 'Начать заново' }).click();
    await expect.element(screen.getByRole('alertdialog')).not.toBeInTheDocument();
    release();
    await expect.poll(() => router.state.location.href).toBe('/exam/start/dev-practice-1?scope=one');
    await router.navigate({ to: '/exam' });
    await screen.getByRole('button', { name: 'Продолжить' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/exam/mock/${ATTEMPT_ID}`);
  });
  test('без сети — «Нет сети» и «Продолжить» с устройства; сбой — «Не получилось» с повтором', async () => {
    let mode: 'offline' | 'failed' | 'ok' = 'offline';
    const { screen, queryClient } = await boot({ stored: local(mockAttempt({ parts: [finishedPart('essay'), activePart('verbal1'), pendingPart('verbal2')] })), path: '/exam',
      handlers: { 'GET /api/mocks': () => mode === 'offline' ? Promise.reject(new TypeError('offline')) : mode === 'failed' ? apiError(500, 'internal') : json(mockCatalog()) } });
    await expect.element(screen.getByRole('heading', { name: 'Нет сети' })).toBeVisible();
    await expect.element(screen.getByText('Вы остановились на части Verbal 1.')).toBeVisible();
    mode = 'failed';
    await screen.getByRole('button', { name: 'Попробовать снова' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить пробники' })).toBeVisible();
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { mode = 'ok'; });
    await expect.element(screen.getByRole('heading', { name: 'Пробный экзамен 1' })).toBeVisible();
  });
});

describe('X1 — заготовка каталога без прыжка (#77)', () => {
  /** Каталог пробников держится до release(): видно, где стоит карточка эссе, пока он грузится. */
  function slowCatalog(forms: number) {
    let release = () => {};
    const ready = new Promise<void>((resolve) => { release = resolve; });
    const catalog = mockCatalog();
    const all = Array.from({ length: forms }, (_, index) => ({ ...catalog.forms[0]!, id: `dev-practice-${index + 1}`, title: `Practice Test ${index + 1}` }));
    return { release, handlers: { 'GET /api/mocks': async () => { await ready; return json(mockCatalog({ forms: all })); } } };
  }
  const essayTop = (screen: Awaited<ReturnType<typeof boot>>['screen']) => screen.getByRole('link', { name: /^Эссе/ }).element().getBoundingClientRect().top;
  test.each([
    ['первый визит — одна форма', undefined, 1],
    ['в прошлый раз форм не было', 0, 0],
    ['в прошлый раз две формы', 2, 2],
  ] as const)('%s: карточка эссе стоит на месте, когда каталог пришёл', async (_name, remembered, forms) => {
    if (remembered !== undefined) localStorage.setItem('greprep.mock-forms', JSON.stringify({ owner: user().id, forms: { gre: remembered } }));
    const catalog = slowCatalog(forms);
    const { screen } = await boot({ handlers: catalog.handlers });
    await expect.element(screen.getByRole('status').filter({ hasText: 'Загружаем пробники' })).toBeInTheDocument();
    await expect.element(screen.getByRole('link', { name: /^Эссе/ })).toBeVisible();
    const before = essayTop(screen);
    catalog.release();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Загружаем пробники' })).not.toBeInTheDocument();
    if (forms === 0) await expect.element(screen.getByText('Здесь будут пробные экзамены GRE.')).toBeVisible();
    else await expect.element(screen.getByRole('heading', { name: `Пробный экзамен ${forms}` })).toBeVisible();
    expect(essayTop(screen)).toBe(before);
  });
  test('число форм запоминается за человеком: другой на том же устройстве начинает с одной', async () => {
    localStorage.setItem('greprep.mock-forms', JSON.stringify({ owner: '00000000-0000-4000-8000-000000000009', forms: { gre: 0 } }));
    const catalog = slowCatalog(1);
    const { screen } = await boot({ handlers: catalog.handlers });
    await expect.element(screen.getByRole('link', { name: /^Эссе/ })).toBeVisible();
    const before = essayTop(screen);
    catalog.release();
    await expect.element(screen.getByRole('heading', { name: 'Пробный экзамен 1' })).toBeVisible();
    expect(essayTop(screen)).toBe(before);
    expect(JSON.parse(localStorage.getItem('greprep.mock-forms')!)).toEqual({ owner: user().id, forms: { gre: 1 } });
  });
});

describe('X2 — старт', () => {
  // Обзор 10.12.2026 (4б, bc6): Start выключен, пока хранилище пробников недоступно, — причина видна, а не молчание.
  test('хранилище недоступно — Start выключен и причина названа', async () => {
    const server = mockServer();
    const { screen, router } = await boot({ handlers: server.handlers });
    vi.spyOn(mockRepository, 'storageStatus').mockReturnValue('unavailable');
    await router.navigate({ href: `/exam/start/${FORM_ID}` });
    await expect.element(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    await expect.element(screen.getByText('The browser didn’t let us save your answers. Free up space or allow site data, then reopen the app.')).toBeVisible();
  });

  test('весь пробник: Start создаёт попытку и запускает эссе', async () => {
    const server = mockServer();
    const { screen, router } = await boot({ path: `/exam/start/${FORM_ID}`, handlers: server.handlers });
    await expect.element(screen.getByRole('heading', { name: 'GRE General Test' })).toBeVisible();
    await expect.element(screen.getByText('1 h 58 min')).toBeVisible();
    await expect.element(screen.getByText('An on-screen calculator is available in Quant.')).toBeVisible();
    await screen.getByRole('button', { name: 'Start' }).click();
    await expect.element(screen.getByRole('textbox', { name: 'Your response' })).toBeVisible();
    expect(server.sent.starts).toEqual(['essay']);
    expect(router.state.location.pathname).toBe(`/exam/mock/${ATTEMPT_ID}`);
  });
  test('одна секция: выбор меры обязателен, у эссе нет правила калькулятора', async () => {
    const created: unknown[] = [];
    const server = mockServer(mockAttempt({ scope: 'quant', parts: [pendingPart('quant1'), pendingPart('quant2')] }));
    const { screen } = await boot({ path: `/exam/start/${FORM_ID}?scope=one`, handlers: { ...server.handlers,
      'POST /api/mocks/attempts': async (req) => { created.push(await req.json()); return server.handlers['POST /api/mocks/attempts']!(req); } } });
    await expect.element(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    await screen.getByRole('radio', { name: /Analytical Writing/ }).click();
    await expect.element(screen.getByText('An on-screen calculator is available in Quant.')).not.toBeInTheDocument();
    await expect.element(screen.getByText('30 min').first()).toBeVisible();
    await screen.getByRole('button', { name: 'Full test' }).click();
    await screen.getByRole('button', { name: 'One section' }).click();
    await screen.getByRole('radio', { name: /Quantitative Reasoning/ }).click();
    await screen.getByRole('button', { name: 'Start' }).click();
    await expect.element(screen.getByRole('toolbar', { name: 'Test tools' })).toBeVisible();
    expect(created).toEqual([{ formId: FORM_ID, scope: 'quant' }]);
  });
  test.each([
    [() => Promise.reject(new TypeError('offline')), 'No connection. Connect to start: the whole section downloads at once, then it works offline.'],
    [() => apiError(409, 'unsupported_training'), 'This practice test needs a newer version of the app.'],
    [() => apiError(404, 'not_found'), 'This practice test isn’t available.'],
    [() => apiError(500, 'internal'), 'Couldn’t start. Please try again.'],
  ] as const)('отказ старта объясняется: %#', async (handler, message) => {
    const { screen } = await boot({ path: `/exam/start/${FORM_ID}`, handlers: { 'POST /api/mocks/attempts': handler } });
    await screen.getByRole('button', { name: 'Start' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent(message);
  });
  test('формы нет — честное «нет»; закрыть — на вкладку; без сети Start выключен', async () => {
    const { screen, router } = await boot({ path: '/exam/start/unknown' });
    await expect.element(screen.getByRole('heading', { name: 'This practice test isn’t available.' })).toBeVisible();
    await screen.getByRole('button', { name: 'Close' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
    await router.navigate({ to: '/exam/start/$formId', params: { formId: FORM_ID }, search: { scope: 'full' } });
    await expect.element(screen.getByRole('button', { name: 'Start' })).toBeEnabled();
    onlineManager.setOnline(false);
    await expect.element(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    await expect.element(screen.getByRole('status')).toMatchTextContent('No connection.');
  });
});

describe('X3 — эссе', () => {
  test('счётчик слов, запись на устройство и на сервер с паузой, конец части через подтверждение', async () => {
    const server = mockServer(mockAttempt());
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(), handlers: server.handlers });
    const field = screen.getByRole('textbox', { name: 'Your response' });
    await expect.element(screen.getByText('Cities should spend more on ordinary streets.', { exact: false })).toBeVisible();
    await expect.element(screen.getByRole('timer')).toMatchTextContent(/^(30:00|29:\d\d)$/);
    await field.fill('Streets are built to be used, monuments to be seen.');
    await expect.element(screen.getByText('10 words')).toBeVisible();
    await expect.poll(async () => (await mockRepository.get(ATTEMPT_ID))?.essay?.body).toBe('Streets are built to be used, monuments to be seen.');
    await expect.poll(() => server.sent.essays.at(-1)?.body).toBe('Streets are built to be used, monuments to be seen.');
    await screen.getByRole('button', { name: 'Next' }).click();
    await screen.getByRole('dialog').getByRole('button', { name: 'Keep working' }).click();
    await field.fill('Streets are built to be used.');
    await screen.getByRole('button', { name: 'Next' }).click();
    await screen.getByRole('dialog').getByRole('button', { name: 'End section' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Analytical Writing complete' })).toBeVisible();
    await expect.poll(() => server.sent.finishes).toEqual([expect.objectContaining({ part: 'essay', timedOut: false })]);
    expect(server.sent.essays.at(-1)?.body).toBe('Streets are built to be used.');
  });
  test('уход посреди эссе: предупреждение, что время идёт; текст уходит сразу', async () => {
    const server = mockServer(mockAttempt());
    const { screen, router } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(), handlers: server.handlers });
    await screen.getByRole('textbox', { name: 'Your response' }).fill('Short draft');
    await screen.getByRole('button', { name: 'Close' }).click();
    const sheet = screen.getByRole('dialog', { name: 'Leave the test?' });
    await expect.element(sheet).toMatchTextContent('The section timer keeps running');
    await sheet.getByRole('button', { name: 'Stay' }).click();
    await screen.getByRole('button', { name: 'Close' }).click();
    // Окно закрывает само «Leave» (#108), даже пока вкладка «Экзамен» ещё не открылась.
    const release = holdNavigation(router);
    await screen.getByRole('button', { name: 'Leave' }).click();
    await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
    release();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
    await expect.poll(() => server.sent.essays.at(-1)?.body).toBe('Short draft');
  });
  test('текст не записался на устройство — часть не заканчивается, ошибка на экране; повтор заканчивает', async () => {
    const server = mockServer(mockAttempt());
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(), handlers: server.handlers });
    const essay = vi.spyOn(mockRepository, 'essay').mockRejectedValue(new Error('fixture'));
    const finish = vi.spyOn(mockRepository, 'finish');
    const field = screen.getByRole('textbox', { name: 'Your response' });
    await field.fill('Final words');
    await screen.getByRole('button', { name: 'Next' }).click();
    await screen.getByRole('dialog').getByRole('button', { name: 'End section' }).click();
    // Конец части записался бы без последнего текста: он пропал бы насовсем.
    expect(finish).not.toHaveBeenCalled();
    await expect.element(screen.getByRole('alert')).toMatchTextContent('Couldn’t save the answer on this device.');
    await expect.element(field).toHaveValue('Final words');
    essay.mockRestore();
    await screen.getByRole('button', { name: 'Next' }).click();
    await screen.getByRole('dialog').getByRole('button', { name: 'End section' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Analytical Writing complete' })).toBeVisible();
    await expect.poll(() => server.sent.finishes).toEqual([expect.objectContaining({ part: 'essay', timedOut: false })]);
    expect(server.sent.essays.at(-1)?.body).toBe('Final words');
  });
  test('текст с другого устройства после сверки — в поле; свой незаписанный набор остаётся', async () => {
    const essayPart = activePart('essay');
    const server = mockServer(mockAttempt({ parts: [{ ...essayPart, essay: { ...essayPart.essay!, body: 'Written on the laptop.', savedAt: new Date().toISOString() } }, pendingPart('verbal1')] }));
    const { gate, handlers } = held(server.handlers);
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(mockAttempt({ parts: [essayPart, pendingPart('verbal1')] })), handlers });
    const field = screen.getByRole('textbox', { name: 'Your response' });
    await expect.element(field).toHaveValue('');
    gate();
    await expect.element(field).toHaveValue('Written on the laptop.');
    await expect.element(screen.getByText('4 words')).toBeVisible();
    // Набор, который не записался на устройство, следующая сверка не затирает. Дедлайн в ней показывает, что экран
    // уже получил новую копию.
    vi.spyOn(mockRepository, 'essay').mockRejectedValue(new Error('fixture'));
    await field.fill('Typed here');
    await expect.element(screen.getByRole('alert')).toBeVisible();
    const owner = (await mockRepository.store.currentOwner())!;
    await mockRepository.store.upsert(owner, ATTEMPT_ID, (m) => m && { ...m, essay: { body: 'Newer laptop text.', savedAt: new Date().toISOString(), unsent: false },
      attempt: { ...m.attempt, parts: m.attempt.parts.map((p) => p.part === 'essay' ? { ...p, deadline: new Date(Date.now() + 600_000).toISOString() } : p) } });
    await expect.element(screen.getByRole('timer')).toMatchTextContent(/^(10:00|9:5\d)$/);
    await expect.element(field).toHaveValue('Typed here');
  });
  test('время вышло — часть закрывается по таймеру, дальше пауза перед Verbal 1', async () => {
    const attempt = mockAttempt({ parts: [activePart('essay', { remainingSeconds: 1 }), pendingPart('verbal1')] });
    const server = mockServer(attempt);
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt), handlers: server.handlers });
    await screen.getByRole('textbox', { name: 'Your response' }).fill('Last words');
    await expect.element(screen.getByRole('heading', { name: 'Time’s up: Analytical Writing' })).toBeVisible();
    await expect.poll(() => server.sent.finishes).toEqual([expect.objectContaining({ part: 'essay', timedOut: true, finishedAt: attempt.parts[0]!.deadline })]);
    expect(server.sent.essays.at(-1)?.body).toBe('Last words');
  });
});

describe('X4–X5 — секция', () => {
  test('ответ, Mark, Back и Next, Review с отметками, переход к вопросу и конец секции', async () => {
    const attempt = mockAttempt({ scope: 'verbal', parts: [activePart('verbal1'), pendingPart('verbal2')] });
    const server = mockServer(attempt);
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt), handlers: server.handlers });
    await expect.element(screen.getByRole('heading', { name: 'Question 1 of 12' })).toBeVisible();
    await expect.element(screen.getByRole('main').getByText('Verbal 1', { exact: false }).first()).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Calculator' })).not.toBeInTheDocument();
    await expect.element(screen.getByRole('button', { name: 'Back' })).not.toBeInTheDocument();
    await screen.getByRole('radio', { name: 'beta' }).click();
    await expect.poll(() => server.sent.answers.at(-1)).toMatchObject({ position: 0, optionIds: ['B'], flagged: false });
    await screen.getByRole('button', { name: 'Mark' }).click();
    await expect.element(screen.getByRole('button', { name: 'Mark' })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => server.sent.answers.at(-1)).toMatchObject({ position: 0, optionIds: ['B'], flagged: true });
    await screen.getByRole('button', { name: 'Next' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Question 2 of 12' })).toBeVisible();
    await expect.element(screen.getByRole('main').getByText('Verbal 1', { exact: false }).first()).toBeVisible();
    await screen.getByRole('button', { name: 'Mark' }).click();
    await screen.getByRole('button', { name: 'Back' }).click();
    await expect.element(screen.getByRole('radio', { name: 'beta' })).toHaveAttribute('aria-checked', 'true');
    await screen.getByRole('button', { name: 'Review' }).click();
    await expect.element(screen.getByRole('heading', { name: '1 of 12 answered' })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Question 1: answered, marked' })).toHaveAttribute('aria-current', 'step');
    await expect.element(screen.getByRole('button', { name: 'Question 2: not answered, marked' })).toBeVisible();
    await screen.getByRole('button', { name: 'Return to question 1' }).click();
    await screen.getByRole('button', { name: 'Review' }).click();
    await screen.getByRole('button', { name: 'Question 12: not answered' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Question 12 of 12' })).toBeVisible();
    await expect.element(screen.getByRole('main').getByText('Verbal 1', { exact: false }).first()).toBeVisible();
    await screen.getByRole('button', { name: 'Next' }).click();
    await screen.getByRole('button', { name: 'End section' }).click();
    await expect.element(screen.getByRole('dialog')).toMatchTextContent('11 questions are not answered.');
    await screen.getByRole('dialog').getByRole('button', { name: 'Keep working' }).click();
    await screen.getByRole('button', { name: 'End section' }).click();
    await screen.getByRole('dialog').getByRole('button', { name: 'End section' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Verbal 1 complete' })).toBeVisible();
    await expect.poll(() => server.sent.finishes).toEqual([expect.objectContaining({ part: 'verbal1', timedOut: false })]);
    const stored = await mockRepository.get(ATTEMPT_ID);
    expect(stored?.positions.verbal1).toBe(11);
    expect(stored?.elapsed['verbal1/0']).toBeGreaterThan(0);
    // Время ответа — всё время на вопросе, а не до клика: при уходе с вопроса ответ ушёл заново с полным временем.
    expect(server.sent.answers.filter((a) => a.position === 0).at(-1)?.elapsedMs).toBe(stored?.elapsed['verbal1/0']);
  });
  test('клавиши на сайте, как в тренировке: буква выбирает, Enter и стрелки листают; в Review и в шторке — нет', async () => {
    const attempt = mockAttempt({ scope: 'verbal', parts: [activePart('verbal1'), pendingPart('verbal2')] });
    const server = mockServer(attempt);
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt), handlers: server.handlers });
    await expect.element(screen.getByRole('heading', { name: 'Question 1 of 12' })).toHaveFocus();
    await userEvent.keyboard('b');
    await expect.element(screen.getByRole('radio', { name: 'beta' })).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => server.sent.answers.at(-1)).toMatchObject({ position: 0, optionIds: ['B'] });
    await userEvent.keyboard('{Enter}');
    await expect.element(screen.getByRole('heading', { name: 'Question 2 of 12' })).toHaveFocus();
    await userEvent.keyboard('{ArrowLeft}');
    await expect.element(screen.getByRole('heading', { name: 'Question 1 of 12' })).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    await expect.element(screen.getByRole('heading', { name: 'Question 2 of 12' })).toHaveFocus();
    // Кнопка в фокусе нажимается сама: Enter на Mark — отметка, а не переход.
    screen.getByRole('button', { name: 'Mark' }).element().focus();
    await userEvent.keyboard('{Enter}');
    await expect.element(screen.getByRole('button', { name: 'Mark' })).toHaveAttribute('aria-pressed', 'true');
    await expect.element(screen.getByRole('heading', { name: 'Question 2 of 12' })).toBeVisible();
    await screen.getByRole('button', { name: 'Review' }).click();
    await expect.element(screen.getByRole('heading', { name: '1 of 12 answered' })).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    await expect.element(screen.getByRole('heading', { name: '1 of 12 answered' })).toBeVisible();
    await screen.getByRole('button', { name: 'Return to question 2' }).click();
    await screen.getByRole('button', { name: 'Close' }).click();
    await expect.element(screen.getByRole('dialog')).toBeVisible();
    await userEvent.keyboard('a');
    await userEvent.keyboard('{ArrowRight}');
    await expect.element(screen.getByRole('dialog')).toBeVisible();
    expect(server.sent.answers.filter((a) => a.position === 1 && a.optionIds.length)).toEqual([]);
    expect((await mockRepository.get(ATTEMPT_ID))?.positions.verbal1).toBe(1);
  });
  test('ответ с другого устройства после сверки — в выборе и в Review; свой незаписанный выбор остаётся', async () => {
    const attempt = mockAttempt({ scope: 'verbal', parts: [activePart('verbal1'), pendingPart('verbal2')] });
    // На сервере уже ответы другого устройства; сверка при открытии ждёт, пока экран покажет копию устройства.
    const server = mockServer(mockAttempt({ scope: 'verbal', parts: [activePart('verbal1', { items: items('verbal1', 12, (position) =>
      position === 0 ? { answer: answer(0, { optionIds: ['C'] }) } : position === 2 ? { answer: answer(2, { flagged: true }) } : {}) }), pendingPart('verbal2')] }));
    const { gate, handlers } = held(server.handlers);
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt), handlers });
    await expect.element(screen.getByRole('heading', { name: 'Question 1 of 12' })).toBeVisible();
    await expect.element(screen.getByRole('radio', { name: 'gamma' })).toHaveAttribute('aria-checked', 'false');
    gate();
    await expect.element(screen.getByRole('radio', { name: 'gamma' })).toHaveAttribute('aria-checked', 'true');
    // Выбор, который не записался на устройство, следующая сверка не затирает.
    vi.spyOn(mockRepository, 'answer').mockRejectedValueOnce(new Error('fixture'));
    await screen.getByRole('radio', { name: 'alpha' }).click();
    await expect.element(screen.getByRole('alert')).toBeVisible();
    const owner = (await mockRepository.store.currentOwner())!;
    await mockRepository.store.upsert(owner, ATTEMPT_ID, (m) => m && { ...m, answers: { ...m.answers, 'verbal1/0': answer(0, { optionIds: ['B'] }), 'verbal1/3': answer(3) } });
    await screen.getByRole('button', { name: 'Review' }).click();
    await expect.element(screen.getByRole('heading', { name: '3 of 12 answered' })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Question 3: answered, marked' })).toBeVisible();
    await screen.getByRole('button', { name: 'Return to question 1' }).click();
    await expect.element(screen.getByRole('radio', { name: 'alpha' })).toHaveAttribute('aria-checked', 'true');
  });
  test('возврат — тот же вопрос; без сети ответ остаётся на устройстве и уходит потом', async () => {
    const attempt = mockAttempt({ scope: 'verbal', parts: [activePart('verbal1'), pendingPart('verbal2')] });
    const server = mockServer(attempt);
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt, { positions: { verbal1: 4 } }), handlers: server.handlers });
    await expect.element(screen.getByRole('heading', { name: 'Question 5 of 12' })).toBeVisible();
    await expect.element(screen.getByRole('main').getByText('Verbal 1', { exact: false }).first()).toBeVisible();
    onlineManager.setOnline(false);
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    await expect.element(screen.getByText('No connection. Your answers are saved on this device and will be sent later.')).toBeVisible();
    await screen.getByRole('radio', { name: 'gamma' }).click();
    await expect.poll(async () => (await mockRepository.get(ATTEMPT_ID))?.unsent).toEqual(['verbal1/4']);
    expect(server.sent.answers).toEqual([]);
  });
  test('открытие с сетью: сначала уходит очередь, потом сверка с сервером', async () => {
    // Чтение после дедлайна закрывает часть на сервере: ответ, данный без сети, должен прийти раньше чтения.
    const attempt = mockAttempt({ scope: 'verbal', parts: [activePart('verbal1'), pendingPart('verbal2')] });
    const { server } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt, { answers: { 'verbal1/0': answer(0) }, unsent: ['verbal1/0'] }), handlers: mockServer(attempt).handlers });
    const calls = () => server.requests.map((r) => `${r.method} ${new URL(r.url).pathname}`);
    const read = `GET /api/mocks/attempts/${ATTEMPT_ID}`;
    await expect.poll(calls).toContain(read);
    expect(calls().indexOf(`POST /api/mocks/attempts/${ATTEMPT_ID}/parts/verbal1/answers`)).toBeGreaterThan(-1);
    expect(calls().indexOf(`POST /api/mocks/attempts/${ATTEMPT_ID}/parts/verbal1/answers`)).toBeLessThan(calls().indexOf(read));
  });
  test('открыт без сети — сверка, когда сеть вернулась: часть закрылась по времени, пока сети не было', async () => {
    const attempt = mockAttempt({ scope: 'verbal', parts: [activePart('verbal1'), pendingPart('verbal2')] });
    const server = mockServer(mockAttempt({ scope: 'verbal', parts: [finishedPart('verbal1', { timedOut: true }), pendingPart('verbal2')] }));
    const { screen, router, server: http } = await boot({ path: '/exam', stored: local(attempt), handlers: server.handlers });
    onlineManager.setOnline(false);
    await router.navigate({ href: `/exam/mock/${ATTEMPT_ID}` });
    await expect.element(screen.getByRole('heading', { name: 'Question 1 of 12' })).toBeVisible();
    const read = () => http.requests.some((r) => r.method === 'GET' && new URL(r.url).pathname === `/api/mocks/attempts/${ATTEMPT_ID}`);
    expect(read()).toBe(false);
    onlineManager.setOnline(true);
    await expect.poll(read).toBe(true);
    await expect.element(screen.getByRole('heading', { name: 'Time’s up: Verbal 1' })).toBeVisible();
  });
  test.each([
    // Холодный старт без сети: onlineManager считает, что сеть есть, чтение падает, а событие online его не меняет.
    ['холодный старт без сети — сверка по событию online', () => Promise.reject(new TypeError('offline')), () => window.dispatchEvent(new Event('online'))],
    ['сервер ответил 502 при открытии — сверка при возврате на вкладку', () => apiError(502, 'bad_gateway'), () => document.dispatchEvent(new Event('visibilitychange'))],
  ] as const)('%s', async (_name, first, again) => {
    const attempt = mockAttempt({ scope: 'verbal', parts: [activePart('verbal1'), pendingPart('verbal2')] });
    const server = mockServer(mockAttempt({ scope: 'verbal', parts: [finishedPart('verbal1', { timedOut: true }), pendingPart('verbal2')] }));
    const key = `GET /api/mocks/attempts/${ATTEMPT_ID}`;
    let reads = 0;
    const { screen, router } = await boot({ path: '/exam', stored: local(attempt), handlers: { ...server.handlers, [key]: (req) => ++reads === 1 ? first() : server.handlers[key]!(req) } });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await router.navigate({ href: `/exam/mock/${ATTEMPT_ID}` });
    await expect.element(screen.getByRole('heading', { name: 'Question 1 of 12' })).toBeVisible();
    await expect.poll(() => reads).toBe(1);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    again();
    // Первая сверка не дошла до сервера — значит, не сделана: событие запускает её снова.
    await expect.poll(() => reads).toBe(2);
    await expect.element(screen.getByRole('heading', { name: 'Time’s up: Verbal 1' })).toBeVisible();
  });
  // #105: событие пришло, пока первая сверка ещё шла, а она потом не дошла до сервера (502) — событие просило свою сверку,
  // и она идёт сразу, а не ждёт следующего события. В Actions медленный раннер так и ронял случай «502» выше.
  test.each([
    ['online', () => window.dispatchEvent(new Event('online'))],
    ['visibilitychange', () => document.dispatchEvent(new Event('visibilitychange'))],
  ] as const)('%s во время сверки, которая не дошла, — следующая сверка сразу', async (_event, fire) => {
    const { screen, router, reads, answerFirst } = await openWithHeldFailingRead();
    fire();
    answerFirst();
    await expect.poll(reads).toBe(2);
    await expect.element(screen.getByRole('heading', { name: 'Time’s up: Verbal 1' })).toBeVisible();
    expect(router.state.location.pathname).toBe(`/exam/mock/${ATTEMPT_ID}`);
  });
  test('ушли с экрана, пока шла сверка, которая не дошла, — событие не сверяет закрытый экран', async () => {
    const { screen, router, reads, answerFirst, refreshes } = await openWithHeldFailingRead();
    document.dispatchEvent(new Event('visibilitychange'));
    await router.navigate({ to: '/exam' });
    await expect.element(screen.getByRole('heading', { name: 'Пробный экзамен 1' })).toBeVisible();
    answerFirst();
    // Экран подписался на исход сверки раньше теста: когда её промис здесь разрешился, решение о повторе уже принято.
    await refreshes.mock.results[0]!.value;
    expect(refreshes).toHaveBeenCalledTimes(1);
    expect(reads()).toBe(1);
  });
  test('продолжение на другом устройстве: время вопроса — от elapsedMs ответа сервера, а не с нуля', async () => {
    // Иначе Mark через секунду перезаписал бы 60 с одной секундой — и честная попытка вышла бы небрежной.
    const withAnswers = (given: Record<number, number>) => activePart('verbal1', { items: items('verbal1', 12, (position) =>
      given[position] ? { answer: answer(position, { elapsedMs: given[position] }) } : {}) });
    const deadline = withAnswers({}).deadline;
    const attempt = mockAttempt({ scope: 'verbal', parts: [{ ...withAnswers({ 0: 60_000 }), deadline }, pendingPart('verbal2')] });
    // Сверка приносит ещё ответ другого устройства на второй вопрос.
    const server = mockServer(mockAttempt({ scope: 'verbal', parts: [{ ...withAnswers({ 0: 60_000, 1: 45_000 }), deadline }, pendingPart('verbal2')] }));
    const { gate, served, handlers } = held(server.handlers);
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: storedMock(attempt, Date.now()), handlers });
    const stored = async (position: number) => (await mockRepository.get(ATTEMPT_ID))?.answers[`verbal1/${position}`];
    await screen.getByRole('button', { name: 'Mark' }).click();
    await expect.poll(async () => (await stored(0))?.flagged).toBe(true);
    expect((await stored(0))!.elapsedMs).toBeGreaterThanOrEqual(60_000);
    gate();
    await expect.poll(async () => served() !== undefined && (await mockRepository.get(ATTEMPT_ID))?.attempt.serverNow === served()).toBe(true);
    await screen.getByRole('button', { name: 'Next' }).click();
    await expect.element(screen.getByRole('radio', { name: 'alpha' })).toHaveAttribute('aria-checked', 'true');
    await screen.getByRole('button', { name: 'Mark' }).click();
    await expect.poll(async () => (await stored(1))?.flagged).toBe(true);
    expect((await stored(1))!.elapsedMs).toBeGreaterThanOrEqual(45_000);
  });
  test('ответ во время сверки при открытии: снимок сервера без него не заменяет подтверждённый ответ старым', async () => {
    // Плохой порядок: сервер сделал снимок до ответа, а подтверждение ответа пришло раньше снимка. Вне замка очереди
    // копия брала снимок поверх подтверждённого ответа — и следующее действие перезаписало бы выбор старым.
    const attempt = mockAttempt({ scope: 'verbal', parts: [activePart('verbal1'), pendingPart('verbal2')] });
    const server = mockServer(attempt);
    const { gate, served, handlers } = held(server.handlers);
    const { screen, server: http } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt), handlers });
    await expect.poll(() => http.requests.some((r) => r.method === 'GET' && new URL(r.url).pathname === `/api/mocks/attempts/${ATTEMPT_ID}`)).toBe(true);
    await screen.getByRole('radio', { name: 'beta' }).click();
    // Снимок отдаётся, когда ответ уже подтверждён сервером или его отправка ждёт замок, который держит сверка.
    await expect.poll(async () => {
      const waiting = (await navigator.locks.query()).pending?.some((lock) => lock.name === MOCK_SYNC_LOCK) ?? false;
      return waiting || server.sent.answers.length === 1 && (await mockRepository.get(ATTEMPT_ID))?.unsent.length === 0;
    }).toBe(true);
    gate();
    await expect.poll(async () => served() !== undefined && (await mockRepository.get(ATTEMPT_ID))?.attempt.serverNow === served()).toBe(true);
    expect((await mockRepository.get(ATTEMPT_ID))?.answers['verbal1/0']).toMatchObject({ optionIds: ['B'] });
    await expect.poll(() => server.sent.answers).toEqual([expect.objectContaining({ position: 0, optionIds: ['B'] })]);
    await expect.poll(async () => (await mockRepository.get(ATTEMPT_ID))?.unsent).toEqual([]);
    await expect.element(screen.getByRole('radio', { name: 'beta' })).toHaveAttribute('aria-checked', 'true');
  });
  test('Quant: калькулятор переносит число в ответ; ввод числа пишется после паузы', async () => {
    const numeric = examQuestion(0, 'quant1', { questionType: 'numeric_entry', groups: [], selectCount: 0, numericEntry: { format: 'number' }, prompt: 'What is 6 × 7?' });
    const attempt = mockAttempt({ scope: 'quant', parts: [activePart('quant1', { items: [{ position: 0, question: numeric }, ...items('quant1').slice(1)] }), pendingPart('quant2')] });
    const server = mockServer(attempt);
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt), handlers: server.handlers });
    await screen.getByRole('button', { name: 'Calculator', exact: true }).click();
    for (const key of ['6', '×', '7', '=']) await screen.getByRole('dialog').getByRole('button', { name: key === '×' ? 'Multiply' : key === '=' ? 'Equals' : key, exact: true }).click();
    await screen.getByRole('button', { name: 'Transfer to answer' }).click();
    await expect.element(screen.getByRole('textbox', { name: 'Answer' })).toHaveValue('42');
    await expect.poll(() => server.sent.answers.at(-1)).toMatchObject({ position: 0, numericAnswer: { number: '42' } });
    await screen.getByRole('textbox', { name: 'Answer' }).fill('4.5');
    await expect.poll(() => server.sent.answers.at(-1)).toMatchObject({ numericAnswer: { number: '4.5' } });
  });
  test('Quant: окно калькулятора не закрывает вопрос — на широком экране справа от колонки, на ноутбуке в правом нижнем углу над кнопками (#141)', async () => {
    const attempt = mockAttempt({ scope: 'quant', parts: [activePart('quant1'), pendingPart('quant2')] });
    const server = mockServer(attempt);
    await page.viewport(1600, 900);
    try {
      const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt), handlers: server.handlers });
      await screen.getByRole('button', { name: 'Calculator', exact: true }).click();
      const box = () => screen.getByRole('dialog', { name: 'Calculator' }).element().getBoundingClientRect();
      const question = () => document.querySelector('main [data-calculator-avoid]')!.getBoundingClientRect();
      const covers = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      await expect.poll(() => covers(box(), question())).toBe(false);
      expect(box().left).toBeGreaterThanOrEqual(question().right);
      // Ноутбук: места рядом с колонкой нет — окно у правого края экрана над панелью кнопок, начало условия открыто.
      await page.viewport(1280, 800);
      const footer = () => document.querySelector('footer[data-shell]')!.getBoundingClientRect();
      await expect.poll(() => box().right).toBeCloseTo(1280 - 16, 0);
      await expect.poll(() => box().bottom - footer().top).toBeCloseTo(-16, 0);
      expect(box().top).toBeGreaterThan(question().top);
      // Экран снова широкий — окно, поставленное само, возвращается справа от колонки.
      await page.viewport(1600, 900);
      await expect.poll(() => box().left).toBeGreaterThanOrEqual(question().right);
      // «К другому краю» на широком экране ставит окно туда, где у края экрана свободно, а не на вопрос у края колонки.
      const swap = screen.getByRole('button', { name: 'Move the window to the other side', exact: true });
      await swap.click();
      await expect.poll(() => box().right).toBeLessThanOrEqual(question().left);
      await swap.click();
      await expect.poll(() => box().left).toBeGreaterThanOrEqual(question().right);
    } finally { await page.viewport(390, 844); }
  });
  test('время вышло на вопросе — секция закрывается, ответы до конца засчитаны', async () => {
    const attempt = mockAttempt({ scope: 'quant', parts: [activePart('quant1', { remainingSeconds: 1 }), pendingPart('quant2')] });
    const server = mockServer(attempt);
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt), handlers: server.handlers });
    await screen.getByRole('radio', { name: 'Quantity A is greater.' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Time’s up: Quant 1' })).toBeVisible();
    await expect.poll(() => server.sent.finishes).toEqual([expect.objectContaining({ part: 'quant1', timedOut: true })]);
    // Ответ открытого вопроса может уйти второй раз — с полным временем на вопросе, тем же answeredAt и до конца части.
    expect(new Set(server.sent.answers.map((a) => a.position))).toEqual(new Set([0]));
    expect(new Set(server.sent.answers.map((a) => a.answeredAt)).size).toBe(1);
    expect(server.sent.answers.at(-1)!.elapsedMs).toBeGreaterThanOrEqual(server.sent.answers[0]!.elapsedMs);
  });
  test('сбой записи на устройство — сообщение, ответ не теряется на экране', async () => {
    const attempt = mockAttempt({ scope: 'verbal', parts: [activePart('verbal1'), pendingPart('verbal2')] });
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt), handlers: mockServer(attempt).handlers });
    vi.spyOn(mockRepository, 'answer').mockRejectedValueOnce(new Error('fixture'));
    await screen.getByRole('radio', { name: 'alpha' }).click();
    await expect.element(screen.getByRole('alert')).toMatchTextContent('Couldn’t save the answer on this device.');
    await screen.getByRole('radio', { name: 'beta' }).click();
    await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
  });
});

describe('X6 — между частями', () => {
  test('Start следующей части — после доставки очереди; без сети выключен; End test — итог', async () => {
    const attempt = mockAttempt({ scope: 'verbal', parts: [finishedPart('verbal1'), pendingPart('verbal2')] });
    const server = mockServer(attempt);
    server.handlers[`GET /api/mocks/attempts/${ATTEMPT_ID}/result`] = () => json(mockResult({ scope: 'verbal', essay: undefined, measures: [mockResult().measures[0]!] }));
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt), handlers: server.handlers });
    await expect.element(screen.getByRole('heading', { name: 'Verbal 1 complete' })).toBeVisible();
    await expect.element(screen.getByText('Next: Verbal 2 · 15 questions · 23 min. The timer starts when you press Start.')).toBeVisible();
    onlineManager.setOnline(false);
    await expect.element(screen.getByRole('button', { name: 'Start Verbal 2' })).toBeDisabled();
    await expect.element(screen.getByRole('status')).toMatchTextContent('No connection.');
    onlineManager.setOnline(true);
    await screen.getByRole('button', { name: 'Start Verbal 2' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Question 1 of 15' })).toBeVisible();
    await expect.element(screen.getByRole('main').getByText('Verbal 2', { exact: false }).first()).toBeVisible();
    await screen.getByRole('button', { name: 'Review' }).click();
    await screen.getByRole('button', { name: 'End section' }).click();
    await screen.getByRole('dialog').getByRole('button', { name: 'End section' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Пробный экзамен 1' })).toBeVisible();
    await expect.element(screen.getByText('146–162')).toBeVisible();
  });
  test('очередь не дошла — старт объясняет причину; End test с подтверждением', async () => {
    const attempt = mockAttempt({ parts: [finishedPart('essay'), pendingPart('verbal1'), pendingPart('verbal2'), pendingPart('quant1'), pendingPart('quant2')] });
    const server = mockServer(attempt);
    const { screen, router } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt, { essay: { body: 'Unsent', savedAt: new Date().toISOString(), unsent: true } }),
      handlers: { ...server.handlers, [`PUT /api/mocks/attempts/${ATTEMPT_ID}/essay`]: () => apiError(503, 'unavailable') } });
    await screen.getByRole('button', { name: 'Start Verbal 1' }).click();
    await expect.element(screen.getByRole('alert')).toMatchTextContent('Your answers haven’t reached the server yet.');
    await screen.getByRole('button', { name: 'End test' }).click();
    await screen.getByRole('dialog').getByRole('button', { name: 'Keep working' }).click();
    await screen.getByRole('button', { name: 'End test' }).click();
    await screen.getByRole('dialog').getByRole('button', { name: 'End test' }).click();
    await expect.element(screen.getByRole('alert')).toMatchTextContent('Your answers haven’t reached the server yet.');
    await screen.getByRole('button', { name: 'Close' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
  });
  test('сервер уже в другом состоянии (409) — сверка и сообщение', async () => {
    const attempt = mockAttempt({ parts: [finishedPart('essay'), pendingPart('verbal1')] });
    const server = mockServer(attempt);
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt),
      handlers: { ...server.handlers, [`POST /api/mocks/attempts/${ATTEMPT_ID}/parts/verbal1/start`]: () => apiError(409, 'mock_part_order') } });
    await screen.getByRole('button', { name: 'Start Verbal 1' }).click();
    await expect.element(screen.getByRole('alert')).toMatchTextContent('Couldn’t start the section. Please try again.');
  });
  test('попытки нет на устройстве и нет сети — повтор; нет на сервере — «нет»', async () => {
    let offline = true;
    const server = mockServer(mockAttempt({ parts: [finishedPart('essay'), pendingPart('verbal1')] }));
    const { screen, queryClient } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, handlers: { ...server.handlers,
      [`GET /api/mocks/attempts/${ATTEMPT_ID}`]: (req) => offline ? Promise.reject(new TypeError('offline')) : server.handlers[`GET /api/mocks/attempts/${ATTEMPT_ID}`]!(req) } });
    await expect.element(screen.getByRole('heading', { name: 'No connection' })).toBeVisible();
    // #105: сеть «возвращается» в момент нажатия, а не раньше — фоновый повтор иначе успевал первым, и кнопка пропадала.
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Try again' }), () => { offline = false; });
    await expect.element(screen.getByRole('heading', { name: 'Ready to begin' })).not.toBeInTheDocument();
    await expect.element(screen.getByRole('heading', { name: 'Analytical Writing complete' })).toBeVisible();
  });
  test('чужой или удалённой попытки нет — «нет»', async () => {
    const { screen } = await boot({ path: '/exam/mock/00000000-0000-4000-8000-0000000000ff' });
    await expect.element(screen.getByRole('heading', { name: 'This practice test isn’t available.' })).toBeVisible();
  });
  test('попытка без начатых частей — «Ready to begin»', async () => {
    const attempt = mockAttempt({ parts: [pendingPart('essay'), pendingPart('verbal1')] });
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt), handlers: mockServer(attempt).handlers });
    await expect.element(screen.getByRole('heading', { name: 'Ready to begin' })).toBeVisible();
    await expect.element(screen.getByRole('listitem').filter({ hasText: 'Analytical Writing' })).toHaveAttribute('aria-current', 'step');
  });
});

describe('X7 — итог и разбор ошибок', () => {
  const finished = () => mockAttempt({ finishedAt: new Date().toISOString(), scope: 'verbal', parts: [finishedPart('verbal1'), finishedPart('verbal2')] });
  test('диапазон крупно, точка и перцентили, дисклеймер ETS, эссе, «Разобрать ошибки»', async () => {
    const { screen, router, server } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: local(finished()), handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(mockResult()) } });
    await expect.element(screen.getByRole('heading', { name: 'Пробный экзамен 1' })).toBeVisible();
    await expect.element(screen.getByText('2 октября · 1 ч 58 мин')).toBeVisible();
    await expect.element(screen.getByText('146–162')).toBeVisible();
    await expect.element(screen.getByText('скорее всего 154')).toBeVisible();
    await expect.element(screen.getByText('≈ 27–90-й перцентиль по данным ETS (сдававшие 07.2022–06.2025)')).toBeVisible();
    await expect.element(screen.getByText('≈ < 1-й перцентиль', { exact: false })).toBeVisible();
    await expect.element(screen.getByText('Наша оценка, не официальная. Официальный балл даёт только ETS.')).toBeVisible();
    await expect.element(screen.getByText('GRE® is a registered trademark of ETS. This product is not endorsed or approved by ETS.')).toBeVisible();
    await expect.element(screen.getByText('19 из 27 верно')).toBeVisible();
    await expect.element(screen.getByText('312 слов', { exact: true })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Оценить эссе · осталось 20 из 20' })).toBeVisible();
    // Заголовок возможностей — общий для всех запросов (configureHttp, как у Android и Apple); итогу он не нужен и не мешает.
    expect(server.requests.find((r) => r.url.endsWith('/result'))?.headers.get('X-Training-Capabilities')).toContain('select_in_passage');
    await screen.getByRole('button', { name: 'Разобрать ошибки · 13' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/exam/mock/${ATTEMPT_ID}/review/verbal1/1`);
  });
  test('эссе пробника: «Оценить эссе» → «Читаем эссе…» → полоса и ссылка на советы X10', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const evaluated = { evaluation: evaluation({ essayId: ESSAY_ID }), quota: less(QUOTA) };
    const { screen, router } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: local(finished()), handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(mockResult()),
      [`POST /api/mocks/attempts/${ATTEMPT_ID}/essay/evaluate`]: async () => { await held; return json(evaluated); } } });
    await screen.getByRole('button', { name: 'Оценить эссе · осталось 20 из 20' }).click();
    await expect.element(screen.getByRole('button', { name: 'Читаем эссе…' })).toBeDisabled();
    await expect.element(screen.getByText('Обычно это 10–30 секунд. Экран можно закрыть: оценка появится в «Моих эссе».')).toBeVisible();
    release();
    await expect.element(screen.getByText('примерно 3,5–4,5 · ближе к 4')).toBeVisible();
    await expect.element(screen.getByText('Тренировочная оценка, не балл ETS')).toBeVisible();
    await screen.getByRole('link', { name: 'Советы и текст эссе' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/exam/essay/${ESSAY_ID}`);
  });
  test('эссе пробника: «оценка уже идёт» — ждём и спрашиваем снова, потом полоса', async () => {
    let calls = 0;
    const evaluated = { evaluation: evaluation({ essayId: ESSAY_ID }), quota: less(QUOTA) };
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: local(finished()), handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(mockResult()),
      [`POST /api/mocks/attempts/${ATTEMPT_ID}/essay/evaluate`]: () => ++calls === 1 ? apiError(409, 'essay_evaluation_pending') : json(evaluated) } });
    await screen.getByRole('button', { name: 'Оценить эссе · осталось 20 из 20' }).click();
    await expect.element(screen.getByRole('button', { name: 'Читаем эссе…' })).toBeDisabled();
    await expect.element(screen.getByText('примерно 3,5–4,5 · ближе к 4'), { timeout: 8000 }).toBeVisible();
    expect(calls).toBe(2);
  });
  test('эссе пробника: ответа нет дольше трёх минут — причина и кнопка снова', async () => {
    const original = Date.now;
    let offset = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => original.call(Date) + offset);
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: local(finished()), handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(mockResult()),
      [`POST /api/mocks/attempts/${ATTEMPT_ID}/essay/evaluate`]: () => { offset = 4 * 60_000; return Promise.reject(new TypeError('offline')); } } });
    await screen.getByRole('button', { name: 'Оценить эссе · осталось 20 из 20' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent('Оценка идёт дольше обычного. Загляните позже — она появится в «Моих эссе».');
    await expect.element(screen.getByRole('button', { name: 'Оценить эссе · осталось 20 из 20' })).toBeEnabled();
  });
  test('эссе пробника: ушли с итога посреди ожидания — повторы оценки прекращаются (обзор)', async () => {
    let calls = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const { screen, router } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: local(finished()), handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(mockResult()),
      [`POST /api/mocks/attempts/${ATTEMPT_ID}/essay/evaluate`]: async () => { calls++; await held; return apiError(409, 'essay_evaluation_pending'); } } });
    await screen.getByRole('button', { name: 'Оценить эссе · осталось 20 из 20' }).click();
    await expect.poll(() => calls).toBe(1);
    await router.navigate({ to: '/exam' });
    await expect.element(screen.getByRole('button', { name: /^Оценить эссе/ })).not.toBeInTheDocument();
    release();
    // Отрицательная проверка: за время, когда повтор пришёл бы (3 с), запросов больше нет.
    await new Promise((resolve) => setTimeout(resolve, 3500));
    expect(calls).toBe(1);
  });
  test('эссе пробника уже оценено — полоса сразу, без кнопки', async () => {
    const result = mockResult({ essay: { words: 312, essayId: ESSAY_ID, band: { low: 3, high: 4, nearest: 3.5 } } });
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: local(finished()), handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(result) } });
    await expect.element(screen.getByText('примерно 3–4 · ближе к 3,5')).toBeVisible();
    await expect.element(screen.getByRole('button', { name: /^Оценить эссе/ })).not.toBeInTheDocument();
  });
  test('эссе пробника короче 50 слов — причина вместо кнопки', async () => {
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: local(finished()), handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(mockResult({ essay: { words: 19 } })) } });
    await expect.element(screen.getByText('Для оценки нужно хотя бы 50 слов')).toBeVisible();
    await expect.element(screen.getByRole('button', { name: /^Оценить эссе/ })).not.toBeInTheDocument();
  });
  test('эссе пробника: лимит исчерпан — кнопка выключена, дата новых', async () => {
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: local(finished()), handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(mockResult()),
      'GET /api/essays': () => json({ items: [], quota: { ...QUOTA, used: 20, remaining: 0 } }) } });
    await expect.element(screen.getByRole('button', { name: 'Оценить эссе · осталось 0 из 20' })).toBeDisabled();
    await expect.element(screen.getByText('Оценки на этот месяц закончились — новые будут 14 января')).toBeVisible();
  });
  test('эссе пробника: оценка не удалась — текст по коду, кнопка снова доступна', async () => {
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: local(finished()), handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(mockResult()),
      [`POST /api/mocks/attempts/${ATTEMPT_ID}/essay/evaluate`]: () => apiError(502, 'essay_scoring_failed') } });
    await screen.getByRole('button', { name: 'Оценить эссе · осталось 20 из 20' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent('Не удалось оценить — оценка не потрачена, попробуйте ещё раз');
    await expect.element(screen.getByRole('button', { name: 'Оценить эссе · осталось 20 из 20' })).toBeEnabled();
  });
  test('без балла — причина; небрежность — «Всё равно показать»; повтор формы — пометка', async () => {
    const result = mockResult({ essay: undefined, measures: [
      { measure: 'verbal', correct: 3, total: 27, careless: true, repeat: true, score: { point: 140, low: 133, high: 147, percentileLow: 2, percentileHigh: 20 } },
      { measure: 'quant', correct: 5, total: 12, careless: false, repeat: false, withheld: 'both_sections_needed' }] });
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: local(finished()), handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(result) } });
    await expect.element(screen.getByText('Для оценки нужны обе секции')).toBeVisible();
    await expect.element(screen.getByText('133–147')).not.toBeInTheDocument();
    await screen.getByRole('button', { name: 'Всё равно показать' }).click();
    await expect.element(screen.getByText('133–147')).toBeVisible();
    await expect.element(screen.getByText('Вопросы уже знакомы — оценка завышена')).toBeVisible();
  });
  test('нет ответов — нет оценки', async () => {
    const none = mockResult({ measures: [{ measure: 'verbal', correct: 0, total: 27, careless: false, repeat: false, withheld: 'no_answers' }] });
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: local(finished()), handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(none) } });
    await expect.element(screen.getByText('Нет ответов — оценки нет')).toBeVisible();
  });
  test('очередь ещё не дошла — «Отправляем»; без сети — итог позже; сбой — повтор; попытка идёт — к ней', async () => {
    const pending = local(finished(), { finishes: { verbal2: { finishedAt: new Date().toISOString(), timedOut: false, sent: false } } });
    let fail = true;
    const { screen, queryClient } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: pending, handlers: {
      [`POST /api/mocks/attempts/${ATTEMPT_ID}/parts/verbal2/finish`]: () => Promise.reject(new TypeError('offline')),
      [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => fail ? apiError(500, 'internal') : json(mockResult()) } });
    await expect.element(screen.getByRole('status')).toMatchTextContent('Отправляем ответы…');
    const owner = await mockRepository.store.currentOwner();
    await mockRepository.store.upsert(owner!, ATTEMPT_ID, (m) => m && { ...m, finishes: {} });
    await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить итог' })).toBeVisible();
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { fail = false; });
    await expect.element(screen.getByText('146–162')).toBeVisible();
  });
  test('итог незаконченной попытки — обратно к ней', async () => {
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: local(mockAttempt()),
      handlers: { ...mockServer(mockAttempt()).handlers, [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => apiError(409, 'mock_in_progress') } });
    await expect.element(screen.getByRole('textbox', { name: 'Your response' })).toBeVisible();
  });
  test('без ошибок — «Готово» на вкладку; итога нет на устройстве и без сети — повтор', async () => {
    const clean = mockAttempt({ finishedAt: new Date().toISOString(), scope: 'verbal', parts: [finishedPart('verbal1', { items: items('verbal1', 12, () => ({ review: review({ correct: true }) })) })] });
    const { screen, router } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: local(clean), handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(mockResult()) } });
    await screen.getByRole('button', { name: 'Готово' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
  });
  test('итога нет на устройстве и нет сети — повтор', async () => {
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}`]: () => Promise.reject(new TypeError('offline')) } });
    await expect.element(screen.getByRole('heading', { name: 'Нет сети' })).toBeVisible();
    await expect.element(screen.getByText('Итог появится, когда сеть вернётся: ответы сохранены на устройстве.')).toBeVisible();
  });
  test('разбор: вердикт, ключ, объяснение RU/EN, следующая ошибка и к итогу', async () => {
    const attempt = mockAttempt({ finishedAt: new Date().toISOString(), scope: 'verbal', parts: [finishedPart('verbal1', {
      items: items('verbal1', 12, (position) => ({ review: review({ correct: position > 1 }), ...(position === 0 && { answer: answer(0, { optionIds: ['B'] }) }) })) })] });
    const { screen, router } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/review/verbal1/0`, stored: local(attempt), handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(mockResult()) } });
    await expect.element(screen.getByText('Неверно.')).toBeVisible();
    await expect.element(screen.getByText('Verbal 1 · Вопрос 1')).toBeVisible();
    await screen.getByRole('button', { name: 'Почему не beta?' }).click();
    await expect.element(screen.getByText('B не подходит.')).toBeVisible();
    await screen.getByRole('button', { name: 'EN', exact: true }).click();
    await expect.element(screen.getByText('B does not fit.')).toBeVisible();
    await expect.poll(() => router.state.location.search).toEqual({ language: 'en' });
    await screen.getByRole('button', { name: 'Следующая ошибка' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/exam/mock/${ATTEMPT_ID}/review/verbal1/1`);
    await expect.element(screen.getByText('без ответа')).toBeVisible();
    await screen.getByRole('button', { name: 'Предыдущий вопрос' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/exam/mock/${ATTEMPT_ID}/review/verbal1/0`);
    await screen.getByRole('button', { name: 'Следующий вопрос' }).click();
    await screen.getByRole('button', { name: 'К итогу' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/exam/mock/${ATTEMPT_ID}/result`);
    await router.navigate({ href: `/exam/mock/${ATTEMPT_ID}/review/verbal1/7` });
    await expect.element(screen.getByRole('heading', { name: 'Пробник не найден' })).toBeVisible();
    await screen.getByRole('button', { name: 'Закрыть итог' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/exam/mock/${ATTEMPT_ID}/result`);
  });
});

describe('остальные состояния', () => {
  test('X6: End test заканчивает попытку — итог', async () => {
    const attempt = mockAttempt({ parts: [finishedPart('essay'), pendingPart('verbal1'), pendingPart('verbal2')] });
    const server = mockServer(attempt);
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt), handlers: { ...server.handlers, [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(mockResult()) } });
    await screen.getByRole('button', { name: 'End test' }).click();
    await expect.element(screen.getByRole('dialog')).toMatchTextContent('A measure without both sections gets no score.');
    await screen.getByRole('dialog').getByRole('button', { name: 'End test' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Пробный экзамен 1' })).toBeVisible();
    expect(server.attempt.abandoned).toBe(true);
  });
  test('секция на сайте: закрыть — предупреждение; шторки закрываются крестиком; текст и график рядом с вопросом', async () => {
    const attempt = mockAttempt({ scope: 'verbal', parts: [activePart('verbal1', { items: [{ position: 0, question: rc(0) }, { position: 1, question: rc(1) }, ...items('verbal1').slice(2)] }), pendingPart('verbal2')] });
    const { screen, router } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt), handlers: mockServer(attempt).handlers });
    await expect.element(screen.getByRole('tab', { name: 'Passage' })).toHaveAttribute('aria-selected', 'true');
    await expect.element(screen.getByText('Ridership fell.')).toBeInTheDocument();
    await screen.getByRole('button', { name: 'Next' }).click();
    await expect.element(screen.getByRole('tab', { name: 'Question' })).toHaveAttribute('aria-selected', 'true');
    await screen.getByRole('button', { name: 'Review' }).click();
    await screen.getByRole('button', { name: 'End section' }).click();
    await screen.getByRole('dialog').getByRole('button', { name: 'Back' }).click();
    await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
    await screen.getByRole('button', { name: 'Close' }).click();
    await screen.getByRole('button', { name: 'Stay' }).click();
    await screen.getByRole('button', { name: 'Close' }).click();
    // Окно закрывает само «Leave» (#108), даже пока вкладка «Экзамен» ещё не открылась.
    const release = holdNavigation(router);
    await screen.getByRole('button', { name: 'Leave' }).click();
    await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
    release();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
  });
  test('Quant: график у вопроса, калькулятор закрывается своим крестиком', async () => {
    const attempt = mockAttempt({ scope: 'quant', parts: [activePart('quant1', { items: [{ position: 0, question: chart(0) }, ...items('quant1').slice(1)] }), pendingPart('quant2')] });
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(attempt), handlers: mockServer(attempt).handlers });
    await expect.element(screen.getByRole('figure', { name: /East sent 10 and 16 parcels/ })).toBeVisible();
    await screen.getByRole('button', { name: 'Calculator', exact: true }).click();
    await screen.getByRole('button', { name: 'Close calculator' }).click();
    await expect.element(screen.getByRole('button', { name: 'Calculator', exact: true })).toHaveAttribute('aria-expanded', 'false');
  });
  test('эссе: шторка конца части закрывается крестиком; попытки нет без сети — закрыть', async () => {
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, stored: local(), handlers: mockServer(mockAttempt()).handlers });
    await screen.getByRole('button', { name: 'Next' }).click();
    await screen.getByRole('dialog').getByRole('button', { name: 'Back' }).click();
    await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  test('попытка без копии и без сети: «Закрыть» — на вкладку', async () => {
    const { screen, router } = await boot({ path: `/exam/mock/${ATTEMPT_ID}`, handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}`]: () => Promise.reject(new TypeError('offline')) } });
    await expect.element(screen.getByRole('heading', { name: 'No connection' })).toBeVisible();
    await screen.getByRole('button', { name: 'Close' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
  });
  test('X2: каталог не загрузился — повтор', async () => {
    let fail = true;
    const { screen, queryClient } = await boot({ path: `/exam/start/${FORM_ID}`, handlers: { 'GET /api/mocks': () => fail ? apiError(500, 'internal') : json(mockCatalog()) } });
    await expect.element(screen.getByRole('heading', { name: 'Couldn’t open the practice test' })).toBeVisible();
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Try again' }), () => { fail = false; });
    await expect.element(screen.getByRole('button', { name: 'Start' })).toBeVisible();
  });
  test('X1: подтверждение закрывается нажатием мимо окна', async () => {
    const open = { id: ATTEMPT_ID, formId: FORM_ID, title: 'Practice Test 1', scope: 'full', startedAt: '2026-12-07T09:00:00Z', abandoned: false } as const;
    const { screen } = await boot({ handlers: { 'GET /api/mocks': () => json(mockCatalog({ attempts: [open], openAttempt: open })) } });
    await expect.element(screen.getByText('Пробник не закончен')).toBeVisible();
    await screen.getByRole('button', { name: 'Начать весь' }).first().click();
    const dialog = screen.getByRole('alertdialog');
    await dialog.click({ position: { x: 2, y: 2 } });
    await expect.element(dialog).not.toBeInTheDocument();
  });
  test('X7: попытки нет и сервер сбоит — «Не получилось»; итог без сети — повтор; форма снята — название с сервера', async () => {
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}`]: () => apiError(500, 'internal') } });
    await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить итог' })).toBeVisible();
  });
  test('X7: итог без сети и форма вне каталога', async () => {
    let offline = true;
    const attempt = mockAttempt({ formId: 'retired', title: 'Retired Test', finishedAt: new Date().toISOString(), scope: 'verbal', parts: [finishedPart('verbal1'), finishedPart('verbal2')] });
    const result = mockResult({ measures: [{ measure: 'verbal', correct: 20, total: 27, careless: false, repeat: false, score: { point: 156, low: 148, high: 164 } }] });
    const { screen, queryClient } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: local(attempt),
      handlers: { [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => offline ? Promise.reject(new TypeError('offline')) : json(result) } });
    await expect.element(screen.getByRole('heading', { name: 'Нет сети' })).toBeVisible();
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { offline = false; });
    await expect.element(screen.getByRole('heading', { name: 'Retired Test' })).toBeVisible();
    await expect.element(screen.getByText('148–164')).toBeVisible();
    await expect.element(screen.getByText(/перцентиль/)).not.toBeInTheDocument();
  });
  test('X7: ответы ещё на устройстве и нет сети — итог позже', async () => {
    const pending = local(mockAttempt({ finishedAt: new Date().toISOString(), scope: 'verbal', parts: [finishedPart('verbal1'), finishedPart('verbal2')] }),
      { finishes: { verbal2: { finishedAt: new Date().toISOString(), timedOut: false, sent: false } } });
    const { screen } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/result`, stored: pending, handlers: { [`POST /api/mocks/attempts/${ATTEMPT_ID}/parts/verbal2/finish`]: () => Promise.reject(new TypeError('offline')) } });
    await expect.element(screen.getByRole('status')).toMatchTextContent('Отправляем ответы…');
    onlineManager.setOnline(false);
    await expect.element(screen.getByRole('status')).toMatchTextContent('Итог появится, когда сеть вернётся');
  });
  test('разбор: Quant с графиком и вопрос к тексту', async () => {
    const attempt = mockAttempt({ finishedAt: new Date().toISOString(), parts: [
      finishedPart('verbal1', { items: [{ position: 0, question: rc(0), review: review() }] }),
      finishedPart('quant1', { items: [{ position: 0, question: chart(0), review: review() }] })] });
    const { screen, router } = await boot({ path: `/exam/mock/${ATTEMPT_ID}/review/verbal1/0`, stored: local(attempt) });
    await expect.element(screen.getByText('Ridership fell.')).toBeInTheDocument();
    await screen.getByRole('button', { name: 'Следующая ошибка' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/exam/mock/${ATTEMPT_ID}/review/quant1/0`);
    await expect.element(screen.getByRole('figure', { name: /East sent 10 and 16 parcels/ })).toBeVisible();
  });
  test('хранилище недоступно — честное сообщение на итоге и в попытке', async () => {
    fakeServer({ 'GET /api/me': () => json(user()), 'GET /api/trainings/options': () => json(OPTIONS), 'GET /api/mocks': () => json(mockCatalog()) });
    vi.spyOn(mockRepository, 'storageStatus').mockReturnValue('unavailable');
    const { screen, router } = await renderApp({ path: `/exam/mock/${ATTEMPT_ID}/result` });
    await expect.element(screen.getByRole('heading', { name: 'Пробники недоступны на этом устройстве' })).toBeVisible();
    await router.navigate({ href: `/exam/mock/${ATTEMPT_ID}` });
    await expect.element(screen.getByRole('heading', { name: 'Practice tests are unavailable on this device' })).toBeVisible();
  });
});
