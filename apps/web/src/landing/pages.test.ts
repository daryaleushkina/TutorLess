import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { browserLocale } from '../i18n/locale.ts';
import { fillTemplate, hasSession, landingHead, landingPages, landingRedirect, landingRoute, renderLanding } from './pages.ts';
import { landingTexts } from './texts.ts';

const signedIn = 'theme=dark; __Host-session=abc; other=1';

describe('кто вошёл', () => {
  it('видит куку сессии или признак входа среди других, но не похожие по началу', () => {
    expect(hasSession(signedIn)).toBe(true);
    expect(hasSession('__Host-session=x')).toBe(true);
    // Пришёл по ссылке с другого сайта: Strict-сессии в запросе нет, Lax-признак есть.
    expect(hasSession('theme=dark; __Host-signed-in=1')).toBe(true);
    expect(hasSession(undefined)).toBe(false);
    expect(hasSession('')).toBe(false);
    expect(hasSession('x__Host-session=1; __Host-sessionx=2; __Host-signed-inx=3')).toBe(false);
  });
});

describe('адрес страницы', () => {
  it('невошедшему / и /en/ — лендинг на своём языке', () => {
    expect(landingRoute('/', undefined)).toEqual({ serve: '/landing.html' });
    expect(landingRoute('/en/', 'theme=dark')).toEqual({ serve: '/en/index.html' });
    expect(landingRoute('/en', undefined)).toEqual({ serve: '/en/index.html' });
  });

  it('вошедшему / — приложение, /en/ — переадресация в приложение', () => {
    expect(landingRoute('/', signedIn)).toBeNull();
    expect(landingRoute('/en/', signedIn)).toEqual({ redirect: '/' });
    expect(landingRoute('/en', signedIn)).toEqual({ redirect: '/' });
  });

  it('остальные пути — приложению, с входом и без', () => {
    for (const path of ['/signin', '/words', '/tg/', '/english', '/en/words']) {
      expect(landingRoute(path, undefined)).toBeNull();
      expect(landingRoute(path, signedIn)).toBeNull();
    }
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
  it('язык, адрес, языковые версии и превью ссылки', () => {
    const head = landingHead('en');
    expect(head).toContain(`<title>${landingTexts.en.title}</title>`);
    expect(head).toContain('<link rel="canonical" href="https://tutorless.app/en/" />');
    expect(head).toContain('hreflang="ru" href="https://tutorless.app/"');
    expect(head).toContain('hreflang="x-default" href="https://tutorless.app/"');
    expect(head).toContain('<meta property="og:locale" content="en_US" />');
    expect(landingHead('ru')).toContain('<meta property="og:locale" content="ru_RU" />');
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
  it('заполняет оболочку головой и телом', () => {
    const shell = '<html><head><!--landing-head--></head><body><!--landing-body--></body></html>';
    const page = renderLanding(shell, 'ru', '<p>{{description}}</p>');
    expect(page).not.toContain('<!--landing-');
    expect(page).toContain(`<p>${landingTexts.ru.description}</p>`);
    expect(page).toContain('<html><head><meta charset="utf-8" />');
  });
});

describe('плагин Vite', () => {
  type Middleware = (req: { url?: string; headers: { cookie?: string } }, res: FakeResponse, next: () => void) => void;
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
  function call(fn: Middleware, url: string, cookie?: string) {
    const req = { url, headers: cookie === undefined ? {} : { cookie } };
    const res = new FakeResponse();
    let passed = false;
    fn(req, res, () => { passed = true; });
    return { req, res, passed };
  }

  for (const kind of ['configureServer', 'configurePreviewServer'] as const) {
    it(`${kind}: / по куке, параметры адреса сохраняются`, () => {
      const fn = middleware(kind);
      const guest = call(fn, '/?utm_source=tg');
      expect(guest.passed).toBe(true);
      expect(guest.req.url).toBe('/landing.html?utm_source=tg');
      expect(guest.res.headers.get('Vary')).toBe('Cookie');
      const member = call(fn, '/', signedIn);
      expect(member.passed).toBe(true);
      expect(member.req.url).toBe('/');
      const english = call(fn, '/en/', signedIn);
      expect(english.passed).toBe(false);
      expect(english.res.statusCode).toBe(302);
      expect(english.res.headers.get('Location')).toBe('/');
      expect(english.res.ended).toBe(true);
      const other = call(fn, '/signin');
      expect(other.passed).toBe(true);
      expect(other.req.url).toBe('/signin');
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
    expect(transform.handler(shell, { path: '/en/index.html' })).toContain('<meta property="og:locale" content="en_US" />');
    expect(transform.handler(shell, { path: '/index.html' })).toBe(shell);
  });
});

describe('язык до первого кадра', () => {
  const chrome = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

  it('без выбора русская / уходит на английскую по правилу приложения', () => {
    for (const languages of [['en-US'], ['en-GB', 'de'], ['ru'], ['en', 'ru'], ['kk', 'en'], ['de'], []]) {
      const expected = browserLocale(languages) === 'en' ? '/en/' : null;
      expect(landingRedirect('ru', null, languages, chrome), languages.join(',')).toBe(expected);
    }
  });

  it('английскую без выбора не трогаем: человек открыл её сам', () => {
    expect(landingRedirect('en', null, ['ru'], chrome)).toBeNull();
  });

  it('сохранённый выбор главнее браузера, на своей странице — никуда', () => {
    expect(landingRedirect('ru', 'en', ['ru'], chrome)).toBe('/en/');
    expect(landingRedirect('en', 'ru', ['en-US'], chrome)).toBe('/');
    expect(landingRedirect('en', 'en', ['ru'], chrome)).toBeNull();
    expect(landingRedirect('ru', 'ru', ['en-US'], chrome)).toBeNull();
    expect(landingRedirect('ru', 'de', ['en-US'], chrome)).toBe('/en/');
  });

  it('роботы поисковиков видят каждую версию по её адресу', () => {
    for (const ua of ['Mozilla/5.0 (compatible; Googlebot/2.1)', 'Mozilla/5.0 (compatible; YandexBot/3.0)', 'TelegramBot (like TwitterBot)', 'facebookexternalhit/1.1 Slurp']) {
      expect(landingRedirect('ru', 'en', ['en-US'], ua), ua).toBeNull();
    }
  });

  it('встроена в голову страницы и работает без окружения модуля', () => {
    const head = landingHead('ru');
    const source = /const target = \((function[\s\S]*?)\)\('ru'/.exec(head)?.[1];
    expect(source).toBeDefined();
    const fn = new Function(`return (${source})`)() as typeof landingRedirect;
    expect(fn('ru', null, ['en-US'], chrome)).toBe('/en/');
    expect(fn('ru', null, ['ru'], chrome)).toBeNull();
    expect(landingHead('en')).toContain(`)('en', saved, navigator.languages, navigator.userAgent)`);
  });
});
