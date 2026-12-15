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
import { extractInlineStyles } from './inlineStyles.ts';
import { fillTemplate } from './template.ts';
import { landingTexts, type LandingLocale } from './texts.ts';

/** Файл страницы лендинга на каждом языке, относительно корня веба. */
export const LANDING_PAGES: Record<LandingLocale, string> = { ru: 'landing.html', en: 'landing-en.html' };

export const SITE_ORIGIN = 'https://tutorless.app';


export { fillTemplate };

/**
 * Правило языка — те же регулярные выражения, что в выражении Caddy (deploy/server/Caddyfile; pages.test.ts сверяет
 * их с файлом): так Caddy и Vite отдают одну страницу на любой заголовок, а не только на те, что шлют браузеры.
 */
export const LANDING_LANGUAGE_RULES = {
  /** Выбор переключателя: английский, если есть такая кука (Caddy видит весь заголовок Cookie). */
  chosenEn: /(^|;\s*)greprep\.locale=en(;|$)/,
  /** Есть ли выбор вообще: без него решает браузер. */
  chosenAny: /(^|;\s*)greprep\.locale=(ru|en)(;|$)/,
  /** Браузер первым просит английский… */
  browserEn: /^\s*en([-;,]|$)/i,
  /** …и русского не знает — правило browserLocale приложения (i18n/locale.ts). */
  browserRu: /(^|,)\s*ru([-;,]|$)/i,
} as const;

/**
 * Язык страницы: выбор человека, иначе браузер — английский, только если первый язык английский и русского в
 * списке нет (то же правило, что browserLocale приложения: аудитория русскоязычная, а браузер в СНГ часто на
 * казахском или немецком). Без заголовка Accept-Language (поисковые роботы) — русский.
 */
export function landingLocale(cookie: string | undefined, acceptLanguage: string | undefined): LandingLocale {
  const rules = LANDING_LANGUAGE_RULES;
  const cookies = cookie ?? '';
  const language = acceptLanguage ?? '';
  if (rules.chosenEn.test(cookies)) return 'en';
  if (rules.chosenAny.test(cookies)) return 'ru';
  return rules.browserEn.test(language) && !rules.browserRu.test(language) ? 'en' : 'ru';
}

/** Что отдать на запрос: страницу лендинга нужного языка на / или null — обычный путь приложения. */
export function landingRoute(path: string, cookie: string | undefined, acceptLanguage: string | undefined): string | null {
  return path === '/' ? `/${LANDING_PAGES[landingLocale(cookie, acceptLanguage)]}` : null;
}

/** Значение атрибута: тексты — доверенный HTML, но в атрибуте кавычка или угловая скобка сломали бы разметку. */
function attr(value: string): string {
  // Сущности (&mdash;, &#8209;) — уже готовая разметка: экранируем только «голый» амперсанд.
  return value.replace(/<[^>]*>/g, '').replaceAll('&nbsp;', ' ').replace(/&(?![a-z]+;|#\d+;)/gi, '&amp;').replaceAll('"', '&quot;');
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
    <!-- Onest — сразу, как в index.html приложения: заголовок героя без подмены шрифта на первом кадре. Кириллица — только у
         русской страницы: на английской её почти нет, а подписи на русском догрузятся по unicode-range (обзор 10.12.2026). -->
${locale === 'ru' ? '    <link rel="preload" href="/node_modules/@fontsource-variable/onest/files/onest-cyrillic-wght-normal.woff2" as="font" type="font/woff2" crossorigin />\n' : ''}    <link rel="preload" href="/node_modules/@fontsource-variable/onest/files/onest-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin />`;
}

/**
 * Страница лендинга целиком: оболочка landing.html или en/index.html с головой и телом на её языке. Атрибуты style
 * тела — классами (inlineStyles.ts), их правила плагин дописывает в landing.css.
 */
export function renderLanding(shell: string, locale: LandingLocale, body: string): string {
  return shell
    // Заменитель — функция: в строке-замене «$&» и подобные значили бы шаблон, а не текст.
    .replace('<!--landing-head-->', () => landingHead(locale))
    .replace('<!--landing-body-->', () => fillTemplate(extractInlineStyles(body).html, landingTexts[locale]));
}

function localeOf(file: string): LandingLocale | null {
  const name = file.replace(/^\/+/, '');
  return (Object.keys(LANDING_PAGES) as LandingLocale[]).find((l) => LANDING_PAGES[l] === name) ?? null;
}

const BODY = fileURLToPath(new URL('./body.html', import.meta.url));
const LANDING_CSS = fileURLToPath(new URL('./landing.css', import.meta.url));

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
    // Правила классов из атрибутов style тела — в конец landing.css, до обработки CSS Vite (order: 'pre').
    transform: {
      order: 'pre',
      handler(code, id) {
        if (id.split('?')[0] !== LANDING_CSS) return;
        this.addWatchFile(BODY);
        return { code: `${code}\n/* Из атрибутов style body.html (inlineStyles.ts). */\n${extractInlineStyles(readFileSync(BODY, 'utf8')).css}\n`, map: null };
      },
    },
  };
}
