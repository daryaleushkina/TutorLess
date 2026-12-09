// Теория в мини-аппе: «Назад» — родная кнопка Telegram, ссылки «Назад» на странице нет.
import { schemas } from '@greprep/api-client';
import { expect, test, vi } from 'vitest';
import { fakeServer, json, OPTIONS, renderApp, user } from '../test/app';

const sdk = vi.hoisted(() => {
  let visible = false;
  const handlers = new Set<() => void>();
  return { visible: () => visible, clickBack: () => { for (const handler of handlers) handler(); },
  backButton: { show: { ifAvailable: vi.fn(() => { visible = true; }) }, hide: { ifAvailable: vi.fn(() => { visible = false; }) }, onClick: { ifAvailable: vi.fn((handler: () => void) => { handlers.add(handler); return { ok: true, data: () => { handlers.delete(handler); } }; }) } },
  mainButton: { setParams: { isAvailable: vi.fn(() => false), ifAvailable: vi.fn() }, onClick: { ifAvailable: vi.fn((_handler: () => void) => ({ ok: true, data: () => {} })) } },
  secondaryButton: { setParams: { isAvailable: vi.fn(() => false), ifAvailable: vi.fn() }, onClick: { ifAvailable: vi.fn(() => ({ ok: true, data: () => {} })) } },
  closingBehavior: { mount: { ifAvailable: vi.fn() }, isConfirmationEnabled: vi.fn(() => false), enableConfirmation: { isAvailable: vi.fn(() => false), ifAvailable: vi.fn() }, disableConfirmation: { ifAvailable: vi.fn() } },
  swipeBehavior: { disableVertical: { isAvailable: vi.fn(() => true), ifAvailable: vi.fn() }, enableVertical: { ifAvailable: vi.fn() }, isVerticalEnabled: vi.fn(() => true) },
  miniApp: { ready: { ifAvailable: vi.fn() } },
  hapticFeedback: { impactOccurred: { ifAvailable: vi.fn() } },
}; });
vi.mock('@tma.js/sdk-react', () => sdk);
const launch = { initDataRaw: 'fixture', languageCode: 'ru' };

test('Telegram «назад» возвращает в разбор, откуда открыли теорию', async () => {
  fakeServer({ 'POST /api/auth/telegram-mini-app': () => json({ token: 'fixture', expiresAt: '2026-11-06T00:00:00Z', user: user() }), 'GET /api/trainings/options': () => json(OPTIONS),
    'GET /api/theory/contrast': () => json(schemas.TheoryArticle.parse({ topicId: 'contrast', title: { ru: 'Контраст', en: 'Contrast' }, section: 'verbal', minutes: 2,
      sections: [{ id: 'flip', title: { ru: 'Поворот', en: 'Flip' }, blocks: [{ kind: 'text', text: { ru: 'Текст', en: 'Text' } }] }] })) });
  const { screen, router } = await renderApp({ path: '/theory/contrast?training=fixture-training&position=1', shell: 'telegram', launch });
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Контраст' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Назад' }).elements()).toHaveLength(0);
  await expect.poll(() => sdk.visible()).toBe(true);
  sdk.clickBack();
  await expect.poll(() => router.state.location.pathname).toBe('/training/fixture-training/review/1');
});

test('теория — длинное чтение: свайп вниз не сворачивает мини-апп', async () => {
  sdk.swipeBehavior.disableVertical.ifAvailable.mockClear();
  fakeServer({ 'POST /api/auth/telegram-mini-app': () => json({ token: 'fixture', expiresAt: '2026-11-06T00:00:00Z', user: user() }), 'GET /api/trainings/options': () => json(OPTIONS),
    'GET /api/theory/contrast': () => json(schemas.TheoryArticle.parse({ topicId: 'contrast', title: { ru: 'Контраст', en: 'Contrast' }, section: 'verbal', minutes: 2,
      sections: [{ id: 'flip', title: { ru: 'Поворот', en: 'Flip' }, blocks: [{ kind: 'text', text: { ru: 'Текст', en: 'Text' } }] }] })) });
  const { screen } = await renderApp({ path: '/theory/contrast', shell: 'telegram', launch });
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Контраст' })).toBeVisible();
  expect(sdk.swipeBehavior.disableVertical.ifAvailable).toHaveBeenCalled();
});

test('схема во весь экран: «Назад» Telegram сначала закрывает её, потом уводит со страницы', async () => {
  const svg = '<svg viewBox="0 0 200 120" xmlns="http://www.w3.org/2000/svg"><line x1="0" y1="0" x2="100" y2="100" class="line"/></svg>';
  fakeServer({ 'POST /api/auth/telegram-mini-app': () => json({ token: 'fixture', expiresAt: '2026-11-06T00:00:00Z', user: user() }), 'GET /api/trainings/options': () => json(OPTIONS),
    'GET /api/theory/contrast': () => json(schemas.TheoryArticle.parse({ topicId: 'contrast', title: { ru: 'Контраст', en: 'Contrast' }, section: 'verbal', minutes: 2,
      sections: [{ id: 'flip', title: { ru: 'Поворот', en: 'Flip' }, blocks: [{ kind: 'diagram', svg, alt: { ru: 'Линия', en: 'A line' } }] }] })) });
  const { screen, router } = await renderApp({ path: '/theory/contrast?training=fixture-training&position=1', shell: 'telegram', launch });
  await screen.getByRole('button', { name: 'Схема во весь экран' }).click();
  await expect.element(screen.getByRole('dialog', { name: 'Схема' })).toBeVisible();
  sdk.clickBack();
  await expect.poll(() => screen.getByRole('dialog').elements().length).toBe(0);
  expect(router.state.location.pathname).toBe('/theory/contrast');
  await expect.poll(() => sdk.visible()).toBe(true);
  sdk.clickBack();
  await expect.poll(() => router.state.location.pathname).toBe('/training/fixture-training/review/1');
});
