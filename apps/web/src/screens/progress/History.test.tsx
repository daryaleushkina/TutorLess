import type { TrainingHistory, TrainingHistoryItem, TrainingSession } from '@greprep/api-client';
import { onlineManager } from '@tanstack/react-query';
import { page } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { apiError, claimTrainingStorage, clickRecovering, fakeServer, json, renderApp, user, type Handler } from '../../test/app';
import { givenAnswer, trainingOptions, trainingSession } from '../../test/training';
import { storedTraining, type StoredTraining } from '../../training/model';
import { trainingRepository } from '../../training/repository';
import { FINISHED_ATTEMPTS, mockCatalog } from '../../test/mock';

// «Сегодня» — пятница 4 декабря 2026, 18:00 (пояс браузера тестов — Москва).
const NOW = new Date(2026, 11, 4, 18, 0);
const id = (n: number) => `00000000-0000-4000-8000-0000000005${String(n).padStart(2, '0')}`;
const row = (n: number, startedAt: Date, over: Partial<TrainingHistoryItem> = {}): TrainingHistoryItem => ({ id: id(n), section: 'verbal', questionTypes: ['text_completion'],
  mode: 'practice', startedAt: startedAt.toISOString(), finishedAt: new Date(startedAt.getTime() + 720_000).toISOString(), durationSeconds: 720, size: 10, answered: 10, correct: 8,
  resumable: false, ...over });
const PAGE_1: TrainingHistory = { next: 'cursor-2', items: [
  row(1, new Date(2026, 11, 4, 14, 20)),
  row(2, new Date(2026, 11, 4, 0, 5), { finishedAt: undefined, durationSeconds: undefined, answered: 4, correct: 3, resumable: true }),
  row(3, new Date(2026, 11, 3, 21, 5), { section: 'quant', questionTypes: ['quantitative_comparison'], mode: 'check', durationSeconds: 900, size: 15, correct: 13 }),
] };
const PAGE_2: TrainingHistory = { next: null, items: [
  row(4, new Date(2026, 11, 3, 8, 15), { section: 'quant', questionTypes: ['quantitative_comparison'] }),
  row(5, new Date(2026, 9, 2, 10, 0), { questionTypes: ['text_completion', 'sentence_equivalence'], size: 12, correct: 9 }),
] };
const params = (request: Request) => new URL(request.url).searchParams;
const pages: Handler = (req) => json(params(req).get('cursor') === 'cursor-2' ? PAGE_2 : PAGE_1);
const handlers = (over: Record<string, Handler> = {}) => ({
  'GET /api/me': () => json(user()), 'GET /api/trainings/options': () => json(trainingOptions()), 'GET /api/history': pages, ...over,
});
const historyRequests = (requests: Request[]) => requests.filter((request) => new URL(request.url).pathname === '/api/history');

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); onlineManager.setOnline(true); });

describe('G7 «Вся история»', () => {
  test('строки по дням, режим в подписи; вкладка «Прогресс» выбрана, вместо шапки — «Назад» на «Прогресс»', async () => {
    fakeServer(handlers());
    const { screen, router } = await renderApp({ path: '/progress/history' });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'История' })).toBeVisible();
    const today = screen.getByRole('list', { name: 'Сегодня' }).getByRole('link');
    await expect.element(today.nth(0)).toMatchTextContent('Text Completion14:20 · Практика · 12 мин8/10');
    await expect.element(today.nth(0)).toHaveAccessibleName(/8 из 10 верно/);
    await expect.element(today.nth(1)).toMatchTextContent('Text Completion0:05 · Практика · не закончена · 4 из 10');
    await expect.element(screen.getByRole('list', { name: 'Вчера' }).getByRole('link')).toMatchTextContent('Quantitative Comparison21:05 · Проверка · 15 мин13/15');
    await expect.element(screen.getByRole('navigation', { name: 'Разделы' }).getByRole('link', { name: 'Прогресс' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Профиль' }).elements()).toHaveLength(0);
    await screen.getByRole('link', { name: 'Назад' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/progress');
  });

  test('пробники (#65): законченные попытки — отдельным блоком над тренировками; с фильтром раздела блока нет', async () => {
    fakeServer(handlers({ 'GET /api/mocks': () => json(mockCatalog({ attempts: FINISHED_ATTEMPTS })) }));
    const { screen, router } = await renderApp({ path: '/progress/history' });
    const block = screen.getByRole('list', { name: 'Пробные экзамены' });
    await expect.element(block.getByRole('link', { name: /Пробный экзамен 1.*2 декабря.*V.152–160 · Q.155–162.*наша оценка/ })).toBeVisible();
    await expect.element(block.getByRole('link', { name: /Пробный экзамен 2.*20 ноября · эссе.*без оценки/ })).toBeVisible();
    await router.navigate({ to: '/progress/history', search: { section: 'verbal' } });
    await expect.element(screen.getByRole('list', { name: 'Пробные экзамены' })).not.toBeInTheDocument();
  });
  test('законченная строка ведёт в G8 с фильтром, незаконченная — в сессию', async () => {
    fakeServer(handlers());
    const { screen, router } = await renderApp({ path: '/progress/history?section=verbal' });
    await screen.getByRole('link', { name: /^Text Completion\s*14:20/ }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/progress/history/${id(1)}`);
    expect(router.state.location.search).toEqual({ section: 'verbal' });
    await router.navigate({ to: '/progress/history' });
    await screen.getByRole('link', { name: /не закончена/ }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/training/${id(2)}`);
  });

  test('«Показать ещё» догружает по курсору по 20 и пропадает на последней странице; день, разорванный страницами, — один', async () => {
    const server = fakeServer(handlers());
    const { screen } = await renderApp({ path: '/progress/history' });
    await expect.element(screen.getByRole('list', { name: 'Вчера' }).getByRole('listitem')).toHaveLength(1);
    expect(screen.getByRole('list', { name: '2 октября' }).elements()).toHaveLength(0);
    await screen.getByRole('button', { name: 'Показать ещё' }).click();
    await expect.element(screen.getByRole('list', { name: '2 октября' })).toBeVisible();
    await expect.element(screen.getByRole('list', { name: '2 октября' }).getByRole('link')).toMatchTextContent('Verbal10:00 · Практика · 12 мин9/12');
    expect(screen.getByRole('list', { name: 'Вчера' }).getByRole('listitem').elements()).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Показать ещё' }).elements()).toHaveLength(0);
    // Вход сам помечает историю устаревшей (useTrainingUpdates), поэтому первую страницу могли запросить дважды.
    const requests = historyRequests(server.requests).map(params);
    expect(new Set(requests.map((query) => [query.get('limit'), query.get('cursor'), query.get('exam'), query.get('section')].join()))).toEqual(new Set(['20,,gre,', '20,cursor-2,gre,']));
    expect(requests.at(-1)!.get('cursor')).toBe('cursor-2');
    // Каждая страница — с возможностями: без них сервер скрыл бы тренировки новых форм.
    for (const request of historyRequests(server.requests)) expect(request.headers.get('X-Training-Capabilities')).toContain('numeric_entry');
  });

  test('фильтр — «Все · Verbal · Quant», только разделы с заданиями; выбор в адресе и в запросе; пусто в разделе — спокойная строка', async () => {
    const server = fakeServer(handlers({ 'GET /api/history': (req) => params(req).get('section') === 'quant' ? json({ items: [], next: null }) : pages(req) }));
    const { screen, router } = await renderApp({ path: '/progress/history' });
    const filter = screen.getByRole('group', { name: 'Раздел' });
    await expect.element(filter.getByRole('button')).toHaveLength(3);
    await expect.element(filter.getByRole('button', { name: 'Все' })).toHaveAttribute('aria-pressed', 'true');
    expect(filter.getByRole('button', { name: 'Эссе' }).elements()).toHaveLength(0);
    await filter.getByRole('button', { name: 'Quant' }).click();
    await expect.element(screen.getByText('Тренировок по Quant пока нет.')).toBeVisible();
    expect(router.state.location.search).toEqual({ section: 'quant' });
    await expect.element(filter.getByRole('button', { name: 'Quant' })).toHaveAttribute('aria-pressed', 'true');
    expect(params(historyRequests(server.requests).at(-1)!).get('section')).toBe('quant');
    await filter.getByRole('button', { name: 'Все' }).click();
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
    expect(router.state.location.search).toEqual({});
  });

  test('одного раздела с заданиями мало для фильтра; каталог не загрузился — список всё равно виден', async () => {
    fakeServer(handlers({ 'GET /api/trainings/options': () => apiError(500, 'internal') }));
    const { screen } = await renderApp({ path: '/progress/history' });
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
    expect(screen.getByRole('group', { name: 'Раздел' }).elements()).toHaveLength(0);
  });

  test('применённый фильтр не пропадает, даже если каталога нет: его можно снять', async () => {
    fakeServer(handlers({ 'GET /api/trainings/options': () => apiError(500, 'internal') }));
    const { screen, router } = await renderApp({ path: '/progress/history?section=quant' });
    const filter = screen.getByRole('group', { name: 'Раздел' });
    await expect.element(filter.getByRole('button', { name: 'Quant' })).toHaveAttribute('aria-pressed', 'true');
    await filter.getByRole('button', { name: 'Все' }).click();
    await expect.poll(() => router.state.location.search).toEqual({});
  });

  test('каталог повторяет запрос из-за сети — список не ждёт его повторов', async () => {
    let attempts = 0;
    fakeServer(handlers({ 'GET /api/trainings/options': () => { attempts++; return Promise.reject(new TypeError('Failed to fetch')); } }));
    const { queryClient, screen, router } = await renderApp({ path: '/settings' });
    await expect.element(screen.getByRole('button', { name: 'Выйти' })).toBeVisible();
    // Повторы — с паузой, как в бою (renderApp убирает её ради скорости): скелет не должен ждать их конца.
    queryClient.setDefaultOptions({ queries: { ...queryClient.getDefaultOptions().queries, retryDelay: 60_000 } });
    await router.navigate({ to: '/progress/history' });
    await expect.poll(() => attempts).toBe(1);
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
  });

  test('без сети смена фильтра не показывает строки прежнего фильтра — «Нет сети»', async () => {
    fakeServer(handlers());
    const { screen } = await renderApp({ path: '/progress/history' });
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
    onlineManager.setOnline(false);
    await screen.getByRole('group', { name: 'Раздел' }).getByRole('button', { name: 'Quant' }).click();
    await expect.element(screen.getByText('История загрузится, когда сеть вернётся.')).toBeVisible();
    expect(screen.getByRole('list', { name: 'Сегодня' }).elements()).toHaveLength(0);
    // Фильтр остаётся: без сети можно вернуться к уже загруженному списку «Все».
    await screen.getByRole('group', { name: 'Раздел' }).getByRole('button', { name: 'Все' }).click();
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
    await screen.getByRole('group', { name: 'Раздел' }).getByRole('button', { name: 'Quant' }).click();
    onlineManager.setOnline(true);
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
  });

  test('первая страница раздела не загрузилась — фильтр на месте, к «Все» можно вернуться', async () => {
    fakeServer(handlers({ 'GET /api/history': (req) => params(req).get('section') ? apiError(500, 'internal') : pages(req) }));
    const { screen } = await renderApp({ path: '/progress/history' });
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
    await screen.getByRole('group', { name: 'Раздел' }).getByRole('button', { name: 'Quant' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить историю' })).toBeVisible();
    await screen.getByRole('group', { name: 'Раздел' }).getByRole('button', { name: 'Все' }).click();
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
  });

  test('истории нет совсем — одна спокойная строка', async () => {
    fakeServer(handlers({ 'GET /api/history': () => json({ items: [], next: null }) }));
    const { screen } = await renderApp({ path: '/progress/history' });
    await expect.element(screen.getByText('Здесь появятся ваши тренировки.')).toBeVisible();
    expect(screen.getByRole('list').elements().filter((list) => list.closest('main'))).toHaveLength(0);
  });

  test('страница не загрузилась: строка и «Попробовать снова», загруженное остаётся', async () => {
    let fail = true;
    fakeServer(handlers({ 'GET /api/history': (req) => params(req).get('cursor') && fail ? apiError(500, 'internal') : pages(req) }));
    await claimTrainingStorage();
    const { screen, queryClient } = await renderApp({ path: '/progress/history' });
    await screen.getByRole('button', { name: 'Показать ещё' }).click();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Не получилось загрузить более ранние тренировки.' })).toBeVisible();
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { fail = false; });
    await expect.element(screen.getByRole('list', { name: '2 октября' })).toBeVisible();
    expect(screen.getByRole('status').filter({ hasText: 'Не получилось' }).elements()).toHaveLength(0);
  });

  test('без сети следующая страница ждёт её: строка «Нет сети» и повтор, с сетью догружается сама', async () => {
    fakeServer(handlers());
    const { screen } = await renderApp({ path: '/progress/history' });
    await expect.element(screen.getByRole('button', { name: 'Показать ещё' })).toBeVisible();
    onlineManager.setOnline(false);
    await screen.getByRole('button', { name: 'Показать ещё' }).click();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Нет сети — более ранние тренировки загрузятся, когда она появится.' })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Попробовать снова' })).toBeVisible();
    onlineManager.setOnline(true);
    await expect.element(screen.getByRole('list', { name: '2 октября' })).toBeVisible();
    expect(screen.getByRole('button', { name: /Показать ещё|Попробовать снова/ }).elements()).toHaveLength(0);
  });

  test('сеть пропала посреди догрузки — «Нет сети» вместо ошибки', async () => {
    fakeServer(handlers({ 'GET /api/history': (req) => { if (params(req).get('cursor')) throw new TypeError('Failed to fetch'); return pages(req); } }));
    const { screen } = await renderApp({ path: '/progress/history' });
    await screen.getByRole('button', { name: 'Показать ещё' }).click();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Нет сети — более ранние тренировки' })).toBeVisible();
  });

  test('загрузка — скелет и статус для диктора; ошибка — как на «Прогрессе», с повтором', async () => {
    let release = (_response: Response) => {};
    const held = new Promise<Response>((resolve) => { release = resolve; });
    let mode: 'held' | 'down' | 'ok' = 'held';
    fakeServer(handlers({ 'GET /api/history': (req) => mode === 'held' ? held : mode === 'down' ? apiError(500, 'internal') : pages(req) }));
    // Без этого вход пишет владельца хранилища сам, и на медленном раннере его «owner» приходит уже над ошибкой:
    // перезапрос истории без данных снова «pending» — блок ошибки с кнопкой перерисовывается, и clickRecovering
    // вешает «починку» сервера на старую, отцепленную кнопку, она не срабатывает, а нажатие по новой уходит к
    // «сломанному» (CI 14.12.2026).
    await claimTrainingStorage();
    const { screen, queryClient } = await renderApp({ path: '/progress/history' });
    await expect.element(screen.getByRole('status').filter({ hasText: 'Загружаем историю' })).toBeInTheDocument();
    expect(document.querySelector('section[aria-busy="true"]')).not.toBeNull();
    mode = 'down'; release(apiError(500, 'internal'));
    await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить историю' })).toBeVisible();
    // #105: сервер «чинится» в момент нажатия, а не раньше — фоновый повтор иначе успевал первым, и кнопка пропадала.
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { mode = 'ok'; });
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
    expect(document.querySelector('section[aria-busy="true"]')).toBeNull();
  });

  // #110 (решение Даши 14.12.2026): фоновый перезапрос после отказа не мигает скелетом и не пересоздаёт кнопку — фокус с
  // клавиатуры остаётся на ней, а подпись «Загружаем…» говорит, что запрос уже идёт; нажатие его не повторяет.
  test('фоновый перезапрос после отказа — отказ на месте, та же кнопка «Загружаем…»; ответ — список', async () => {
    let reply: Handler = () => apiError(500, 'internal');
    let release = (_response: Response) => {};
    const server = fakeServer(handlers({ 'GET /api/history': (req) => reply(req) }));
    await claimTrainingStorage();
    const { screen, queryClient } = await renderApp({ path: '/progress/history' });
    const retry = screen.getByRole('button', { name: 'Попробовать снова', exact: true });
    await expect.element(retry).toBeVisible();
    await expect.poll(() => queryClient.isFetching()).toBe(0);
    const button = retry.element() as HTMLButtonElement;
    button.focus();
    reply = () => new Promise<Response>((resolve) => { release = resolve; });
    // Другая вкладка отправила ответы: история устарела и перезапрашивается без человека.
    const tab = new BroadcastChannel('greprep-trainings');
    tab.postMessage({ kind: 'synced' });
    tab.close();
    const loading = screen.getByRole('button', { name: 'Загружаем…', exact: true });
    await expect.element(loading).toHaveAttribute('aria-disabled', 'true');
    expect(loading.element()).toBe(button);
    expect(document.activeElement).toBe(button);
    await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить историю' })).toBeVisible();
    expect(screen.getByRole('status').filter({ hasText: 'Загружаем историю' }).elements()).toHaveLength(0);
    const sent = historyRequests(server.requests).length;
    button.click();
    expect(historyRequests(server.requests)).toHaveLength(sent);
    release(apiError(500, 'internal'));
    await expect.element(retry).not.toHaveAttribute('aria-disabled');
    expect(retry.element()).toBe(button);
    await clickRecovering(queryClient, retry, () => { reply = pages; });
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
  });

  // #110, внешнее ревью: повтор раздела после отказа — не строки прежнего фильтра (keepPreviousData), а отказ до ответа.
  test('повтор раздела после отказа — отказ до ответа, а не строки прежнего фильтра', async () => {
    let section: Handler = () => apiError(500, 'internal');
    let release = (_response: Response) => {};
    fakeServer(handlers({ 'GET /api/history': (req) => params(req).get('section') ? section(req) : pages(req) }));
    await claimTrainingStorage();
    const { screen, router, queryClient } = await renderApp({ path: '/progress/history' });
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
    await router.navigate({ to: '/progress/history', search: { section: 'quant' } });
    await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить историю' })).toBeVisible();
    await expect.poll(() => queryClient.isFetching()).toBe(0);
    section = () => new Promise<Response>((resolve) => { release = resolve; });
    (screen.getByRole('button', { name: 'Попробовать снова', exact: true }).element() as HTMLButtonElement).click();
    await expect.element(screen.getByRole('button', { name: 'Загружаем…', exact: true })).toBeVisible();
    expect(screen.getByRole('list', { name: 'Сегодня' }).elements()).toHaveLength(0);
    release(json({ next: null, items: [PAGE_1.items[2]!] }));
    await expect.element(screen.getByRole('list', { name: 'Вчера' })).toBeVisible();
    expect(screen.getByRole('list', { name: 'Сегодня' }).elements()).toHaveLength(0);
  });

  test('нет сети до первой загрузки — своё состояние; с сетью история загружается сама', async () => {
    fakeServer(handlers());
    const { screen, router } = await renderApp({ path: '/settings' });
    await expect.element(screen.getByRole('button', { name: 'Выйти' })).toBeVisible();
    onlineManager.setOnline(false);
    await router.navigate({ to: '/progress/history' });
    await expect.element(screen.getByText('История загрузится, когда сеть вернётся.')).toBeVisible();
    await expect.element(screen.getByRole('heading', { name: 'Нет сети' })).toBeVisible();
    onlineManager.setOnline(true);
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
  });

  test('обновление не удалось — список остаётся, сверху тихая строка', async () => {
    let fail = false;
    fakeServer(handlers({ 'GET /api/history': (req) => fail ? apiError(500, 'internal') : pages(req) }));
    const { screen, queryClient } = await renderApp({ path: '/progress/history' });
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
    fail = true;
    await queryClient.invalidateQueries({ queryKey: ['history'] });
    await expect.element(screen.getByRole('status').filter({ hasText: 'Не получилось обновить' })).toBeVisible();
    await expect.element(screen.getByRole('list', { name: 'Сегодня' })).toBeVisible();
  });
});

describe('G8 «Тренировка из истории»', () => {
  // Четыре вопроса Verbal: «Контраст» — 1 и 3, «Причина» — 2 и 4. Верно 1, 2 и 4; третий — неверно.
  const TOPICS = { contrast: { ru: 'Контраст', en: 'Contrast' }, cause: { ru: 'Причина', en: 'Cause' } };
  const session = (over: Partial<TrainingSession> = {}) => trainingSession({ id: id(1), startedAt: new Date(2026, 11, 4, 14, 20).toISOString(),
    finishedAt: new Date(2026, 11, 4, 14, 32).toISOString(), timedOut: false, ...over,
    items: Array.from({ length: 4 }, (_, position) => {
      const base = trainingSession().items[0]!;
      const topic = position % 2 ? 'cause' : 'contrast';
      return { position, question: { ...base.question, id: `00000000-0000-4000-8000-00000000006${position}`, topicId: topic, topicTitle: TOPICS[topic] },
        answer: givenAnswer({ position, optionIds: [position === 2 ? 'B' : 'A'] }) };
    }) });
  const stored = async (training: StoredTraining) => {
    await vi.waitFor(async () => expect(await trainingRepository.store.currentOwner()).toBeDefined());
    await trainingRepository.store.put((await trainingRepository.store.currentOwner())!, training);
  };

  test('итог: тип, раздел · дата · режим · длительность, «3 из 4 верно», темы со счётом, вопросы — к разбору и обратно', async () => {
    fakeServer(handlers({ [`GET /api/trainings/${id(1)}`]: () => json(session()) }));
    const { screen, router } = await renderApp({ path: `/progress/history/${id(1)}?section=verbal` });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Text Completion' })).toBeVisible();
    await expect.element(screen.getByText('Verbal · Сегодня, 14:20 · Практика · 12 мин')).toBeVisible();
    await expect.element(screen.getByText(/^3\s*из 4 верно$/)).toBeVisible();
    const topics = screen.getByRole('region', { name: 'Темы' }).getByRole('listitem');
    await expect.element(topics.nth(0)).toMatchTextContent('Контраст1 из 2');
    await expect.element(topics.nth(1)).toMatchTextContent('Причина2 из 2');
    const questions = screen.getByRole('region', { name: 'Вопросы' }).getByRole('link');
    await expect.element(questions).toHaveLength(4);
    await expect.element(questions.nth(2)).toHaveAccessibleName('Вопрос 3 , неверно, Контраст');
    await questions.nth(2).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/training/${id(1)}/review/2`);
    expect(router.state.location.search).toEqual({ filter: 'all', history: 'verbal' });
    await expect.element(screen.getByRole('heading', { name: 'Вопрос 3' })).toBeVisible();
    await screen.getByRole('button', { name: 'Следующий' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/training/${id(1)}/review/3`);
    expect(router.state.location.search).toMatchObject({ history: 'verbal' });
    // Последний вопрос: «К итогу» — это сама тренировка из истории, а не итог сессии.
    await screen.getByRole('button', { name: 'К итогу' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/progress/history/${id(1)}`);
    expect(router.state.location.search).toEqual({ section: 'verbal' });
    await screen.getByRole('link', { name: 'Назад' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/progress/history');
    expect(router.state.location.search).toEqual({ section: 'verbal' });
  });

  test('из разбора «Назад», закрытие и жалоба возвращают к тренировке из истории', async () => {
    fakeServer(handlers({ [`GET /api/trainings/${id(1)}`]: () => json(session()) }));
    const { screen, router } = await renderApp({ path: `/training/${id(1)}/review/0?filter=all&history=all` });
    await screen.getByRole('link', { name: 'Сообщить об ошибке' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/training/${id(1)}/report/0`);
    await screen.getByRole('dialog').getByRole('button', { name: 'Назад' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/training/${id(1)}/review/0`);
    expect(router.state.location.search).toMatchObject({ history: 'all' });
    await screen.getByRole('button', { name: /^Закрыть/ }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/progress/history/${id(1)}`);
    expect(router.state.location.search).toEqual({});
    await router.navigate({ to: '/training/$trainingId/review/$position', params: { trainingId: id(1), position: 1 }, search: { history: 'quant' } });
    await screen.getByRole('button', { name: /^Закрыть/ }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/progress/history/${id(1)}`);
    expect(router.state.location.search).toEqual({ section: 'quant' });
  });

  test('открыли с «Прогресса» — «Назад» из тренировки и из её разбора возвращает на «Прогресс»; вкладка «Тренировка» не ведёт в разбор', async () => {
    fakeServer(handlers({ [`GET /api/trainings/${id(1)}`]: () => json(session()) }));
    const { screen, router } = await renderApp({ path: `/progress/history/${id(1)}?from=progress` });
    await screen.getByRole('region', { name: 'Вопросы' }).getByRole('link').nth(0).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/training/${id(1)}/review/0`);
    expect(router.state.location.search).toMatchObject({ history: 'progress' });
    await screen.getByRole('button', { name: /^Закрыть/ }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/progress/history/${id(1)}`);
    expect(router.state.location.search).toEqual({ from: 'progress' });
    // Разбор из истории — шаг «Прогресса» (#52): «Тренировка» открывает главную, а не снова разбор.
    await screen.getByRole('navigation', { name: 'Разделы' }).getByRole('link', { name: 'Тренировка', exact: true }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/training');
    await screen.getByRole('navigation', { name: 'Разделы' }).getByRole('link', { name: 'Прогресс' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/progress/history/${id(1)}`);
    await screen.getByRole('link', { name: 'Назад' }).click();
    await expect.poll(() => router.state.location.href).toBe('/progress');
  });

  test('на устройстве незаконченная копия, а на другом устройстве тренировку закончили — открывается итог (refresh)', async () => {
    fakeServer(handlers({ [`GET /api/trainings/${id(1)}`]: () => json(session()) }));
    const { screen, router } = await renderApp({ path: '/progress' });
    await stored(storedTraining(session({ finishedAt: undefined, timedOut: undefined }), Date.now()));
    await router.navigate({ to: '/progress/history/$trainingId', params: { trainingId: id(1) } });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Text Completion' })).toBeVisible();
    await expect.element(screen.getByText(/^3\s*из 4 верно$/)).toBeVisible();
    expect(router.state.location.pathname).toBe(`/progress/history/${id(1)}`);
  });

  test('отметки хода — галочка и крестик, без ответа — пустой контур', async () => {
    const partial = session();
    partial.items[3] = { position: 3, question: partial.items[3]!.question };
    fakeServer(handlers({ [`GET /api/trainings/${id(1)}`]: () => json(partial) }));
    await renderApp({ path: `/progress/history/${id(1)}` });
    await expect.poll(() => [...document.querySelectorAll('ol[aria-hidden="true"] > li')].map((mark) => `${mark.getAttribute('data-outcome')}:${mark.querySelectorAll('svg').length}`))
      .toEqual(['correct:1', 'correct:1', 'wrong:1', 'unanswered:0']);
  });

  test('«Повторить ошибки» — новая «Практика» по темам ошибок, как в итоге R15', async () => {
    const next = trainingSession({ id: id(9) });
    const server = fakeServer(handlers({ [`GET /api/trainings/${id(1)}`]: () => json(session()), 'POST /api/trainings': () => json(next) }));
    const { screen, router } = await renderApp({ path: `/progress/history/${id(1)}` });
    await screen.getByRole('button', { name: 'Повторить ошибки · 5 вопросов' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/training/${id(9)}`);
    expect(await server.requests.find((request) => request.method === 'POST')!.json()).toEqual({ exam: 'gre', section: 'verbal', questionTypes: ['text_completion'],
      mode: 'practice', count: 5, topicIds: ['contrast'] });
  });

  test('«Повторить ошибки»: без сети кнопка выключена с объяснением; отказ старта — сообщение рядом', async () => {
    fakeServer(handlers({ [`GET /api/trainings/${id(1)}`]: () => json(session()), 'POST /api/trainings': () => apiError(422, 'no_questions') }));
    const { screen } = await renderApp({ path: `/progress/history/${id(1)}` });
    const repeat = screen.getByRole('button', { name: /^Повторить ошибки/ });
    await expect.element(repeat).toBeEnabled();
    onlineManager.setOnline(false);
    await expect.element(repeat).toBeDisabled();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Нет сети — тренировку не начать.' })).toBeVisible();
    onlineManager.setOnline(true);
    await repeat.click();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Под этот выбор заданий пока нет' })).toBeVisible();
  });

  test('ошибок нет — строка «Без ошибок» вместо кнопки; «Проверка» с вышедшим временем — пояснение', async () => {
    const perfect = session();
    perfect.items[2] = { ...perfect.items[2]!, answer: givenAnswer({ position: 2 }) };
    fakeServer(handlers({ [`GET /api/trainings/${id(1)}`]: () => json(perfect),
      [`GET /api/trainings/${id(2)}`]: () => json({ ...session({ id: id(2), mode: 'check', timeLimitSeconds: 360, timedOut: true, finishedAt: new Date(2026, 11, 4, 14, 26).toISOString() }),
        items: session().items.map((item, index) => index < 2 ? item : { position: item.position, question: item.question }) }) }));
    const { screen, router } = await renderApp({ path: `/progress/history/${id(1)}` });
    await expect.element(screen.getByText('Без ошибок — повторять нечего.')).toBeVisible();
    expect(screen.getByRole('button', { name: /^Повторить/ }).elements()).toHaveLength(0);
    await router.navigate({ to: '/progress/history/$trainingId', params: { trainingId: id(2) } });
    await expect.element(screen.getByText('Verbal · Сегодня, 14:20 · Проверка · 6 мин')).toBeVisible();
    await expect.element(screen.getByText('Время вышло — неотвеченные не считаются ошибками темы.')).toBeVisible();
    await expect.element(screen.getByRole('region', { name: 'Вопросы' }).getByRole('link').nth(3)).toHaveAccessibleName('Вопрос 4 , без ответа, Причина');
    expect(screen.getByText('Без ошибок — повторять нечего.').elements()).toHaveLength(0);
  });

  test('тренировка на устройстве — сервер не нужен; незаконченная открывается сессией', async () => {
    const server = fakeServer(handlers());
    const { screen, router } = await renderApp({ path: '/progress' });
    await stored(storedTraining(session(), Date.now()));
    await stored(storedTraining(session({ id: id(2), finishedAt: undefined, timedOut: undefined }), Date.now()));
    await router.navigate({ to: '/progress/history/$trainingId', params: { trainingId: id(1) } });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Text Completion' })).toBeVisible();
    expect(server.requests.some((request) => request.url.includes('/api/trainings/'))).toBe(false);
    await router.navigate({ to: '/progress/history/$trainingId', params: { trainingId: id(2) } });
    await expect.poll(() => router.state.location.pathname).toBe(`/training/${id(2)}`);
  });

  test('тренировки нет на устройстве: без сети — «Нет сети» с повтором; нет и на сервере — «Тренировки нет»', async () => {
    let online = false;
    fakeServer(handlers({ [`GET /api/trainings/${id(1)}`]: () => online ? json(session()) : Promise.reject(new TypeError('Failed to fetch')) }));
    await claimTrainingStorage();
    const { screen, router, queryClient } = await renderApp({ path: `/progress/history/${id(1)}` });
    await expect.element(screen.getByRole('heading', { name: 'Нет сети' })).toBeVisible();
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { online = true; });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Text Completion' })).toBeVisible();
    await router.navigate({ to: '/progress/history/$trainingId', params: { trainingId: id(3) } });
    await expect.element(screen.getByRole('heading', { name: 'Тренировки нет на устройстве' })).toBeVisible();
  });

  test('сбой сервера — «Не получилось загрузить» с повтором; хранилище недоступно или обновляется — свои экраны', async () => {
    fakeServer(handlers({ [`GET /api/trainings/${id(1)}`]: () => apiError(500, 'internal') }));
    const { screen } = await renderApp({ path: `/progress/history/${id(1)}` });
    await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить тренировку' })).toBeVisible();
    const status = vi.spyOn(trainingRepository, 'storageStatus').mockReturnValue('unavailable');
    trainingRepository.retryStorage();
    await expect.element(screen.getByRole('heading', { name: 'Нет места на устройстве' })).toBeVisible();
    status.mockReturnValue('blocked');
    trainingRepository.retryStorage();
    await expect.element(screen.getByRole('heading', { name: 'Обновляем тренировки' })).toBeVisible();
    status.mockRestore();
  });

  test('широкий сайт: итог слева, вопросы справа', async () => {
    await page.viewport(1280, 800);
    try {
      fakeServer(handlers({ [`GET /api/trainings/${id(1)}`]: () => json(session()) }));
      const { screen } = await renderApp({ path: `/progress/history/${id(1)}` });
      const topics = screen.getByRole('region', { name: 'Темы' });
      await expect.element(topics).toBeVisible();
      const left = topics.element().getBoundingClientRect();
      const right = screen.getByRole('region', { name: 'Вопросы' }).element().getBoundingClientRect();
      expect(right.left).toBeGreaterThan(left.right);
    } finally { await page.viewport(390, 844); }
  });
});

describe('#50: сессия, которая уже есть на устройстве', () => {
  test('холодный старт по прямой ссылке: сверка ждёт готового хранилища и идёт один раз', async () => {
    const remote = trainingSession({ id: id(8) });
    remote.items[0] = { ...remote.items[0]!, answer: givenAnswer() };
    remote.items[1] = { ...remote.items[1]!, answer: givenAnswer({ position: 1 }) };
    const server = fakeServer(handlers({ [`GET /api/trainings/${id(8)}`]: () => json(remote) }));
    // Копия уже на устройстве, как после прошлого запуска; вход в хранилище задерживаем — экран сессии успевает открыться.
    const owner = await trainingRepository.store.signIn(user().id);
    await trainingRepository.store.put(owner, storedTraining(trainingSession({ id: id(8) }), Date.now()));
    let open = () => {};
    const opened = new Promise<void>((resolve) => { open = resolve; });
    const signIn = trainingRepository.store.signIn.bind(trainingRepository.store);
    vi.spyOn(trainingRepository.store, 'signIn').mockImplementation(async (userId) => { await opened; return signIn(userId); });
    const { screen } = await renderApp({ path: `/training/${id(8)}` });
    await expect.element(screen.getByText('Загружаем тренировку')).toBeVisible();
    open();
    await expect.element(screen.getByText('3 из 3', { exact: true })).toBeVisible();
    expect(server.requests.filter((request) => request.url.includes(`/api/trainings/${id(8)}`))).toHaveLength(1);
  });

  test('при открытии с сетью ответы сервера сливаются с копией, позиция — первый вопрос без ответа; без сети сверки нет', async () => {
    const remote = trainingSession({ id: id(7) });
    remote.items[0] = { ...remote.items[0]!, answer: givenAnswer() };
    remote.items[1] = { ...remote.items[1]!, answer: givenAnswer({ position: 1 }) };
    const server = fakeServer(handlers({ [`GET /api/trainings/${id(7)}`]: () => json(remote) }));
    const { screen, router } = await renderApp({ path: '/progress' });
    await vi.waitFor(async () => expect(await trainingRepository.store.currentOwner()).toBeDefined());
    const owner = (await trainingRepository.store.currentOwner())!;
    await trainingRepository.store.put(owner, storedTraining(trainingSession({ id: id(7) }), Date.now()));
    onlineManager.setOnline(false);
    await router.navigate({ to: '/training/$trainingId', params: { trainingId: id(7) } });
    await expect.element(screen.getByText('1 из 3', { exact: true })).toBeVisible();
    expect(server.requests.some((request) => request.url.includes(`/api/trainings/${id(7)}`))).toBe(false);
    onlineManager.setOnline(true);
    await router.navigate({ to: '/progress' });
    await router.navigate({ to: '/training/$trainingId', params: { trainingId: id(7) } });
    await expect.element(screen.getByText('3 из 3', { exact: true })).toBeVisible();
    expect(server.requests.filter((request) => request.url.includes(`/api/trainings/${id(7)}`))).toHaveLength(1);
  });
});
