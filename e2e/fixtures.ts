// Общее для сквозных тестов: свой человек на каждый тест, приложение, открытое под ним, и проверка экрана
// (вёрстка + эталонный снимок) и доступности.
import { createHmac, randomInt } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test as base, type BrowserContext, type Locator, type Page, type TestInfo } from '@playwright/test';
import { E2E_BOT_TOKEN, type TgOptions } from '../playwright.config';
import { schemas, type User } from '../packages/api-client/src';
import { telegramLocale } from '../apps/web/src/i18n/locale';
import { screenHorizontalIssues } from './screenLayout';
import { THEME_STORAGE_KEY } from '../apps/web/src/styles/theme';
import { LOOK, LOOK_FILES } from './look';

export interface TelegramUser {
  id: number;
  first_name: string;
  language_code?: string;
}

/**
 * initData, подписанная ключом тестового бота так же, как её подписывает Telegram (core.telegram.org/bots/webapps,
 * «Validating data»): секрет — HMAC-SHA256 ключа бота с ключом «WebAppData», hash — HMAC строки проверки.
 * signature — поле Telegram с 2024 года: без него @tma.js/sdk не принимает параметры запуска.
 */
export function signInitData(user: TelegramUser, authDate = Math.floor(Date.now() / 1000)): string {
  const fields: Record<string, string> = {
    auth_date: String(authDate),
    query_id: `e2e-${user.id}`,
    signature: 'e2e-signature',
    user: JSON.stringify(user),
  };
  const check = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(E2E_BOT_TOKEN).digest();
  const hash = createHmac('sha256', secret).update(check).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}

/** id Telegram из «тестового» диапазона: у каждого теста свой человек, тесты идут параллельно. */
/**
 * Имя человека, которого ещё нет в базе. testId у повтора тот же, что у первой попытки, а она могла уже выбрать
 * этому человеку экзамен — и повтор ждал бы выбор экзамена, которого не будет (#28). Отсюда случайный хвост.
 * Для входа подменой имя не длиннее 64 знаков (DevSignIn.name): testId — 41, хвост — до 10, приставка — до 12.
 */
export function newPersonName(prefix: string, info: TestInfo): string {
  return `${prefix}-${info.testId}-${randomInt(1e9)}`;
}

export const newTelegramUser = (over: Partial<TelegramUser> = {}): TelegramUser => ({
  id: 8_000_000_000_000 + randomInt(1_000_000_000),
  first_name: 'Тест',
  language_code: 'ru',
  ...over,
});

/**
 * Адрес мини-аппа с подменой Telegram (apps/web/src/telegram/mockEnv.ts) и подписанной initData. По умолчанию — /tg/,
 * как открывает бот: приложение само переадресует на главную /tg/training.
 */
export function miniAppUrl(user: TelegramUser, o: TgOptions, path = '/'): string {
  const q = new URLSearchParams({ tgTheme: o.tgTheme, tgPlatform: o.tgPlatform, tgInsets: o.tgInsets, tgInitData: signInitData(user) });
  return `/tg${path}?${q.toString()}`;
}

/** События, которые мини-апп отправил в подменённый Telegram (window.__tgMock.events), по порядку. */
export async function telegramEvents(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const mock: unknown = Reflect.get(window, '__tgMock');
    if (typeof mock !== 'object' || mock === null) throw new Error('Telegram mock missing');
    const events: unknown = Reflect.get(mock, 'events');
    if (!Array.isArray(events)) throw new Error('Telegram mock events missing');
    return events.filter((name): name is string => typeof name === 'string');
  });
}

/** Человек теста со своей сессией: запросы к API от его имени (проверка endpoint — AGENTS.md, «Тесты»). */
export interface Me {
  user: User;
  /** Запрос к API от имени этого человека; ответ не 2xx — исключение с текстом ответа. headers — свои заголовки запроса. */
  api: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<unknown>;
}

type Fixtures = TgOptions & {
  savedTheme: 'light' | 'dark' | null;
  themeSetup: void;
  /** Человек мини-аппа (Telegram). */
  tgUser: TelegramUser;
  /** Человек, вошедший через miniApp или site: me.api(...) — запросы от его имени. */
  me: Me;
  /** Мини-апп, открытый под tgUser: вход по initData прошёл, «Тренировка» на экране. */
  miniApp: Page;
  /** Сайт, вошли подменой под своим именем: «Тренировка» на экране. */
  site: Page;
  /** Ошибки страницы и ответы сервера 5xx роняют тест — собираются для каждой страницы. */
  watch: (page: Page) => void;
  /** Тег @look без снимка и axe роняет тест (e2e/look.ts). */
  lookTag: void;
};

/** Был ли в текущем тесте снимок или axe. Тесты одного воркера идут по очереди — хватает переменной модуля. */
let looked = false;

/**
 * Снимок и axe — только в сценарии про вид: в файле про вид или с тегом @look. Иначе сценарий идёт на пяти проектах из
 * десяти, и вид на остальных пяти молча перестал бы проверяться (e2e/look.ts).
 */
function lookAt(what: string) {
  const info = test.info();
  if (!info.tags.includes(LOOK) && !LOOK_FILES.test(info.file)) {
    throw new Error(`${what} в сценарии без тега ${LOOK}: без него сценарий идёт только на пяти проектах из десяти, `
      + `и вид на остальных не проверится. Добавить { tag: LOOK } из e2e/look.ts.`);
  }
  looked = true;
}

const siteUsers = new WeakMap<BrowserContext, User>();

/** Сообщение WebKit о заблокированном <style> — его вызывает и вставка инспектора Playwright (watch). */
const WEBKIT_INSPECTOR_STYLE = /^Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline' does not appear in the style-src directive/u;

export const test = base.extend<Fixtures>({
  tgTheme: ['light', { option: true }],
  tgPlatform: ['ios', { option: true }],
  tgInsets: ['0,0,0,0', { option: true }],

  lookTag: [async ({}, use, info) => {
    looked = false;
    await use();
    if (info.tags.includes(LOOK) && !looked && info.status === 'passed') {
      throw new Error(`Тег ${LOOK} у сценария без снимка и axe: он тянет поведение на все десять проектов — убрать тег (e2e/look.ts).`);
    }
  }, { auto: true }],

  // Светлые проекты выбирают тему на устройстве; тёмные проверяют умолчание без сохранённого выбора.
  savedTheme: [async ({ tgTheme }, use, info) => {
    const light = info.project.name.startsWith('tg-') ? tgTheme === 'light' : info.project.use.colorScheme === 'light';
    await use(light ? 'light' : null);
  }, { option: true }],
  themeSetup: [async ({ context, savedTheme }, use) => {
    await context.addInitScript(({ key, theme }) => {
      if (theme !== null && localStorage.getItem(key) === null) localStorage.setItem(key, theme);
    }, { key: THEME_STORAGE_KEY, theme: savedTheme });
    await use();
  }, { auto: true }],

  // Свой «адрес» на каждый тест: сервер ограничивает частоту входа по адресу клиента (и верит X-Forwarded-For только
  // с 127.0.0.1 — как за Caddy), а параллельные тесты иначе делили бы одно окно и ловили 429.
  extraHTTPHeaders: async ({}, use) => {
    await use({ 'X-Forwarded-For': `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}` });
  },

  tgUser: async ({}, use) => {
    await use(newTelegramUser());
  },

  me: async ({ request, context, tgUser }, use, testInfo) => {
    if (testInfo.project.name.startsWith('site-')) {
      // me может создаться раньше site: проверяем вход при обращении, не создавая страницу и второй аккаунт.
      const currentUser = () => {
        const user = siteUsers.get(context);
        if (!user) throw new Error('fixture me requires site: request the site fixture before using me');
        return user;
      };
      const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<unknown> => {
        currentUser();
        const response = await context.request.fetch(`/api${path}`, { method, headers, ...(body !== undefined && { data: body }) });
        if (!response.ok()) throw new Error(`${method} ${path}: ${response.status()} ${await response.text()}`);
        return response.status() === 204 ? undefined : await response.json();
      };
      await use({ get user() { return currentUser(); }, api });
      return;
    }
    const res = await request.post('/api/auth/telegram-mini-app', { data: { initData: signInitData(tgUser) } });
    expect(res.status(), await res.text()).toBe(200);
    const { token, user } = schemas.Session.parse(await res.json());
    if (!token) throw new Error('fixture session without bearer token');
    const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<unknown> => {
      const r = await request.fetch(`/api${path}`, { method, headers: { ...headers, Authorization: `Bearer ${token}` }, ...(body !== undefined && { data: body }) });
      if (!r.ok()) throw new Error(`${method} ${path}: ${r.status()} ${await r.text()}`);
      return r.status() === 204 ? undefined : await r.json();
    };
    await use({ user, api });
  },

  watch: async ({}, use, testInfo) => {
    const problems: string[] = [];
    await use((page) => {
      page.on('pageerror', (e) => {
        // WebKit отдаёт как «ошибку страницы» и своё консольное сообщение о сбое загрузки («<адрес> due to access
        // control checks.»), даже когда приложение этот fetch поймало (проверено на голом WebKit: перехваченный
        // fetch с отказом соединения даёт pageerror, Chromium — нет). Это сеть стенда под нагрузкой, а не исключение
        // страницы (Issue #28): не падаем, но оставляем след в отчёте. Настоящее необработанное исключение WebKit
        // пишет иначе и по-прежнему валит тест.
        if (/^\S+ due to access control checks\.$/.test(e.message)) {
          testInfo.annotations.push({ type: 'webkit-network-failure', description: e.message });
          return;
        }
        problems.push(`ошибка страницы: ${e.message}`);
      });
      page.on('console', (message) => {
        // Стенд e2e отдаёт страницы под строгой CSP (apps/web/src/csp.ts): заблокированное браузер пишет в консоль —
        // каждый своими словами, но со словами Content Security Policy. Кроме одного: инспектор WebKit, через который
        // работает Playwright, сам вставляет <style>body {}</style> (web-inspector://bootstrap.js), и WebKit
        // сообщает о нём этими словами. Настоящий <style> приложения ловят проекты Chromium — там этой вставки нет.
        const text = message.text();
        if (!/Content[- ]Security[- ]Policy/iu.test(text)) return;
        if (WEBKIT_INSPECTOR_STYLE.test(text) && page.context().browser()?.browserType().name() === 'webkit') return;
        problems.push(`CSP: ${text}`);
      });
      page.on('response', (r) => {
        if (r.url().includes('/api/') && r.status() >= 500 && !testInfo.annotations.some((a) => a.type === 'expects-5xx')) {
          problems.push(`сервер ${r.status()}: ${r.request().method()} ${new URL(r.url()).pathname}`);
        }
      });
    });
    expect(problems, 'ошибки страницы, сервера и CSP').toEqual([]);
  },

  miniApp: async ({ page, tgUser, tgTheme, tgPlatform, tgInsets, watch, me }, use) => {
    watch(page);
    await me.api('PUT', '/me/exam', { exam: 'gre' });
    await page.goto(miniAppUrl(tgUser, { tgTheme, tgPlatform, tgInsets }));
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 30_000 });
    // Бот открывает /tg/, главная мини-аппа — /tg/training; параметры запуска переезжают вместе с адресом.
    await expect(page).toHaveURL((url) => url.pathname === '/tg/training' && url.searchParams.has('tgInitData'));
    // Отступы выреза приходят от Telegram после первой отрисовки — ждём их, иначе снимки «до» и «после» разные.
    const [safeTop, , contentTop] = tgInsets.split(',');
    const inset = (name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
    await expect.poll(() => inset('--tg-viewport-safe-area-inset-top')).toBe(`${safeTop}px`);
    await expect.poll(() => inset('--tg-viewport-content-safe-area-inset-top')).toBe(`${contentTop}px`);
    // Заголовок появляется ещё на скелете: перед первым действием ждём карточку и шрифт.
    // В первом сценарии холодного WebKit клик по «Слова» раньше ждал stable дольше восьми секунд (#28).
    const first = telegramLocale(tgUser.language_code) === 'ru'
      ? 'После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.' : 'After each answer, get an explanation in your language: why it’s correct and where the other options mislead.';
    await expect(page.getByText(first, { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await use(page);
  },

  site: async ({ page, watch }, use, testInfo) => {
    watch(page);
    // Вход подменой тем же запросом, что делает экран входа: кука __Host-session ложится в браузер этого теста.
    const res = await page.request.post('/api/auth/dev', {
      data: { name: newPersonName('site', testInfo), transport: 'cookie', clientKind: 'web', locale: 'ru' },
    });
    expect(res.status(), await res.text()).toBe(200);
    const selected = await page.request.put('/api/me/exam', { data: { exam: 'gre' } });
    expect(selected.status(), await selected.text()).toBe(200);
    siteUsers.set(page.context(), schemas.User.parse(await selected.json()));
    await page.goto('/training');
    await expect(page.getByRole('heading', { level: 1, name: 'Тренировка' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.', { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await use(page);
    siteUsers.delete(page.context());
  },
});
export { expect };

/** Вкладка капсулы (телефон, мини-апп) или пункт панели (сайт шире 900 px). */
export function navLink(page: Page, name: string): Locator {
  return page.getByRole('navigation', { name: 'Разделы' }).getByRole('link', { name, exact: true });
}

/**
 * Проверка экрана: вёрстка (ничего шире экрана, поверх нижней капсулы — только она при любой прокрутке, последнее
 * видно над ней, длинное листается) и эталонный снимок.
 */
export async function checkScreen(page: Page, name: string, opts: { mask?: Locator[]; keepScroll?: boolean } = {}) {
  lookAt('Снимок экрана');
  const horizontal = await page.evaluate(screenHorizontalIssues);
  const issues = await page.evaluate((keepScroll) => {
    const out: string[] = [];
    const main = document.querySelector<HTMLElement>('main.app-shell');
    if (!main) return ['нет main.app-shell'];
    const start = main.scrollTop;
    const label = (el: Element) => `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}`;
    const scrollable = main.scrollHeight > main.clientHeight + 4;
    if (scrollable) {
      main.scrollTop = main.scrollHeight;
      if (main.scrollTop === 0) out.push('содержимое выше экрана, но не листается');
    }
    const footer = main.parentElement?.querySelector<HTMLElement>(':scope > footer[data-shell="site"]');
    if (footer) {
      const f = footer.getBoundingClientRect();
      if (Math.abs(main.getBoundingClientRect().bottom - f.top) > 1) out.push('main не заканчивается у панели действий');
      if (Math.abs(f.bottom - innerHeight) > 1) out.push('фон панели действий не доходит до нижнего края');
      // Шторка живёт в верхнем слое dialog и намеренно закрывает панель сессии.
      if (!document.querySelector('dialog[open]') && !footer.contains(document.elementFromPoint(innerWidth / 2, innerHeight - 1))) out.push('под панелью действий видно содержимое');
      const content = footer.firstElementChild?.getBoundingClientRect();
      if (content) {
        for (const button of footer.querySelectorAll('button')) {
          const b = button.getBoundingClientRect();
          if (b.left < content.left - 1 || b.right > content.right + 1) out.push('кнопка действий шире колонки панели');
        }
      }
      if (scrollable) {
        // Открытый dialog — в верхнем слое поверх страницы, а не в её потоке, даже если лежит внутри main (окно схемы).
        const last = [...main.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().height > 0 && !el.closest('dialog[open]')).at(-1);
        if (last && last.getBoundingClientRect().bottom > f.top + 1) out.push('последнее содержимое прячется под панелью действий');
      }
    }
    const bar = document.querySelector<HTMLElement>('.tabbar');
    if (bar && !document.querySelector('dialog[open]') && bar.getClientRects().length > 0 && getComputedStyle(bar).display !== 'none') {
      const b = bar.getBoundingClientRect();
      if (b.bottom > innerHeight + 1) out.push(`панель вкладок ниже края экрана: ${Math.round(b.bottom)} > ${innerHeight}`);
      const over = new Set<string>();
      for (let y = 0; y <= main.scrollHeight; y += 60) {
        main.scrollTop = y;
        for (let x = b.left + 4; x <= b.right - 4; x += 20) {
          for (let yy = b.top + 4; yy < b.bottom - 4; yy += 12) {
            const el = document.elementFromPoint(x, yy);
            if (el && !el.closest('.tabbar')) over.add(label(el));
          }
        }
      }
      if (over.size) out.push(`поверх капсулы вкладок: ${[...over].slice(0, 3).join(', ')}`);
      if (scrollable) {
        main.scrollTop = main.scrollHeight;
        const last = [...main.querySelectorAll('*')].filter((c) => c.getBoundingClientRect().height > 0 && !c.closest('dialog[open]')).at(-1);
        if (last && last.getBoundingClientRect().bottom > b.top + 2) out.push(`последнее (${label(last)}) прячется под капсулой`);
      }
    }
    // Снимок — с начала экрана; keepScroll — для состояния, которое само прокрутило экран (свёрнутая шторка поднимает поле).
    main.scrollTop = keepScroll ? start : 0;
    return out;
  }, Boolean(opts.keepScroll));
  expect([...horizontal, ...issues], `вёрстка «${name}»`).toEqual([]);
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot(`${name}.png`, { ...(opts.mask && { mask: opts.mask }) });
}

/** Эталонный снимок страницы без правил вёрстки оболочки — для страниц без неё (лендинг). */
export async function expectScreenshot(page: Page, name: string) {
  lookAt('Снимок');
  await expect(page).toHaveScreenshot(`${name}.png`);
}

/** Доступность текущего экрана: axe, WCAG 2.2 AA, без нарушений. */
export async function expectAccessible(page: Page) {
  lookAt('Проверка доступности');
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
}

/**
 * Снимок и axe одного состояния. Экраны проходятся один раз (screens.spec): второй прогон того же пути ради axe
 * повторял бы вход, данные и все шаги сценария. Сначала снимок: axe 4.13 страницу не прокручивает и не меняет, так
 * что следующий шаг сценария видит тот же экран, что и без него.
 */
export async function checkScreenAccessible(page: Page, name: string, opts: { mask?: Locator[]; keepScroll?: boolean } = {}) {
  await checkScreen(page, name, opts);
  await expectAccessible(page);
}
