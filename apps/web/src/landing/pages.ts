// Лендинг — статическая страница сборки Vite на главной tutorless.app/ для всех, вошёл человек или нет (решение
// Даши 09.12.2026: кабинет — на своих адресах, «Войти» ведёт в него). Адрес один, языков два: сборка делает
// landing.html (русская) и landing-en.html (английская), а на запрос / сервер отдаёт страницу языка человека —
// выбор переключателя (кука greprep.locale), без выбора — по языку браузера, правилом приложения (i18n/locale.ts).
// Тексты подставляются на сборке из texts.ts в шаблон body.html: поисковик и первый кадр получают готовый HTML без
// React и без подмены текста скриптом. То же правило — в Caddy (deploy/server/Caddyfile); здесь — для vite dev и
// preview, на которых идут e2e.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Connect, Plugin } from 'vite';
import { LOCALE_COOKIE } from './locale.ts';
import { fillTemplate } from './template.ts';
import { landingTexts, type LandingLocale } from './texts.ts';

/** Файл страницы лендинга на каждом языке, относительно корня веба. */
export const LANDING_PAGES: Record<LandingLocale, string> = { ru: 'landing.html', en: 'landing-en.html' };

export const SITE_ORIGIN = 'https://tutorless.app';


export { fillTemplate };

function cookieValue(cookie: string | undefined, name: string): string | null {
  for (const part of (cookie ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return null;
}

/**
 * Язык страницы: выбор человека, иначе браузер — английский, только если первый язык английский и русского в
 * списке нет (то же правило, что browserLocale приложения: аудитория русскоязычная, а браузер в СНГ часто на
 * казахском или немецком). Accept-Language без заголовка (поисковые роботы) — русский.
 */
export function landingLocale(cookie: string | undefined, acceptLanguage: string | undefined): LandingLocale {
  const chosen = cookieValue(cookie, LOCALE_COOKIE);
  if (chosen === 'ru' || chosen === 'en') return chosen;
  const tags = (acceptLanguage ?? '').split(',').map((part) => part.split(';')[0]!.trim().toLowerCase().split('-')[0]).filter(Boolean);
  return tags[0] === 'en' && !tags.includes('ru') ? 'en' : 'ru';
}

/** Что отдать на запрос: страницу лендинга нужного языка на / или null — обычный путь приложения. */
export function landingRoute(path: string, cookie: string | undefined, acceptLanguage: string | undefined): string | null {
  return path === '/' ? `/${LANDING_PAGES[landingLocale(cookie, acceptLanguage)]}` : null;
}

/** Значение атрибута: тексты — доверенный HTML, но в атрибуте кавычка или угловая скобка сломали бы разметку. */
function attr(value: string): string {
  return value.replace(/<[^>]*>/g, '').replaceAll('&nbsp;', ' ').replaceAll('&', '&amp;').replaceAll('"', '&quot;');
}

/**
 * Голова страницы: заголовок, описание и превью ссылки. Тема — до CSS и первого кадра: выбор человека (ключ общий
 * с приложением, styles/theme.ts), без выбора — системная.
 */
export function landingHead(locale: LandingLocale): string {
  const t = landingTexts[locale];
  const url = `${SITE_ORIGIN}/`;
  return `<meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="color-scheme" content="light dark" />
    <script>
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
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Tutorless" />
    <meta property="og:locale" content="${locale === 'ru' ? 'ru_RU' : 'en_US'}" />
    <meta property="og:locale:alternate" content="${locale === 'ru' ? 'en_US' : 'ru_RU'}" />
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
  return (Object.keys(LANDING_PAGES) as LandingLocale[]).find((l) => LANDING_PAGES[l] === name) ?? null;
}

const BODY = fileURLToPath(new URL('./body.html', import.meta.url));

/** Плагин Vite: тексты в страницы лендинга и выбор страницы на / в dev и preview. */
export function landingPages(): Plugin {
  const route: Connect.NextHandleFunction = (req, res, next) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const page = landingRoute(url.pathname, req.headers.cookie, req.headers['accept-language']);
    if (page) {
      // Страница зависит от куки и языка браузера — кэшу нельзя отдавать одну всем.
      res.setHeader('Vary', 'Cookie, Accept-Language');
      req.url = page + url.search;
    }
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
