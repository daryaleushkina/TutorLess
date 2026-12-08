// Лендинг на / и /en/ (apps/web/src/landing): кто что видит по куке входа, язык, переходы в приложение.
// Правило адреса то же, что в Caddy (deploy/server/Caddyfile): стенд e2e отдаёт страницы через vite preview с тем же
// плагином (src/landing/pages.ts).
import { expect, test } from '../fixtures';

const signIn = (page: import('@playwright/test').Page, name: string) => page.getByRole('banner').getByRole('link', { name, exact: true });

test.describe('невошедший', () => {
  test.beforeEach(async ({ page, watch }) => {
    watch(page);
  });

  test('/ — русский лендинг: заголовок, «скоро», ссылки и ничего шире экрана', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle('Tutorless — экзамен без репетитора');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://tutorless.app/');
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
    for (const exam of ['TOEFL', 'SAT', 'GMAT']) await expect(page.getByRole('heading', { level: 3, name: `${exam} скоро` })).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'GRE', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: /Telegram/ })).toHaveAttribute('href', 'https://t.me/tutorlessbot');
    await expect(page.locator('[aria-disabled="true"]')).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });

  test('«Скачать» ведёт к способам установки', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('banner').getByRole('link', { name: 'Скачать', exact: true }).click();
    await expect(page).toHaveURL(/#get$/);
    await expect(page.getByRole('heading', { level: 2, name: 'Скачать Tutorless' })).toBeInViewport();
  });

  test('«Начать» — экран входа на языке страницы', async ({ page }) => {
    await page.goto('/en/');
    await page.getByRole('main').getByRole('link', { name: /Get started/ }).first().click();
    await page.waitForURL((url) => url.pathname === '/signin');
    await expect(page.getByRole('button', { name: 'Sign in with Apple' })).toBeVisible();
  });

  test('переключатель языка: английская версия и выбор помнится', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: 'EN, English' }).click();
    await page.waitForURL((url) => url.pathname === '/en/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page).toHaveTitle('Tutorless — your exam, no tutor');
    await expect(signIn(page, 'Log in')).toBeVisible();
    // Выбор главнее русского браузера: / сам уходит на английскую версию.
    await page.goto('/');
    await page.waitForURL((url) => url.pathname === '/en/');
    await page.getByRole('link', { name: 'RU, русский' }).click();
    await page.waitForURL((url) => url.pathname === '/');
    await expect(signIn(page, 'Войти')).toBeVisible();
  });

  test('тема: кнопка меняет её, выбор переживает перезагрузку', async ({ page }) => {
    await page.goto('/');
    const before = await page.locator('html').getAttribute('data-theme');
    const after = before === 'dark' ? 'light' : 'dark';
    await page.getByRole('button', { name: after === 'dark' ? 'Тёмная тема' : 'Светлая тема' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', after);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', after);
  });

  test('меньше движения — неподвижный кадр', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(signIn(page, 'Войти')).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)).toBe(0);
  });
});

test.describe('английский браузер', () => {
  test.use({ locale: 'en-US' });
  test('/ без выбора уходит на /en/', async ({ page, watch }) => {
    watch(page);
    await page.goto('/?from=ad#get');
    await page.waitForURL((url) => url.pathname === '/en/');
    expect(new URL(page.url()).search).toBe('?from=ad');
    expect(new URL(page.url()).hash).toBe('#get');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });
});

test.describe('вошедший', () => {
  test('/ — приложение, /en/ — переадресация в приложение', async ({ site: page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Тренировка' })).toBeVisible();
    await expect(page.getByRole('banner').getByRole('link', { name: 'Войти', exact: true })).toHaveCount(0);
    await page.goto('/en/');
    await page.waitForURL((url) => url.pathname === '/');
    await expect(page.getByRole('heading', { level: 1, name: 'Тренировка' })).toBeVisible();
  });
});
