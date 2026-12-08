// Лендинг — две статические страницы сборки Vite: landing.html (русская, адрес /) и en/index.html (английская, /en/).
// Тексты подставляются на сборке из texts.ts в шаблон body.html: поисковик и первый кадр получают готовый HTML без
// React. Кто вошёл, решает кука сессии сайта: с ней / — приложение, без неё — лендинг. То же правило — в Caddy
// (deploy/server/Caddyfile); здесь оно для vite dev и preview, на которых идут e2e.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Connect, Plugin } from 'vite';
import { fillTemplate } from './template.ts';
import { landingTexts, type LandingLocale } from './texts.ts';

/**
 * Куки, по которым видно, что человек вошёл. Сессия (__Host-session) — SameSite=Strict: при переходе по ссылке
 * с другого сайта браузер её не шлёт. Поэтому сервер ставит рядом признак входа __Host-signed-in — Lax и без
 * токена (server/internal/httpx, SignedInHint). Сессию тоже смотрим: у входа до появления признака есть только она.
 * Обе HttpOnly: скрипту не видны, Caddy и Vite видят их в заголовке.
 */
export const SESSION_COOKIES = ['__Host-session', '__Host-signed-in'] as const;

/** Файлы страниц лендинга относительно корня веба и их адреса. */
export const LANDING_PAGES: Record<LandingLocale, { file: string; path: string }> = {
  ru: { file: 'landing.html', path: '/' },
  en: { file: 'en/index.html', path: '/en/' },
};

export const SITE_ORIGIN = 'https://tutorless.app';

export function hasSession(cookie: string | undefined): boolean {
  return (cookie ?? '').split(';').some((part) => SESSION_COOKIES.some((name) => part.trimStart().startsWith(`${name}=`)));
}

export { fillTemplate };

export type LandingRoute = { serve: string } | { redirect: string } | null;

/**
 * Что отдать на запрос страницы: файл лендинга, переадресацию или null — обычный путь приложения.
 * Вошедший на / получает приложение, на /en/ — переадресацию на /: лендинг ему не нужен (решение Даши 07.12.2026).
 */
export function landingRoute(path: string, cookie: string | undefined): LandingRoute {
  const signedIn = hasSession(cookie);
  if (path === '/') return signedIn ? null : { serve: `/${LANDING_PAGES.ru.file}` };
  if (path === '/en' || path === '/en/') return signedIn ? { redirect: '/' } : { serve: `/${LANDING_PAGES.en.file}` };
  return null;
}

/** Значение атрибута: тексты — доверенный HTML, но в атрибуте кавычка или угловая скобка сломали бы разметку. */
function attr(value: string): string {
  return value.replace(/<[^>]*>/g, '').replaceAll('&nbsp;', ' ').replaceAll('&', '&amp;').replaceAll('"', '&quot;');
}

/**
 * Куда отправить человека до первого кадра: на страницу его языка или никуда (null). Выбор, сохранённый
 * переключателем, главнее; без выбора по браузеру уходит только русская / — правило приложения
 * (i18n/locale.ts, browserLocale: английский, только если первый язык английский и русского в списке нет).
 * Поисковых роботов не переадресуем: у каждой версии свой адрес и hreflang, и робот должен увидеть обе.
 * Функция встраивается в страницу текстом (toString), поэтому ни на что снаружи не ссылается.
 */
export function landingRedirect(page: 'ru' | 'en', saved: string | null, languages: readonly string[], userAgent: string): string | null {
  if (/bot|crawl|spider|slurp|preview/i.test(userAgent)) return null;
  const base = (tag: string) => tag.toLowerCase().split('-')[0];
  let want: 'ru' | 'en' | null = saved === 'ru' || saved === 'en' ? saved : null;
  if (want === null && page === 'ru') {
    const first = languages[0];
    want = first !== undefined && base(first) === 'en' && !languages.some((l) => base(l) === 'ru') ? 'en' : 'ru';
  }
  if (want === null || want === page) return null;
  return want === 'en' ? '/en/' : '/';
}

/**
 * Голова страницы: заголовок, описание, языковые версии и превью ссылки. До CSS и первого кадра — переход на
 * страницу языка человека и тема: выбор человека (ключ общий с приложением, styles/theme.ts), без выбора — системная.
 */
export function landingHead(locale: LandingLocale): string {
  const t = landingTexts[locale];
  const url = `${SITE_ORIGIN}${LANDING_PAGES[locale].path}`;
  const alternates = (Object.keys(LANDING_PAGES) as LandingLocale[])
    .map((l) => `<link rel="alternate" hreflang="${l}" href="${SITE_ORIGIN}${LANDING_PAGES[l].path}" />`)
    .join('\n    ');
  return `<meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="color-scheme" content="light dark" />
    <script>
      (() => {
        let saved = null;
        try {
          saved = localStorage.getItem('greprep.locale');
        } catch {
          // Без хранилища — язык по браузеру.
        }
        const target = (${landingRedirect.toString()})('${locale}', saved, navigator.languages, navigator.userAgent);
        if (target) location.replace(target + location.search + location.hash);
      })();
      (() => {
        let theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
        try {
          const saved = localStorage.getItem('greprep.theme');
          if (saved === 'light' || saved === 'dark') theme = saved;
        } catch {
          // Без хранилища — системная тема.
        }
        document.documentElement.dataset.theme = theme;
        document.documentElement.style.colorScheme = theme;
      })();
    </script>
    <title>${t.title}</title>
    <meta name="description" content="${attr(t.description)}" />
    <link rel="canonical" href="${url}" />
    ${alternates}
    <link rel="alternate" hreflang="x-default" href="${SITE_ORIGIN}/" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Tutorless" />
    <meta property="og:locale" content="${locale === 'ru' ? 'ru_RU' : 'en_US'}" />
    <meta property="og:url" content="${url}" />
    <meta property="og:title" content="${attr(t.title)}" />
    <meta property="og:description" content="${attr(t.description)}" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <!-- Onest — сразу, как в index.html приложения: заголовок героя без подмены шрифта на первом кадре. -->
    <link rel="preload" href="/node_modules/@fontsource-variable/onest/files/onest-cyrillic-wght-normal.woff2" as="font" type="font/woff2" crossorigin />
    <link rel="preload" href="/node_modules/@fontsource-variable/onest/files/onest-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin />`;
}

/** Страница лендинга целиком: оболочка landing.html или en/index.html с головой и телом на её языке. */
export function renderLanding(shell: string, locale: LandingLocale, body: string): string {
  return shell
    .replace('<!--landing-head-->', landingHead(locale))
    .replace('<!--landing-body-->', fillTemplate(body, landingTexts[locale]));
}

function localeOf(file: string): LandingLocale | null {
  const name = file.replace(/^\/+/, '');
  return (Object.keys(LANDING_PAGES) as LandingLocale[]).find((l) => LANDING_PAGES[l].file === name) ?? null;
}

const BODY = fileURLToPath(new URL('./body.html', import.meta.url));

/** Плагин Vite: тексты в страницы лендинга и правило / по куке в dev и preview. */
export function landingPages(): Plugin {
  const route: Connect.NextHandleFunction = (req, res, next) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const target = landingRoute(url.pathname, req.headers.cookie);
    // Адрес зависит от куки — кэшу нельзя отдавать одну страницу обоим.
    if (url.pathname === '/' || url.pathname.startsWith('/en')) res.setHeader('Vary', 'Cookie');
    if (target && 'redirect' in target) {
      res.statusCode = 302;
      res.setHeader('Location', target.redirect);
      res.end();
      return;
    }
    if (target) req.url = target.serve + url.search;
    next();
  };
  return {
    name: 'landing-pages',
    configureServer(server) {
      server.middlewares.use(route);
      server.watcher.add(BODY);
      server.watcher.on('change', (file) => {
        if (file === BODY) server.ws.send({ type: 'full-reload' });
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use(route);
    },
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        const locale = localeOf(ctx.path);
        return locale ? renderLanding(html, locale, readFileSync(BODY, 'utf8')) : html;
      },
    },
  };
}
