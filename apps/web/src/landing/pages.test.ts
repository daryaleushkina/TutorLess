import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { browserLocale } from '../i18n/locale.ts';
import { fillTemplate, LANDING_LANGUAGE_RULES, landingHead, landingLocale, landingPages, landingRoute, renderLanding } from './pages.ts';
import { landingTexts } from './texts.ts';

const signedIn = 'theme=dark; __Host-session=abc; other=1';

describe('язык страницы на /', () => {
  it('без выбора — правило браузера приложения (browserLocale)', () => {
    const cases: Array<[string | undefined, readonly string[]]> = [
      ['en-US,en;q=0.9', ['en-US', 'en']],
      ['en-GB, de;q=0.5', ['en-GB', 'de']],
      ['ru-RU,ru;q=0.9,en;q=0.8', ['ru-RU', 'ru', 'en']],
      ['en-US,ru;q=0.5', ['en-US', 'ru']],
      ['kk-KZ,en;q=0.8', ['kk-KZ', 'en']],
      ['EN-us', ['en-us']],
      ['de', ['de']],
      ['english', ['english']],
      [undefined, []],
      ['', []],
    ];
    for (const [header, languages] of cases) expect(landingLocale(undefined, header), String(header)).toBe(browserLocale(languages));
  });

  it('выбор переключателя главнее браузера, чужое значение не считается выбором', () => {
    expect(landingLocale('greprep.locale=ru', 'en-US')).toBe('ru');
    expect(landingLocale('a=1; greprep.locale=en; b=2', 'ru')).toBe('en');
    expect(landingLocale('greprep.locale=english', 'ru')).toBe('ru');
    expect(landingLocale('greprep.locale=de', 'en-US')).toBe('en');
    expect(landingLocale('xgreprep.locale=en', 'ru')).toBe('ru');
  });

  it('правило то же, что в Caddy: регулярные выражения совпадают с deploy/server/Caddyfile', () => {
    const caddyfile = readFileSync(new URL('../../../../deploy/server/Caddyfile', import.meta.url), 'utf8');
    const inCaddy = new Set(Array.from(caddyfile.matchAll(/r'([^']+)'/g), (m) => m[1]));
    for (const [name, rule] of Object.entries(LANDING_LANGUAGE_RULES)) {
      expect(inCaddy, name).toContain(`${rule.flags.includes('i') ? '(?i)' : ''}${rule.source}`);
    }
  });

  it('несколько кук и необычные заголовки — как в Caddy', () => {
    // Английский выбор где угодно в заголовке Cookie главнее (Caddy ищет по всему заголовку).
    expect(landingLocale('greprep.locale=ru; greprep.locale=en', 'ru')).toBe('en');
    expect(landingLocale('greprep.locale=xx; greprep.locale=ru', 'en')).toBe('ru');
    // Пробел перед «;» и пустой первый язык: Caddy не видит английского первым — и мы тоже.
    expect(landingLocale(undefined, 'en ;q=0.9')).toBe('ru');
    expect(landingLocale(undefined, ',en')).toBe('ru');
  });

  it('лендинг на / — всем, вошёл человек или нет; остальные пути — приложению', () => {
    expect(landingRoute('/', undefined, 'ru')).toBe('/landing.html');
    expect(landingRoute('/', signedIn, 'ru')).toBe('/landing.html');
    expect(landingRoute('/', 'greprep.locale=en', 'ru')).toBe('/landing-en.html');
    for (const path of ['/training', '/signin', '/words', '/tg/', '/en/', '/landing.html']) expect(landingRoute(path, undefined, 'en')).toBeNull();
  });
});

describe('тексты', () => {
  it('подставляет каждый ключ, а неизвестный ключ — ошибка сборки', () => {
    expect(fillTemplate('<h1>{{title}}</h1>', landingTexts.ru)).toBe(`<h1>${landingTexts.ru.title}</h1>`);
    expect(() => fillTemplate('{{nope}}', landingTexts.ru)).toThrow('нет текста «nope»');
    expect(() => fillTemplate('{{toString}}', landingTexts.ru)).toThrow('нет текста «toString»');
  });

  it('у английской версии те же ключи, что у русской, и все непустые', () => {
    expect(Object.keys(landingTexts.en).toSorted()).toEqual(Object.keys(landingTexts.ru).toSorted());
    for (const texts of Object.values(landingTexts)) {
      for (const [key, value] of Object.entries(texts)) expect(value.trim(), key).not.toBe('');
    }
  });

  it('шаблон body.html собирается на обоих языках', () => {
    const body = readFileSync(new URL('./body.html', import.meta.url), 'utf8');
    for (const texts of Object.values(landingTexts)) expect(fillTemplate(body, texts)).not.toMatch(/\{\{/);
  });
});

describe('голова страницы', () => {
  it('язык, один адрес на оба языка и превью ссылки', () => {
    const head = landingHead('en');
    expect(head).toContain(`<title>${landingTexts.en.title}</title>`);
    expect(head).toContain('<link rel="canonical" href="https://tutorless.app/" />');
    expect(head).not.toContain('hreflang');
    expect(head).toContain('<meta property="og:locale" content="en_US" />');
    expect(head).toContain('<meta property="og:locale:alternate" content="ru_RU" />');
    expect(landingHead('ru')).toContain('<meta property="og:locale" content="ru_RU" />');
    expect(landingHead('ru')).toContain('<link rel="canonical" href="https://tutorless.app/" />');
  });

  it('тема до первого кадра: выбор человека, иначе системная', () => {
    expect(landingHead('ru')).toContain("localStorage.getItem('greprep.theme')");
    expect(landingHead('ru')).toContain('prefers-color-scheme: dark');
  });

  it('разметка в тексте не ломает атрибуты', () => {
    const head = landingHead('ru');
    const description = /<meta name="description" content="([^"]*)" \/>/.exec(head)?.[1];
    expect(description).toBeDefined();
    expect(description).not.toMatch(/[<>]/);
  });
});

describe('страница целиком', () => {
  it('«$&» и подобное в текстах — текст, а не шаблон замены; сущности в атрибутах не портятся', () => {
    const shell = '<head><!--landing-head--></head><body><!--landing-body--></body>';
    const page = renderLanding(shell, 'ru', '<p>Цена $&nbsp;20 и $` и $\'</p>');
    expect(page).toContain("<p>Цена $&nbsp;20 и $` и $'</p>");
    expect(page).not.toMatch(/<p>[^<]*<!--landing-body-->/);
  });

  it('заполняет оболочку головой и телом', () => {
    const shell = '<html><head><!--landing-head--></head><body><!--landing-body--></body></html>';
    const page = renderLanding(shell, 'ru', '<p>{{description}}</p>');
    expect(page).not.toContain('<!--landing-');
    expect(page).toContain(`<p>${landingTexts.ru.description}</p>`);
    expect(page).toContain('<html><head><meta charset="utf-8" />');
  });
});

describe('плагин Vite', () => {
  type Middleware = (req: { url?: string; headers: { cookie?: string; 'accept-language'?: string } }, res: FakeResponse, next: () => void) => void;
  class FakeResponse {
    statusCode = 200;
    headers = new Map<string, string>();
    ended = false;
    setHeader(name: string, value: string) { this.headers.set(name, value); }
    end() { this.ended = true; }
  }
  function middleware(kind: 'configureServer' | 'configurePreviewServer'): Middleware {
    let use: Middleware | undefined;
    const server = {
      middlewares: { use: (fn: Middleware) => { use = fn; } },
      watcher: { add: () => undefined, on: () => undefined },
      ws: { send: () => undefined },
    };
    const hook = landingPages()[kind] as unknown as (s: typeof server) => void;
    hook(server);
    if (!use) throw new Error('плагин не поставил обработчик');
    return use;
  }
  function call(fn: Middleware, url: string, cookie?: string, language?: string) {
    const req = { url, headers: { ...(cookie !== undefined && { cookie }), ...(language !== undefined && { 'accept-language': language }) } };
    const res = new FakeResponse();
    let passed = false;
    fn(req, res, () => { passed = true; });
    return { req, res, passed };
  }

  for (const kind of ['configureServer', 'configurePreviewServer'] as const) {
    it(`${kind}: / — лендинг на языке человека, параметры адреса сохраняются`, () => {
      const fn = middleware(kind);
      const ru = call(fn, '/?utm_source=tg');
      expect(ru.passed).toBe(true);
      expect(ru.req.url).toBe('/landing.html?utm_source=tg');
      expect(ru.res.headers.get('Vary')).toBe('Cookie, Accept-Language');
      const en = call(fn, '/', 'greprep.locale=en');
      expect(en.req.url).toBe('/landing-en.html');
      const browser = call(fn, '/', undefined, 'en-US,en;q=0.9');
      expect(browser.req.url).toBe('/landing-en.html');
      const member = call(fn, '/', signedIn);
      expect(member.req.url).toBe('/landing.html');
      const other = call(fn, '/training');
      expect(other.passed).toBe(true);
      expect(other.req.url).toBe('/training');
      expect(other.res.headers.has('Vary')).toBe(false);
      expect(call(fn, '').req.url).toBe('/landing.html');
    });
  }

  it('dev-сервер перезагружает страницу при правке шаблона', () => {
    const watched: string[] = [];
    let onChange: ((file: string) => void) | undefined;
    const sent: unknown[] = [];
    const server = {
      middlewares: { use: () => undefined },
      watcher: { add: (file: string) => { watched.push(file); }, on: (_: string, fn: (file: string) => void) => { onChange = fn; } },
      ws: { send: (message: unknown) => { sent.push(message); } },
    };
    (landingPages().configureServer as unknown as (s: typeof server) => void)(server);
    expect(watched).toHaveLength(1);
    onChange?.('/elsewhere.ts');
    expect(sent).toEqual([]);
    onChange?.(watched[0]!);
    expect(sent).toEqual([{ type: 'full-reload' }]);
  });

  it('страницы лендинга получают тексты, остальные — как есть', () => {
    const transform = landingPages().transformIndexHtml as { handler: (html: string, ctx: { path: string }) => string };
    const shell = '<head><!--landing-head--></head><body><!--landing-body--></body>';
    expect(transform.handler(shell, { path: '/landing.html' })).toContain('<meta property="og:locale" content="ru_RU" />');
    expect(transform.handler(shell, { path: '/landing-en.html' })).toContain('<meta property="og:locale" content="en_US" />');
    expect(transform.handler(shell, { path: '/index.html' })).toBe(shell);
  });

  // Атрибуты style тела в сборке — классы (inlineStyles.ts), правила для них — в конце landing.css.
  it('страница — без атрибутов style, landing.css — с правилами их классов; остальной CSS — как есть', () => {
    const plugin = landingPages();
    const transformHtml = plugin.transformIndexHtml as { handler: (html: string, ctx: { path: string }) => string };
    const page = transformHtml.handler('<body><!--landing-body--></body>', { path: '/landing.html' });
    expect(page).not.toMatch(/\sstyle=/u);
    const transformCss = plugin.transform as { handler: (this: { addWatchFile: (file: string) => void }, code: string, id: string) => { code: string } | undefined };
    const watched: string[] = [];
    const ctx = { addWatchFile: (file: string) => { watched.push(file); } };
    const landingCss = fileURLToPath(new URL('./landing.css', import.meta.url));
    const out = transformCss.handler.call(ctx, '.a { color: red }', `${landingCss}?direct`);
    expect(out?.code.startsWith('.a { color: red }\n')).toBe(true);
    const classes = [...page.matchAll(/\b(ls-[0-9a-f]{8})\b/gu)].map(([, cls]) => cls);
    expect(classes.length).toBeGreaterThan(0);
    for (const cls of new Set(classes)) expect(out?.code).toContain(`.${cls} { `);
    expect(watched).toEqual([fileURLToPath(new URL('./body.html', import.meta.url))]);
    expect(transformCss.handler.call(ctx, '.a {}', fileURLToPath(new URL('./motion.css', import.meta.url)))).toBeUndefined();
  });
});

// Обзор 10.12.2026 (Lighthouse): английская страница заранее грузила кириллический шрифт (15,9 КБ), которого на ней
// почти нет; подписи на русском (переключатель языка) догрузятся по unicode-range, когда понадобятся.
it('кириллический шрифт — заранее только у русской страницы', () => {
  expect(landingHead('ru')).toContain('onest-cyrillic-wght-normal.woff2');
  expect(landingHead('en')).not.toContain('onest-cyrillic-wght-normal.woff2');
  expect(landingHead('en')).toContain('onest-latin-wght-normal.woff2');
});

