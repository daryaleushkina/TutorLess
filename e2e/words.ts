import type { Page } from '@playwright/test';
import { checkScreen, checkScreenAccessible, expect, navLink } from './fixtures';
import { schemas } from '../packages/api-client/src';

/** Словарь в screens.spec: снимки и axe списка и карточки. */
export async function wordsScreens(page: Page) {
  await navLink(page, 'Слова').click();
  await expect(page.getByRole('link', { name: /^zorble\b/ })).toBeVisible();
  await checkScreenAccessible(page, 'words');
  await page.getByRole('searchbox', { name: 'Найти слово' }).fill('no-such-fixture');
  await expect(page.getByRole('heading', { name: 'Ничего не найдено' })).toBeVisible();
  await checkScreen(page, 'words-search-empty');
  await page.getByRole('searchbox').fill('zor');
  await expect(page.getByRole('link', { name: 'flimble', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: /^zorble\b/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'zorble' })).toBeVisible();
  await expect(page.getByText('Название выдуманного объекта.', { exact: true })).toBeVisible();
  await checkScreenAccessible(page, 'words-card');
}

export async function dictionaryFlow(page: Page) {
  // Меньшая страница проверяет догрузку на шести выдуманных словах; ответы по-прежнему из настоящего API.
  await page.route('**/api/words?**', async (route) => {
    const url = new URL(route.request().url()); url.searchParams.set('limit', '2');
    await route.fulfill({ response: await route.fetch({ url: url.toString() }) });
  });
  await navLink(page, 'Слова').click();
  await expect(page.getByRole('link', { name: /^zorble\b/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'flimble', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Показать ещё' }).click();
  await expect(page.getByRole('link', { name: 'flimble', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Показать ещё' }).click();
  await expect(page.getByRole('link', { name: 'plindle', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Показать ещё' })).toHaveCount(0);
  await expect(page.locator('main li a')).toHaveCount(6);
  await page.getByRole('searchbox').fill('ZOR');
  await expect(page.getByRole('link', { name: 'flimble', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: /^zorble\b/ }).click();
  await expect(page.getByRole('heading', { name: /^zorble\b/ })).toBeVisible();
  await expect(page.getByText('Выдуманный предмет для теста.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Послушать/ })).toHaveCount(0);
  if (new URL(page.url()).pathname.startsWith('/tg/')) await page.locator('#tg-mock-back').click();
  else await page.getByRole('link', { name: 'Назад', exact: true }).click();
  await expect(page.getByRole('searchbox')).toHaveValue('ZOR');
  await page.getByRole('link', { name: 'zorbling', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'zorbling', exact: true })).toBeVisible();
  // zorbling озвучен на стенде (часть 2): карточка словаря звучит по кнопке — файл приходит с сервера по входу.
  const sound = page.waitForResponse((r) => new URL(r.url()).pathname.startsWith('/api/words/audio/') && r.ok());
  await page.getByRole('button', { name: 'Послушать zorbling', exact: true }).click();
  expect((await sound).headers()['content-type']).toBe('audio/mpeg');
  await expect(page.getByRole('heading', { name: 'Синонимы', exact: true })).toHaveCount(0);
  await expect(page.locator('main blockquote')).toHaveCount(0);
}

export async function wordsRecovery(page: Page) {
  let mode: 'fail' | 'hold' | 'pass' = 'fail';
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/words?**', async (route) => {
    if (mode === 'fail') return route.fulfill({ status: 503, json: { code: 'internal', message: 'fixture', requestId: 'fixture' } });
    if (mode === 'hold') await held;
    return route.continue();
  });
  await navLink(page, 'Слова').click();
  await expect(page.getByRole('heading', { name: 'Не получилось загрузить слова' })).toBeVisible();
  // #110: пока повтор идёт, отказ на месте, а та же кнопка — «Загружаем…»: фокус с клавиатуры остаётся на ней.
  mode = 'hold';
  await page.getByRole('button', { name: 'Попробовать снова', exact: true }).focus();
  await page.keyboard.press('Enter');
  const loading = page.getByRole('button', { name: 'Загружаем…', exact: true });
  await expect(loading).toHaveAttribute('aria-disabled', 'true');
  await expect(loading).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Не получилось загрузить слова' })).toBeVisible();
  mode = 'pass';
  release();
  await expect(page.getByRole('link', { name: /^zorble\b/ })).toBeVisible();
  await page.context().setOffline(true);
  await page.getByRole('searchbox').fill('zor');
  await expect(page.getByText('Нет сети — обновим, когда она появится.', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /^zorble\b/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Нет сети', exact: true })).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('zor');
  await page.context().setOffline(false);
  await expect(page.getByRole('link', { name: /^zorble\b/ })).toBeVisible();
}

export function wordList(data: unknown) { return schemas.WordList.parse(data); }
