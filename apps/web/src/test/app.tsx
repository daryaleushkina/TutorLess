// Приложение целиком для тестов компонентов: настоящие маршруты, сессия, кэш и клиент API, а сервер подменён
// (fetch по таблице «метод путь → ответ»). Ответы — по договору: их проверяет та же схема Zod, что в бою.
import type { EssayQuota, Home, ExamList, User } from '@greprep/api-client';
import type { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { expect, vi } from 'vitest';
import type { Locator } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { App } from '../App';
import { makeQueryClient } from '../queryClient';
import { makeRouter } from '../router';
import type { Shell } from '../shell';
import { setTelegramRuntime } from '../telegram/runtime';
import type { TelegramLaunch } from '../telegram/sdk';
import type { StoredTraining } from '../training/model';
import { trainingRepository } from '../training/repository';
import { OPTIONS } from './options';

export type Handler = (req: Request) => Response | Promise<Response>;

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
export const apiError = (status: number, code: string) => json({ code, message: code, requestId: `req-${code}` }, status);

export const user = (over: Partial<User> = {}): User => ({
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Даша',
  role: 'user',
  locale: 'ru',
  activeExam: 'gre',
  identities: [{ provider: 'telegram', linkedAt: '2026-10-06T10:00:00Z' }],
  ...over,
});

export { OPTIONS };
export const EXAMS: ExamList = { exams: [{ id: 'gre', sections: ['verbal', 'quant', 'essay'] }, { id: 'toefl', sections: ['reading', 'listening', 'writing', 'speaking'] }] };
/** Лимит оценок эссе: свежий аккаунт, период до 14 января. */
export const QUOTA: EssayQuota = { limit: 20, used: 0, remaining: 20, resetsAt: '2027-01-14T09:00:00Z' };
export const HOME: Home = { exam: 'gre', lastTraining: null, sections: [], mistakes: 0, weakSpot: null, week: { days: 0, answers: 0, minutes: 0 } };

/** Подменный сервер: запросы, которые пришли, и ответы по таблице; чего нет в таблице — 404 из договора. */
export function fakeServer(handlers: Record<string, Handler>) {
  const requests: Request[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(new URL(String(input), location.origin), init);
    requests.push(req.clone());
    // Каталог пробников по умолчанию пуст: вкладка «Экзамен» — прежняя строка о том, что здесь будет.
    const defaults: Record<string, Handler> = { 'GET /api/exams': () => json(EXAMS), 'GET /api/home': () => json(HOME), 'GET /api/mocks': () => json({ forms: [], attempts: [] }),
      'GET /api/essays': () => json({ items: [], quota: QUOTA }) };
    const key = `${req.method} ${new URL(req.url).pathname}`;
    const handler = handlers[key] ?? defaults[key];
    return handler ? handler(req) : apiError(404, 'not_found');
  });
  vi.stubGlobal('fetch', fetch);
  return { requests, fetch };
}

export async function renderApp(opts: { path: string; shell?: Shell; launch?: TelegramLaunch | null }) {
  const shell = opts.shell ?? 'site';
  setTelegramRuntime(shell === 'telegram' ? await import('@tma.js/sdk-react') : null);
  const queryClient = makeQueryClient(shell);
  // Повторы при нехватке сети — без пауз между попытками: правило то же, тест не ждёт секунды.
  const defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({ ...defaults, queries: { ...defaults.queries, retryDelay: 0 } });
  const router = makeRouter({ queryClient, shell }, createMemoryHistory({ initialEntries: [opts.path] }));
  const screen = await render(<App queryClient={queryClient} router={router} shell={shell} launch={opts.launch ?? null} />);
  return { screen, router, queryClient };
}

/**
 * Хранилище тренировок заранее за этим человеком: вход приложения тогда не меняет владельца и не шлёт «owner».
 * Иначе запись владельца, пришедшая на медленном раннере уже после первых ответов сервера, перезапрашивает
 * статистику («Прогресс», история, главная) посреди теста — и повтор после отказа гоняется с этим перезапросом.
 */
export async function claimTrainingStorage(userId = user().id): Promise<void> {
  await trainingRepository.store.signIn(userId);
}

/** Сохранённая тренировка, открытая на сайте: вход, тренировка в хранилище этого человека, переход на её экран.
 * Отправка на сервер выключена — проверяется экран, а не синхронизация. */
export async function openStoredTraining(training: StoredTraining) {
  fakeServer({ 'GET /api/me': () => json(user()), 'GET /api/trainings/options': () => json(OPTIONS) });
  vi.spyOn(trainingRepository, 'requestSync').mockImplementation(() => {});
  const app = await renderApp({ path: '/training' });
  await expect.element(app.screen.getByRole('heading', { name: 'Тренировка' })).toBeVisible();
  const owner = await trainingRepository.store.currentOwner();
  if (!owner) throw new Error('fixture owner missing');
  await trainingRepository.store.put(owner, training);
  await app.router.navigate({ to: '/training/$trainingId', params: { trainingId: training.session.id } });
  return app;
}

/**
 * Повтор после отказа: сервер «чинится» в момент нажатия, а не раньше и не позже (#56).
 * - Раньше нельзя: фоновый перезапрос между сменой флага и нажатием (свой повтор при нехватке сети, обновление
 *   статистики) успевает первым — экран загружается, кнопка пропадает, и нажатие ждёт её до таймаута.
 * - Позже нельзя: запрос, ушедший ещё к «сломанному» серверу, остаётся в полёте, нажатие к нему присоединяется
 *   (без данных кэш не начинает новый) и получает тот же отказ. Поэтому сначала ждём, пока запросов в полёте нет.
 * Слушатель на самой кнопке срабатывает раньше обработчика React на корне, поэтому повтор уже получает ответ.
 * Если падающий запрос без данных — из тех, что помечает событие владельца (статистика: главная, «Прогресс», история),
 * перезапрос после «ни одного в полёте» приходит от поздней записи владельца — такой тест сначала зовёт
 * claimTrainingStorage. Иначе запрос без данных снова «pending», экран
 * перерисовывает ошибку с новой кнопкой, а слушатель остаётся на старой: сервер так и не «чинится» — тест падает
 * сразу с этой причиной, а не таймаутом через 15 с.
 */
export async function clickRecovering(queryClient: QueryClient, button: Locator, recover: () => void): Promise<void> {
  await expect.element(button).toBeVisible();
  await expect.poll(() => queryClient.isFetching()).toBe(0);
  let recovered = false;
  button.element().addEventListener('click', () => { recovered = true; recover(); }, { once: true });
  await button.click();
  expect(recovered, 'кнопку перерисовали до нажатия: фоновый перезапрос (на экране статистики — claimTrainingStorage)').toBe(true);
}

/**
 * Держит следующий переход маршрутизатора, пока тест его не отпустит: экран, с которого уходят, остаётся на месте — как
 * пока грузится ленивый кусок следующего экрана (медленная сеть, фоновая догрузка ещё не дошла). Так проверяется, что
 * действие закрывает своё окно само, а не уходом с экрана (#108). Возвращает «отпустить».
 */
export function holdNavigation(router: ReturnType<typeof makeRouter>): () => void {
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const unblock = router.history.block({ blockerFn: async () => { await released; return false; }, enableBeforeUnload: false });
  return () => { unblock(); release(); };
}
