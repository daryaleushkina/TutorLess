// Сквозные тесты веба: настоящий сервер Go с базой (server/cmd/e2estack), веб через Vite и браузеры в Docker.
//   pnpm e2e                          — все проекты
//   pnpm e2e --project=tg-ios-light   — один
//   pnpm e2e -u                       — переснять эталоны снимков (только при намеренной правке вида; сказать в коммите)
//
// Как устроено:
//   • браузеры — в образе Playwright (compose.yaml, сервис browsers): снимки рисует один и тот же Linux и на Маке, и в
//     CI, эталоны сравниваются везде (docs/ROADMAP.md §2). Сайт и OIDC стенда браузеру отдаёт Playwright (exposeNetwork),
//     остальной loopback Мака ему не виден;
//   • стенд — свои порты и база (сайт 5191 по https, API 8093, подменный OIDC 8094, greprep_web_e2e): сервер разработки,
//     стенд сценариев Apple (8091) и соседние проекты на Маке не мешают;
//   • веб — собранный (vite build + preview), а не сервер разработки: страница — один пакет, как в бою, а не сотни
//     модулей по одному через прокси браузеров (WebKit на этом не укладывался во время ожидания), и без перезагрузок
//     при пересборке зависимостей. В сборку для e2e входят подмена Telegram и вход подменой (VITE_TELEGRAM_MOCK,
//     VITE_DEV_SIGN_IN);
//   • мини-апп входит настоящим путём: фикстура подписывает initData ключом тестового бота (E2E_BOT_TOKEN), сервер
//     проверяет подпись; сайт — кнопками через подменный провайдер или входом подменой.
//
// Проекты: мини-апп — iPhone/WebKit и Android/Chromium, светлая и тёмная тема (AGENTS.md, «Тесты»); сайт — компьютер
// (Chromium и WebKit/Safari, обе темы), средняя ширина и телефон. Вид (снимки, axe, вёрстка) проверяется на всех
// десяти, поведение — на пяти основных (e2e/look.ts). В CI прогон делится на шарды (--shard, .github/workflows/deploy.yml):
// порядок проектов задаёт и состав шардов.
import { defineConfig, devices, type PlaywrightTestOptions, type PlaywrightWorkerOptions, type Project } from '@playwright/test';
import { e2eSlot } from './tools/dev/e2e-slot';
import { projectScope } from './e2e/look';

export interface TgOptions {
  /** Тема Telegram в подменённом окружении. */
  tgTheme: 'light' | 'dark';
  tgPlatform: 'ios' | 'android';
  /** safe top, safe bottom, content top, content bottom — как у клиента в полноэкранном режиме. */
  tgInsets: string;
}

/** Ключ тестового бота — не секрет: живёт только на стенде e2e, им же подписывает initData фикстура. */
export const E2E_BOT_TOKEN = '123456:E2E-local-bot-token';
const slot = e2eSlot();
const WEB = `https://localhost:${slot.webPort}`;
const API = `127.0.0.1:${slot.apiPort}`;
const OIDC = `http://127.0.0.1:${slot.oidcPort}`;
const BROWSERS = process.env.E2E_BROWSERS_WS ?? `ws://127.0.0.1:${slot.browsersPort}/`;

const MINIAPP = 'miniapp/**/*.spec.ts';
const SITE = 'site/**/*.spec.ts';
// e2e/_explore — черновые проверки агентов gp-explorer и gp-click-path (в git не попадают, нарочно падают на
// найденном). Обычный прогон их не видит; агенты запускают их с E2E_EXPLORE=1.
const EXPLORE = process.env.E2E_EXPLORE ? [] : ['**/_explore/**'];

const iphone = { ...devices['iPhone 15'], tgPlatform: 'ios' as const, tgInsets: '59,34,46,0' };
const android = { ...devices['Pixel 7'], tgPlatform: 'android' as const, tgInsets: '24,0,48,0' };
const desktop = { viewport: { width: 1280, height: 800 } };

type E2EProject = Project<PlaywrightTestOptions & TgOptions, PlaywrightWorkerOptions>;
// Холодные контексты WebKit заметно нагружают общий контейнер; Chromium сохраняет общий параллелизм шесть.
const webkitWorkers = (use: E2EProject['use']) => !process.env.CI && use?.defaultBrowserType === 'webkit' ? { workers: 1 } : {};
// Вне пяти основных проектов — только вид: файлы про вид и сценарии с тегом @look; теги @layout, @safari и @pointer
// убирают прогоны, которые на этом проекте ничего не проверяют (e2e/look.ts).
const scope = (name: string, use: E2EProject['use']) => projectScope(name, use?.hasTouch === true);
const miniapp = (name: string, use: E2EProject['use']): E2EProject => ({ name, testMatch: MINIAPP, use, ...webkitWorkers(use), ...scope(name, use) });
const site = (name: string, use: E2EProject['use']): E2EProject => ({ name, testMatch: SITE, use, ...webkitWorkers(use), ...scope(name, use) });

export default defineConfig<TgOptions>({
  testDir: 'e2e',
  outputDir: slot.outputDir,
  testIgnore: EXPLORE,
  fullyParallel: true,
  // Забытый test.only оставил бы в прогоне один сценарий, и все шарды были бы зелёными. Не только в CI: гейт на Маке
  // идёт без CI, и .only не должен пройти и там.
  forbidOnly: true,
  workers: process.env.CI ? 2 : 6,
  retries: 1,
  // Упал и прошёл со второго раза — это не «прошёл»: нестабильный тест надо чинить.
  failOnFlakyTests: !process.env.E2E_ALLOW_FLAKY,
  timeout: 60_000,
  expect: {
    timeout: process.env.CI ? 15_000 : 8_000,
    // Ни одного лишнего пикселя: прежние 0,2 % площади (518–690 px на телефоне) пропускали изменённую подпись (#53), а
    // самое мелкое настоящее изменение в наборе — 11 px (таймер 4:33 → 4:30); «,» вместо «.» даёт ещё меньше.
    // Сглаживание гасит порог цвета пикселя по умолчанию (0,2). Замер 07.12.2026: 2032 сравнения на Маке против свежих
    // эталонов — 0 px расхождений (кроме гонки теста, она исправлена), браузеры linux/amd64 (как на раннере GitHub,
    // запущенные на Маке) против эталонов с arm64 — тоже 0 px.
    toHaveScreenshot: { animations: 'disabled', caret: 'hide', maxDiffPixels: 0, scale: 'css' },
  },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: slot.reportDir }]] : [['list']],
  snapshotPathTemplate: '{testDir}/__screens__/{projectName}/{arg}{ext}',
  use: {
    baseURL: WEB,
    ignoreHTTPSErrors: true,
    locale: 'ru-RU',
    timezoneId: 'Europe/Moscow',
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: process.env.CI ? 15_000 : 8_000,
    // Цепочка OIDC и загрузка первого документа — навигация, а не обычное нажатие (Issue #28).
    navigationTimeout: 30_000,
    // Браузеру в контейнере Playwright прокладывает к Маку только два адреса стенда: сайт (API идёт через его прокси) и
    // подменный OIDC. '<loopback>' открыл бы ему весь loopback Мака — Postgres, сервер разработки, соседние стенды.
    connectOptions: { wsEndpoint: BROWSERS, exposeNetwork: `localhost:${slot.webPort},127.0.0.1:${slot.oidcPort}` },
  },
  webServer: [
    {
      // Стенд API: своя база с нуля, подменный OIDC, ключ тестового бота.
      command: 'go run ./cmd/e2estack',
      cwd: 'server',
      url: `http://${API}/api/health`,
      env: { E2E_BOT_TOKEN, E2E_SLOT: String(slot.slot), E2E_DB: slot.database, E2E_WEB_ORIGIN: WEB, E2E_API_ADDR: API, E2E_OIDC_ADDR: OIDC.replace('http://', '') },
      reuseExistingServer: false,
      timeout: 180_000,
    },
    {
      command: `pnpm --filter @greprep/web exec sh -c "vite build --outDir ${slot.buildDir} --emptyOutDir && vite preview --outDir ${slot.buildDir} --port ${slot.webPort} --strictPort"`,
      url: WEB,
      ignoreHTTPSErrors: true,
      env: {
        GP_API_TARGET: `http://${API}`,
        GP_APP_VERSION: 'e2e',
        VITE_DEV_SIGN_IN: '1',
        VITE_TELEGRAM_MOCK: '1',
        VITE_OIDC_APPLE_AUTHORIZATION_ENDPOINT: `${OIDC}/auth`,
        VITE_OIDC_APPLE_CLIENT_ID: 'e2e-apple',
        VITE_OIDC_GOOGLE_AUTHORIZATION_ENDPOINT: `${OIDC}/auth`,
        VITE_OIDC_GOOGLE_CLIENT_ID: 'e2e-google',
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
  projects: [
    miniapp('tg-ios-light', { ...iphone, tgTheme: 'light' }),
    miniapp('tg-ios-dark', { ...iphone, tgTheme: 'dark' }),
    miniapp('tg-android-light', { ...android, tgTheme: 'light' }),
    miniapp('tg-android-dark', { ...android, tgTheme: 'dark' }),
    site('site-desktop-light', { ...devices['Desktop Chrome'], ...desktop, colorScheme: 'light' }),
    site('site-desktop-safari-dark', { ...devices['Desktop Safari'], ...desktop, colorScheme: 'dark' }),
    site('site-medium-dark', { ...devices['Desktop Chrome'], viewport: { width: 760, height: 900 }, colorScheme: 'dark' }),
    site('site-phone-dark', { ...devices['iPhone 15'], colorScheme: 'dark' }),
    site('site-medium', { ...devices['Desktop Chrome'], viewport: { width: 760, height: 900 }, colorScheme: 'light' }),
    site('site-phone', { ...devices['iPhone 15'], colorScheme: 'light' }),
  ],
});
