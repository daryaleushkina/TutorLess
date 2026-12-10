import { expect, test, vi } from 'vitest';
import { fakeServer, json, QUOTA, renderApp, user, type Handler } from '../test/app';
import { essay, ESSAY_ID, essayServer, scored } from '../test/essay';

const sdk = vi.hoisted(() => {
  const handlers = new Set<() => void>();
  return { clickBack: () => { for (const handler of [...handlers]) handler(); },
    backButton: { show: { ifAvailable: vi.fn() }, hide: { ifAvailable: vi.fn() }, onClick: { ifAvailable: vi.fn((handler: () => void) => { handlers.add(handler); return { ok: true, data: () => { handlers.delete(handler); } }; }) } },
    swipeBehavior: { disableVertical: { isAvailable: vi.fn(() => true), ifAvailable: vi.fn() }, enableVertical: { ifAvailable: vi.fn() }, isVerticalEnabled: vi.fn(() => true) },
    miniApp: { ready: { ifAvailable: vi.fn() } }, hapticFeedback: { impactOccurred: { ifAvailable: vi.fn() } },
  };
});
vi.mock('@tma.js/sdk-react', () => sdk);
const launch = { initDataRaw: 'fixture', languageCode: 'ru' };
const back = () => sdk.clickBack();

async function boot(path: string, handlers: Record<string, Handler>) {
  fakeServer({ 'POST /api/auth/telegram-mini-app': () => json({ token: 'fixture', expiresAt: '2026-12-08T00:00:00Z', user: user() }),
    'GET /api/essays/topics': () => json({ topics: [], poolUrl: 'https://www.ets.org/', quota: QUOTA }), ...handlers });
  return renderApp({ path, shell: 'telegram', launch });
}

test('X8: «Назад» Telegram — на вкладку «Экзамен», своей ссылки нет', async () => {
  const { screen, router } = await boot('/exam/essay', {});
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Эссе' })).toBeVisible();
  await expect.element(screen.getByRole('link', { name: 'Экзамен', exact: true }).first()).toBeInTheDocument();
  back();
  await expect.poll(() => router.state.location.pathname).toBe('/exam');
});

test('X9: свайп выключен на время письма, «Назад» — на вкладку, текст уходит на сервер', async () => {
  const server = essayServer();
  const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, server.handlers);
  await expect.element(screen.getByRole('textbox', { name: 'Текст эссе' })).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Закрыть эссе' })).not.toBeInTheDocument();
  expect(sdk.swipeBehavior.disableVertical.ifAvailable).toHaveBeenCalled();
  await screen.getByRole('textbox', { name: 'Текст эссе' }).fill('Back to the tab.');
  back();
  await expect.poll(() => router.state.location.pathname).toBe('/exam');
  await expect.poll(() => server.current().body).toBe('Back to the tab.');
});

test('X10: «Назад» из правки и «было — стало» — к советам, из советов — на вкладку', async () => {
  const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, essayServer(scored()).handlers);
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Закрыть оценку' })).not.toBeInTheDocument();
  const swipesBefore = sdk.swipeBehavior.disableVertical.ifAvailable.mock.calls.length;
  await screen.getByRole('button', { name: 'Переписать абзац' }).click();
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Переписать абзац' })).toBeVisible();
  // Набранный абзац не пропадает от случайного свайпа вниз.
  await expect.poll(() => sdk.swipeBehavior.disableVertical.ifAvailable.mock.calls.length).toBeGreaterThan(swipesBefore);
  await expect.element(screen.getByRole('button', { name: 'Назад к советам' })).not.toBeInTheDocument();
  back();
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
  back();
  await expect.poll(() => router.state.location.pathname).toBe('/exam');
});

test('эссе не загрузилось — «Назад» на вкладку', async () => {
  const { screen, router } = await boot(`/exam/essay/${ESSAY_ID}`, { [`GET /api/essays/${ESSAY_ID}`]: () => Promise.reject(new TypeError('offline')) });
  await expect.element(screen.getByRole('heading', { name: 'Нет сети' })).toBeVisible();
  back();
  await expect.poll(() => router.state.location.pathname).toBe('/exam');
  expect(essay().id).toBe(ESSAY_ID);
});
