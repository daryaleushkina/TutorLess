import { expect, test, vi } from 'vitest';
import { fakeServer, json, OPTIONS, renderApp, user, type Handler } from '../test/app';
import { activePart, ATTEMPT_ID, finishedPart, FORM_ID, mockAttempt, mockCatalog, mockResult, mockServer, pendingPart } from '../test/mock';
import { storedMock, type StoredMock } from './model';
import { mockRepository } from './repository';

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

async function boot(path: string, stored?: StoredMock, handlers: Record<string, Handler> = {}) {
  fakeServer({ 'POST /api/auth/telegram-mini-app': () => json({ token: 'fixture', expiresAt: '2026-12-08T00:00:00Z', user: user() }), 'GET /api/trainings/options': () => json(OPTIONS),
    'GET /api/mocks': () => json(mockCatalog()), ...handlers });
  const app = await renderApp({ path: stored ? '/training' : path, shell: 'telegram', launch });
  await expect.poll(() => mockRepository.storageStatus()).toBe('ready');
  if (stored) {
    await mockRepository.store.upsert((await mockRepository.store.currentOwner())!, stored.attempt.id, () => stored);
    await app.router.navigate({ href: path });
  }
  return app;
}
const back = () => sdk.clickBack();

test('X1 и X2: «Назад» закрывает подтверждение, со старта — на вкладку', async () => {
  const open = { id: ATTEMPT_ID, formId: FORM_ID, title: 'Practice Test 1', scope: 'full', startedAt: '2026-12-07T09:00:00Z', abandoned: false, nextPart: 'verbal1' } as const;
  const { screen, router } = await boot('/exam', undefined, { 'GET /api/mocks': () => json(mockCatalog({ attempts: [open], openAttempt: open })) });
  await screen.getByRole('button', { name: 'Начать весь' }).first().click();
  await expect.element(screen.getByRole('alertdialog')).toBeVisible();
  back();
  await expect.element(screen.getByRole('alertdialog')).not.toBeInTheDocument();
  await router.navigate({ to: '/exam/start/$formId', params: { formId: FORM_ID }, search: { scope: 'full' } });
  await expect.element(screen.getByRole('button', { name: 'Start' })).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Close' })).not.toBeInTheDocument();
  back();
  await expect.poll(() => router.state.location.pathname).toBe('/exam');
});

test('эссе: «Назад» предупреждает, что время идёт; свайп выключен на время части', async () => {
  const server = mockServer(mockAttempt());
  const { screen, router } = await boot(`/exam/mock/${ATTEMPT_ID}`, storedMock(mockAttempt(), Date.now()), server.handlers);
  await expect.element(screen.getByRole('textbox', { name: 'Your response' })).toBeVisible();
  expect(sdk.swipeBehavior.disableVertical.ifAvailable).toHaveBeenCalled();
  back();
  await expect.element(screen.getByRole('dialog', { name: 'Leave the test?' })).toBeVisible();
  back();
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  back();
  await screen.getByRole('button', { name: 'Leave' }).click();
  await expect.poll(() => router.state.location.pathname).toBe('/exam');
});

test('вопрос Quant: «Назад» закрывает калькулятор, потом Review, потом спрашивает об уходе', async () => {
  const attempt = mockAttempt({ scope: 'quant', parts: [activePart('quant1'), pendingPart('quant2')] });
  const { screen } = await boot(`/exam/mock/${ATTEMPT_ID}`, storedMock(attempt, Date.now()), mockServer(attempt).handlers);
  await screen.getByRole('button', { name: 'Calculator', exact: true }).click();
  await expect.element(screen.getByRole('button', { name: 'Calculator', exact: true })).toHaveAttribute('aria-expanded', 'true');
  back();
  await expect.element(screen.getByRole('button', { name: 'Calculator', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await screen.getByRole('button', { name: 'Review' }).click();
  await expect.element(screen.getByRole('heading', { name: '0 of 12 answered' })).toBeVisible();
  back();
  await expect.element(screen.getByRole('heading', { name: 'Question 1 of 12' })).toBeInTheDocument();
  back();
  await expect.element(screen.getByRole('dialog', { name: 'Leave the test?' })).toBeVisible();
});

test('между частями, итог и разбор: «Назад» — к родителю', async () => {
  const between = mockAttempt({ parts: [finishedPart('essay'), pendingPart('verbal1')] });
  // Сервер отдаёт попытку в том состоянии, в каком она сейчас: итог сверяет свою копию с ним.
  let current = between;
  const { screen, router } = await boot(`/exam/mock/${ATTEMPT_ID}`, storedMock(between, Date.now()),
    { ...mockServer(between).handlers, [`GET /api/mocks/attempts/${ATTEMPT_ID}`]: () => json(current),
      [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(mockResult()) });
  await screen.getByRole('button', { name: 'End test' }).click();
  back();
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  back();
  await expect.poll(() => router.state.location.pathname).toBe('/exam');
  const finished = mockAttempt({ finishedAt: new Date().toISOString(), scope: 'verbal', parts: [finishedPart('verbal1'), finishedPart('verbal2')] });
  current = finished;
  await mockRepository.store.upsert((await mockRepository.store.currentOwner())!, ATTEMPT_ID, () => storedMock(finished, Date.now()));
  await router.navigate({ href: `/exam/mock/${ATTEMPT_ID}/review/verbal1/1` });
  await expect.element(screen.getByText('Verbal 1 · Вопрос 2')).toBeVisible();
  back();
  await expect.element(screen.getByRole('heading', { name: 'Пробный экзамен 1' })).toBeVisible();
  back();
  await expect.poll(() => router.state.location.pathname).toBe('/exam');
});

test('попытки нет и нет сети: «Назад» — на вкладку', async () => {
  const { screen, router } = await boot(`/exam/mock/${ATTEMPT_ID}`, undefined, { [`GET /api/mocks/attempts/${ATTEMPT_ID}`]: () => Promise.reject(new TypeError('offline')),
    [`GET /api/mocks/attempts/${ATTEMPT_ID}/result`]: () => json(mockResult()) });
  await expect.element(screen.getByRole('heading', { name: 'No connection' })).toBeVisible();
  back();
  await expect.poll(() => router.state.location.pathname).toBe('/exam');
});
