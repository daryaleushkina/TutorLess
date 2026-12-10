// Лендинг на / (apps/web/src/landing): всем, вошёл человек или нет; язык на одном адресе; переходы в кабинет.
// Правило адреса то же, что в Caddy (deploy/server/Caddyfile): стенд e2e отдаёт страницы через vite preview с тем же
// плагином (src/landing/pages.ts).
import { expect, expectAccessible, expectScreenshot, newPersonName, test } from '../fixtures';
import { LOOK } from '../look';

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

  // Ширины телефонов и планшета, где ломалось на ревью: шапка вылезала (421–447 px, iPhone Plus и Pro Max), наклейки
  // растягивали страницу (360–375), заголовок уходил под карточку (1024).
  for (const locale of ['ru', 'en'] as const) {
    test(`ширины от 320 до 1024 (${locale}): ничего шире экрана, шапка и заголовок на месте`, async ({ page, baseURL }) => {
      await page.context().addCookies([{ name: 'greprep.locale', value: locale, url: baseURL ?? '' }]);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto('/');
      for (const width of [320, 340, 360, 375, 390, 414, 430, 447, 480, 768, 1024]) {
        await page.setViewportSize({ width, height: 800 });
        const layout = await page.evaluate(() => {
          const items = [...document.querySelectorAll('header.top .wrap > *')].map((el) => el.getBoundingClientRect());
          let headerOverlap = 0;
          for (let i = 1; i < items.length; i++) headerOverlap = Math.max(headerOverlap, items[i - 1]!.right - items[i]!.left);
          const range = document.createRange();
          range.selectNodeContents(document.querySelector('.h1-vis')!);
          const titleRight = Math.max(...Array.from(range.getClientRects(), (r) => r.right));
          const stickers = [...document.querySelectorAll<HTMLElement>('.hero-stage .st')].filter((el) => el.offsetParent).map((el) => el.getBoundingClientRect().left);
          return {
            pageOverflow: document.documentElement.scrollWidth - innerWidth,
            headerOverflow: items.at(-1)!.right - innerWidth,
            headerOverlap,
            themeWidth: document.querySelector('.theme')!.getBoundingClientRect().width,
            // На компьютере заголовок и стопка стоят рядом: заголовок не заходит на наклейки.
            titleOverStack: innerWidth >= 1024 ? titleRight - Math.min(...stickers) : 0,
          };
        });
        expect(layout.pageOverflow, `${width}: страница шире экрана`).toBeLessThanOrEqual(0);
        expect(layout.headerOverflow, `${width}: шапка за краем`).toBeLessThanOrEqual(0);
        expect(layout.headerOverlap, `${width}: элементы шапки налезают`).toBeLessThanOrEqual(0);
        expect(layout.themeWidth, `${width}: кнопка темы сжата`).toBeGreaterThanOrEqual(36);
        expect(layout.titleOverStack, `${width}: заголовок под наклейками`).toBeLessThanOrEqual(0);
      }
    });
  }

  test('«Скачать» ведёт к способам установки', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('banner').getByRole('link', { name: 'Скачать', exact: true }).click();
    await expect(page).toHaveURL(/#get$/);
    await expect(page.getByRole('heading', { level: 2, name: 'Скачать Tutorless' })).toBeInViewport();
  });

  test('переключатель языка: тот же адрес, английская страница, выбор помнится и уходит во вход', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'EN, English' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page).toHaveURL(/\/$/);
    await expect(page).toHaveTitle('Tutorless — your exam, no tutor');
    await expect(page.getByRole('button', { name: 'EN, English' })).toHaveAttribute('aria-pressed', 'true');
    // Выбор главнее русского браузера и переживает новый заход.
    await page.goto('/');
    await expect(signIn(page, 'Sign in')).toBeVisible();
    await page.getByRole('main').getByRole('link', { name: /Get started/ }).first().click();
    await page.waitForURL((url) => url.pathname === '/signin');
    await expect(page.getByRole('button', { name: 'Sign in with Apple' })).toBeVisible();
    await page.goto('/');
    await page.getByRole('button', { name: 'RU, русский' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
    await expect(signIn(page, 'Войти')).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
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
  test('/ без выбора — английская страница на том же адресе', async ({ page, watch }) => {
    watch(page);
    await page.goto('/?from=ad#get');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    expect(new URL(page.url()).pathname).toBe('/');
    expect(new URL(page.url()).search).toBe('?from=ad');
    await expect(page.getByRole('heading', { level: 2, name: 'Get Tutorless' })).toBeInViewport();
  });
});

test.describe('вошедший', () => {
  test('лендинг на языке аккаунта, даже при русском браузере', async ({ page, watch }, testInfo) => {
    watch(page);
    const res = await page.request.post('/api/auth/dev', {
      data: { name: newPersonName('landing-en', testInfo), transport: 'cookie', clientKind: 'web', locale: 'en' },
    });
    expect(res.status(), await res.text()).toBe(200);
    expect((await page.request.put('/api/me/exam', { data: { exam: 'gre' } })).status()).toBe(200);
    await page.goto('/training');
    await expect(page.getByRole('heading', { level: 1, name: 'Practice' })).toBeVisible();
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(signIn(page, 'Sign in')).toBeVisible();
  });

  test('/ — тоже лендинг, «Войти» сразу в кабинет без экрана входа', async ({ site: page }) => {
    await page.goto('/');
    await page.getByRole('banner').getByRole('link', { name: 'Войти', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/training');
    await expect(page.getByRole('heading', { level: 1, name: 'Тренировка' })).toBeVisible();
  });
});

// Эталоны и axe лендинга: неподвижный итоговый кадр («уменьшить движение»), каждая часть страницы отдельно — сцена
// функций на компьютере прилипает, и снимок всей страницы её бы не показал. Вёрстка — страница не шире экрана
// (карусель экзаменов и пятна фона выходят за край намеренно и обрезаны своими рамками).
test.describe('снимки', () => {
  for (const locale of ['ru', 'en'] as const) {
    test(`лендинг (${locale}) по частям`, { tag: LOOK }, async ({ page, watch, baseURL }) => {
      watch(page);
      await page.context().addCookies([{ name: 'greprep.locale', value: locale, url: baseURL ?? '' }]);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto('/');
      await expect(signIn(page, locale === 'ru' ? 'Войти' : 'Sign in')).toBeVisible();
      // axe на только что открытой странице, до прокрутки по частям.
      await expectAccessible(page);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      const parts = locale === 'ru' ? ['hero', 'inside', 'exams', 'get'] : ['hero'];
      for (const part of parts) {
        // Экран, где часть начинается сразу под закреплённой шапкой, — как его видит человек при прокрутке.
        await page.evaluate((id) => {
          const el = document.getElementById(id);
          const header = document.querySelector('header.top');
          if (!el || !header) throw new Error(`нет #${id} или шапки`);
          scrollTo({ top: id === 'hero' ? 0 : el.getBoundingClientRect().top + scrollY - header.getBoundingClientRect().height, behavior: 'instant' });
        }, part);
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await expectScreenshot(page, `landing-${locale}-${part}`);
      }
    });
  }
});
