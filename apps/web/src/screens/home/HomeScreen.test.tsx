import { onlineManager } from '@tanstack/react-query';
import { expect, test, vi } from 'vitest';
import { apiError, claimTrainingStorage, clickRecovering, fakeServer, HOME, json, renderApp, user } from '../../test/app';
import { trainingRepository } from '../../training/repository';
import { givenAnswer, trainingOptions, trainingSession } from '../../test/training';
import { storedTraining } from '../../training/model';
import { EARLY_TTL_MS, startEarlyHome, takeEarlyHome } from './earlyHome';

const signedIn = { 'GET /api/me': () => json(user({ activeExam: 'gre' })) };

test('главная: первая тренировка и только разделы из options', async () => {
  fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(trainingOptions()) });
  const { screen } = await renderApp({ path: '/training' });
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Тренировка', exact: true })).toBeVisible();
  await expect.element(screen.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.', { exact: true })).toBeVisible();
  await expect.element(screen.getByRole('link', { name: /^Verbal/ })).toBeVisible();
  await expect.element(screen.getByRole('link', { name: /^Quant/ })).toBeVisible();
  expect(screen.getByRole('link', { name: /^Эссе/ }).elements()).toHaveLength(0);
  expect(screen.getByText('Повторить мои ошибки').elements()).toHaveLength(0);
});

test('главная сайта спрашивается вместе с /api/me, а не после него; ответы запуска не повторяются (earlyHome)', async () => {
  let releaseMe!: () => void;
  const me = new Promise<void>((resolve) => { releaseMe = resolve; });
  const server = fakeServer({ 'GET /api/me': async () => { await me; return json(user({ activeExam: 'gre' })); },
    'GET /api/trainings/options': () => json({ ...trainingOptions(), exam: 'gre' }) });
  const path = (r: Request) => new URL(r.url).pathname;
  // Хранилище уже за этим человеком: смена владельца при входе перезапросила бы статистику и спутала счёт запросов.
  await claimTrainingStorage();
  startEarlyHome();
  const app = renderApp({ path: '/training' });
  await expect.poll(() => server.requests.map(path)).toEqual(expect.arrayContaining(['/api/home', '/api/trainings/options']));
  expect(server.requests.find((r) => path(r) === '/api/home')!.url).not.toContain('exam=');
  releaseMe();
  const { screen } = await app;
  await expect.element(screen.getByRole('link', { name: /^Verbal/ })).toBeVisible();
  expect(server.requests.filter((r) => path(r) === '/api/home')).toHaveLength(1);
  expect(server.requests.filter((r) => path(r) === '/api/trainings/options')).toHaveLength(1);
});

test('ответ запуска другого экзамена, поздний или уже взятый — экран спрашивает сам', async () => {
  const server = fakeServer({ ...signedIn, 'GET /api/home': () => json({ ...HOME, exam: 'toefl' }), 'GET /api/trainings/options': () => json(trainingOptions()) });
  const started = Date.now();
  startEarlyHome(started);
  expect(await takeEarlyHome('gre', started)).toBeUndefined();
  startEarlyHome(started);
  expect(await takeEarlyHome('toefl', started + EARLY_TTL_MS)).toBeUndefined();
  startEarlyHome(started);
  expect((await takeEarlyHome('toefl', started))?.exam).toBe('toefl');
  expect(await takeEarlyHome('toefl', started)).toBeUndefined();
  expect(server.requests.filter((r) => new URL(r.url).pathname === '/api/home')).toHaveLength(3);
});

// Решение Даши 09.12.2026: / сайта — лендинг и для вошедших, главная приложения — /training. Переход на / внутри
// приложения (старые ссылки, адрес возврата после входа) ведёт на главную с теми же параметрами и якорем.
test('старый адрес главной / → /training с параметрами и якорем, без лишнего шага в истории', async () => {
  fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(trainingOptions()) });
  const { screen, router } = await renderApp({ path: '/?exam=gre#start' });
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Тренировка', exact: true })).toBeVisible();
  expect(router.state.location.href).toBe('/training?exam=gre#start');
  expect(router.history.canGoBack()).toBe(false);
});

test('«Начать» отправляет доступный набор, сессия — без вкладок', async () => {
  const server = fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(trainingOptions()),
    'POST /api/trainings': () => json(trainingSession()) });
  const { screen } = await renderApp({ path: '/training' });
  await screen.getByRole('button', { name: 'Начать', exact: true }).click();
  await expect.element(screen.getByRole('button', { name: 'Закрыть тренировку' })).toBeVisible();
  expect(screen.getByRole('navigation', { name: 'Разделы' }).elements()).toHaveLength(0);
  expect(await server.requests.find((r) => r.method === 'POST' && new URL(r.url).pathname === '/api/trainings')?.json())
    .toEqual({ exam: 'gre', section: 'verbal', questionTypes: ['text_completion'], count: 10, mode: 'practice' });
});

// Обзор 10.12.2026: человек ушёл, пока сервер начинал тренировку, — ответ не уводит его обратно в сессию.
test('«Начать» на медленном сервере: ушёл на другую вкладку — остаётся там', async () => {
  let respond: () => void = () => {};
  const answered = new Promise<void>((resolve) => { respond = resolve; });
  const server = fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(trainingOptions()),
    'GET /api/progress': () => json({ sections: [], types: [], weakTopic: null }),
    'POST /api/trainings': async () => { await answered; return json(trainingSession()); } });
  const { screen, router } = await renderApp({ path: '/training' });
  const started = vi.spyOn(trainingRepository, 'start');
  await screen.getByRole('button', { name: 'Начать', exact: true }).click();
  await expect.poll(() => server.requests.some((r) => r.method === 'POST' && new URL(r.url).pathname === '/api/trainings')).toBe(true);
  await screen.getByRole('link', { name: 'Прогресс', exact: true }).click();
  await expect.poll(() => router.state.location.pathname).toBe('/progress');
  const navigate = vi.spyOn(router, 'navigate');
  respond();
  await started.mock.results[0]!.value;
  // Продолжение «Начать» — микрозадачи после старта: к следующей макрозадаче оно уже отработало.
  await new Promise((resolve) => setTimeout(resolve));
  expect(navigate.mock.calls.filter(([options]) => options.to === '/training/$trainingId')).toHaveLength(0);
  expect(router.state.location.pathname).toBe('/progress');
  expect(await trainingRepository.list()).toHaveLength(1);
});

// Обзор 10.12.2026: статистика главной перезапрашивается один раз, когда сервер принял очередь, — не на каждую запись
// на устройстве и не на каждое подтверждение (было: 11 GET /api/home на 10 POST, каждый обрывал прошлый).
test('очередь из двух тренировок ушла — главная перезапрошена один раз; запись на устройстве её не трогает', async () => {
  const ids = ['00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2'];
  const server = fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(trainingOptions()),
    ...Object.fromEntries(ids.map((id) => [`POST /api/trainings/${id}/answers`, () => new Response(null, { status: 204 })])) });
  const homeRequests = () => server.requests.filter((r) => r.method === 'GET' && new URL(r.url).pathname === '/api/home').length;
  // Подписка до загрузки: вход тоже меняет владельца, и это законный повод перезапросить статистику — его считаем.
  const events: string[] = [];
  const unsubscribe = trainingRepository.store.subscribe((change) => events.push(change.kind));
  const { screen } = await renderApp({ path: '/training' });
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Тренировка', exact: true })).toBeVisible();
  await expect.poll(homeRequests).toBeGreaterThanOrEqual(1);
  vi.spyOn(trainingRepository, 'requestSync').mockImplementation(() => {});
  const owner = await trainingRepository.store.currentOwner();
  if (!owner) throw new Error('fixture owner missing');
  for (const id of ids) {
    const base = storedTraining(trainingSession({ id }), Date.now());
    await trainingRepository.store.put(owner, { ...base, answers: { 0: givenAnswer() }, unsent: [0] });
  }
  await trainingRepository.store.update(owner, ids[0]!, (t) => ({ ...t, position: 1 }));
  await trainingRepository.sync();
  // Два подтверждения ответов — одно событие «сервер принял» на круг.
  expect(events.filter((kind) => kind === 'synced')).toHaveLength(1);
  await expect.poll(homeRequests).toBeGreaterThan(1);
  // Записи на устройстве и подтверждения главную не трогают: перезапрос — по «synced» и по смене владельца, если она была.
  expect(homeRequests()).toBeLessThanOrEqual(1 + 1 + events.filter((kind) => kind === 'owner').length);
  unsubscribe();
});

// Обзор 10.12.2026 (4а, п. 21): статистику обновляет событие «сервер принял» (synced); возврат на вкладку через секунду
// не перезапрашивает её заново (было staleTime: 0 — запрос на каждый показ и разворот мини-аппа).
test('возврат на главную через секунду не перезапрашивает статистику', async () => {
  const server = fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(trainingOptions()),
    'GET /api/progress': () => json({ sections: [], types: [], weakTopic: null }) });
  const count = (path: string) => server.requests.filter((r) => r.method === 'GET' && new URL(r.url).pathname === path).length;
  // #105: хранилище — заранее за этим человеком. Иначе запись владельца при входе (событие «owner» перезапрашивает
  // статистику) на медленном раннере приходит уже после подсчёта «до» и даёт второй GET /api/home.
  await claimTrainingStorage();
  const { screen } = await renderApp({ path: '/training' });
  await expect.element(screen.getByRole('link', { name: /^Verbal/ })).toBeVisible();
  const before = { home: count('/api/home'), options: count('/api/trainings/options') };
  await screen.getByRole('link', { name: 'Прогресс', exact: true }).click();
  await screen.getByRole('link', { name: 'Тренировка', exact: true }).click();
  await expect.element(screen.getByRole('link', { name: /^Verbal/ })).toBeVisible();
  expect({ home: count('/api/home'), options: count('/api/trainings/options') }).toEqual(before);
});

// #110 (решение Даши 14.12.2026): своё «owner» статистику не перезапрашивает — данные сервера от записи владельца на этом
// устройстве не меняются, а ключи с id аккаунта; «owner» другой вкладки — перезапрашивает, как раньше.
test('своё «owner» главную не перезапрашивает, «owner» другой вкладки — перезапрашивает', async () => {
  const server = fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(trainingOptions()) });
  const homes = () => server.requests.filter((r) => r.method === 'GET' && new URL(r.url).pathname === '/api/home').length;
  await claimTrainingStorage();
  const { screen, queryClient } = await renderApp({ path: '/training' });
  await expect.element(screen.getByRole('link', { name: /^Verbal/ })).toBeVisible();
  await expect.poll(() => queryClient.isFetching()).toBe(0);
  const before = homes();
  // «Выйти и сохранить» и вход того же человека на этом устройстве — два своих «owner».
  const owner = (await trainingRepository.store.currentOwner())!;
  await trainingRepository.store.keepUnsent(owner);
  await trainingRepository.store.signIn(owner.userId);
  await expect.poll(() => queryClient.isFetching()).toBe(0);
  expect(homes()).toBe(before);
  const tab = new BroadcastChannel('greprep-trainings');
  tab.postMessage({ kind: 'owner' });
  tab.close();
  await expect.poll(homes).toBe(before + 1);
});

// Внешнее ревью 10.12.2026: старт меняет «последний набор» главной на сервере — главная перезапрашивается и без
// отправленных ответов (иначе 30 с свежести показывали бы прежний набор, а «Начать» повторял бы его).
test('старт тренировки — главная перезапрашивает последний набор', async () => {
  const server = fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(trainingOptions()),
    'POST /api/trainings': () => json(trainingSession()) });
  const homeRequests = () => server.requests.filter((r) => r.method === 'GET' && new URL(r.url).pathname === '/api/home').length;
  const { screen } = await renderApp({ path: '/training' });
  await expect.element(screen.getByRole('link', { name: /^Verbal/ })).toBeVisible();
  const before = homeRequests();
  vi.spyOn(trainingRepository, 'requestSync').mockImplementation(() => {});
  await trainingRepository.start({ exam: 'gre', section: 'verbal', questionTypes: ['text_completion'], count: 5, mode: 'practice' });
  await expect.poll(homeRequests).toBeGreaterThan(before);
});

test('ошибка загрузки, повтор и устаревшие данные', async () => {
  let fail = true;
  fakeServer({ ...signedIn, 'GET /api/trainings/options': () => fail ? apiError(500, 'internal') : json(trainingOptions()) });
  await claimTrainingStorage();
  const { screen, queryClient } = await renderApp({ path: '/training' });
  await expect.element(screen.getByText('Не получилось загрузить тренировку')).toBeVisible();
  await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { fail = false; });
  await expect.element(screen.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.', { exact: true })).toBeVisible();
  fail = true;
  await queryClient.refetchQueries({ queryKey: ['training-options'] });
  await expect.element(screen.getByText('Не получилось обновить — покажем свежее, как только сервер ответит.')).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Начать', exact: true })).toBeVisible();
});

test('нет сети при загрузке, восстановление и запрет нового старта без сети', async () => {
  fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(trainingOptions()) });
  onlineManager.setOnline(false);
  const { screen, router } = await renderApp({ path: '/training' });
  await expect.element(screen.getByText('Тренировка загрузится, когда сеть вернётся.')).toBeVisible();
  onlineManager.setOnline(true);
  await expect.element(screen.getByRole('button', { name: 'Начать', exact: true })).toBeVisible();
  onlineManager.setOnline(false);
  await screen.getByRole('button', { name: 'Начать', exact: true }).click();
  await expect.element(screen.getByText('Чтобы начать, нужна сеть: задания скачаются целиком, и дальше можно без неё.')).toBeVisible();
  expect(router.state.location.pathname).toBe('/training');
});

test('недоступные вопросы: нет кнопки старта и выдуманных разделов', async () => {
  fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(trainingOptions({ types: [], presets: [] })) });
  const { screen } = await renderApp({ path: '/training' });
  await expect.element(screen.getByText('Пока нет доступных заданий')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Начать', exact: true }).elements()).toHaveLength(0);
});


test.each(['practice', 'check'] as const)('прошлый набор: режим %s и настройка этого набора', async (mode) => {
  const options = trainingOptions();
  options.presets.unshift({ kind: 'last', request: { exam: 'gre', section: 'quant', questionTypes: ['multiple_choice'], count: 3, mode } });
  fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(options), 'GET /api/home': () => json({ ...HOME, lastTraining: { request: options.presets[0]!.request, size: 3 } }) });
  const { screen } = await renderApp({ path: '/training' });
  await expect.element(screen.getByRole('heading', { name: 'Multiple Choice', exact: true })).toBeVisible();
  await expect.element(screen.getByText('Как в прошлый раз', { exact: true })).toBeVisible();
  await screen.getByRole('link', { name: 'Настроить тренировку' }).click();
  await expect.element(screen.getByRole('button', { name: mode === 'check' ? 'Проверка' : 'Практика', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect.element(screen.getByRole('button', { name: /^Тип/ })).toHaveTextContent('ТипMultiple Choice');
});

test('первый доступный раздел Quant открывает соответствующий конструктор', async () => {
  const options = trainingOptions(); options.types = options.types.filter((type) => type.section === 'quant');
  fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(options) });
  const { screen } = await renderApp({ path: '/training' });
  await screen.getByRole('link', { name: 'Настроить тренировку' }).click();
  await expect.element(screen.getByRole('button', { name: /^Тип/ })).toHaveTextContent('ТипQuantitative Comparison');
});

test('главная ещё не знает о прошлом наборе — конструктор всё равно открывает его, а не умолчания', async () => {
  // Человек вернулся из тренировки, а /api/home ещё прежний (lastTraining: null): каталог конструктора свежий и
  // уже знает прошлый набор. Ссылка не должна навязывать конструктору раздел и тип старой карточки.
  const options = trainingOptions();
  options.presets.unshift({ kind: 'last', request: { exam: 'gre', section: 'quant', questionTypes: ['multiple_choice'], count: 3, mode: 'check' } });
  fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(options), 'GET /api/home': () => json({ ...HOME, lastTraining: null }) });
  const { screen } = await renderApp({ path: '/training' });
  await expect.element(screen.getByText('Как в прошлый раз', { exact: true })).not.toBeInTheDocument();
  await screen.getByRole('link', { name: 'Настроить тренировку' }).click();
  await expect.element(screen.getByRole('button', { name: /^Тип/ })).toHaveTextContent('ТипMultiple Choice');
  await expect.element(screen.getByRole('button', { name: 'Проверка', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test.each([
  ['server', 'Не получилось начать тренировку. Попробуйте ещё раз.'],
  ['empty', 'Под этот выбор заданий пока нет — попробуйте другие темы или сложность.'],
  ['network', 'Чтобы начать, нужна сеть: задания скачаются целиком, и дальше можно без неё.'],
] as const)('отказ старта %s: экран остаётся, повтор доступен', async (failure, message) => {
  let fail = true;
  fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(trainingOptions()),
    'POST /api/trainings': () => {
      if (!fail) return json(trainingSession());
      if (failure === 'network') throw new TypeError('Failed to fetch');
      return apiError(failure === 'empty' ? 409 : 500, failure === 'empty' ? 'no_questions' : 'internal');
    } });
  const { screen, router } = await renderApp({ path: '/training' });
  await screen.getByRole('button', { name: 'Начать', exact: true }).click();
  await expect.element(screen.getByRole('alert')).toHaveTextContent(message);
  expect(router.state.location.pathname).toBe('/training');
  fail = false;
  await screen.getByRole('button', { name: 'Начать', exact: true }).click();
  await expect.element(screen.getByRole('button', { name: 'Закрыть тренировку' })).toBeVisible();
});

test('запрос старта в пути не отправляется дважды', async () => {
  let release = (_response: Response) => {};
  const pending = new Promise<Response>((resolve) => { release = resolve; });
  const server = fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(trainingOptions()), 'POST /api/trainings': () => pending });
  const { screen } = await renderApp({ path: '/training' });
  const start = screen.getByRole('button', { name: 'Начать', exact: true });
  await expect.element(start).toBeEnabled();
  start.element().dispatchEvent(new MouseEvent('click', { bubbles: true }));
  start.element().dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await expect.element(screen.getByRole('button', { name: 'Начинаем…' })).toBeDisabled();
  expect(server.requests.filter((request) => request.method === 'POST' && new URL(request.url).pathname === '/api/trainings')).toHaveLength(1);
  release(json(trainingSession()));
  await expect.element(screen.getByRole('button', { name: 'Закрыть тренировку' })).toBeVisible();
});

test('ошибка хранилища объясняет недоступность старта', async () => {
  vi.spyOn(trainingRepository, 'storageStatus').mockReturnValue('unavailable');
  fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(trainingOptions()) });
  const { screen } = await renderApp({ path: '/training' });
  await expect.element(screen.getByRole('button', { name: 'Начать', exact: true })).toBeDisabled();
  await expect.element(screen.getByRole('alert')).toHaveTextContent('Не получилось сохранить тренировку на устройстве. Освободите место и попробуйте снова.');
});

test('объяснение «нужна сеть» исчезает при возвращении сети', async () => {
  fakeServer({ ...signedIn, 'GET /api/trainings/options': () => json(trainingOptions()) });
  const { screen } = await renderApp({ path: '/training' });
  await expect.element(screen.getByRole('button', { name: 'Начать', exact: true })).toBeVisible();
  onlineManager.setOnline(false);
  await screen.getByRole('button', { name: 'Начать', exact: true }).click();
  await expect.element(screen.getByRole('alert')).toBeVisible();
  onlineManager.setOnline(true);
  await expect.poll(() => screen.getByRole('alert').elements().length).toBe(0);
});

test('TOEFL: до ответа каталога скелет содержит четыре строки, после ответа пустые разделы', async () => {
  let release = (_response: Response) => {};
  const pending = new Promise<Response>((resolve) => { release = resolve; });
  fakeServer({ 'GET /api/me': () => json(user({ activeExam: 'toefl' })), 'GET /api/exams': () => pending, 'GET /api/trainings/options': () => json(trainingOptions({ types: [] })) });
  const { screen } = await renderApp({ path: '/training' });
  await expect.element(screen.getByRole('heading', { name: 'Разделы', level: 2 })).toBeVisible();
  await expect.element(screen.getByRole('status').filter({ hasText: 'Загружаем тренировку' })).toBeInTheDocument();
  expect(screen.getByRole('status').filter({ hasText: 'Загружаем тренировку' }).element().parentElement?.querySelector('ul[aria-hidden="true"]')?.children).toHaveLength(4);
  release(json({ exams: [{ id: 'toefl', sections: ['reading', 'listening', 'writing', 'speaking'] }] }));
  await expect.element(screen.getByText('Здесь будут тренировки по четырём частям TOEFL.')).toBeVisible();
});
