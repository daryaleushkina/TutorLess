import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { claimTrainingStorage, fakeServer, json, renderApp, user } from '../test/app';
import { WORD_SESSION_ID, wordCard, wordSession, wordsToday } from '../test/learn';
import { wordRepository } from './repository';

const sdk = vi.hoisted(() => {
  let visible = false;
  const handlers = new Set<() => void>();
  return { visible: () => visible, handlers: () => handlers.size, clickBack: () => { for (const handler of handlers) handler(); },
    backButton: { show: { ifAvailable: vi.fn(() => { visible = true; }) }, hide: { ifAvailable: vi.fn(() => { visible = false; }) },
      onClick: { ifAvailable: vi.fn((handler: () => void) => { handlers.add(handler); return { ok: true, data: () => { handlers.delete(handler); } }; }) } },
    swipeBehavior: { disableVertical: { isAvailable: vi.fn(() => true), ifAvailable: vi.fn() }, enableVertical: { ifAvailable: vi.fn() }, isVerticalEnabled: vi.fn(() => true) },
    miniApp: { ready: { ifAvailable: vi.fn() } },
    hapticFeedback: { impactOccurred: { ifAvailable: vi.fn() }, notificationOccurred: { ifAvailable: vi.fn() } },
  };
});
vi.mock('@tma.js/sdk-react', () => sdk);
// Раскрытие вердикта мгновенное: «Дальше» сразу принимает нажатие (защиту от двойного касания проверяет Learn.test.tsx).
beforeEach(() => document.documentElement.style.setProperty('--motion-duration-reveal', '0ms'));
afterEach(() => document.documentElement.style.removeProperty('--motion-duration-reveal'));
const launch = { initDataRaw: 'fixture', languageCode: 'ru' };
const steps = wordSession().steps;
const one = wordSession({ words: [wordCard()], steps: [{ ...steps[9]!, position: 0 }] });
const server = () => fakeServer({
  'POST /api/auth/telegram-mini-app': () => json({ token: 'fixture', expiresAt: '2026-12-08T00:00:00Z', user: user() }),
  'GET /api/words/today': () => json(wordsToday()), 'POST /api/words/sessions': () => json(one, 201),
  [`GET /api/words/sessions/${WORD_SESSION_ID}`]: () => json(one),
  [`POST /api/words/sessions/${WORD_SESSION_ID}/answers`]: () => new Response(null, { status: 204 }),
  [`POST /api/words/sessions/${WORD_SESSION_ID}/finish`]: () => json({ words: [], newCount: 0, reviewedCount: 0, durationSeconds: 0 }),
});

test('Telegram «назад»: карта → старт → «Слова»', async () => {
  server();
  const { screen, router } = await renderApp({ path: '/learn/how', shell: 'telegram', launch });
  await expect.poll(() => sdk.visible()).toBe(true);
  sdk.clickBack();
  await expect.poll(() => router.state.location.pathname).toBe('/learn');
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Учить слова' })).toBeVisible();
  sdk.clickBack();
  await expect.poll(() => router.state.location.pathname).toBe('/words');
});

test('Telegram: в занятии свайп выключен, «назад» закрывает занятие; итог возвращает свайп', async () => {
  server(); vi.clearAllMocks();
  await claimTrainingStorage();
  const { screen, router } = await renderApp({ path: '/learn', shell: 'telegram', launch });
  localStorage.setItem('greprep.learn.howSeen', '1');
  await screen.getByRole('button', { name: 'Начать', exact: true }).click();
  await expect.element(screen.getByRole('heading', { name: 'Напишите слово по-английски' })).toBeVisible();
  // В мини-аппе своей кнопки «закрыть» нет — только «назад» Telegram.
  await expect.element(screen.getByRole('button', { name: 'Закрыть занятие' })).not.toBeInTheDocument();
  await expect.poll(() => sdk.swipeBehavior.disableVertical.ifAvailable.mock.calls.length).toBeGreaterThan(0);
  await screen.getByRole('textbox').fill('laconic');
  await screen.getByRole('button', { name: 'Проверить' }).click();
  // Вердикт — хаптика итога Telegram.
  await expect.poll(() => sdk.hapticFeedback.notificationOccurred.ifAvailable.mock.calls).toEqual([['success']]);
  await screen.getByRole('button', { name: 'К итогу' }).click();
  await expect.element(screen.getByRole('button', { name: 'Готово' })).toBeVisible();
  // На итоге у «назад» Telegram один обработчик.
  expect(sdk.handlers()).toBe(1);
  await expect.poll(() => sdk.swipeBehavior.enableVertical.ifAvailable.mock.calls.length).toBeGreaterThan(0);
  sdk.clickBack();
  await expect.poll(() => router.state.location.pathname).toBe('/words');
});

test('Telegram: «назад» в незаконченном занятии и пока занятие грузится', async () => {
  server();
  await claimTrainingStorage();
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  vi.spyOn(wordRepository, 'get').mockImplementationOnce(async () => { await held; return undefined; });
  const { screen, router } = await renderApp({ path: `/learn/session/${WORD_SESSION_ID}`, shell: 'telegram', launch });
  try {
    await expect.element(screen.getByText('Загружаем занятие…')).toBeVisible();
    await expect.poll(() => sdk.visible()).toBe(true);
    sdk.clickBack();
    await expect.poll(() => router.state.location.pathname).toBe('/words');
  } finally { release(); }
  await router.navigate({ to: '/learn/session/$sessionId', params: { sessionId: WORD_SESSION_ID } });
  await expect.element(screen.getByRole('heading', { name: 'Напишите слово по-английски' })).toBeVisible();
  sdk.clickBack();
  await expect.poll(() => router.state.location.pathname).toBe('/words');
});
