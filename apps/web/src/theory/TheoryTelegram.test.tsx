// Теория в мини-аппе: «Назад» — родная кнопка Telegram, ссылки «Назад» на странице нет.
import { schemas } from '@greprep/api-client';
import { expect, test, vi } from 'vitest';
import { fakeServer, json, OPTIONS, renderApp, user } from '../test/app';

const sdk = await vi.hoisted(async () => {
  const t = await import('../test/telegramSdk');
  return { ...t.telegramSdk(), ...t.telegramButtons(), ...t.telegramClosing() };
});
vi.mock('@tma.js/sdk-react', () => sdk);
const launch = { initDataRaw: 'fixture', languageCode: 'ru' };

/** Вход в мини-апп и статья «Контраст» с одним блоком в разделе. */
function serveArticle(block: unknown) {
  fakeServer({ 'POST /api/auth/telegram-mini-app': () => json({ token: 'fixture', expiresAt: '2026-11-06T00:00:00Z', user: user() }), 'GET /api/trainings/options': () => json(OPTIONS),
    'GET /api/theory/contrast': () => json(schemas.TheoryArticle.parse({ topicId: 'contrast', title: { ru: 'Контраст', en: 'Contrast' }, section: 'verbal', minutes: 2,
      sections: [{ id: 'flip', title: { ru: 'Поворот', en: 'Flip' }, blocks: [block] }] })) });
}
const text = { kind: 'text', text: { ru: 'Текст', en: 'Text' } };

test('Telegram «назад» возвращает в разбор, откуда открыли теорию', async () => {
  serveArticle(text);
  const { screen, router } = await renderApp({ path: '/theory/contrast?training=fixture-training&position=1', shell: 'telegram', launch });
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Контраст' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Назад' }).elements()).toHaveLength(0);
  await expect.poll(() => sdk.visible()).toBe(true);
  sdk.clickBack();
  await expect.poll(() => router.state.location.pathname).toBe('/training/fixture-training/review/1');
});

test('теория — длинное чтение: свайп вниз не сворачивает мини-апп', async () => {
  sdk.swipeBehavior.disableVertical.ifAvailable.mockClear();
  serveArticle(text);
  const { screen } = await renderApp({ path: '/theory/contrast', shell: 'telegram', launch });
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Контраст' })).toBeVisible();
  expect(sdk.swipeBehavior.disableVertical.ifAvailable).toHaveBeenCalled();
});

test('схема во весь экран: «Назад» Telegram сначала закрывает её, потом уводит со страницы', async () => {
  const svg = '<svg viewBox="0 0 200 120" xmlns="http://www.w3.org/2000/svg"><line x1="0" y1="0" x2="100" y2="100" class="line"/></svg>';
  serveArticle({ kind: 'diagram', svg, alt: { ru: 'Линия', en: 'A line' } });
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
