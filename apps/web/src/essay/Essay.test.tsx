import type { Essay } from '@greprep/api-client';
import { onlineManager, QueryClient } from '@tanstack/react-query';
import { describe, expect, test, vi } from 'vitest';
import { apiError, clickRecovering, fakeServer, json, QUOTA, renderApp, user, type Handler } from '../test/app';
import { BODY, CLAIM, essay, ESSAY_ID, essayServer, INSTRUCTIONS, less, rewrite, scored } from '../test/essay';
import { SESSION_KEY } from '../session/session';
import { bindTrainingSession } from '../training/session';
import { draftKey, EssayDrafts } from './drafts';
import { ESSAY_KEY, WAIT_LIMIT_MS } from './hooks';
import { deliverDrafts, ESSAY_EDITOR_LOCK_PREFIX } from './save';
import { SCORING_DEADLINE_MS } from './rules';

const TOPICS = { poolUrl: 'https://www.ets.org/gre/test-takers/general-test/prepare/content/analytical-writing/issue-pool.html', quota: QUOTA, topics: [
  { id: 'dev-local-languages', claim: 'Governments should spend more on keeping local languages alive.', instructions: INSTRUCTIONS },
  { id: 'dev-car-free-centers', claim: CLAIM, instructions: INSTRUCTIONS },
] };
const LONG = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');

async function boot(path: string, handlers: Record<string, Handler> = {}, locale: 'ru' | 'en' = 'ru') {
  const server = fakeServer({ 'GET /api/me': () => json(user({ locale })), 'GET /api/essays/topics': () => json(TOPICS), ...handlers });
  const app = await renderApp({ path });
  return { ...app, server };
}
/** Уход из поля — запись на устройство сразу, без паузы набора. */
const blur = (element: Element) => { if (element instanceof HTMLElement) element.blur(); };
/** Строка ожидания оценки дольше обычного (essay/hooks.ts, WAIT_LIMIT_MS). */
const TOO_LONG = 'Оценка идёт дольше обычного. Загляните позже — она появится в «Моих эссе».';
/** Часы, которые тест сдвигает вперёд: ожидание оценки считает минуты по Date.now. */
function movableClock(): (ms: number) => void {
  const original = Date.now;
  let offset = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => original.call(Date) + offset);
  return (ms) => { offset = ms; };
}
/** Правка последнего абзаца по первому совету и «Проверить абзац». */
async function checkLastParagraph(screen: Awaited<ReturnType<typeof boot>>['screen']): Promise<void> {
  await screen.getByRole('button', { name: 'Переписать абзац' }).click();
  await screen.getByRole('textbox', { name: 'Абзац 3 · совет 1 · правите сейчас' }).fill('A new last paragraph.');
  await screen.getByRole('button', { name: 'Проверить абзац' }).click();
}
/** Тела POST-запросов на адрес. */
const bodies = async (requests: Request[], match: string) => Promise.all(requests.filter((r) => r.method === 'POST' && r.url.endsWith(match)).map((r) => r.clone().json() as Promise<unknown>));

test('неотправленные черновики переживают 401 до входа того же человека; выход и другой человек их стирают', async () => {
  const client = new QueryClient();
  const drafts = new EssayDrafts();
  const unbind = bindTrainingSession(client, 'site', drafts);
  const draft = { body: 'Unsent after 401.', savedAt: new Date().toISOString(), sent: false };
  client.setQueryData(SESSION_KEY, { user: user(), expired: false });
  drafts.save(user().id, ESSAY_ID, draft);
  client.setQueryData(SESSION_KEY, { user: null, expired: true });
  expect(drafts.get(user().id, ESSAY_ID)).toEqual(draft);
  client.setQueryData(SESSION_KEY, { user: user(), expired: false });
  expect(drafts.get(user().id, ESSAY_ID)).toEqual(draft);
  client.setQueryData(SESSION_KEY, { user: user({ id: '00000000-0000-4000-8000-000000000002' }), expired: false });
  expect(drafts.get(user().id, ESSAY_ID)).toBeUndefined();
  drafts.save(user().id, ESSAY_ID, draft);
  client.setQueryData(SESSION_KEY, { user: null, expired: false, signedOutByUser: true });
  expect(drafts.get(user().id, ESSAY_ID)).toBeUndefined();
  unbind();
});

test('приложение того же человека открылось — черновик, оставленный «Выйти и сохранить», уходит сам, без экрана эссе', async () => {
  const server = essayServer(essay({ body: 'Start.', revision: 4 }));
  const draft = { body: 'Start. Kept at sign-out.', savedAt: new Date().toISOString(), sent: false, base: 4 };
  localStorage.setItem(draftKey(ESSAY_ID), JSON.stringify({ owner: user().id, ...draft }));
  await boot('/training', server.handlers);
  await expect.poll(() => server.current().body).toBe(draft.body);
  expect(server.sent.saves).toEqual([{ body: draft.body, savedAt: draft.savedAt, keepalive: false, ifMatch: '"4"' }]);
  // Дошёл — текста на устройстве нет, только отметка «принято» с версией (#107).
  await expect.poll(() => JSON.parse(localStorage.getItem(draftKey(ESSAY_ID)) ?? 'null')).toEqual({ owner: user().id, accepted: { savedAt: expect.any(String), digest: expect.any(String), revision: 5 } });
});

describe('X1 — карточка эссе и «Мои эссе»', () => {
  test('карточка с остатком ведёт к темам; «Мои эссе»: полоса, пробник без оценки, черновик', async () => {
    const items = [
      { id: ESSAY_ID, kind: 'training', claim: CLAIM, createdAt: '2026-12-08T10:00:00Z', words: 231, evaluating: false, band: { low: 3.5, high: 4.5, nearest: 4 }, evaluatedAt: '2026-12-08T10:31:00Z' },
      { id: '00000000-0000-4000-8000-0000000000e2', kind: 'mock', claim: 'Cities should spend more on streets.', createdAt: '2026-12-02T09:00:00Z', words: 310, evaluating: false },
      { id: '00000000-0000-4000-8000-0000000000e3', kind: 'training', claim: 'Museums should be free.', createdAt: '2026-11-30T09:00:00Z', words: 12, evaluating: false },
      { id: '00000000-0000-4000-8000-0000000000e4', kind: 'training', claim: 'Cars should pay for roads.', createdAt: '2026-11-29T09:00:00Z', words: 300, evaluating: true },
      { id: '00000000-0000-4000-8000-0000000000e5', kind: 'training', claim: 'Trains beat planes.', createdAt: '2026-11-28T09:00:00Z', words: 300, evaluating: true, band: { low: 3, high: 4, nearest: 3.5 } },
    ];
    const { screen, router } = await boot('/exam', { 'GET /api/essays': () => json({ items, quota: less(QUOTA, 2) }) });
    await expect.element(screen.getByRole('link', { name: /^Эссе\s*Analyze an Issue · 30 минут\s*18 из 20\s*оценок осталось$/ })).toBeVisible();
    await expect.element(screen.getByRole('heading', { name: 'Мои эссе' })).toBeVisible();
    await expect.element(screen.getByRole('link', { name: /^A city that closes.*8 декабря\s*3,5–4,5\s*примерно$/ })).toHaveAttribute('href', `/exam/essay/${ESSAY_ID}`);
    await expect.element(screen.getByRole('link', { name: /^Cities should spend more on streets\.\s*2 декабря · Пробник\s*без оценки$/ })).toBeVisible();
    await expect.element(screen.getByRole('link', { name: /^Museums should be free\.\s*30 ноября\s*черновик$/ })).toBeVisible();
    await expect.element(screen.getByRole('link', { name: /^Cars should pay for roads\.\s*29 ноября\s*оценивается$/ })).toBeVisible();
    await expect.element(screen.getByRole('link', { name: /^Trains beat planes\.\s*28 ноября\s*3–4\s*оценивается$/ })).toBeVisible();
    await expect.element(screen.getByText('Здесь будут пробные экзамены GRE.')).toBeVisible();
    await screen.getByRole('link', { name: /^Эссе Analyze an Issue/ }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam/essay');
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Эссе' })).toBeVisible();
  });
  test('без списка — карточка без остатка и без «Моих эссе»', async () => {
    const { screen } = await boot('/exam', { 'GET /api/essays': () => apiError(500, 'internal') });
    await expect.element(screen.getByRole('link', { name: /^Эссе\s*Analyze an Issue · 30 минут$/ })).toBeVisible();
    await expect.element(screen.getByRole('heading', { name: 'Мои эссе' })).not.toBeInTheDocument();
  });
  test('у TOEFL эссе Issue нет: карточки нет, список не запрашивается', async () => {
    const { screen, server } = await boot('/exam', { 'GET /api/me': () => json(user({ activeExam: 'toefl' })) });
    await expect.element(screen.getByText('Здесь будут пробные экзамены TOEFL с оценкой Writing и Speaking.')).toBeVisible();
    await expect.element(screen.getByRole('link', { name: /^Эссе/ })).not.toBeInTheDocument();
    expect(server.requests.some((r) => r.url.endsWith('/api/essays'))).toBe(false);
  });
});

describe('X8 — выбор темы', () => {
  test('тема из списка с таймером, случайная без таймера; ссылка «Назад»', async () => {
    const started = essayServer();
    const { screen, router, server } = await boot('/exam/essay', { ...started.handlers, 'POST /api/essays': () => json(essay(), 201) });
    await expect.element(screen.getByText('Осталось 20 из 20 оценок до 14 января')).toBeVisible();
    await expect.element(screen.getByText('Analyze an Issue · 30 минут')).toBeVisible();
    const timer = screen.getByRole('switch', { name: /^Таймер 30 минут/ });
    await expect.element(timer).toBeChecked();
    await screen.getByRole('button', { name: `“${CLAIM}”` }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/exam/essay/${ESSAY_ID}`);
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toBeVisible();
    await router.navigate({ to: '/exam/essay' });
    await screen.getByRole('switch', { name: /^Таймер 30 минут/ }).click();
    await screen.getByRole('button', { name: 'Случайная тема' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/exam/essay/${ESSAY_ID}`);
    expect(await bodies(server.requests, '/api/essays')).toEqual([{ topicId: 'dev-car-free-centers', timed: true }, { random: true, timed: false }]);
    await router.navigate({ to: '/exam/essay' });
    await screen.getByRole('link', { name: 'Экзамен' }).first().click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
  });
  test('своя тема: утверждение обязательно, инструкция по желанию; ссылка на пул ETS', async () => {
    const { screen, router, server } = await boot('/exam/essay', { ...essayServer().handlers, 'POST /api/essays': () => json(essay(), 201) });
    await screen.getByRole('button', { name: 'Вставить свою тему' }).click();
    await expect.element(screen.getByRole('button', { name: 'Вставить свою тему' })).toHaveAttribute('aria-expanded', 'true');
    await expect.element(screen.getByRole('link', { name: 'Пул тем ETS' })).toHaveAttribute('href', TOPICS.poolUrl);
    await screen.getByRole('button', { name: 'Вставить свою тему' }).click();
    await expect.element(screen.getByRole('textbox', { name: 'Утверждение' })).not.toBeInTheDocument();
    await screen.getByRole('button', { name: 'Вставить свою тему' }).click();
    const go = screen.getByRole('button', { name: 'Писать на эту тему' });
    await expect.element(go).toBeDisabled();
    await screen.getByRole('textbox', { name: 'Утверждение' }).fill('  Every student should work for a year.  ');
    await screen.getByRole('textbox', { name: 'Инструкция — по желанию' }).fill('   ');
    await go.click();
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toBeVisible();
    await router.navigate({ to: '/exam/essay' });
    await screen.getByRole('button', { name: 'Вставить свою тему' }).click();
    await screen.getByRole('textbox', { name: 'Утверждение' }).fill('Every student should work for a year.');
    await screen.getByRole('textbox', { name: 'Инструкция — по желанию' }).fill(' Discuss both views. ');
    await screen.getByRole('button', { name: 'Писать на эту тему' }).click();
    await expect.poll(async () => (await bodies(server.requests, '/api/essays')).length).toBe(2);
    expect(await bodies(server.requests, '/api/essays')).toEqual([{ claim: 'Every student should work for a year.', timed: true },
      { claim: 'Every student should work for a year.', instructions: 'Discuss both views.', timed: true }]);
  });
  test.each([
    ['тем нет', () => apiError(409, 'no_essay_topics'), 'Темы скоро появятся'],
    ['нет сети', () => Promise.reject(new TypeError('offline')), 'Нет сети — начать эссе можно, когда она вернётся.'],
    ['сбой', () => apiError(500, 'internal'), 'Не получилось начать эссе. Попробуйте ещё раз.'],
    ['ответ не по договору', () => json({ unexpected: true }, 201), 'Не получилось начать эссе. Попробуйте ещё раз.'],
  ] as const)('старт не удался (%s) — текст по коду, кнопки снова доступны', async (_name, reply, text) => {
    const { screen } = await boot('/exam/essay', { 'POST /api/essays': reply });
    await screen.getByRole('button', { name: 'Случайная тема' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent(text);
    await expect.element(screen.getByRole('button', { name: 'Случайная тема' })).toBeEnabled();
  });
  test('своя тема не началась — отказ у формы', async () => {
    const { screen } = await boot('/exam/essay', { 'POST /api/essays': () => apiError(500, 'internal') });
    await screen.getByRole('button', { name: 'Вставить свою тему' }).click();
    await screen.getByRole('textbox', { name: 'Утверждение' }).fill('Every student should work for a year.');
    await screen.getByRole('button', { name: 'Писать на эту тему' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent('Не получилось начать эссе. Попробуйте ещё раз.');
    expect(screen.getByRole('alert').element().closest('form')).not.toBeNull();
  });
  test('ответ старта не дошёл — повтор нажатия идёт с тем же Idempotency-Key (по нему сервер отдаёт уже созданное эссе; HANDOFF «Повтор старта»)', async () => {
    let lost = true;
    const { screen, router, server } = await boot('/exam/essay', { ...essayServer().handlers,
      'POST /api/essays': () => lost ? Promise.reject(new TypeError('connection reset')) : json(essay(), 201) });
    await screen.getByRole('button', { name: 'Случайная тема' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent('Нет сети — начать эссе можно, когда она вернётся.');
    lost = false;
    await screen.getByRole('button', { name: 'Случайная тема' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/exam/essay/${ESSAY_ID}`);
    const keys = server.requests.filter((r) => r.method === 'POST' && r.url.endsWith('/api/essays')).map((r) => r.headers.get('Idempotency-Key'));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(keys[1]).toBe(keys[0]);
  });
  test('тем пока нет — строка вместо списка, своя тема доступна', async () => {
    const { screen } = await boot('/exam/essay', { 'GET /api/essays/topics': () => json({ ...TOPICS, topics: [] }) });
    await expect.element(screen.getByText('Темы скоро появятся')).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Случайная тема' })).not.toBeInTheDocument();
    await expect.element(screen.getByRole('button', { name: 'Вставить свою тему' })).toBeVisible();
  });
  test('без сети — «Нет сети», сбой — «Не получилось», повтор загружает темы', async () => {
    let mode: 'offline' | 'failed' | 'ok' = 'offline';
    const { screen, queryClient } = await boot('/exam/essay', { 'GET /api/essays/topics': () => mode === 'offline' ? Promise.reject(new TypeError('offline')) : mode === 'failed' ? apiError(500, 'internal') : json(TOPICS) });
    await expect.element(screen.getByRole('heading', { name: 'Нет сети' })).toBeVisible();
    await expect.element(screen.getByText('Темы загрузятся, когда сеть вернётся.')).toBeVisible();
    mode = 'failed';
    await screen.getByRole('button', { name: 'Попробовать снова' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить темы' })).toBeVisible();
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { mode = 'ok'; });
    await expect.element(screen.getByRole('button', { name: 'Случайная тема' })).toBeVisible();
  });
  test('пока темы грузятся — строка загрузки', async () => {
    const { screen } = await boot('/exam/essay', { 'GET /api/essays/topics': () => new Promise<Response>(() => {}) });
    await expect.element(screen.getByRole('status')).toHaveTextContent('Загружаем темы');
  });
});

describe('X9 — письмо', () => {
  test('тема, инструкция, таймер; текст — на сервер после паузы, счётчик слов по правилу сервера', async () => {
    const server = essayServer();
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    await expect.element(screen.getByRole('heading', { level: 1, name: `“${CLAIM}”` })).toBeVisible();
    await expect.element(screen.getByText(INSTRUCTIONS)).toBeVisible();
    await expect.poll(() => screen.getByRole('timer').element().textContent).toMatch(/^29:\d\d$/);
    await expect.element(screen.getByRole('timer')).toHaveAttribute('aria-label', 'Осталось 30\u00a0мин');
    await expect.element(screen.getByText('Останется 19 из 20 оценок до 14 января')).toBeVisible();
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill('Streets are built to be used, monuments to be seen.');
    await expect.element(screen.getByText('10 слов')).toBeVisible();
    await expect.poll(() => server.current().body).toBe('Streets are built to be used, monuments to be seen.');
    // Текст на сервере — на устройстве его нет, только отметка «принято» (#107).
    await expect.poll(() => JSON.parse(localStorage.getItem(draftKey(ESSAY_ID)) ?? 'null')).toEqual({ owner: user().id, accepted: { savedAt: expect.any(String), digest: expect.any(String), revision: expect.any(Number) } });
  });
  test('таймер — по часам сервера (#79): часы устройства спешат на 10 минут, а на таймере всё равно «29:…»', async () => {
    const serverNow = Date.now() - 10 * 60_000;
    const started = serverNow - 30_000;
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(essay({ startedAt: new Date(started).toISOString(), serverNow: new Date(serverNow).toISOString() })).handlers);
    await expect.poll(() => screen.getByRole('timer').element().textContent).toMatch(/^29:\d\d$/);
  });
  test('без таймера — часов нет', async () => {
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(essay({ timed: false })).handlers);
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toBeVisible();
    await expect.element(screen.getByRole('timer')).not.toBeInTheDocument();
  });
  test('полчаса прошло — «Время вышло», писать можно дальше', async () => {
    const late = new Date(Date.now() - 40 * 60_000).toISOString();
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(essay({ startedAt: late, savedAt: late })).handlers);
    await expect.element(screen.getByText('Время вышло')).toBeVisible();
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).not.toHaveAttribute('readonly');
  });
  test('черновик устройства новее сервера — в поле и уходит на сервер сам', async () => {
    const server = essayServer(essay({ body: 'Old server text.' }));
    localStorage.setItem(draftKey(ESSAY_ID), JSON.stringify({ owner: user().id, body: 'Newer device text.', savedAt: new Date().toISOString(), sent: false }));
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toHaveValue('Newer device text.');
    await expect.poll(() => server.current().body).toBe('Newer device text.');
  });
  test('закрыли и снова открыли эссе в том же приложении — в поле сохранённый текст, следующий набор его не затирает (обзор: потеря текста)', async () => {
    const server = essayServer();
    const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill('My whole essay text that was saved.');
    await expect.poll(() => server.current().body, { timeout: 6000 }).toBe('My whole essay text that was saved.');
    await screen.getByRole('button', { name: 'Закрыть эссе' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
    await router.navigate({ to: '/exam/essay/$essayId', params: { essayId: ESSAY_ID } });
    const field = screen.getByRole('textbox', { name: 'Текст эссе' });
    await expect.element(field).toHaveValue('My whole essay text that was saved.');
    await field.fill('My whole essay text that was saved. And more.');
    await expect.poll(() => server.current().body, { timeout: 6000 }).toBe('My whole essay text that was saved. And more.');
  });
  test('снова открыли эссе, а на сервере уже идёт оценка — ожидание, а не письмо по старой копии', async () => {
    const server = essayServer();
    let evaluating = false;
    const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers,
      [`GET /api/essays/${ESSAY_ID}`]: () => json({ ...server.current(), evaluating }) });
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toBeVisible();
    await screen.getByRole('button', { name: 'Закрыть эссе' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
    evaluating = true;
    await router.navigate({ to: '/exam/essay/$essayId', params: { essayId: ESSAY_ID } });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Читаем эссе…' })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Отправить на оценку' })).not.toBeInTheDocument();
  });
  // #107: копию «дошло» писали прежние выпуски — вход её стирает, в поле текст сервера.
  test('черновик, отмеченный отправленным прежним выпуском, при входе стёрт — в поле текст сервера', async () => {
    const server = essayServer(essay({ body: 'Server text.' }));
    localStorage.setItem(draftKey(ESSAY_ID), JSON.stringify({ owner: user().id, body: 'Device text.', savedAt: new Date().toISOString(), sent: true }));
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toHaveValue('Server text.');
    expect(localStorage.getItem(draftKey(ESSAY_ID))).toBeNull();
  });
  test('часы устройства отстают от последнего сохранения (другое устройство спешит) — набор всё равно сохраняется (обзор)', async () => {
    const ahead = new Date(Date.now() + 60 * 60_000).toISOString();
    const server = essayServer(essay({ body: 'From the laptop.', savedAt: ahead }));
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    const field = screen.getByRole('textbox', { name: 'Текст эссе' });
    await expect.element(field).toHaveValue('From the laptop.');
    await field.fill('From the laptop. And from the phone.');
    await expect.poll(() => server.current().body, { timeout: 6000 }).toBe('From the laptop. And from the phone.');
    await field.fill('From the laptop. And from the phone. Again.');
    await expect.poll(() => server.current().body, { timeout: 6000 }).toBe('From the laptop. And from the phone. Again.');
  });
  test('черновик старше сервера или уже отправленный — в поле текст сервера', async () => {
    const server = essayServer(essay({ body: 'Server text.', savedAt: new Date().toISOString() }));
    localStorage.setItem(draftKey(ESSAY_ID), JSON.stringify({ owner: user().id, body: 'Old device text.', savedAt: '2026-01-01T00:00:00.000Z', sent: false }));
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toHaveValue('Server text.');
    // Такой черновик не уйдёт никогда — уборка, а не «не дошёл до сервера» при каждом выходе (обзор ветки «Выйти»).
    await expect.poll(() => localStorage.getItem(draftKey(ESSAY_ID))).toBeNull();
  });
  test('без сети по копии кэша черновик не убирается: копия могла устареть, а удаление не вернуть', async () => {
    const server = essayServer(essay({ body: 'Cached text.', revision: 5 }));
    const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toHaveValue('Cached text.');
    await router.navigate({ to: '/exam' });
    onlineManager.setOnline(false);
    const unsent = JSON.stringify({ owner: user().id, body: 'Cached text.', savedAt: new Date().toISOString(), sent: false, base: 5 });
    localStorage.setItem(draftKey(ESSAY_ID), unsent);
    await router.navigate({ to: '/exam/essay/$essayId', params: { essayId: ESSAY_ID } });
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toHaveValue('Cached text.');
    expect(localStorage.getItem(draftKey(ESSAY_ID))).toBe(unsent);
  });

  test('эссе уже оценено или удалено — неотправленный черновик на устройстве убирается', async () => {
    const unsent = JSON.stringify({ owner: user().id, body: 'Typed on the laptop offline.', savedAt: new Date().toISOString(), sent: false });
    localStorage.setItem(draftKey(ESSAY_ID), unsent);
    const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(scored()).handlers);
    await expect.element(screen.getByRole('heading', { level: 1 })).toBeVisible();
    await expect.poll(() => localStorage.getItem(draftKey(ESSAY_ID))).toBeNull();
    await router.navigate({ to: '/exam' });
    const gone = '00000000-0000-4000-8000-0000000000e8';
    localStorage.setItem(draftKey(gone), unsent);
    await boot(`/exam/essay/${gone}`, { [`GET /api/essays/${gone}`]: () => apiError(404, 'not_found') });
    await expect.poll(() => localStorage.getItem(draftKey(gone))).toBeNull();
  });
  test('без сети — строка «Нет сети», текст на устройстве; сеть вернулась — уходит на сервер', async () => {
    let offline = false;
    const server = essayServer();
    const save = server.handlers[`PUT /api/essays/${ESSAY_ID}/body`]!;
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers, [`PUT /api/essays/${ESSAY_ID}/body`]: (req) => offline ? Promise.reject(new TypeError('offline')) : save(req) });
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toBeVisible();
    offline = true;
    onlineManager.setOnline(false);
    await expect.element(screen.getByText('Нет сети — текст сохранён на устройстве и уйдёт на сервер сам.')).toBeVisible();
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill('Written on a train.');
    blur(screen.getByRole('textbox', { name: 'Текст эссе' }).element());
    await expect.poll(() => JSON.parse(localStorage.getItem(draftKey(ESSAY_ID)) ?? '{}')).toMatchObject({ body: 'Written on a train.', sent: false });
    offline = false;
    onlineManager.setOnline(true);
    await expect.poll(() => server.sent.saves.at(-1)?.body).toBe('Written on a train.');
    await expect.element(screen.getByText('Нет сети — текст сохранён на устройстве и уйдёт на сервер сам.')).not.toBeInTheDocument();
  });
  test('сервер не сохранил — строка об этом; следующее сохранение её убирает', async () => {
    let fail = true;
    const server = essayServer();
    const save = server.handlers[`PUT /api/essays/${ESSAY_ID}/body`]!;
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers, [`PUT /api/essays/${ESSAY_ID}/body`]: (req) => fail ? apiError(500, 'internal') : save(req) });
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill('First try.');
    await expect.element(screen.getByText('Не получилось сохранить на сервере — текст остался на устройстве. Попробуем снова, когда вы продолжите.')).toBeVisible();
    fail = false;
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill('Second try.');
    await expect.element(screen.getByText(/^Не получилось сохранить на сервере/)).not.toBeInTheDocument();
    expect(server.current().body).toBe('Second try.');
  });
  test('устройство не записало — предупреждение не закрывать экран', async () => {
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer().handlers);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('quota', 'QuotaExceededError'); });
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill('Nowhere to keep it.');
    blur(screen.getByRole('textbox', { name: 'Текст эссе' }).element());
    await expect.element(screen.getByRole('alert')).toHaveTextContent('Не получилось сохранить текст на устройстве. Не закрывайте экран, пока он не уйдёт на сервер.');
  });
  test('сохранение ещё в пути, человек допечатал и ушёл — последний набор на устройстве сразу, а не после ответа', async () => {
    const server = essayServer();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let puts = 0;
    const put = server.handlers[`PUT /api/essays/${ESSAY_ID}/body`]!;
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers, [`PUT /api/essays/${ESSAY_ID}/body`]: async (req) => { puts++; await held; return put(req); } });
    const field = screen.getByRole('textbox', { name: 'Текст эссе' });
    await field.fill('First text.');
    await expect.poll(() => puts, { timeout: 6000 }).toBe(1);
    await field.fill('First text. And the last words.');
    window.dispatchEvent(new Event('pagehide'));
    expect(JSON.parse(localStorage.getItem(draftKey(ESSAY_ID))!)).toMatchObject({ body: 'First text. And the last words.', sent: false });
    release();
    await expect.poll(() => server.current().body, { timeout: 6000 }).toBe('First text. And the last words.');
  });
  test('уход со страницы и закрытие — текст уходит сразу, при уходе — с keepalive', async () => {
    const server = essayServer();
    const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill('Leaving now.');
    window.dispatchEvent(new Event('pagehide'));
    await expect.poll(() => server.sent.saves.find((save) => save.body === 'Leaving now.')).toMatchObject({ keepalive: true });
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill('Leaving again.');
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await expect.poll(() => server.sent.saves.at(-1)?.body).toBe('Leaving again.');
    Reflect.deleteProperty(document, 'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill('Closing.');
    await screen.getByRole('button', { name: 'Закрыть эссе' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
    await expect.poll(() => server.sent.saves.at(-1)?.body).toBe('Closing.');
  });
  // Обзор 10.12.2026: оценка по договору идёт 10–30 с, сервер ждёт модель до 75 с — общий срок запроса 15 с её обрывал.
  test('оценка эссе ждёт ответа дольше общего срока запроса', async () => {
    const server = essayServer();
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const evaluate = server.handlers[`POST /api/essays/${ESSAY_ID}/evaluate`]!;
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers, [`POST /api/essays/${ESSAY_ID}/evaluate`]: async (req) => { await held; return evaluate(req); } });
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill(LONG);
    const timers = vi.spyOn(window, 'setTimeout');
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Читаем эссе…' })).toBeVisible();
    // Запрос оценки уходит после записи текста: ждём, пока он поставит свой срок.
    await expect.poll(() => timers.mock.calls.some(([, ms]) => ms === SCORING_DEADLINE_MS)).toBe(true);
    release();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
  });

  test('меньше 50 слов — сразу строка, без запроса; затем «Отправить на оценку» → ожидание → оценка', async () => {
    const server = essayServer();
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const evaluate = server.handlers[`POST /api/essays/${ESSAY_ID}/evaluate`]!;
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers, [`POST /api/essays/${ESSAY_ID}/evaluate`]: async (req) => { await held; return evaluate(req); } });
    const field = screen.getByRole('textbox', { name: 'Текст эссе' });
    await field.fill('Too short.');
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent('Для оценки нужно хотя бы 50 слов');
    await field.fill(LONG);
    await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Читаем эссе…' })).toHaveFocus();
    await expect.element(screen.getByText('Обычно это 10–30 секунд. Экран можно закрыть: оценка появится в «Моих эссе».')).toBeVisible();
    release();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
    expect(server.sent.saves.at(-1)?.body).toBe(LONG);
    expect(server.sent.evaluations).toEqual([{ minutes: 1 }]);
    expect(localStorage.getItem(draftKey(ESSAY_ID))).toBeNull();
  });
  test('без таймера минуты не уходят', async () => {
    const server = essayServer(essay({ timed: false, body: LONG }));
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
    expect(server.sent.evaluations).toEqual([{}]);
  });
  test.each([
    ['пометки об оценке', () => apiError(422, 'essay_meta_text'), 'Уберите из текста пометки об оценке — при проверке их не учитываем'],
    ['пометка найдена', () => json({ code: 'essay_meta_text', message: 'meta', requestId: 'r', fragment: 'Score: 6' }, 422),
      'Уберите из текста пометку об оценке: «Score: 6» — при проверке её не учитываем'],
    ['коротко по мнению сервера', () => apiError(422, 'essay_too_short'), 'Для оценки нужно хотя бы 50 слов'],
    ['лимит', () => apiError(403, 'essay_limit_reached'), 'Оценки на этот месяц закончились — новые будут 14 января'],
    ['оценка выключена', () => apiError(503, 'essay_scoring_unavailable'), 'Оценка сейчас недоступна — текст сохранён, попробуйте позже'],
    ['модель не ответила', () => apiError(502, 'essay_scoring_failed'), 'Не удалось оценить — оценка не потрачена, попробуйте ещё раз'],
    ['идут две оценки других эссе', () => apiError(409, 'essay_evaluations_busy'), 'Уже оцениваются два эссе — дождитесь их, оценка не потрачена'],
    ['только чтение', () => apiError(409, 'essay_read_only'), 'Эссе пробника не правится'],
    ['другой отказ', () => apiError(409, 'essay_not_scored'), 'Не получилось. Попробуйте ещё раз.'],
  ] as const)('оценка не удалась (%s) — текст по коду, письмо на месте', async (_name, reply, text) => {
    const server = essayServer(essay({ body: LONG }));
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers, [`POST /api/essays/${ESSAY_ID}/evaluate`]: reply });
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent(text);
    // Ожидание с заголовком в фокусе исчезло — фокус на причине, а не на body.
    await expect.element(screen.getByRole('alert')).toHaveFocus();
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toHaveValue(LONG);
  });
  test('ответ оценки потерялся — «Читаем эссе…» и опрос эссе вместо повтора; оценка появилась — экран оценки', async () => {
    const server = essayServer(essay({ body: LONG }));
    const evaluate = server.handlers[`POST /api/essays/${ESSAY_ID}/evaluate`]!;
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers,
      [`POST /api/essays/${ESSAY_ID}/evaluate`]: async (req) => { await evaluate(req); throw new TypeError('connection reset'); } });
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
    expect(server.sent.evaluations).toHaveLength(1);
    expect(localStorage.getItem(draftKey(ESSAY_ID))).toBeNull();
  });
  test('«оценка уже идёт» — ждём, не отправляя снова; закончилась без оценки — можно отправить ещё раз', async () => {
    const server = essayServer(essay({ body: LONG }));
    let polls = 0;
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers,
      [`POST /api/essays/${ESSAY_ID}/evaluate`]: () => apiError(409, 'essay_evaluation_pending'),
      [`GET /api/essays/${ESSAY_ID}`]: () => json({ ...server.current(), evaluating: polls++ === 1 }) });
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Читаем эссе…' })).toBeVisible();
    await expect.element(screen.getByRole('alert'), { timeout: 8000 }).toHaveTextContent('Не удалось оценить — оценка не потрачена, попробуйте ещё раз');
    expect(polls).toBe(3);
    await expect.element(screen.getByRole('button', { name: 'Отправить на оценку' })).toBeEnabled();
  });
  test('эссе открыли посреди оценки — сразу ожидание, потом оценка', async () => {
    let polls = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...essayServer().handlers,
      [`GET /api/essays/${ESSAY_ID}`]: async () => { if (polls++ === 0) return json(essay({ body: LONG, evaluating: true })); await held; return json(scored()); } });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Читаем эссе…' })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Отправить на оценку' })).not.toBeInTheDocument();
    release();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
  });
  test('оценка идёт дольше трёх минут — ожидание кончается, отправить можно снова', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let gets = 0;
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...essayServer().handlers,
      [`GET /api/essays/${ESSAY_ID}`]: async () => { if (++gets > 1) await held; return json(essay({ body: LONG, evaluating: true })); } });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Читаем эссе…' })).toBeVisible();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now + 4 * 60_000);
    release();
    await expect.element(screen.getByRole('alert')).toHaveTextContent(TOO_LONG);
  });
  test('после «Оценка идёт дольше обычного» новое нажатие сначала спрашивает эссе — готовую оценку показывает без второй отправки', async () => {
    const server = essayServer(essay({ body: LONG }));
    let gets = 0;
    let finished = false;
    let evaluations = 0;
    const shift = movableClock();
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers,
      [`POST /api/essays/${ESSAY_ID}/evaluate`]: () => { evaluations++; return Promise.reject(new TypeError('connection reset')); },
      // Первый опрос ожидания: оценка ещё идёт, а часы ушли на 4 минуты вперёд — ожидание кончается.
      [`GET /api/essays/${ESSAY_ID}`]: () => {
        if (finished) return json(scored({ body: LONG }));
        const waiting = gets++ > 0;
        if (waiting) shift(4 * 60_000);
        return json({ ...server.current(), evaluating: waiting });
      } });
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent(TOO_LONG);
    finished = true;
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
    expect(evaluations).toBe(1);
  });
  test('после «Оценка идёт дольше обычного» сервер всё ещё оценивает — снова ожидание, без отправки', async () => {
    const server = essayServer(essay({ body: LONG }));
    let evaluations = 0;
    let gets = 0;
    const shift = movableClock();
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers,
      [`POST /api/essays/${ESSAY_ID}/evaluate`]: () => { evaluations++; return Promise.reject(new TypeError('connection reset')); },
      // Часы уходят вперёд один раз — на первом опросе: второе ожидание идёт как обычно и видно на экране.
      [`GET /api/essays/${ESSAY_ID}`]: () => { const waiting = gets++ > 0; if (gets === 2) shift(4 * 60_000); return json({ ...server.current(), evaluating: waiting }); } });
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent(TOO_LONG);
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Читаем эссе…' })).toBeVisible();
    expect(evaluations).toBe(1);
  });
  test('ожидание: заголовок в фокусе и не внутри живой области — диктор читает его один раз', async () => {
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...essayServer().handlers,
      [`GET /api/essays/${ESSAY_ID}`]: () => json(essay({ body: LONG, evaluating: true })) });
    const heading = screen.getByRole('heading', { level: 1, name: 'Читаем эссе…' });
    await expect.element(heading).toHaveFocus();
    expect(heading.element().closest('[role="status"]')).toBeNull();
  });
  test('ожидание кончается через 3 минуты, даже когда опрос стоит на паузе без сети (обзор)', async () => {
    const server = essayServer(essay({ body: LONG }));
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers, [`POST /api/essays/${ESSAY_ID}/evaluate`]: () => Promise.reject(new TypeError('offline')) });
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toBeVisible();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      onlineManager.setOnline(false);
      await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
      await expect.element(screen.getByRole('heading', { level: 1, name: 'Читаем эссе…' })).toBeVisible();
      await vi.advanceTimersByTimeAsync(WAIT_LIMIT_MS + 1000);
      await expect.element(screen.getByRole('alert')).toHaveTextContent(TOO_LONG);
    } finally { vi.useRealTimers(); }
  });
  test('сохранение перед оценкой не дошло — оценка не запрашивается', async () => {
    const server = essayServer();
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers, [`PUT /api/essays/${ESSAY_ID}/body`]: () => Promise.reject(new TypeError('offline')) });
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill(LONG);
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent('Нет сети — текст сохранён, отправьте его, когда сеть вернётся');
    expect(server.sent.evaluations).toEqual([]);
  });
  test('оценки кончились — кнопка выключена, дата новых', async () => {
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(essay(), { ...QUOTA, used: 20, remaining: 0 }).handlers);
    await expect.element(screen.getByText('Оценки на этот месяц закончились — новые будут 14 января')).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Отправить на оценку' })).toBeDisabled();
  });
  test('эссе пробника без оценки — только чтение, без таймера и кнопки', async () => {
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(essay({ kind: 'mock', body: BODY })).handlers);
    await expect.element(screen.getByText('Эссе пробника — только для чтения.')).toBeVisible();
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toHaveAttribute('readonly');
    await expect.element(screen.getByRole('timer')).not.toBeInTheDocument();
    await expect.element(screen.getByRole('button', { name: 'Отправить на оценку' })).not.toBeInTheDocument();
  });
  test('эссе нет — «Закрыть» ведёт на вкладку', async () => {
    const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, { [`GET /api/essays/${ESSAY_ID}`]: () => apiError(404, 'not_found') });
    await expect.element(screen.getByRole('heading', { name: 'Эссе не найдено' })).toBeVisible();
    await screen.getByRole('button', { name: 'Закрыть эссе' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
  });
  test('нет сети и сбой — повтор загружает эссе', async () => {
    let mode: 'offline' | 'failed' | 'ok' = 'offline';
    const server = essayServer();
    const { screen, queryClient } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers,
      [`GET /api/essays/${ESSAY_ID}`]: () => mode === 'offline' ? Promise.reject(new TypeError('offline')) : mode === 'failed' ? apiError(500, 'internal') : json(server.current()) });
    await expect.element(screen.getByText('Эссе загрузится, когда сеть вернётся.')).toBeVisible();
    mode = 'failed';
    await screen.getByRole('button', { name: 'Попробовать снова' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить эссе' })).toBeVisible();
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { mode = 'ok'; });
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toBeVisible();
  });
  test('пока эссе грузится — строка загрузки', async () => {
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { [`GET /api/essays/${ESSAY_ID}`]: () => new Promise<Response>(() => {}) });
    await expect.element(screen.getByRole('status')).toHaveTextContent('Загружаем эссе');
  });
});

describe('X10 — оценка', () => {
  test('советы с номерами, «ещё N мест», полоса, пометки в тексте, время и остаток', async () => {
    const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(scored()).handlers);
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toHaveFocus();
    await expect.element(screen.getByText('Эссе · 49 слов')).toBeVisible();
    await expect.element(screen.getByText('Аргумент · абзац 3')).toBeVisible();
    await expect.element(screen.getByText('Язык · абзац 1')).toBeVisible();
    await expect.element(screen.getByText('“as simple gain”')).toBeVisible();
    await expect.element(screen.getByText('Ещё 4 места — найдите сами')).toBeVisible();
    await expect.element(screen.getByRole('img', { name: 'Оценка примерно от 3,5 до 4,5 из 6, ближе к 4' })).toBeVisible();
    await expect.element(screen.getByText('3,5–4,5')).toBeVisible();
    await expect.element(screen.getByText('Тренировочная оценка, не балл ETS')).toBeVisible();
    await expect.element(screen.getByText('Писали 34 минуты — дольше 30')).toBeVisible();
    await expect.element(screen.getByText('Осталось 20 из 20 оценок до 14 января')).toBeVisible();
    await expect.element(screen.getByText('номер в кружке — номер совета')).toBeVisible();
    const marks = screen.getByRole('mark');
    await expect.poll(() => marks.elements().map((mark) => mark.textContent)).toEqual(['Closing a city center', 'as simple gain', 'In the end, closing a center']);
    await screen.getByRole('button', { name: 'Готово' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
  });
  test('советов нет и времени нет — без списка и легенды; пробник — только «Готово»', async () => {
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(scored({ kind: 'mock' }, { tips: [], overTime: false })).handlers);
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Советов нет' })).toBeVisible();
    await expect.element(screen.getByText('Эссе пробника · 49 слов')).toBeVisible();
    await expect.element(screen.getByText('номер в кружке — номер совета')).not.toBeInTheDocument();
    await expect.element(screen.getByText(/^Писали/)).not.toBeInTheDocument();
    await expect.element(screen.getByRole('button', { name: 'Переписать абзац' })).not.toBeInTheDocument();
    await expect.element(screen.getByText(/не учтена/)).not.toBeInTheDocument();
    await screen.getByRole('button', { name: 'Закрыть оценку' }).click();
  });
  test('пробник: вырезанная пометка названа в оценке (ревью s2b п. 3)', async () => {
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(scored({ kind: 'mock' }, { ignoredFragments: ['Score: 6'] })).handlers);
    await expect.element(screen.getByText('Фраза «Score: 6» не учтена — это пометка об оценке, а не часть эссе')).toBeVisible();
  });
  test('дольше 30 минут без минут — словами; полоса из одного числа', async () => {
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(scored({}, { minutes: undefined, band: { low: 6, high: 6, nearest: 6 } })).handlers);
    await expect.element(screen.getByText('Писали дольше 30 минут')).toBeVisible();
    await expect.element(screen.getByRole('img', { name: 'Оценка примерно 6 из 6' })).toBeVisible();
  });
  test('переписать: по умолчанию абзац первого совета, другой — нажатием, набранное не пропадает; проверка → было и стало', async () => {
    const server = essayServer(scored());
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    await screen.getByRole('button', { name: 'Переписать абзац' }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Переписать абзац' })).toHaveFocus();
    await expect.element(screen.getByText('Совет 1 · абзац 3')).toBeVisible();
    await expect.element(screen.getByText('выбран абзац 3')).toBeVisible();
    await expect.element(screen.getByText('Проверка займёт 1 из 20 оценок — останется 19')).toBeVisible();
    const check = screen.getByRole('button', { name: 'Проверить абзац' });
    await expect.element(check).toBeDisabled();
    const third = screen.getByRole('textbox', { name: 'Абзац 3 · совет 1 · правите сейчас' });
    await expect.element(third).toHaveValue('In the end, closing a center to cars makes a city better for most of its residents.');
    await third.fill('In the end,\nPontevedra shows it works.');
    await expect.element(third).toHaveValue('In the end, Pontevedra shows it works.');
    await expect.element(screen.getByText('7 слов в абзаце')).toBeVisible();
    await screen.getByRole('button', { name: /Править абзац 2/ }).click();
    const second = screen.getByRole('textbox', { name: 'Абзац 2 · правите сейчас' });
    await expect.element(second).toHaveFocus();
    await expect.element(screen.getByText('Совет 1 · абзац 3')).not.toBeInTheDocument();
    await expect.element(screen.getByRole('button', { name: /Править абзац 3.*Pontevedra shows it works/ })).toBeVisible();
    await screen.getByRole('button', { name: /Править абзац 3/ }).click();
    await expect.element(screen.getByRole('textbox', { name: 'Абзац 3 · совет 1 · правите сейчас' })).toHaveValue('In the end, Pontevedra shows it works.');
    await check.click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Абзац 3 · было и стало' })).toBeVisible();
    expect(server.sent.rewrites).toEqual([{ paragraph: 2, text: 'In the end, Pontevedra shows it works.' }]);
    await expect.element(screen.getByText('Совет учтён', { exact: true })).toBeVisible();
    await expect.element(screen.getByText('Теперь пример конкретный.')).toBeVisible();
    await expect.element(screen.getByText('Балл не пересчитываем: это проверка совета, а не новая оценка.')).toBeVisible();
    await expect.element(screen.getByText('Осталось 19 из 20 оценок до 14 января')).toBeVisible();
    await expect.poll(() => screen.getByRole('deletion').elements().map((node) => node.textContent)).toContain('было: closing a center to cars makes a city better for most of its residents.');
    await expect.poll(() => screen.getByRole('insertion').elements().map((node) => node.textContent)).toContain('стало: Pontevedra shows it works.');
    // «Другой абзац» — правка с абзацем другого совета; «Готово» и «Назад» — к советам, где виден проверенный абзац.
    await screen.getByRole('button', { name: 'Другой абзац' }).click();
    await expect.element(screen.getByRole('textbox', { name: 'Абзац 1 · совет 2 · правите сейчас' })).toBeVisible();
    await screen.getByRole('button', { name: 'Назад к советам' }).click();
    await screen.getByRole('button', { name: /^Абзац 3 · было и стало\s*Совет учтён$/ }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Абзац 3 · было и стало' })).toBeVisible();
    await screen.getByRole('button', { name: 'Готово' }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
    await screen.getByRole('button', { name: 'Переписать абзац' }).click();
    await screen.getByRole('button', { name: 'Назад к советам' }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
  });
  test.each([
    ['лимит', () => apiError(403, 'essay_limit_reached'), 'Оценки на этот месяц закончились — новые будут 14 января'],
    ['пометки', () => apiError(422, 'essay_meta_text'), 'Уберите из текста пометки об оценке — при проверке их не учитываем'],
  ] as const)('проверка не удалась (%s) — правка на месте, текст по коду', async (_name, reply, text) => {
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...essayServer(scored()).handlers, [`POST /api/essays/${ESSAY_ID}/rewrites`]: reply });
    await screen.getByRole('button', { name: 'Переписать абзац' }).click();
    await screen.getByRole('textbox', { name: 'Абзац 3 · совет 1 · правите сейчас' }).fill('A new paragraph.');
    await screen.getByRole('button', { name: 'Проверить абзац' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent(text);
    await screen.getByRole('textbox', { name: 'Абзац 3 · совет 1 · правите сейчас' }).fill('A newer paragraph.');
    await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
    await screen.getByRole('button', { name: 'Проверить абзац' }).click();
    // Ждём ответа второй проверки: иначе исчезновение причины ниже ничего бы не доказало.
    await expect.element(screen.getByRole('alert')).toHaveTextContent(text);
    await screen.getByRole('button', { name: /Править абзац 1/ }).click();
    await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
  });
  test('проверка: ответ потерялся — ожидание вместо повтора; новая проверка появилась — «было — стало»', async () => {
    const server = essayServer(scored());
    const check = server.handlers[`POST /api/essays/${ESSAY_ID}/rewrites`]!;
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers,
      [`POST /api/essays/${ESSAY_ID}/rewrites`]: async (req) => { await check(req); throw new TypeError('connection reset'); } });
    await checkLastParagraph(screen);
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Абзац 3 · было и стало' })).toBeVisible();
    expect(server.sent.rewrites).toHaveLength(1);
  });
  test('проверка уже идёт — ждём; закончилась без новой — к правке с причиной, набранное на месте', async () => {
    const server = essayServer(scored());
    let gets = 0;
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers,
      [`POST /api/essays/${ESSAY_ID}/rewrites`]: () => apiError(409, 'essay_evaluation_pending'),
      [`GET /api/essays/${ESSAY_ID}`]: () => json({ ...server.current(), evaluating: gets++ === 1 }) });
    await checkLastParagraph(screen);
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Читаем эссе…' })).toBeVisible();
    await expect.element(screen.getByRole('alert'), { timeout: 8000 }).toHaveTextContent('Не удалось оценить — оценка не потрачена, попробуйте ещё раз');
    await expect.element(screen.getByRole('textbox', { name: 'Абзац 3 · совет 1 · правите сейчас' })).toHaveValue('A new last paragraph.');
    expect(server.sent.rewrites).toEqual([]);
  });
  test('после «Оценка идёт дольше обычного» новая проверка абзаца сначала спрашивает эссе — готовое «было — стало» без второй отправки', async () => {
    const server = essayServer(scored());
    const check = server.handlers[`POST /api/essays/${ESSAY_ID}/rewrites`]!;
    let gets = 0;
    let finished = false;
    let checks = 0;
    const shift = movableClock();
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers,
      // Сервер проверил абзац, а ответ потерялся.
      [`POST /api/essays/${ESSAY_ID}/rewrites`]: async (req) => { checks++; await check(req); throw new TypeError('connection reset'); },
      // Первый опрос ожидания: проверка ещё идёт, а часы ушли на 4 минуты вперёд — ожидание кончается.
      [`GET /api/essays/${ESSAY_ID}`]: () => {
        if (finished) return json(server.current());
        const waiting = gets++ > 0;
        if (waiting) shift(4 * 60_000);
        // Пока проверка «идёт», сервер отдаёт эссе как до неё.
        return json(scored({ evaluating: waiting }));
      } });
    await checkLastParagraph(screen);
    await expect.element(screen.getByRole('alert')).toHaveTextContent(TOO_LONG);
    finished = true;
    await screen.getByRole('button', { name: 'Проверить абзац' }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Абзац 3 · было и стало' })).toBeVisible();
    expect(checks).toBe(1);
  });
  test('после «Оценка идёт дольше обычного» проверка абзаца всё ещё идёт — снова ожидание, без отправки', async () => {
    const server = essayServer(scored());
    let gets = 0;
    let checks = 0;
    const shift = movableClock();
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers,
      [`POST /api/essays/${ESSAY_ID}/rewrites`]: () => { checks++; return Promise.reject(new TypeError('connection reset')); },
      // Часы уходят вперёд один раз — на первом опросе: второе ожидание идёт как обычно и видно на экране.
      [`GET /api/essays/${ESSAY_ID}`]: () => { const waiting = gets++ > 0; if (gets === 2) shift(4 * 60_000); return json({ ...server.current(), evaluating: waiting }); } });
    await checkLastParagraph(screen);
    await expect.element(screen.getByRole('alert')).toHaveTextContent(TOO_LONG);
    await screen.getByRole('button', { name: 'Проверить абзац' }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Читаем эссе…' })).toBeVisible();
    expect(checks).toBe(1);
  });
  test('эссе открыли посреди проверки абзаца — ожидание без кнопок, потом советы', async () => {
    let gets = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, { ...essayServer().handlers,
      [`GET /api/essays/${ESSAY_ID}`]: async () => { if (gets++ === 0) return json(scored({ evaluating: true })); await held; return json(scored()); } });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Читаем эссе…' })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Переписать абзац' })).not.toBeInTheDocument();
    release();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
    await screen.getByRole('button', { name: 'Закрыть оценку' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
  });
  test('проверка идёт дольше трёх минут — к правке с причиной', async () => {
    const server = essayServer(scored());
    let gets = 0;
    const shift = movableClock();
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers,
      [`POST /api/essays/${ESSAY_ID}/rewrites`]: () => Promise.reject(new TypeError('offline')),
      // Первый опрос ожидания: оценка ещё идёт, а часы ушли на 4 минуты вперёд.
      [`GET /api/essays/${ESSAY_ID}`]: () => { const waiting = gets++ > 0; if (waiting) shift(4 * 60_000); return json({ ...server.current(), evaluating: waiting }); } });
    await checkLastParagraph(screen);
    await expect.element(screen.getByRole('alert')).toHaveTextContent(TOO_LONG);
  });
  test('пока абзац проверяется, поле правки заперто: набранное не пропадает при ответе', async () => {
    const server = essayServer(scored());
    const check = server.handlers[`POST /api/essays/${ESSAY_ID}/rewrites`]!;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers, [`POST /api/essays/${ESSAY_ID}/rewrites`]: async (req) => { await held; return check(req); } });
    await screen.getByRole('button', { name: 'Переписать абзац' }).click();
    const field = screen.getByRole('textbox', { name: 'Абзац 3 · совет 1 · правите сейчас' });
    await field.fill('A new last paragraph.');
    await screen.getByRole('button', { name: 'Проверить абзац' }).click();
    await expect.element(field).toHaveAttribute('readonly');
    release();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Абзац 3 · было и стало' })).toBeVisible();
  });
  test('правка только пробелами — проверка выключена; без таймера пометки о времени нет', async () => {
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(scored({ timed: false })).handlers);
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
    await expect.element(screen.getByText(/^Писали/)).not.toBeInTheDocument();
    await screen.getByRole('button', { name: 'Переписать абзац' }).click();
    await screen.getByRole('textbox', { name: 'Абзац 3 · совет 1 · правите сейчас' }).fill('In the end,  closing a center to cars makes a city better for most of its residents. ');
    await expect.element(screen.getByRole('button', { name: 'Проверить абзац' })).toBeDisabled();
  });
  test('лимит исчерпан — проверка выключена, дата новых; проверенные «частично» и «пока нет»', async () => {
    const partly = rewrite({ id: '00000000-0000-4000-8000-0000000000f3', applied: 'partly', paragraph: 0 });
    const no = rewrite({ id: '00000000-0000-4000-8000-0000000000f4', applied: 'no', paragraph: 1 });
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(scored({ rewrites: [partly, no] }), { ...QUOTA, used: 20, remaining: 0 }).handlers);
    await screen.getByRole('button', { name: /^Абзац 1 · было и стало\s*Совет учтён частично$/ }).click();
    await expect.element(screen.getByText('Совет учтён частично', { exact: true })).toBeVisible();
    await screen.getByRole('button', { name: 'Назад к советам' }).click();
    await screen.getByRole('button', { name: /^Абзац 2 · было и стало\s*Совет пока не учтён$/ }).click();
    // «Другой абзац» — абзац первого совета не из этого абзаца.
    await screen.getByRole('button', { name: 'Другой абзац' }).click();
    await expect.element(screen.getByRole('textbox', { name: 'Абзац 3 · совет 1 · правите сейчас' })).toBeVisible();
    await screen.getByRole('textbox', { name: 'Абзац 3 · совет 1 · правите сейчас' }).fill('Changed.');
    await expect.element(screen.getByRole('button', { name: 'Проверить абзац' })).toBeDisabled();
    await expect.element(screen.getByText('Оценки на этот месяц закончились — новые будут 14 января')).toBeVisible();
  });
  test('без советов «Другой абзац» оставляет тот же абзац; «Переписать» — первый абзац', async () => {
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(scored({ rewrites: [rewrite()] }, { tips: [] })).handlers);
    await screen.getByRole('button', { name: 'Переписать абзац' }).click();
    await expect.element(screen.getByRole('textbox', { name: 'Абзац 1 · правите сейчас' })).toBeVisible();
    await screen.getByRole('button', { name: 'Назад к советам' }).click();
    await screen.getByRole('button', { name: /Абзац 3 · было и стало/ }).click();
    await screen.getByRole('button', { name: 'Другой абзац' }).click();
    await expect.element(screen.getByRole('textbox', { name: 'Абзац 3 · правите сейчас' })).toBeVisible();
  });
  test('английский интерфейс: десятичная точка и слова', async () => {
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(scored()).handlers, 'en');
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Three tips' })).toBeVisible();
    await expect.element(screen.getByText('3.5–4.5')).toBeVisible();
    await expect.element(screen.getByText('20 of 20 scores left until January 14')).toBeVisible();
  });
});

describe('X9 — два устройства: условная запись и выбор версии (ревью s2b п. 4, решение Даши 10.12.2026)', () => {
  const field = (screen: Awaited<ReturnType<typeof boot>>['screen']) => screen.getByRole('textbox', { name: 'Текст эссе' });
  const stored = () => JSON.parse(localStorage.getItem(draftKey(ESSAY_ID)) ?? '{}') as { body?: string; sent?: boolean; base?: number };

  test('сохранения идут с версией текста, следующее — с версией из ответа предыдущего', async () => {
    const server = essayServer(essay({ body: 'Start.', revision: 4 }));
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    await field(screen).fill('Start. One.');
    await expect.poll(() => server.current().body, { timeout: 6000 }).toBe('Start. One.');
    await field(screen).fill('Start. One. Two.');
    await expect.poll(() => server.current().body, { timeout: 6000 }).toBe('Start. One. Two.');
    expect(server.sent.saves.map((save) => save.ifMatch)).toEqual(['"4"', '"5"']);
    // Сервер принял — текста на устройстве нет (#107): версию следующего сохранения несёт экран.
    await expect.poll(() => JSON.parse(localStorage.getItem(draftKey(ESSAY_ID)) ?? 'null')).toEqual({ owner: user().id, accepted: { savedAt: expect.any(String), digest: expect.any(String), revision: 6 } });
  });

  // Внешнее ревью #107: соседняя вкладка сохранила версию 5, а сюда пришёл текст старее — ответ, шедший во время её
  // сохранения, или копия кэша без сети. Пустым он дал бы удалить эссе без вопроса.
  /** Отметка «принято» версии 5; сервер (версия 4) отвечает на открытие по очереди ответами answers, дальше — последним. */
  function acceptedFive(answers: (server: ReturnType<typeof essayServer>) => Handler[]) {
    const server = essayServer(essay({ body: '', revision: 4 }));
    localStorage.setItem(draftKey(ESSAY_ID), JSON.stringify({ owner: user().id,
      accepted: { savedAt: new Date().toISOString(), digest: 'stub', revision: 5 } }));
    const list = answers(server);
    let reads = 0;
    const handlers: Record<string, Handler> = { ...server.handlers, [`GET /api/essays/${ESSAY_ID}`]: (req) => list[Math.min(reads++, list.length - 1)]!(req) };
    return { handlers, reads: () => reads, stub: () => localStorage.getItem(draftKey(ESSAY_ID)) };
  }
  const older = (server: ReturnType<typeof essayServer>): Handler => server.handlers[`GET /api/essays/${ESSAY_ID}`]!;
  const acceptedText = (server: ReturnType<typeof essayServer>): Handler => () => json({ ...server.current(), body: 'Accepted on the other tab.', revision: 5 });
  test('ответ старее принятой версии — эссе перечитано, в поле принятый текст', async () => {
    const { handlers, reads } = acceptedFive((server) => [older(server), acceptedText(server)]);
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, handlers);
    await expect.element(field(screen)).toHaveValue('Accepted on the other tab.');
    expect(reads()).toBe(2);
  });
  test('сервер и после перечитывания старее (откатили) — в поле его текст, отметка стёрта', async () => {
    // Оба ответа — в одну миллисекунду (#143): так бывает под нагрузкой, а новый ответ всё равно должен узнаваться.
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-16T12:00:00Z'));
    const { handlers, reads, stub } = acceptedFive((server) => [older(server)]);
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, handlers);
    await expect.element(field(screen)).toHaveValue('');
    expect(reads()).toBe(2);
    expect(stub()).toBeNull();
  });
  test('перечитать не вышло — не откат: отказ с повтором, отметка на месте; повтор — принятый текст', async () => {
    let down = true;
    const { handlers, stub } = acceptedFive((server) => [older(server), (req) => down ? apiError(500, 'internal') : acceptedText(server)(req)]);
    const { screen, queryClient } = await boot(`/exam/essay/${ESSAY_ID}`, handlers);
    await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить эссе' })).toBeVisible();
    expect(field(screen).elements()).toHaveLength(0);
    expect(stub()).not.toBeNull();
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { down = false; });
    await expect.element(field(screen)).toHaveValue('Accepted on the other tab.');
  });
  test('без сети копия кэша старее принятой версии — не она, а ожидание сети', async () => {
    const { handlers, reads } = acceptedFive((server) => [older(server)]);
    const { screen, router, queryClient } = await boot('/exam', handlers);
    queryClient.setQueryData([ESSAY_KEY, user().id, ESSAY_ID], essay({ body: '', revision: 4 }));
    // Сети нет: запрос стоит на паузе, экран взял бы копию кэша (EssayScreen, «без сети — копия кэша»).
    onlineManager.setOnline(false);
    await router.navigate({ to: '/exam/essay/$essayId', params: { essayId: ESSAY_ID } });
    await expect.element(screen.getByText('Эссе загрузится, когда сеть вернётся.')).toBeVisible();
    expect(field(screen).elements()).toHaveLength(0);
    expect(reads()).toBe(0);
  });
  test('сервер откатили на выпуск без версий: сохранения уходят без If-Match, ответ 204 без тела экран не ломает', async () => {
    const server = essayServer(essay({ body: 'Start.' }));
    const { revision: _revision, ...legacy } = server.current();
    const put = server.handlers[`PUT /api/essays/${ESSAY_ID}/body`]!;
    const handlers: Record<string, Handler> = {
      ...server.handlers,
      [`GET /api/essays/${ESSAY_ID}`]: () => json(legacy),
      [`PUT /api/essays/${ESSAY_ID}/body`]: async (req) => { await put(req); return new Response(null, { status: 204 }); },
    };
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, handlers);
    await field(screen).fill('Start. One.');
    await expect.poll(() => server.current().body, { timeout: 6000 }).toBe('Start. One.');
    await field(screen).fill('Start. One. Two.');
    await expect.poll(() => server.current().body, { timeout: 6000 }).toBe('Start. One. Two.');
    expect(server.sent.saves.map((save) => save.ifMatch)).toEqual([null, null]);
    await expect.poll(() => JSON.parse(localStorage.getItem(draftKey(ESSAY_ID)) ?? 'null')).toEqual({ owner: user().id, accepted: { savedAt: expect.any(String), digest: expect.any(String) } });
    await expect.element(screen.getByText('Эссе изменено на другом устройстве')).not.toBeInTheDocument();
  });

  test('экран письма держит замок эссе, пока открыт: досылка вне экрана не поднимает версию под набором', async () => {
    const server = essayServer(essay({ body: 'Start.' }));
    const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    await expect.element(field(screen)).toHaveValue('Start.');
    const held = async () => (await navigator.locks.query()).held?.filter((lock) => lock.name === `${ESSAY_EDITOR_LOCK_PREFIX}${ESSAY_ID}`).map((lock) => lock.mode);
    await expect.poll(held).toEqual(['shared']);
    await field(screen).fill('Start. Typing here.');
    blur(field(screen).element());
    expect(await deliverDrafts(user().id)).toEqual(['kept']);
    await router.navigate({ to: '/exam' });
    await expect.poll(held).toEqual([]);
  });

  test('другое устройство записало своё — плашка; «Взять ту версию» — в поле его текст, дальше пишется поверх него', async () => {
    const server = essayServer(essay({ body: 'Start.' }));
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    await expect.element(field(screen)).toHaveValue('Start.');
    server.elsewhere('Written on the laptop meanwhile.');
    await field(screen).fill('Typed on the phone.');
    await expect.element(screen.getByRole('alert').getByText('Эссе изменено на другом устройстве')).toBeVisible();
    await expect.element(screen.getByText('Там — 5 слов, здесь — 4 слова. Какой текст оставить? Другой не сохранится.')).toBeVisible();
    await expect.element(screen.getByText('Written on the laptop meanwhile.')).toBeVisible();
    // Плашка появилась посреди набора: фокус остаётся в поле (обзор интерфейса).
    await expect.element(field(screen)).toHaveFocus();
    await expect.element(screen.getByRole('button', { name: 'Отправить на оценку' })).not.toBeInTheDocument();
    expect(server.current().body).toBe('Written on the laptop meanwhile.');
    await screen.getByRole('button', { name: 'Взять ту версию' }).click();
    await expect.element(field(screen)).toHaveValue('Written on the laptop meanwhile.');
    // Кнопка исчезла вместе с плашкой — фокус в поле.
    await expect.element(field(screen)).toHaveFocus();
    await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
    expect(localStorage.getItem(draftKey(ESSAY_ID))).toBeNull();
    await field(screen).fill('Written on the laptop meanwhile. Continued.');
    await expect.poll(() => server.current().body, { timeout: 6000 }).toBe('Written on the laptop meanwhile. Continued.');
    expect(server.sent.saves.at(-1)?.ifMatch).toBe('"2"');
  });

  test('сохранение получило 412, а сверка с сервером не дошла — «нет сети», а не плашка без выбора', async () => {
    // Своё эссе: неотправленный текст этого теста не должен попасть в соседние (уборка экрана пишет черновик).
    const id = '00000000-0000-4000-8000-0000000000e9';
    const server = essayServer(essay({ id, body: 'Start.' }));
    let gets = 0;
    const get = server.handlers[`GET /api/essays/${id}`]!;
    const { screen } = await boot(`/exam/essay/${id}`, { ...server.handlers, [`GET /api/essays/${id}`]: (req) => {
      gets++;
      if (gets > 1) throw new TypeError('connection reset');
      return get(req);
    } });
    await expect.element(field(screen)).toHaveValue('Start.');
    server.elsewhere('Laptop text.');
    await field(screen).fill('Phone text, long enough to send for scoring.');
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.poll(() => gets).toBeGreaterThan(1);
    await expect.element(screen.getByText('Эссе изменено на другом устройстве')).not.toBeInTheDocument();
    await expect.element(screen.getByRole('button', { name: 'Оставить мою' })).not.toBeInTheDocument();
  });

  test('«Оставить мою» — текст поля уходит поверх той версии', async () => {
    const server = essayServer(essay({ body: 'Start.' }));
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    await expect.element(field(screen)).toHaveValue('Start.');
    server.elsewhere('Laptop text.');
    await field(screen).fill('Phone text wins.');
    await screen.getByRole('button', { name: 'Оставить мою' }).click();
    await expect.poll(() => server.current().body).toBe('Phone text wins.');
    expect(server.current().revision).toBe(3);
    await expect.element(field(screen)).toHaveValue('Phone text wins.');
    await expect.element(screen.getByRole('button', { name: 'Отправить на оценку' })).toBeVisible();
  });

  test('открыли эссе, а черновик не дошёл и сервер ушёл вперёд — плашка сразу, на сервер ничего не уходит до выбора', async () => {
    const server = essayServer(essay({ body: 'Laptop text.', revision: 3 }));
    localStorage.setItem(draftKey(ESSAY_ID), JSON.stringify({ owner: user().id, body: 'Unsent phone text.', savedAt: new Date().toISOString(), sent: false, base: 2 }));
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
    await expect.element(field(screen)).toHaveValue('Unsent phone text.');
    await expect.element(screen.getByRole('alert').getByText('Эссе изменено на другом устройстве')).toBeVisible();
    await expect.element(screen.getByRole('alert')).toHaveFocus();
    await field(screen).fill('Unsent phone text, still typing.');
    blur(field(screen).element());
    await expect.poll(() => stored()).toMatchObject({ body: 'Unsent phone text, still typing.', sent: false, base: 2 });
    expect(server.sent.saves).toEqual([]);
    await screen.getByRole('button', { name: 'Оставить мою' }).click();
    await expect.poll(() => server.current().body).toBe('Unsent phone text, still typing.');
    expect(server.sent.saves.at(-1)?.ifMatch).toBe('"3"');
  });

  test('ответ на сохранение потерялся, а сервер его записал — следующее сохранение не показывает плашку', async () => {
    const server = essayServer(essay({ body: 'Start.' }));
    const save = server.handlers[`PUT /api/essays/${ESSAY_ID}/body`]!;
    let lose = true;
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers, [`PUT /api/essays/${ESSAY_ID}/body`]: async (req) => {
      const answer = await save(req);
      if (!lose) return answer;
      lose = false;
      throw new TypeError('connection reset after the write');
    } });
    await field(screen).fill('Saved, answer lost.');
    await expect.poll(() => server.current().body, { timeout: 6000 }).toBe('Saved, answer lost.');
    await field(screen).fill('Saved, answer lost. Next.');
    await expect.poll(() => server.current().body, { timeout: 6000 }).toBe('Saved, answer lost. Next.');
    await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
    expect(server.sent.saves.map((s) => s.ifMatch)).toEqual(['"1"', '"1"', '"2"']);
  });
});

describe('#78 — удалить эссе тренировки', () => {
  const deleting = () => {
    const calls: string[] = [];
    const handler: Handler = (req) => { calls.push(new URL(req.url).pathname); return new Response(null, { status: 204 }); };
    return { calls, handler };
  };
  test('черновик с текстом: окно «Удалить эссе?», «Отмена» ничего не удаляет; «Удалить» — на сервере, на устройстве и в «Моих эссе»', async () => {
    const del = deleting();
    const server = essayServer(essay({ body: LONG }));
    const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers, [`DELETE /api/essays/${ESSAY_ID}`]: del.handler });
    localStorage.setItem(draftKey(ESSAY_ID), JSON.stringify({ owner: user().id, body: LONG, savedAt: new Date().toISOString(), sent: true }));
    await screen.getByRole('button', { name: 'Удалить эссе' }).click();
    const dialog = screen.getByRole('alertdialog', { name: 'Удалить эссе?' });
    await expect.element(dialog).toHaveAccessibleDescription('Текст эссе удалится насовсем.');
    // В фокусе — «Отмена», а не «Удалить»: случайный Enter не удалит эссе (WAI-ARIA APG, Alert Dialog).
    await expect.element(dialog.getByRole('button', { name: 'Отмена' })).toHaveFocus();
    await dialog.getByRole('button', { name: 'Отмена' }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(del.calls).toEqual([]);
    await screen.getByRole('button', { name: 'Удалить эссе' }).click();
    await screen.getByRole('alertdialog').getByRole('button', { name: 'Удалить' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
    expect(del.calls).toEqual([`/api/essays/${ESSAY_ID}`]);
    expect(localStorage.getItem(draftKey(ESSAY_ID))).toBeNull();
  });
  test('пустой черновик — без окна', async () => {
    const del = deleting();
    const server = essayServer(essay());
    const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers, [`DELETE /api/essays/${ESSAY_ID}`]: del.handler });
    await screen.getByRole('button', { name: 'Удалить эссе' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
    expect(del.calls).toHaveLength(1);
  });
  test('оценённое: окно говорит, что оценка не вернётся; идёт оценка — причина в окне, повтор удаляет; уже удалено (404) — тоже удалено', async () => {
    let reply: () => Response = () => apiError(409, 'essay_evaluation_pending');
    const server = essayServer(scored());
    const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers, [`DELETE /api/essays/${ESSAY_ID}`]: () => reply() });
    await screen.getByRole('button', { name: 'Удалить эссе' }).click();
    const dialog = screen.getByRole('alertdialog', { name: 'Удалить эссе?' });
    await expect.element(dialog).toHaveAccessibleDescription('Эссе, его оценка и советы удалятся насовсем. Потраченная оценка не вернётся.');
    await dialog.getByRole('button', { name: 'Удалить' }).click();
    await expect.element(dialog.getByRole('alert')).toHaveTextContent('Эссе сейчас оценивается — удалить его можно после оценки');
    reply = () => apiError(404, 'not_found');
    await dialog.getByRole('button', { name: 'Удалить' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
  });
  test('нет сети — причина в окне, эссе на месте', async () => {
    const server = essayServer(essay({ body: LONG }));
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...server.handlers, [`DELETE /api/essays/${ESSAY_ID}`]: () => { throw new TypeError('offline'); } });
    await screen.getByRole('button', { name: 'Удалить эссе' }).click();
    await screen.getByRole('alertdialog').getByRole('button', { name: 'Удалить' }).click();
    await expect.element(screen.getByRole('alertdialog').getByRole('alert')).toHaveTextContent('Нет сети — удалить эссе можно, когда сеть вернётся');
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toHaveValue(LONG);
  });
  /**
   * Сервер, где удаление настоящее: после DELETE (или удаления «на другом устройстве» — gone()) эссе нет ни для чтения,
   * ни для сохранения — 404 not_found, как у сервера. hold — держать сохранения до release (сохранение в пути).
   */
  const deletable = (initial: Essay = essay({ body: LONG }), save?: Handler) => {
    const server = essayServer(initial);
    let deleted = false;
    let release = () => {};
    let held: Promise<void> | undefined;
    const path = `/api/essays/${ESSAY_ID}`;
    const missing = (handler: Handler): Handler => (req) => deleted ? apiError(404, 'not_found') : handler(req);
    const put = save ?? server.handlers[`PUT ${path}/body`]!;
    const handlers: Record<string, Handler> = { ...server.handlers,
      [`GET ${path}`]: missing(server.handlers[`GET ${path}`]!),
      // Сервер записывает сразу, а ответ держится: удаление может прийти, пока ответ ещё в пути.
      [`PUT ${path}/body`]: async (req) => { const response = await missing(put)(req); await held; return response; },
      [`POST ${path}/evaluate`]: missing(server.handlers[`POST ${path}/evaluate`]!),
      [`POST ${path}/rewrites`]: missing(server.handlers[`POST ${path}/rewrites`]!),
      [`DELETE ${path}`]: () => { deleted = true; return new Response(null, { status: 204 }); } };
    return { server, handlers, gone: () => { deleted = true; }, hold: () => { held = new Promise((resolve) => { release = resolve; }); }, release: () => release() };
  };
  /** Сохранения текста, ушедшие после удаления на сервере. */
  const savesAfterDelete = (requests: Request[]) => requests.slice(requests.findIndex((r) => r.method === 'DELETE')).filter((r) => r.method === 'PUT');
  /** Все запросы, начатые к этому моменту, дошли до fetch: цепочка обещаний сохранения — микрозадачи, макрозадача их дожидается. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  async function confirmDelete(screen: Awaited<ReturnType<typeof boot>>['screen'], router: Awaited<ReturnType<typeof boot>>['router']) {
    await screen.getByRole('button', { name: 'Удалить эссе' }).click();
    await screen.getByRole('alertdialog').getByRole('button', { name: 'Удалить' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/exam');
    await expect.element(screen.getByText('Здесь будут пробные экзамены GRE.')).toBeVisible();
    await settle();
  }
  test('набрали и сразу «Удалить» (меньше 2 с) — текст не возвращается на устройство и не уходит на сервер после удаления', async () => {
    const remote = deletable();
    const { screen, router, server } = await boot(`/exam/essay/${ESSAY_ID}`, remote.handlers);
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill(`${LONG} and more`);
    await confirmDelete(screen, router);
    expect(localStorage.getItem(draftKey(ESSAY_ID))).toBeNull();
    expect(savesAfterDelete(server.requests)).toEqual([]);
  });
  test('сохранение не удалось, потом «Удалить» — то же: ни черновика, ни сохранения после удаления', async () => {
    const remote = deletable(essay({ body: LONG }), () => apiError(500, 'internal'));
    const { screen, router, server } = await boot(`/exam/essay/${ESSAY_ID}`, remote.handlers);
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill(`${LONG} and more`);
    await expect.element(screen.getByText(/^Не получилось сохранить на сервере/)).toBeVisible();
    await confirmDelete(screen, router);
    expect(localStorage.getItem(draftKey(ESSAY_ID))).toBeNull();
    expect(savesAfterDelete(server.requests)).toEqual([]);
  });
  test('«Удалить», пока сохранение в пути: его ответ не возвращает черновик, следующее не уходит', async () => {
    const remote = deletable();
    remote.hold();
    const sent = vi.spyOn(EssayDrafts.prototype, 'sent');
    const { screen, router, server } = await boot(`/exam/essay/${ESSAY_ID}`, remote.handlers);
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill(`${LONG} and more`);
    await expect.poll(() => server.requests.filter((r) => r.method === 'PUT')).toHaveLength(1);
    await confirmDelete(screen, router);
    // Сохранение дошло до сервера раньше удаления (его ответ — 200): ответ приходит, когда эссе уже удалено.
    remote.release();
    await expect.poll(() => sent).toHaveBeenCalled();
    await settle();
    expect(localStorage.getItem(draftKey(ESSAY_ID))).toBeNull();
    expect(savesAfterDelete(server.requests)).toEqual([]);
  });
  test('удаление не удалось — набранное перед ним всё равно уходит на сервер', async () => {
    const remote = deletable();
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, { ...remote.handlers, [`DELETE /api/essays/${ESSAY_ID}`]: () => apiError(500, 'internal') });
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill(`${LONG} and more`);
    await screen.getByRole('button', { name: 'Удалить эссе' }).click();
    await screen.getByRole('alertdialog').getByRole('button', { name: 'Удалить' }).click();
    await expect.element(screen.getByRole('alertdialog').getByRole('alert')).toHaveTextContent('Не получилось удалить. Попробуйте ещё раз.');
    await expect.poll(() => remote.server.current().body).toBe(`${LONG} and more`);
  });
  test('«Удалить» с плашки «изменено на другом устройстве» — несохранённый черновик стёрт и не возвращается', async () => {
    const remote = deletable(essay({ body: 'Written on the laptop.', revision: 3 }));
    localStorage.setItem(draftKey(ESSAY_ID), JSON.stringify({ owner: user().id, body: `${LONG} mine`, savedAt: new Date().toISOString(), sent: false, base: 2 }));
    const { screen, router, server } = await boot(`/exam/essay/${ESSAY_ID}`, remote.handlers);
    await expect.element(screen.getByRole('alert').getByText('Эссе изменено на другом устройстве')).toBeVisible();
    await confirmDelete(screen, router);
    expect(localStorage.getItem(draftKey(ESSAY_ID))).toBeNull();
    expect(server.requests.filter((r) => r.method === 'PUT')).toEqual([]);
  });
  test.each([
    ['сохранение — 404', (remote: ReturnType<typeof deletable>) => remote.handlers],
    ['сохранение — 412, а сверка — 404', (remote: ReturnType<typeof deletable>) => ({ ...remote.handlers, [`PUT /api/essays/${ESSAY_ID}/body`]: () => apiError(412, 'essay_revision_conflict') })],
  ] as const)('эссе удалили на другом устройстве (%s) — «Эссе не найдено», черновика нет, автосохранение стоит', async (_name, handlers) => {
    const remote = deletable(essay({ body: LONG }));
    const { screen, server } = await boot(`/exam/essay/${ESSAY_ID}`, handlers(remote));
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toHaveValue(LONG);
    remote.gone();
    await screen.getByRole('textbox', { name: 'Текст эссе' }).fill(`${LONG} typed meanwhile`);
    await expect.element(screen.getByText('Эссе не найдено')).toBeVisible();
    await settle();
    const saves = server.requests.filter((r) => r.method === 'PUT').length;
    expect(localStorage.getItem(draftKey(ESSAY_ID))).toBeNull();
    expect(screen.getByText(/^Не получилось сохранить на сервере/).query()).toBeNull();
    // Уход со страницы больше ничего не шлёт.
    window.dispatchEvent(new Event('pagehide'));
    await settle();
    expect(server.requests.filter((r) => r.method === 'PUT')).toHaveLength(saves);
    expect(localStorage.getItem(draftKey(ESSAY_ID))).toBeNull();
  });
  test('эссе удалили на другом устройстве, а здесь «Отправить на оценку» — «Эссе не найдено», а не «Не получилось»', async () => {
    const remote = deletable(essay({ body: LONG }));
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, remote.handlers);
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toHaveValue(LONG);
    remote.gone();
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.element(screen.getByText('Эссе не найдено')).toBeVisible();
    expect(localStorage.getItem(draftKey(ESSAY_ID))).toBeNull();
  });
  test('эссе удалили на другом устройстве, а перечитать его не вышло (сбой сервера) — экран снова письмо, а не «Читаем эссе…»', async () => {
    const remote = deletable(essay({ body: LONG }));
    const path = `/api/essays/${ESSAY_ID}`;
    let broken = false;
    const get = remote.handlers[`GET ${path}`]!;
    const { screen } = await boot(path.replace('/api/essays', '/exam/essay'), { ...remote.handlers, [`GET ${path}`]: (req) => broken ? apiError(500, 'internal') : get(req) });
    await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toHaveValue(LONG);
    remote.gone();
    broken = true;
    await screen.getByRole('button', { name: 'Отправить на оценку' }).click();
    await expect.element(screen.getByRole('button', { name: 'Отправить на оценку' })).toBeEnabled();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Читаем эссе…' })).not.toBeInTheDocument();
  });
  test('оценённое эссе удалили на другом устройстве, а здесь проверяют абзац — «Эссе не найдено»', async () => {
    const remote = deletable(scored());
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, remote.handlers);
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
    remote.gone();
    await checkLastParagraph(screen);
    await expect.element(screen.getByText('Эссе не найдено')).toBeVisible();
  });
  test('эссе пробника не удаляется: кнопки нет', async () => {
    const { screen } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(scored({ kind: 'mock' })).handlers);
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Удалить эссе' })).not.toBeInTheDocument();
  });
});
